//! Downloads each song to a file in the background and serves it to the webview through the
//! `relay://` protocol with HTTP Range support. Serving from a local file means an expiring
//! upstream URL can be refreshed mid-download without the player noticing, HLS can be joined
//! into one file, and replays never touch the network. Finished downloads move into the song
//! cache or the downloads folder (see storage.rs), and later plays are served from there.

use crate::error::{AppError, AppResult};
use crate::resolver::{self, Resolution};
use crate::sources::{Quality, StreamKind, Track, LOCAL};
use crate::AppState;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::http::{header, Request, Response, StatusCode};
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio::sync::watch;
use tokio::task::AbortHandle;

/// Ranged requests in 4 MB pieces, like yt-dlp: YouTube throttles or cuts single huge requests.
const CHUNK: u64 = 4 * 1024 * 1024;
/// Largest slice handed to the webview per request; it asks for the rest as it plays.
const SERVE_MAX: u64 = 1024 * 1024;
const KEEP_BUFFERS: usize = 12;
const MAX_URL_REFRESHES: u32 = 3;
const MAX_NETWORK_RETRIES: u32 = 5;
const SERVE_WAIT: Duration = Duration::from_secs(30);
const HLS_PARALLEL: usize = 6;

#[derive(Clone, Debug, Default)]
pub struct Progress {
    pub written: u64,
    pub total: Option<u64>,
    pub done: bool,
    pub failed: Option<AppError>,
}

pub struct Buffer {
    pub played: Track,
    pub stand_in: bool,
    /// True while the file is a download in progress that belongs to this buffer. Local music
    /// files and finished songs (kept by the cache or downloads) are never deleted here.
    owned: AtomicBool,
    pub mime: String,
    pub loudness_db: Option<f32>,
    /// Changes once, when the finished file moves into the cache or the downloads folder.
    path: Mutex<PathBuf>,
    progress: watch::Sender<Progress>,
    task: Mutex<Option<AbortHandle>>,
    last_used: Mutex<Instant>,
}

impl Buffer {
    fn usable(&self) -> bool {
        self.progress.borrow().failed.is_none()
    }
    fn touch(&self) {
        *self.last_used.lock().unwrap_or_else(|p| p.into_inner()) = Instant::now();
    }
    pub fn path(&self) -> PathBuf {
        self.path.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }

    /// The song's size in bytes, waiting until it's known (some streams only say at the end).
    pub async fn total(&self) -> AppResult<u64> {
        self.wait_for(|p| p.total).await
    }

    /// Bytes `start..=end`, or as many of them as are there, waiting for the first.
    pub async fn read(&self, start: u64, end: u64) -> AppResult<Vec<u8>> {
        self.touch();
        let written = self.wait_for(|p| (p.written > start || p.done).then_some(p.written)).await?;
        if written <= start {
            return Ok(Vec::new());
        }
        Ok(read_range(&self.path(), start, end.min(written - 1))?)
    }

    async fn wait_for<T>(&self, ready: impl Fn(&Progress) -> Option<T>) -> AppResult<T> {
        let mut rx = self.progress.subscribe();
        let wait = async {
            loop {
                {
                    let p = rx.borrow_and_update();
                    if let Some(found) = ready(&p) {
                        return Ok(found);
                    }
                    if let Some(e) = &p.failed {
                        return Err(e.clone());
                    }
                }
                if rx.changed().await.is_err() {
                    return Err(AppError::new("internal", "download stopped"));
                }
            }
        };
        tokio::time::timeout(SERVE_WAIT, wait).await.unwrap_or_else(|_| Err(AppError::new("timeout", "stream too slow")))
    }

    /// Waits until the whole song is on disk.
    pub async fn wait_done(&self) -> AppResult<()> {
        let mut rx = self.progress.subscribe();
        loop {
            {
                let p = rx.borrow_and_update();
                if let Some(e) = &p.failed {
                    return Err(e.clone());
                }
                if p.done {
                    return Ok(());
                }
            }
            if rx.changed().await.is_err() {
                return Err(AppError::new("internal", "download stopped"));
            }
        }
    }
}

