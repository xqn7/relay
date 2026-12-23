//! The phone remote: a small page Relay serves on the home network. A phone paired by QR code
//! controls the player here, or plays songs itself with this PC fetching them.
//!
//! It's off until switched on in Settings, and answers private network addresses only. Every
//! request except the page itself and pairing needs a phone's token, and a phone only gets to
//! the account it was paired with, never while Relay is locked. The traffic is plain HTTP:
//! a home network address can't have a certificate browsers accept.

mod phones;
mod server;

pub use phones::Phone;

use crate::error::{AppError, AppResult};
use crate::sources::Track;
use crate::util::lock;
use crate::AppState;
use phones::Pairing;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, ToSocketAddrs, UdpSocket};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::Emitter;
use tokio::sync::watch;

/// Not a "pref.": restoring a backup must not open the server on another PC.
const ON_KEY: &str = "remote.on";
/// Relay Dev gets its own ports, so both can run. The next few are tried when one is taken.
const PORT: u16 = 47_800;
const DEV_PORT: u16 = 47_850;
const PORT_TRIES: u16 = 10;
/// Songs phones were shown, which they then ask for by id.
const MAX_KNOWN: usize = 30_000;

/// What the player here is doing, as the page last reported it.
struct Shared {
    state: Value,
    at: Instant,
    queue: Value,
    queue_rev: u64,
}

pub struct Remote {
    /// The running server; dropping its task closes every connection.
    task: Mutex<Option<(tauri::async_runtime::JoinHandle<()>, u16)>>,
    /// Serialises switching on and off.
    switching: tokio::sync::Mutex<()>,
    pairing: Mutex<Option<Pairing>>,
    shared: Mutex<Shared>,
    changed: watch::Sender<u64>,
    known: Mutex<HashMap<String, Track>>,
    texts: Mutex<Value>,
    /// Songs converted for phones that can't play the original format.
    converted_dir: PathBuf,
    converting: tokio::sync::Mutex<()>,
}

impl Remote {
    pub fn new(local_dir: &std::path::Path) -> Self {
        let converted_dir = local_dir.join("phone-audio");
        // Only this run's conversions are kept; the originals are in the song cache.
        let _ = std::fs::remove_dir_all(&converted_dir);
        Self {
            task: Mutex::default(),
            switching: Default::default(),
            pairing: Mutex::default(),
            shared: Mutex::new(Shared { state: json!({}), at: Instant::now(), queue: json!([]), queue_rev: 0 }),
            changed: watch::channel(1).0,
            known: Mutex::default(),
            texts: Mutex::new(json!({})),
            converted_dir,
            converting: Default::default(),
        }
    }

    fn remember<'a>(&self, tracks: impl IntoIterator<Item = &'a Track>) {
        let mut known = lock(&self.known);
        if known.len() > MAX_KNOWN {
            known.clear();
        }
        for t in tracks {
            known.insert(t.id.clone(), t.clone());
        }
    }

    fn find(&self, id: &str) -> AppResult<Track> {
        lock(&self.known).get(id).cloned().ok_or_else(|| AppError::new("unknown_song", ""))
    }

    /// The player's state with its position moved on to now, and its number for long polling.
    fn snapshot(&self) -> Value {
        let seq = *self.changed.borrow();
        let shared = lock(&self.shared);
        let mut state = shared.state.clone();
        if state["playing"] == true {
            let speed = state["speed"].as_f64().unwrap_or(1.0);
            let now = state["positionMs"].as_f64().unwrap_or(0.0) + shared.at.elapsed().as_millis() as f64 * speed;
            state["positionMs"] = json!(now.round());
        }
        json!({ "seq": seq, "queueRev": shared.queue_rev, "player": state })
    }
}

/// What a phone may ask the player here to do. Songs are named by id and looked up.
#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Command {
    Toggle,
    Play,
    Pause,
    Next,
    Previous,
    Shuffle,
    Repeat,
    Seek { ms: u64 },
    Volume { value: f64 },
    Jump { uid: String },
    PlayTracks { ids: Vec<String>, start: usize, position_ms: Option<u64>, playlist: Option<String> },
    AddTracks { ids: Vec<String> },
    PlayNext { ids: Vec<String> },
    Like { id: String, on: bool },
    Listened { id: String, ms: u64 },
}

const MAX_IDS: usize = 5000;

