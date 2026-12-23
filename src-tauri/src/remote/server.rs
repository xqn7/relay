//! The phone remote's web server: the page, its data, covers and audio.

use super::{phones, run as run_command, Command};
use crate::commands::current;
use crate::error::{AppError, AppResult};
use crate::sources::{Quality, SearchKind, Track};
use crate::streams::{self, percent_decode, Buffer};
use crate::util::{lock, query_param};
use crate::AppState;
use http_body_util::{BodyExt, Limited};
use hyper::body::{Body, Bytes, Frame, Incoming, SizeHint};
use hyper::{header, Method, Request, Response, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use std::convert::Infallible;
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;
use tauri::Emitter;
use tokio::net::TcpListener;
use tokio::sync::{mpsc, Semaphore};

const MAX_CONNECTIONS: usize = 100;
const MAX_BODY: usize = 4 * 1024 * 1024;
const HEADER_TIMEOUT: Duration = Duration::from_secs(15);
/// A waiting state request is answered at the latest after this, changed or not.
const POLL: Duration = Duration::from_secs(25);
const PIECE: u64 = 256 * 1024;
const KEEP_CONVERTED: usize = 20;
const COOKIE: &str = if cfg!(debug_assertions) { "relay_dev_phone" } else { "relay_phone" };

const PAGE: &str = include_str!("page/index.html");
const STYLE: &str = include_str!("page/phone.css");
const SCRIPT: &str = include_str!("page/phone.js");
const ICON: &[u8] = include_bytes!("../../icons/128x128@2x.png");

/// A response body: ready bytes, or audio read as it's sent.
enum Reply {
    Full(Option<Bytes>),
    Audio(mpsc::Receiver<std::io::Result<Bytes>>, u64),
}

impl Body for Reply {
    type Data = Bytes;
    type Error = std::io::Error;

    fn poll_frame(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, std::io::Error>>> {
        match self.get_mut() {
            Reply::Full(bytes) => Poll::Ready(bytes.take().map(|b| Ok(Frame::data(b)))),
            Reply::Audio(rx, left) => rx.poll_recv(cx).map(|piece| {
                piece.map(|r| {
                    r.map(|b| {
                        *left = left.saturating_sub(b.len() as u64);
                        Frame::data(b)
                    })
                })
            }),
        }
    }

    fn size_hint(&self) -> SizeHint {
        SizeHint::with_exact(match self {
            Reply::Full(bytes) => bytes.as_ref().map_or(0, |b| b.len() as u64),
            Reply::Audio(_, left) => *left,
        })
    }
}

type Answer = Response<Reply>;

pub async fn run(state: Arc<AppState>, listener: TcpListener) {
    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    // Dropped with this task, which closes every open connection.
    let mut open = tokio::task::JoinSet::new();
    loop {
        while open.try_join_next().is_some() {}
        let (stream, peer) = match listener.accept().await {
            Ok(got) => got,
            Err(e) => {
                eprintln!("phone remote: {e}");
                tokio::time::sleep(Duration::from_millis(500)).await;
                continue;
            }
        };
        if !super::is_private(peer.ip()) {
            continue;
        }
        let Ok(slot) = slots.clone().try_acquire_owned() else { continue };
        let _ = stream.set_nodelay(true);
        let state = state.clone();
        open.spawn(async move {
            let _slot = slot;
            let service = hyper::service::service_fn(move |req| {
                let state = state.clone();
                async move { Ok::<_, Infallible>(answer(state, req).await) }
            });
            let _ = hyper::server::conn::http1::Builder::new()
                .timer(hyper_util::rt::TokioTimer::new())
                .header_read_timeout(HEADER_TIMEOUT)
                .serve_connection(hyper_util::rt::TokioIo::new(stream), service)
                .await;
        });
    }
}

fn reply(status: StatusCode, mime: &str, body: impl Into<Bytes>) -> Answer {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::REFERRER_POLICY, "no-referrer")
        .header(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        )
        .body(Reply::Full(Some(body.into())))
        .expect("valid response")
}

fn json_reply(value: &Value) -> Answer {
    reply(StatusCode::OK, "application/json", value.to_string())
}

fn failed(e: &AppError) -> Answer {
    let status = match e.code {
        "not_paired" => StatusCode::UNAUTHORIZED,
        "locked" | "signed_out" | "other_account" | "forbidden" | "wrong_code" | "code_expired" => StatusCode::FORBIDDEN,
        "not_found" | "unknown_song" => StatusCode::NOT_FOUND,
        "invalid_input" => StatusCode::BAD_REQUEST,
        _ => StatusCode::BAD_GATEWAY,
    };
    reply(status, "application/json", json!({ "error": e.code }).to_string())
}

async fn answer(state: Arc<AppState>, req: Request<Incoming>) -> Answer {
    // Boxed: the search and streaming futures behind it are large.
    Box::pin(route(state, req)).await.unwrap_or_else(|e| failed(&e))
}

/// Requests must name this PC by its address: a website whose own name was pointed at it
/// (DNS rebinding) is turned away.
fn host_ok(host: Option<&str>) -> bool {
    let Some(host) = host else { return false };
    host.split(':').next().is_some_and(|h| h.parse::<Ipv4Addr>().is_ok())
}

fn token(req: &Request<Incoming>) -> Option<&str> {
    let all = req.headers().get(header::COOKIE)?.to_str().ok()?;
    all.split(';').find_map(|c| c.trim().strip_prefix(COOKIE)?.strip_prefix('='))
}

/// The signed-in account, when this token's phone was paired with it.
fn allowed(state: &AppState, token: &str) -> AppResult<String> {
    let (_, account) = phones::find(&state.db, token)?.ok_or_else(|| AppError::new("not_paired", ""))?;
    let now = current(state)?.id;
    if now != account {
        return Err(AppError::new("other_account", ""));
    }
    Ok(account)
}

fn arg(req: &Request<Incoming>, name: &str) -> String {
    query_param(&req.uri().to_string(), name).map(|v| percent_decode(&v.replace('+', " "))).unwrap_or_default()
}

async fn body<T: serde::de::DeserializeOwned>(req: Request<Incoming>) -> AppResult<T> {
    let bytes = Limited::new(req.into_body(), MAX_BODY).collect().await.map_err(|_| AppError::new("invalid_input", "body too large"))?.to_bytes();
    serde_json::from_slice(&bytes).map_err(|_| AppError::new("invalid_input", "bad body"))
}

#[derive(Deserialize)]
struct Pair {
    code: String,
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
struct Known {
    tracks: Vec<Track>,
}

#[derive(Deserialize)]
struct Prepare {
    id: String,
    #[serde(default)]
    fit: u8,
}

async fn route(state: Arc<AppState>, req: Request<Incoming>) -> AppResult<Answer> {
    if !host_ok(req.headers().get(header::HOST).and_then(|h| h.to_str().ok())) {
        return Err(AppError::new("forbidden", ""));
    }
    let path = req.uri().path().to_string();
    let get = req.method() == Method::GET;
    if !get && req.method() != Method::POST {
        return Ok(reply(StatusCode::METHOD_NOT_ALLOWED, "text/plain", ""));
    }
    // Another website can't add this header to a request without being asked first (CORS).
    if !get && req.headers().get("x-relay").is_none() {
        return Err(AppError::new("forbidden", ""));
    }
    match (get, path.as_str()) {
        (true, "/") => return Ok(reply(StatusCode::OK, "text/html; charset=utf-8", PAGE)),
        (true, "/phone.css") => return Ok(reply(StatusCode::OK, "text/css; charset=utf-8", STYLE)),
        (true, "/phone.js") => return Ok(reply(StatusCode::OK, "text/javascript; charset=utf-8", SCRIPT)),
        (true, "/icon.png") => return Ok(reply(StatusCode::OK, "image/png", ICON)),
        (true, "/api/texts") => return Ok(json_reply(&lock(&state.remote.texts).clone())),
        (false, "/api/pair") => return pair(&state, body(req).await?),
        _ => {}
    }

    let token = token(&req).ok_or_else(|| AppError::new("not_paired", ""))?.to_string();
    let account = allowed(&state, &token)?;
    match (get, path.as_str()) {
        (true, "/api/state") => {
            let since: u64 = arg(&req, "since").parse().unwrap_or(0);
            let mut rx = state.remote.changed.subscribe();
            let _ = tokio::time::timeout(POLL, rx.wait_for(|n| *n != since)).await;
            allowed(&state, &token)?;
            Ok(json_reply(&state.remote.snapshot()))
        }
        (true, "/api/queue") => Ok(json_reply(&lock(&state.remote.shared).queue.clone())),
        (true, "/api/library") => {
            let o = crate::library::overview(&state.db, &account)?;
            let liked = crate::library::liked_ids(&state.db, &account)?;
            Ok(json_reply(&json!({ "playlists": o.playlists, "liked": liked, "local": crate::local::list(&state)?.len() })))
        }
        (true, "/api/list") => {
            let tracks = match arg(&req, "kind").as_str() {
                "playlist" => crate::library::playlist_detail(&state.db, &account, &arg(&req, "id"))?.items.into_iter().map(|i| i.track).collect(),
                "liked" => crate::library::liked(&state.db, &account)?.into_iter().map(|i| i.track).collect(),
                "local" => crate::local::list(&state)?,
                _ => return Err(AppError::new("invalid_input", "unknown list")),
            };
            Ok(songs(&state, tracks))
        }
        (true, "/api/search") => {
            let found = crate::commands::search_in(&state, &arg(&req, "source"), &arg(&req, "q"), SearchKind::Songs).await?;
            Ok(songs(&state, found.tracks))
        }
        (true, "/cover") => {
            let (bytes, mime) = crate::covers::load(&state, &arg(&req, "u")).await?;
            let mut r = reply(StatusCode::OK, &mime, bytes.to_vec());
            r.headers_mut().insert(header::CACHE_CONTROL, header::HeaderValue::from_static("private, max-age=86400"));
            Ok(r)
        }
        (true, "/audio") => audio(state, req, token).await,
        (false, "/api/command") => {
            let command: Command = body(req).await?;
            run_command(&state, command)?;
            Ok(json_reply(&json!({})))
        }
        // A phone's own queue outlives a restart of Relay; it says again which songs are in it.
        (false, "/api/known") => {
            let known: Known = body(req).await?;
            crate::library_commands::check_tracks(&known.tracks)?;
            state.remote.remember(&known.tracks);
            Ok(json_reply(&json!({})))
        }
        // Gets a song ready ahead of time, so the next one starts at once.
        (false, "/api/prepare") => {
            let p: Prepare = body(req).await?;
            let track = state.remote.find(&p.id)?;
            sound_source(&state, &track, p.fit).await?;
            Ok(json_reply(&json!({})))
        }
        (false, "/api/leave") => {
            if let Some((id, account)) = phones::find(&state.db, &token)? {
                super::remove_phone(&state, &account, &id)?;
                let _ = state.app.emit_to("main", "remote-phones", Value::Null);
            }
            Ok(json_reply(&json!({})))
        }
        _ => Err(AppError::new("not_found", "")),
    }
}

fn pair(state: &AppState, p: Pair) -> AppResult<Answer> {
    let account = {
        let mut pairing = lock(&state.remote.pairing);
        let account = pairing.as_mut().ok_or_else(|| AppError::new("code_expired", ""))?.check(&p.code)?;
        // Used up: the next phone needs a new one.
        *pairing = None;
        account
    };
    let token = phones::add(&state.db, &account, &p.name)?;
    let name: String = p.name.chars().filter(|c| !c.is_control()).take(40).collect();
    let _ = state.app.emit_to("main", "remote-phones", name);
    let mut r = json_reply(&json!({}));
    let cookie = format!("{COOKIE}={token}; Path=/; Max-Age=34560000; HttpOnly; SameSite=Strict");
    r.headers_mut().insert(header::SET_COOKIE, cookie.parse().map_err(|_| AppError::new("internal", "cookie"))?);
    Ok(r)
}

fn songs(state: &AppState, tracks: Vec<Track>) -> Answer {
    state.remote.remember(&tracks);
    json_reply(&json!(tracks))
}

// ---- audio --------------------------------------------------------------------------------

/// Where a song's bytes come from: its buffer (maybe still filling), or a converted file.
enum Sound {
    Original(Arc<Buffer>),
    Converted(PathBuf),
}

/// `fit`: 0 the original; 1 converted if it's a format iPhones may not play; 2 always converted.
async fn sound_source(state: &Arc<AppState>, track: &Track, fit: u8) -> AppResult<Sound> {
    state.db.upsert_track(track)?;
    let quality = if fit == 0 { state.db.pref::<Quality>("quality").unwrap_or(Quality::Best) } else { Quality::Phone };
    let buf = streams::prepare(state, track, quality, false).await?;
    let plays_anywhere = matches!(buf.mime.split(';').next().unwrap_or(""), "audio/mp4" | "audio/mpeg" | "audio/aac" | "audio/x-m4a" | "audio/wav");
    if fit == 0 || (fit == 1 && plays_anywhere) {
        return Ok(Sound::Original(buf));
    }
    buf.wait_done().await?;
    let dir = &state.remote.converted_dir;
    let file = dir.join(format!("{}.m4a", crate::storage::file_stem(&track.id)));
    // One at a time; a second request for the same song finds it done.
    let _turn = state.remote.converting.lock().await;
    if !file.exists() {
        tokio::fs::create_dir_all(dir).await?;
        make_room(dir);
        let part = file.with_extension("part");
        let source = buf.path();
        let mut args: Vec<&std::ffi::OsStr> = vec!["-i".as_ref(), source.as_os_str()];
        args.extend(["-vn", "-map", "0:a:0", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-f", "mp4"].map(std::ffi::OsStr::new));
        args.push(part.as_os_str());
        state.tools.run_ffmpeg(&args).await?;
        tokio::fs::rename(&part, &file).await?;
    }
    Ok(Sound::Converted(file))
}

/// Deletes the oldest conversions beyond the newest few.
fn make_room(dir: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<_> = entries.flatten().filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
    files.sort();
    let extra = files.len().saturating_sub(KEEP_CONVERTED - 1);
    for (_, path) in files.into_iter().take(extra) {
        let _ = std::fs::remove_file(path);
    }
}

/// The bytes a Range header asks for. None when they start past the end; Safari also asks for
/// the last n bytes ("-500").
fn wanted(range: Option<&str>, total: u64) -> Option<(u64, u64)> {
    let last = total.checked_sub(1)?;
    let Some((from, to)) = range.and_then(|r| r.strip_prefix("bytes=")).and_then(|r| r.split_once('-')) else { return Some((0, last)) };
    let (start, end) = match (from.trim().parse::<u64>(), to.trim().parse::<u64>()) {
        (Ok(a), Ok(b)) => (a, b.min(last)),
        (Ok(a), Err(_)) => (a, last),
        (Err(_), Ok(n)) => (total.saturating_sub(n), last),
        _ => (0, last),
    };
    (start <= end).then_some((start, end))
}

async fn audio(state: Arc<AppState>, req: Request<Incoming>, token: String) -> AppResult<Answer> {
    let track = state.remote.find(&arg(&req, "id"))?;
    let source = sound_source(&state, &track, arg(&req, "fit").parse().unwrap_or(0)).await?;
    // Phones need the length up front, or they neither show it nor let you seek.
    let (total, mime) = match &source {
        Sound::Original(buf) => (buf.total().await?, buf.mime.clone()),
        Sound::Converted(path) => (tokio::fs::metadata(path).await?.len(), "audio/mp4".to_string()),
    };
    let range = req.headers().get(header::RANGE).and_then(|v| v.to_str().ok());
    let Some((start, end)) = wanted(range, total) else {
        let mut r = reply(StatusCode::RANGE_NOT_SATISFIABLE, "text/plain", "");
        r.headers_mut().insert(header::CONTENT_RANGE, format!("bytes */{total}").parse().expect("valid header"));
        return Ok(r);
    };
    let (tx, rx) = mpsc::channel(2);
    tokio::spawn(async move {
        let mut at = start;
        while at <= end {
            // A phone removed in Settings stops hearing music, not just asking for more.
            let piece = match allowed(&state, &token) {
                Err(e) => Err(e),
                Ok(_) => match &source {
                    Sound::Original(buf) => buf.read(at, end.min(at + PIECE - 1)).await,
                    Sound::Converted(path) => streams::read_range(path, at, end.min(at + PIECE - 1)).map_err(Into::into),
                },
            };
            let piece = piece.map(Bytes::from).map_err(|e| std::io::Error::other(e.to_string()));
            let read = piece.as_ref().map_or(0, |b| b.len() as u64);
            // The phone stopped listening, or the song failed.
            if tx.send(piece).await.is_err() || read == 0 {
                return;
            }
            at += read;
        }
    });
    let partial = range.is_some();
    let mut r = Response::builder()
        .status(if partial { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK })
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    if partial {
        r = r.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total}"));
    }
    r.body(Reply::Audio(rx, end - start + 1)).map_err(|e| AppError::new("internal", e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_as_phones_ask_for_them() {
        assert_eq!(wanted(None, 1000), Some((0, 999)));
        assert_eq!(wanted(Some("bytes=0-1"), 1000), Some((0, 1)));
        assert_eq!(wanted(Some("bytes=200-"), 1000), Some((200, 999)));
        assert_eq!(wanted(Some("bytes=200-5000"), 1000), Some((200, 999)));
        assert_eq!(wanted(Some("bytes=-100"), 1000), Some((900, 999)));
        assert_eq!(wanted(Some("bytes=1000-"), 1000), None);
        assert_eq!(wanted(None, 0), None);
    }

    #[test]
    fn a_name_pointed_at_this_pc_gets_nothing() {
        assert!(host_ok(Some("192.168.1.5:47800")));
        assert!(!host_ok(Some("evil.example:47800")));
        assert!(!host_ok(Some("localhost:47800")));
        assert!(!host_ok(None));
    }
}