pub struct Streams {
    dir: PathBuf,
    buffers: Mutex<HashMap<String, Arc<Buffer>>>,
}

impl Streams {
    /// The buffer folder only holds downloads in progress, so leftovers from the last run go.
    pub fn new(dir: PathBuf) -> std::io::Result<Self> {
        std::fs::create_dir_all(&dir)?;
        let streams = Self { dir, buffers: Mutex::new(HashMap::new()) };
        streams.sweep(&[]);
        Ok(streams)
    }

    /// Deletes buffer files that no live buffer owns. Best effort: a file the webview still has
    /// open can't be deleted on Windows, so this runs again whenever a buffer is added.
    fn sweep(&self, keep: &[PathBuf]) {
        let Ok(entries) = std::fs::read_dir(&self.dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            if !keep.contains(&path) {
                let _ = std::fs::remove_file(&path);
            }
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<Buffer>>> {
        self.buffers.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn get(&self, track_id: &str) -> Option<Arc<Buffer>> {
        self.lock().get(track_id).cloned()
    }

    /// Drops a song's buffer so the next play resolves it again (after "Fix match").
    pub fn forget(&self, track_id: &str) {
        if let Some(old) = self.lock().remove(track_id) {
            drop_buffer(&old);
        }
    }

    /// Drops every buffer (after a restore, when matches may have changed).
    pub fn forget_all(&self) {
        let old: Vec<Arc<Buffer>> = self.lock().drain().map(|(_, b)| b).collect();
        for b in old {
            drop_buffer(&b);
        }
    }

    /// Songs with a buffer in memory; the cache never evicts these while they may be playing.
    pub fn live_ids(&self) -> Vec<String> {
        self.lock().keys().cloned().collect()
    }

    /// Points a live buffer at its file's new place after the file moved between folders.
    pub fn relocate(&self, track_id: &str, path: &Path) {
        if let Some(buf) = self.get(track_id) {
            *buf.path.lock().unwrap_or_else(|p| p.into_inner()) = path.to_path_buf();
        }
    }

    /// Every buffer gets its own file: when a buffer replaces an older one for the same song,
    /// dropping the old one must not delete the file the new one is writing.
    fn file_for(&self, track_id: &str) -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        self.dir.join(format!("{}-{n}.part", crate::storage::file_stem(track_id)))
    }

    fn insert(&self, track_id: String, buf: Arc<Buffer>) {
        let mut map = self.lock();
        if let Some(old) = map.insert(track_id, buf) {
            drop_buffer(&old);
        }
        let keep: Vec<PathBuf> = map.values().map(|b| b.path()).collect();
        self.sweep(&keep);
        if map.len() > KEEP_BUFFERS {
            let mut by_age: Vec<(String, Instant)> =
                map.iter().map(|(k, b)| (k.clone(), *b.last_used.lock().unwrap_or_else(|p| p.into_inner()))).collect();
            by_age.sort_by_key(|(_, t)| *t);
            for (key, _) in by_age.into_iter().take(map.len() - KEEP_BUFFERS) {
                if let Some(old) = map.remove(&key) {
                    drop_buffer(&old);
                }
            }
        }
    }
}

fn drop_buffer(buf: &Buffer) {
    if let Some(task) = buf.task.lock().unwrap_or_else(|p| p.into_inner()).take() {
        task.abort();
    }
    // The webview may still hold the file for a moment; startup cleanup catches what's left.
    if buf.owned.load(Ordering::SeqCst) {
        let _ = std::fs::remove_file(buf.path());
    }
}

pub fn stream_url(track_id: &str) -> String {
    format!("http://relay.localhost/stream/{}", crate::util::encode_query(track_id))
}

/// Makes sure the track has a buffer that is (or will be) filling, resolving it if needed.
pub async fn prepare(state: &Arc<AppState>, track: &Track, quality: Quality, retry: bool) -> AppResult<Arc<Buffer>> {
    if let Some(buf) = state.streams.get(&track.id).filter(|b| b.usable() && !retry) {
        buf.touch();
        return Ok(buf);
    }
    if track.source == LOCAL {
        return local_buffer(state, track);
    }
    if retry {
        // Playing the stored file failed, so it is damaged: fetch the song again.
        crate::storage::discard(state, &track.id);
    } else if let Some(disk) = crate::storage::on_disk(state, &track.id)? {
        let buf = complete_buffer(disk.played, disk.stand_in, disk.mime, disk.loudness_db, disk.path);
        state.streams.insert(track.id.clone(), buf.clone());
        return Ok(buf);
    }
    if !crate::network::ensure_online(state).await {
        return Err(AppError::new("offline", "not saved on this PC"));
    }
    let resolution = match resolver::resolve(state, track, quality, retry).await {
        Ok(r) => r,
        Err(e) => {
            eprintln!("can't play {} ({}): [{}] {}", track.id, track.title, e.code, e.detail);
            crate::report::error(state, e.code, &format!("can't play {}: {}", track.id, e.detail));
            crate::network::suspect(state, e.code);
            return Err(e);
        }
    };
    // The prefetch and a click can prepare the same song at once; whoever finishes second
    // uses the buffer that's already filling instead of downloading the song twice.
    if !retry {
        if let Some(buf) = state.streams.get(&track.id).filter(|b| b.usable()) {
            buf.touch();
            return Ok(buf);
        }
    }
    Ok(start_buffer(state, &track.id, resolution, quality))
}

/// The song's whole audio file on disk, downloading it first if needed (waveforms, MP3 export).
pub async fn audio_file(state: &Arc<AppState>, track: &Track) -> AppResult<PathBuf> {
    if track.source == LOCAL {
        return crate::local::path_for(state, &track.source_id);
    }
    let buf = prepare(state, track, Quality::Best, false).await?;
    buf.wait_done().await?;
    Ok(buf.path())
}

/// A song that is already complete on disk: nothing to download.
fn complete_buffer(played: Track, stand_in: bool, mime: String, loudness_db: Option<f32>, path: PathBuf) -> Arc<Buffer> {
    let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let (tx, _) = watch::channel(Progress { written: size, total: Some(size), done: true, failed: None });
    Arc::new(Buffer {
        played,
        stand_in,
        owned: AtomicBool::new(false),
        mime,
        loudness_db,
        path: Mutex::new(path),
        progress: tx,
        task: Mutex::new(None),
        last_used: Mutex::new(Instant::now()),
    })
}

/// A Local music file is already complete on disk: serve it where it is.
fn local_buffer(state: &Arc<AppState>, track: &Track) -> AppResult<Arc<Buffer>> {
    let path = crate::local::path_for(state, &track.source_id)?;
    std::fs::metadata(&path)?;
    let buf = complete_buffer(track.clone(), false, crate::local::mime_for(&path).into(), None, path);
    state.streams.insert(track.id.clone(), buf.clone());
    Ok(buf)
}

fn start_buffer(state: &Arc<AppState>, requested_id: &str, r: Resolution, quality: Quality) -> Arc<Buffer> {
    let (tx, _) = watch::channel(Progress { total: r.stream.size, ..Default::default() });
    let buf = Arc::new(Buffer {
        stand_in: r.stand_in,
        owned: AtomicBool::new(true),
        mime: r.stream.mime.clone(),
        loudness_db: r.stream.loudness_db,
        path: Mutex::new(state.streams.file_for(requested_id)),
        played: r.played.clone(),
        progress: tx,
        task: Mutex::new(None),
        last_used: Mutex::new(Instant::now()),
    });
    let handle = tokio::spawn(download(state.clone(), requested_id.to_string(), buf.clone(), r, quality));
    *buf.task.lock().unwrap_or_else(|p| p.into_inner()) = Some(handle.abort_handle());
    state.streams.insert(requested_id.to_string(), buf.clone());
    buf
}

async fn download(state: Arc<AppState>, requested_id: String, buf: Arc<Buffer>, r: Resolution, quality: Quality) {
    let result = match r.stream.kind {
        StreamKind::Direct => download_direct(&state, &buf, r, quality).await,
        StreamKind::Hls => match download_hls(&state, &buf, &r.stream.url).await {
            // Segment links are signed and can expire before the playlist does: resolve again once.
            Err(e) if e.code == "forbidden" => {
                resolver::forget_stream(&state, &r.played.id);
                match resolver::resolve(&state, &r.played, quality, true).await {
                    Ok(fresh) if fresh.stream.kind == StreamKind::Hls => download_hls(&state, &buf, &fresh.stream.url).await,
                    Ok(fresh) => download_direct(&state, &buf, fresh, quality).await,
                    Err(e) => Err(e),
                }
            }
            other => other,
        },
    };
    match &result {
        // Hand the finished file to the cache (or downloads) before "done" is announced, so a
        // download waiting for this song finds it already stored.
        Ok(()) if buf.progress.borrow().written > 0 => {
            let path = buf.path();
            match crate::storage::keep(&state, &requested_id, &path, &buf.played, buf.stand_in, &buf.mime, buf.loudness_db) {
                Ok(kept) => {
                    *buf.path.lock().unwrap_or_else(|p| p.into_inner()) = kept;
                    buf.owned.store(false, Ordering::SeqCst);
                }
                Err(e) => eprintln!("keeping {} failed: {e}", buf.played.id),
            }
        }
        Err(e) => crate::network::suspect(&state, e.code),
        _ => {}
    }
    buf.progress.send_modify(|p| match result {
        Ok(()) => {
            p.done = true;
            p.total = Some(p.written);
        }
        Err(e) => {
            eprintln!("stream download failed for {}: {e}", buf.played.id);
            p.failed = Some(e);
        }
    });
}

fn parse_total(content_range: Option<&str>) -> Option<u64> {
    content_range?.rsplit('/').next()?.parse().ok()
}

fn completed_size_from_416(written: u64, content_range: Option<&str>) -> Option<u64> {
    let total = content_range?.strip_prefix("bytes */")?.parse::<u64>().ok()?;
    (written == total).then_some(total)
}

async fn download_direct(state: &Arc<AppState>, buf: &Buffer, mut r: Resolution, quality: Quality) -> AppResult<()> {
    let mut file = tokio::fs::File::create(buf.path()).await?;
    let (mut written, mut refreshes, mut retries) = (0u64, 0u32, 0u32);
    loop {
        let total = buf.progress.borrow().total;
        if total.is_some_and(|t| written >= t) {
            break;
        }
        let end = written + CHUNK - 1;
        let mut req = state.http.client.get(&r.stream.url).header(header::RANGE, format!("bytes={written}-{end}"));
        if let Some(ua) = &r.stream.user_agent {
            req = req.header(header::USER_AGENT, ua);
        }
        let resp = req.send().await;
        let resp = match resp {
            Ok(resp) => resp,
            Err(_) if retries < MAX_NETWORK_RETRIES => {
                retries += 1;
                tokio::time::sleep(Duration::from_millis(500 * retries as u64)).await;
                continue;
            }
            Err(e) => return Err(e.into()),
        };
        match resp.status().as_u16() {
            206 => {
                retries = 0;
                let total = parse_total(resp.headers().get(header::CONTENT_RANGE).and_then(|v| v.to_str().ok()));
                buf.progress.send_modify(|p| p.total = p.total.or(total));
            }
            200 => {
                retries = 0;
                // Server ignored Range and sends the whole file: start over from byte 0.
                file.set_len(0).await?;
                file.seek(SeekFrom::Start(0)).await?;
                written = 0;
                let len = resp.content_length();
                buf.progress.send_modify(|p| {
                    p.written = 0;
                    p.total = len;
                });
            }
            416 => {
                let total = completed_size_from_416(written, resp.headers().get(header::CONTENT_RANGE).and_then(|v| v.to_str().ok()));
                let Some(total) = total else {
                    return Err(AppError::new("bad_response", "stream range rejected before the downloaded size was verified"));
                };
                buf.progress.send_modify(|p| p.total = Some(total));
                break;
            }
            401 | 403 | 410 if refreshes < MAX_URL_REFRESHES => {
                // The signed URL died early; resolve the same song again and resume where we were.
                refreshes += 1;
                resolver::forget_stream(state, &r.played.id);
                r = resolver::resolve(state, &r.played, quality, true).await?;
                continue;
            }
            s => return Err(AppError::new("service_error", format!("stream HTTP {s}"))),
        }
        let mut resp = resp;
        loop {
            match resp.chunk().await {
                Ok(Some(bytes)) => {
                    retries = 0;
                    file.write_all(&bytes).await?;
                    written += bytes.len() as u64;
                    buf.progress.send_modify(|p| p.written = written);
                }
                Ok(None) => break,
                Err(_) if retries < MAX_NETWORK_RETRIES => {
                    retries += 1;
                    tokio::time::sleep(Duration::from_millis(500 * retries as u64)).await;
                    break;
                }
                Err(e) => return Err(e.into()),
            }
        }
        if buf.progress.borrow().total.is_none() && written <= end {
            // No length known and the chunk finished before filling the requested range: EOF reached.
            break;
        }
    }
    file.flush().await?;
    Ok(())
}

/// Lists media segment URLs (with the fMP4 init segment first, if any) from an HLS media playlist.
pub fn hls_segments(playlist: &str, base_url: &str) -> Vec<String> {
    let base = base_url.split('?').next().unwrap_or(base_url);
    let base_dir = &base[..base.rfind('/').map(|i| i + 1).unwrap_or(base.len())];
    let absolute = |u: &str| if u.starts_with("https://") { u.to_string() } else { format!("{base_dir}{u}") };
    let mut out = Vec::new();
    for line in playlist.lines().map(str::trim) {
        if let Some(rest) = line.strip_prefix("#EXT-X-MAP:") {
            if let Some(uri) = rest.split("URI=\"").nth(1).and_then(|s| s.split('"').next()) {
                out.insert(0, absolute(uri));
            }
        } else if !line.is_empty() && !line.starts_with('#') {
            out.push(absolute(line));
        }
    }
    out
}

async fn fetch_hls_segment(state: &Arc<AppState>, url: &str) -> AppResult<Vec<u8>> {
    let mut last_error = None;
    for attempt in 0..=MAX_NETWORK_RETRIES {
        let result = async {
            let mut response = state.http.client.get(url).send().await?;
            crate::http::check_status(&response)?;
            if response.content_length().is_some_and(|len| len > 32 * 1024 * 1024) {
                return Err(AppError::new("bad_response", "HLS segment too large"));
            }
            let mut bytes = Vec::with_capacity(response.content_length().unwrap_or(0).min(32 * 1024 * 1024) as usize);
            while let Some(chunk) = response.chunk().await? {
                if bytes.len().saturating_add(chunk.len()) > 32 * 1024 * 1024 {
                    return Err(AppError::new("bad_response", "HLS segment too large"));
                }
                bytes.extend_from_slice(&chunk);
            }
            if bytes.is_empty() {
                return Err(AppError::new("bad_response", "empty HLS segment"));
            }
            Ok(bytes)
        }
        .await;
        match result {
            Ok(bytes) => return Ok(bytes),
            Err(error) if attempt < MAX_NETWORK_RETRIES && matches!(error.code, "offline" | "network" | "timeout" | "service_error") => {
                last_error = Some(error);
                tokio::time::sleep(Duration::from_millis(300 * (attempt as u64 + 1))).await;
            }
            Err(error) => return Err(error),
        }
    }
    Err(last_error.unwrap_or_else(|| AppError::new("network", "HLS segment download failed")))
}

async fn download_hls(state: &Arc<AppState>, buf: &Buffer, playlist_url: &str) -> AppResult<()> {
    let playlist = state.http.get_text(playlist_url).await?;
    let segments = hls_segments(&playlist, playlist_url);
    if segments.is_empty() || segments.iter().any(|s| !s.starts_with("https://")) {
        return Err(AppError::new("bad_response", "HLS playlist has no usable segments"));
    }
    // HLS has no single file size until its segments are joined; probing every segment first
    // delayed playback. Publish the real total only once the concatenated file is complete.
    buf.progress.send_modify(|p| {
        p.written = 0;
        p.total = None;
    });
    let mut file = tokio::fs::File::create(buf.path()).await?;
    let first_url = segments[0].clone();
    let first_state = state.clone();
    let mut first_segment = Some(tokio::spawn(async move { fetch_hls_segment(&first_state, &first_url).await }));
    let mut written = 0u64;
    // A few segments in flight at a time, written strictly in order.
    for (group_index, group) in segments.chunks(HLS_PARALLEL).enumerate() {
        let handles: Vec<_> = group
            .iter()
            .enumerate()
            .map(|(index, url)| {
                if group_index == 0 && index == 0 {
                    None
                } else {
                    let (state, url) = (state.clone(), url.clone());
                    Some(tokio::spawn(async move { fetch_hls_segment(&state, &url).await }))
                }
            })
            .collect();
        for (index, handle) in handles.into_iter().enumerate() {
            let result = if group_index == 0 && index == 0 {
                first_segment.take().expect("first HLS segment task exists").await
            } else {
                handle.expect("HLS segment task exists").await
            };
            let bytes = result.map_err(|e| AppError::new("internal", e.to_string()))??;
            file.write_all(&bytes).await?;
            written += bytes.len() as u64;
            buf.progress.send_modify(|p| p.written = written);
        }
    }
    file.flush().await?;
    // The concatenated file has no single upstream length; publish the actual size at EOF.
    buf.progress.send_modify(|p| p.total = Some(written));
    Ok(())
}

fn parse_range(value: Option<&str>) -> (u64, Option<u64>) {
    let Some(spec) = value.and_then(|v| v.strip_prefix("bytes=")) else { return (0, None) };
    let (start, end) = spec.split_once('-').unwrap_or((spec, ""));
    (start.trim().parse().unwrap_or(0), end.trim().parse().ok())
}

fn plain(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CONTENT_TYPE, "text/plain")
        .body(msg.as_bytes().to_vec())
        .expect("static response is valid")
}

/// Handles `relay://stream/<track id>` with byte ranges, waiting for the download when needed.
pub async fn serve(state: Arc<AppState>, req: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let path = req.uri().path();
    let Some(raw_id) = path.strip_prefix("/stream/") else { return plain(StatusCode::NOT_FOUND, "not found") };
    let id = percent_decode(raw_id);
    let Some(buf) = state.streams.get(&id) else { return plain(StatusCode::NOT_FOUND, "no stream") };
    buf.touch();
    let (start, req_end) = parse_range(req.headers().get(header::RANGE).and_then(|v| v.to_str().ok()));
    let ready_at = ready_at(start, req_end);

    let mut rx = buf.progress.subscribe();
    let wait = async {
        loop {
            let p = rx.borrow_and_update().clone();
            if p.failed.is_some() {
                return p;
            }
            let ready = match p.total {
                Some(total) => p.done || p.written >= total.min(ready_at) || start >= total,
                None => p.done || p.failed.is_some() || p.written >= ready_at,
            };
            if ready {
                return p;
            }
            if rx.changed().await.is_err() {
                return rx.borrow().clone();
            }
        }
    };
    let Ok(p) = tokio::time::timeout(SERVE_WAIT, wait).await else {
        return plain(StatusCode::GATEWAY_TIMEOUT, "stream too slow");
    };
    if p.failed.is_some() && p.written <= start {
        return plain(StatusCode::BAD_GATEWAY, "stream failed");
    }
    let total = p.total;
    let Some((start, end)) = available_range(start, req_end, p.written, total) else {
        return if let Some(total) = total {
            range_not_satisfiable(total)
        } else if p.done {
            range_not_satisfiable(p.written)
        } else {
            plain(StatusCode::BAD_GATEWAY, "stream has no available bytes")
        };
    };
    let total_label = total.map_or_else(|| "*".to_string(), |n| n.to_string());
    let path = buf.path.lock().unwrap_or_else(|p| p.into_inner()).clone();
    let read = read_range(&path, start, end);
    match read {
        Ok(body) => Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, buf.mime.as_str())
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total_label}"))
            .header(header::CONTENT_LENGTH, body.len())
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CACHE_CONTROL, "no-store")
            .body(body)
            .expect("valid response"),
        Err(e) => plain(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

fn ready_at(start: u64, requested_end: Option<u64>) -> u64 {
    let chunk_end = start.saturating_add(64 * 1024);
    requested_end.map_or(chunk_end, |end| end.saturating_add(1).max(start.saturating_add(1))).min(chunk_end)
}

fn available_range(start: u64, requested_end: Option<u64>, written: u64, total: Option<u64>) -> Option<(u64, u64)> {
    if total.is_some_and(|n| start >= n) || (total.is_none() && start >= written) {
        return None;
    }
    let available_end = total.map_or(written.saturating_sub(1), |n| written.saturating_sub(1).min(n.saturating_sub(1)));
    let end = requested_end.unwrap_or(u64::MAX).min(start.saturating_add(SERVE_MAX - 1)).min(available_end);
    (end >= start).then_some((start, end))
}

fn range_not_satisfiable(total: u64) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::RANGE_NOT_SATISFIABLE)
        .header(header::CONTENT_RANGE, format!("bytes */{total}"))
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(Vec::new())
        .expect("valid response")
}