/// Hands a phone's command to the page, which owns the player.
fn run(state: &AppState, command: Command) -> AppResult<()> {
    let songs = |ids: &[String]| -> AppResult<Vec<Track>> {
        if ids.is_empty() || ids.len() > MAX_IDS {
            return Err(AppError::new("invalid_input", "bad song list"));
        }
        ids.iter().map(|id| state.remote.find(id)).collect()
    };
    let payload = match command {
        Command::Toggle => json!({ "action": "toggle" }),
        Command::Play => json!({ "action": "play" }),
        Command::Pause => json!({ "action": "pause" }),
        Command::Next => json!({ "action": "next" }),
        Command::Previous => json!({ "action": "previous" }),
        Command::Shuffle => json!({ "action": "shuffle" }),
        Command::Repeat => json!({ "action": "repeat" }),
        Command::Seek { ms } => json!({ "action": "seek", "ms": ms }),
        Command::Volume { value } if value.is_finite() => json!({ "action": "volume", "value": value.clamp(0.0, 1.0) }),
        Command::Volume { .. } => return Err(AppError::new("invalid_input", "bad volume")),
        Command::Jump { uid } => json!({ "action": "jump", "uid": uid }),
        Command::PlayTracks { ids, start, position_ms, playlist } => {
            json!({ "action": "playTracks", "tracks": songs(&ids)?, "start": start.min(ids.len() - 1), "positionMs": position_ms, "playlist": playlist })
        }
        Command::AddTracks { ids } => json!({ "action": "addTracks", "tracks": songs(&ids)? }),
        Command::PlayNext { ids } => json!({ "action": "playNext", "tracks": songs(&ids)? }),
        Command::Like { id, on } => json!({ "action": "like", "track": state.remote.find(&id)?, "on": on }),
        Command::Listened { id, ms } => json!({ "action": "listened", "track": state.remote.find(&id)?, "ms": ms }),
    };
    state.app.emit_to("main", "remote-command", payload).map_err(|e| AppError::new("internal", e.to_string()))
}

// ---- on and off ---------------------------------------------------------------------------

/// Starts the server if it was left on. Called once at startup.
pub async fn start(state: Arc<AppState>) {
    if state.db.device_get(ON_KEY).ok().flatten().as_deref() == Some("1") {
        if let Err(e) = open(&state).await {
            eprintln!("phone remote failed to start: {e}");
        }
    }
}

async fn open(state: &Arc<AppState>) -> AppResult<()> {
    let _turn = state.remote.switching.lock().await;
    if lock(&state.remote.task).is_some() {
        return Ok(());
    }
    let first = if crate::is_dev() { DEV_PORT } else { PORT };
    let mut last = None;
    for port in first..first + PORT_TRIES {
        match tokio::net::TcpListener::bind((Ipv4Addr::UNSPECIFIED, port)).await {
            Ok(listener) => {
                let task = tauri::async_runtime::spawn(server::run(state.clone(), listener));
                *lock(&state.remote.task) = Some((task, port));
                return Ok(());
            }
            Err(e) => last = Some(e),
        }
    }
    Err(AppError::new("no_port", last.map(|e| e.to_string()).unwrap_or_default()))
}

pub async fn set_on(state: &Arc<AppState>, on: bool) -> AppResult<()> {
    if on {
        open(state).await?;
    } else {
        let _turn = state.remote.switching.lock().await;
        if let Some((task, _)) = lock(&state.remote.task).take() {
            task.abort();
        }
        *lock(&state.remote.pairing) = None;
    }
    state.db.device_set(ON_KEY, if on { "1" } else { "0" })
}

// ---- what the settings page shows ---------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    on: bool,
    /// This PC's addresses in the home network, the likeliest first.
    addresses: Vec<String>,
    phones: Vec<Phone>,
}

pub fn status(state: &AppState, account: &str) -> AppResult<Status> {
    let port = lock(&state.remote.task).as_ref().map(|(_, port)| *port);
    Ok(Status {
        on: port.is_some(),
        addresses: port.map(|p| lan_addresses().iter().map(|ip| format!("{ip}:{p}")).collect()).unwrap_or_default(),
        phones: phones::list(&state.db, account)?,
    })
}

