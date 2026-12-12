//! The release build has no console, so its error messages (`eprintln!`, panics) would vanish.
//! They go to relay.log in the app's local folder instead, where the connection check can
//! include them in its copied details. The previous run's log is kept as relay.old.log.

use std::io::{Read, Seek, SeekFrom};
#[cfg(windows)]
use std::os::windows::io::IntoRawHandle;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use windows::Win32::Foundation::{CloseHandle, HANDLE};
#[cfg(windows)]
use windows::Win32::System::Console::{SetStdHandle, STD_ERROR_HANDLE};

const LOG: &str = "relay.log";
const OLD_LOG: &str = "relay.old.log";
/// Marks the part of the log that was copied from the run before.
const LAST_RUN: &str = "--- the previous run's log ---";
/// The copied details carry this many of the newest log lines.
const TAIL_LINES: usize = 80;

static PATH: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// Sends this process's stderr to the log file. Rust looks the handle up on every write, so
/// everything printed from now on lands there.
#[cfg(not(windows))]
pub fn start(_dir: &Path) {}

#[cfg(windows)]
pub fn start(dir: &Path) {
    // A debug run prints to the terminal it was started from.
    if cfg!(debug_assertions) {
        return;
    }
    let path = dir.join(LOG);
    let _ = std::fs::rename(&path, dir.join(OLD_LOG));
    // What the run before left behind, kept in this run's log: a crash is only readable while
    // its log is still there.
    let previous = std::fs::read_to_string(dir.join(OLD_LOG)).ok().map(|t| previous_tail(&t)).filter(|t| !t.trim().is_empty());
    let file = match std::fs::File::create(&path) {
        Ok(f) => f,
        Err(_) => return,
    };
    let handle = HANDLE(file.into_raw_handle());
    // SAFETY: the handle is a freshly opened, owned file handle that is never closed, so it
    // stays valid for the life of the process.
    if unsafe { SetStdHandle(STD_ERROR_HANDLE, handle) }.is_ok() {
        let _ = PATH.set(path);
        eprintln!("{} {} started", crate::app_name(), env!("CARGO_PKG_VERSION"));
        if let Some(previous) = previous {
            eprintln!("{LAST_RUN}");
            eprintln!("{previous}");
        }
    } else {
        unsafe { let _ = CloseHandle(handle); }
    }
}

/// The newest lines of this run's log ("" without a log).
pub fn tail() -> String {
    let Some(p) = PATH.get() else { return String::new() };
    let Ok(mut f) = std::fs::File::open(p) else { return String::new() };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let to_read = len.min(128 * 1024);
    if f.seek(SeekFrom::End(-(to_read as i64))).is_err() {
        return String::new();
    }
    let mut buf = vec![0u8; to_read as usize];
    if f.read_exact(&mut buf).is_err() {
        return String::new();
    }
    let text = String::from_utf8_lossy(&buf);
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(TAIL_LINES)..].join("\n")
}

/// The last run's own lines: the part it copied from the run before is left out, so the log
/// doesn't grow with every start. What a crash left behind stays readable after a restart.
fn previous_tail(text: &str) -> String {
    let cut = match text.rfind(LAST_RUN) {
        Some(at) => text[at..].find('\n').map(|end| at + end + 1).unwrap_or(at),
        None => 0,
    };
    let lines: Vec<&str> = text[cut..].lines().collect();
    lines[lines.len().saturating_sub(TAIL_LINES)..].join("\n")
}