pub fn read_range(path: &Path, start: u64, end: u64) -> std::io::Result<Vec<u8>> {
    let mut f = std::fs::File::open(path)?;
    f.seek(SeekFrom::Start(start))?;
    let mut body = vec![0u8; (end - start + 1) as usize];
    f.read_exact(&mut body)?;
    Ok(body)
}

pub fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            // Bytes, not `&s[..]`: the two characters after a '%' may be a multi-byte letter,
            // and slicing the str through the middle of one panics.
            if let Some(b) = std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ranges() {
        assert_eq!(parse_range(Some("bytes=0-")), (0, None));
        assert_eq!(parse_range(Some("bytes=100-199")), (100, Some(199)));
        assert_eq!(parse_range(None), (0, None));
    }

    #[test]
    fn serves_available_bytes_before_the_final_stream_size_is_known() {
        assert_eq!(ready_at(0, Some(0)), 1);
        assert_eq!(ready_at(0, Some(1023)), 1024);
        assert_eq!(ready_at(0, Some(128 * 1024)), 64 * 1024);
        assert_eq!(available_range(0, None, 1024, None), Some((0, 1023)));
        assert_eq!(available_range(500, Some(900), 1024, None), Some((500, 900)));
        assert_eq!(available_range(1024, None, 1024, None), None);
        assert_eq!(available_range(900, None, 1024, Some(1000)), Some((900, 999)));
        assert_eq!(available_range(1000, None, 1024, Some(1000)), None);
    }

    #[test]
    fn parses_content_range_total() {
        assert_eq!(parse_total(Some("bytes 0-99/5000")), Some(5000));
        assert_eq!(parse_total(Some("bytes 0-99/*")), None);
    }

    #[test]
    fn a_416_only_finishes_a_stream_when_the_exact_size_is_known() {
        assert_eq!(completed_size_from_416(5000, Some("bytes */5000")), Some(5000));
        assert_eq!(completed_size_from_416(4999, Some("bytes */5000")), None);
        assert_eq!(completed_size_from_416(5000, None), None);
        assert_eq!(completed_size_from_416(5000, Some("bytes 0-99/5000")), None);
    }

    #[test]
    fn lists_hls_segments_with_init_first() {
        let pl = "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:10,\nseg1.m4s\n#EXTINF:10,\nhttps://cdn.test/seg2.m4s\n#EXT-X-ENDLIST\n";
        let segs = hls_segments(pl, "https://cdn.test/a/b/playlist.m3u8?x=1");
        assert_eq!(segs, vec!["https://cdn.test/a/b/init.mp4", "https://cdn.test/a/b/seg1.m4s", "https://cdn.test/seg2.m4s"]);
    }

    #[test]
    fn decodes_ids() {
        assert_eq!(percent_decode("youtube%3AabcD_-1"), "youtube:abcD_-1");
        assert_eq!(percent_decode("x%2"), "x%2");
        // A non-ASCII letter right after '%' used to panic (str sliced mid-character).
        assert_eq!(percent_decode("%aé"), "%aé");
        assert_eq!(percent_decode("Beyonc%C3%A9"), "Beyoncé");
    }
}