pub fn remove_phone(state: &AppState, account: &str, id: &str) -> AppResult<()> {
    phones::remove(&state.db, account, id)?;
    // Waiting requests of that phone answer (with "not paired") right away.
    state.remote.changed.send_modify(|n| *n += 1);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Code {
    code: String,
    expires_in_ms: u64,
    /// The QR code of the link with the code in it: rows of "1" (dark) and "0".
    qr: Vec<String>,
}

/// A fresh one-time code for one phone, as a QR code for `address`.
pub fn new_code(state: &AppState, account: &str, address: &str) -> AppResult<Code> {
    if !status(state, account)?.addresses.iter().any(|a| a == address) {
        return Err(AppError::new("invalid_input", "not an address of this PC"));
    }
    let pairing = Pairing::new(account);
    // After the '#', so the code is never part of a request line.
    let link = format!("http://{address}/#k={}", pairing.code);
    let qr = qrcodegen::QrCode::encode_text(&link, qrcodegen::QrCodeEcc::Medium).map_err(|e| AppError::new("internal", e.to_string()))?;
    let rows = (0..qr.size()).map(|y| (0..qr.size()).map(|x| if qr.get_module(x, y) { '1' } else { '0' }).collect()).collect();
    let code = Code { code: pairing.code.clone(), expires_in_ms: phones::CODE_LIFE.as_millis() as u64, qr: rows };
    *lock(&state.remote.pairing) = Some(pairing);
    Ok(code)
}

pub fn publish(state: &AppState, player: Value, queue: Option<Vec<Value>>) {
    let songs = |v: &Value| serde_json::from_value::<Track>(v.clone()).ok().filter(Track::is_sane);
    state.remote.remember(songs(&player["track"]).iter());
    {
        let mut shared = lock(&state.remote.shared);
        shared.state = player;
        shared.at = Instant::now();
        if let Some(items) = queue {
            let tracks: Vec<Track> = items.iter().filter_map(|i| songs(&i["track"])).collect();
            state.remote.remember(tracks.iter());
            shared.queue = Value::Array(items);
            shared.queue_rev += 1;
        }
    }
    state.remote.changed.send_modify(|n| *n += 1);
}

pub fn set_texts(state: &AppState, texts: Value) {
    *lock(&state.remote.texts) = texts;
}

/// Home networks use the private ranges; everything else never gets an answer.
fn is_private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_private() || ip.is_loopback() || ip.is_link_local(),
        IpAddr::V6(ip) => ip.to_ipv4_mapped().is_some_and(|v4| is_private(IpAddr::V4(v4))),
    }
}

fn lan_addresses() -> Vec<Ipv4Addr> {
    // The address Windows would use to reach the internet; "connecting" UDP sends nothing.
    let main = UdpSocket::bind("0.0.0.0:0").and_then(|s| s.connect("192.0.2.1:9").and_then(|_| s.local_addr())).ok().map(|a| a.ip());
    // The PC's own name resolves to all of its addresses.
    let own = std::env::var("COMPUTERNAME").ok().and_then(|name| (name.as_str(), 0).to_socket_addrs().ok()).into_iter().flatten().map(|a| a.ip());
    let mut out = Vec::new();
    for ip in main.into_iter().chain(own) {
        if let IpAddr::V4(ip) = ip {
            if ip.is_private() && !out.contains(&ip) {
                out.push(ip);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_home_network_addresses_are_answered() {
        for ip in ["192.168.1.5", "10.0.0.2", "172.20.1.1", "127.0.0.1", "169.254.3.4", "::ffff:192.168.1.5"] {
            assert!(is_private(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["8.8.8.8", "172.32.0.1", "100.64.0.1", "2001:db8::1", "::ffff:8.8.8.8"] {
            assert!(!is_private(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn phone_commands_are_read_and_unknown_ones_refused() {
        let ok = |s: &str| serde_json::from_str::<Command>(s);
        assert!(matches!(ok(r#"{"action":"toggle"}"#), Ok(Command::Toggle)));
        assert!(matches!(ok(r#"{"action":"seek","ms":5000}"#), Ok(Command::Seek { ms: 5000 })));
        assert!(matches!(ok(r#"{"action":"playTracks","ids":["a"],"start":0,"positionMs":7}"#), Ok(Command::PlayTracks { position_ms: Some(7), .. })));
        assert!(ok(r#"{"action":"exit"}"#).is_err());
        assert!(ok(r#"{"action":"seek","ms":-1}"#).is_err());
    }
}
