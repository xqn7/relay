//! The only entry points the webview can call. Every input is validated here.

use crate::accounts::{self, Account};
use crate::error::{AppError, AppResult};
use crate::media::NowPlaying;
use crate::online;
use crate::sources::{Quality, SearchKind, SearchResults, Source, Track, SOUNDCLOUD, YOUTUBE};
use crate::streams;
use crate::util::{now_secs, uuid_v4};
use crate::AppState;
use rusqlite::params;
use serde::Serialize;
use serde_json::{Map, Value};
use std::sync::Arc;
use tauri::State;

pub type St<'a> = State<'a, Arc<AppState>>;

const MAX_SETTING_BYTES: usize = 64 * 1024;
const MAX_QUEUE_BYTES: usize = 4 * 1024 * 1024;
const HISTORY_LIMIT: i64 = 12;

pub fn current(state: &AppState) -> AppResult<Account> {
    if state.lock.is_locked() {
        return Err(AppError::new("locked", ""));
    }
    signed_in(state)
}

/// The account even while the app is locked: only for the lock's own commands.
fn signed_in(state: &AppState) -> AppResult<Account> {
    state.account.lock().unwrap_or_else(|p| p.into_inner()).clone().ok_or_else(|| AppError::new("signed_out", ""))
}

fn set_current(state: &AppState, account: Option<Account>) {
    *state.account.lock().unwrap_or_else(|p| p.into_inner()) = account;
}

/// Password hashing is deliberately slow, so it runs off the async workers.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tokio::task::spawn_blocking(f).await.map_err(|e| AppError::new("internal", e.to_string()))?
}

#[tauri::command]
pub fn auth_state(state: St) -> AppResult<Option<Account>> {
    let account = accounts::remembered(&state.db)?;
    // A remembered account with an app lock starts locked; a password sign-in never is.
    let locked = match &account {
        Some(a) => crate::applock::settings_of(&state.db, &a.id)?.0.is_some(),
        None => false,
    };
    state.lock.set_locked(locked);
    set_current(&state, account.clone());
    Ok(account)
}

/// What the sign-up form gets back: the local account, its recovery key, and what went wrong
/// with the online account (the local one is fine either way).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignUp {
    account: Account,
    recovery_key: String,
    /// The error code of the online account, when only that part failed.
    online_error: Option<String>,
}

#[tauri::command]
pub async fn sign_up(state: St<'_>, name: String, username: Option<String>, password: String, keep: bool) -> AppResult<SignUp> {
    // The username is what friends add; it has to be free before anything is created.
    let online_ready = crate::online::available(&state.db);
    let username = username.unwrap_or_default();
    let mut online_error = None;
    if online_ready {
        if !crate::online::valid_username(&username) {
            return Err(AppError::new("bad_username", ""));
        }
        // A server that doesn't answer must not stop the local account: the name can be
        // made later in Settings → Online.
        match crate::online::username_free(&state, &username).await {
            Ok(true) => {}
            Ok(false) => return Err(AppError::new("username_taken", "")),
            Err(e) => online_error = Some(e.code.to_string()),
        }
    }
    let db = state.db.clone();
    let pw = password.clone();
    let created = blocking(move || accounts::create(&db, &name, &pw, keep)).await?;
    // The online account is the local one continued: the sign-in name is its name too, and
    // the keys derived from the password are saved first, so that when a server doesn't
    // answer now, Relay makes the account itself at the next start.
    let online_name = if crate::online::valid_username(&username) {
        username.clone()
    } else {
        crate::online::derived_name(&created.account.display_name).unwrap_or_default()
    };
    if !online_name.is_empty() {
        crate::online::prepare(&state, &created.account.id, &online_name, &password, Some(&created.recovery_key)).await;
    }
    if online_ready && online_error.is_none() {
        match crate::online::register(&state, &created.account.id, &username, &password, Some(&created.recovery_key)).await {
            Ok(_) => crate::online::clear_pending(&state, &created.account.id),
            Err(e) => {
                crate::online::forget(&state, &created.account.id);
                online_error = Some(e.code.to_string());
            }
        }
    }
    set_current(&state, Some(created.account.clone()));
    Ok(SignUp { account: created.account, recovery_key: created.recovery_key, online_error })
}

#[tauri::command]
pub async fn sign_in(state: St<'_>, name: String, password: String, keep: bool) -> AppResult<Account> {
    let db = state.db.clone();
    let (pw, n) = (password.clone(), name.clone());
    match blocking(move || accounts::sign_in(&db, &n, &pw, keep)).await {
        Ok(account) => {
            state.lock.set_locked(false);
            // A sign-in hands over the password once more: an account without an online
            // name yet (made before the two were the same thing) gets one from the email
            // prefix, saved for when the server answers.
            let check = state.db.clone();
            if online::available(&state.db)
                && online::username(&check, &account.id).is_none()
                && online::pending(&check, &account.id).is_none()
            {
                if let Some(derived) = online::derived_name(&account.display_name) {
                    online::prepare(state.inner(), &account.id, &derived, &password, None).await;
                    let (s, id) = (state.inner().clone(), account.id.clone());
                    tauri::async_runtime::spawn(async move { let _ = online::finish_pending(&s, &id).await; });
                }
            }
            set_current(&state, Some(account.clone()));
            Ok(account)
        }
        // This PC doesn't know the name: it lives in the cloud. Signing in there brings the
        // account and its synced library over, so any PC logs in with the same name.
        Err(e) if e.code == "no_account" && online::available(&state.db) => {
            match online::restore(state.inner(), &name, &password).await {
                Ok(id) => {
                    let db2 = state.db.clone();
                    let account = blocking(move || accounts::by_id(&db2, &id))
                        .await
                        .map_err(|e| AppError::new("internal", e.to_string()))?
                        .ok_or_else(|| AppError::new("bad_file", "the restored account is missing"))?;
                    state.lock.set_locked(false);
                    set_current(&state, Some(account.clone()));
                    Ok(account)
                }
                // In the cloud but never synced: a fresh library, the same account.
                Err(e) if e.code == "no_sync" => {
                    let db2 = state.db.clone();
                    let (n, pw2) = (name.clone(), password.clone());
                    let created = blocking(move || accounts::create(&db2, &n, &pw2, keep)).await?;
                    online::sign_in(state.inner(), &created.account.id, &name, &password).await?;
                    state.lock.set_locked(false);
                    set_current(&state, Some(created.account.clone()));
                    Ok(created.account)
                }
                Err(e) => Err(e),
            }
        }
        Err(e) => Err(e),
    }
}

/// The synced library after a reset, as the id of its account; None when there is none, or it
/// was saved under a key the recovery code doesn't open. A shaky connection gets a few tries.
async fn pull_after_reset(state: &AppState, token: &str, key: &[u8; 32]) -> AppResult<Option<String>> {
    let mut tries = 0;
    loop {
        match online::pull_library(state, token, key).await {
            Ok(id) => return Ok(Some(id)),
            Err(e) if matches!(e.code, "no_sync" | "bad_file") => return Ok(None),
            Err(e) if tries == 3 => return Err(e),
            Err(_) => {
                tries += 1;
                tokio::time::sleep(std::time::Duration::from_secs(tries)).await;
            }
        }
    }
}

/// A forgotten password: the name, the recovery code and a new password. The code is spent
/// by this — a fresh one comes back and has to be saved again. When the account is in the
/// cloud, the reset runs through it (from any PC, even one that never saw this account),
/// and what was synced there stays readable through the code.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reset {
    pub account: Account,
    pub recovery_key: String,
}

#[tauri::command]
pub async fn reset_password(state: St<'_>, name: String, recovery_key: String, new_password: String) -> AppResult<Reset> {
    let new_code = accounts::new_recovery_key();
    let db = state.db.clone();
    let local = blocking({
        let (db, n) = (db.clone(), name.clone());
        move || accounts::by_name(&db, &n)
    })
    .await
    .map_err(|e| AppError::new("internal", e.to_string()))?;
    let linked = local.as_ref().and_then(|a| online::username(&state.db, &a.id));

    // In the cloud first, so the local and cloud passwords can never drift apart.
    let cloud = online::available(&state.db) && (local.is_none() || linked.is_some());
    let (shown, token, key, old_key) = if cloud {
        online::reset_password(state.inner(), &name, &recovery_key, &new_password, &new_code).await?
    } else {
        (String::new(), String::new(), [0u8; 32], None)
    };

    let account = match local {
        Some(_) => {
            let local_reset = blocking({
                let (db, n, rk, pw, nc) = (db.clone(), name.clone(), recovery_key.clone(), new_password.clone(), new_code.clone());
                move || accounts::reset_password(&db, &n, &rk, &pw, &nc)
            })
            .await;
            let account = match local_reset {
                Ok(a) => a,
                // The cloud already accepted the reset (it goes first so the passwords can
                // never drift apart). A recovery code rotated by a reset on another PC can't
                // verify here anymore — the local copy is stale, not the user's answer. The
                // new password itself is in hand, so set it and the fresh code directly.
                Err(e) if cloud && e.code == "wrong_recovery_key" => {
                    let stale = blocking({
                        let (db, n) = (db.clone(), name.clone());
                        move || accounts::by_name(&db, &n)
                    })
                    .await
                    .map_err(|e| AppError::new("internal", e.to_string()))?
                    .ok_or_else(|| AppError::new("no_account", ""))?;
                    accounts::set_password(&db, &stale.id, &new_password)?;
                    accounts::set_recovery_key(&db, &stale.id, &new_code)?;
                    accounts::remember_signed_in(&db, &stale.id)?;
                    stale
                }
                Err(e) => return Err(e),
            };
            if cloud {
                online::adopt(state.inner(), &account.id, &shown, &token, &key)?;
                online::sync_soon(state.inner(), &account.id);
            }
            account
        }
        None => {
            // Not in the cloud either (or no server): there is nothing to reset.
            if !cloud {
                return Err(AppError::new("no_account", ""));
            }
            // The server has taken the new password and spent the old code by now, so this has
            // to end with an account and the fresh code, whatever is (or isn't) synced.
            let library = match old_key {
                Some(old_key) => pull_after_reset(state.inner(), &token, &old_key).await?,
                None => None,
            };
            match library {
                Some(id) => {
                    accounts::set_password(&db, &id, &new_password)?;
                    accounts::set_recovery_key(&db, &id, &new_code)?;
                    accounts::remember_signed_in(&db, &id)?;
                    online::adopt(state.inner(), &id, &shown, &token, &key)?;
                    // The synced copy still has the old password's key: replace it now, or no
                    // other PC could open it.
                    online::set_sync(&state.db, &id, true)?;
                    if online::upload(state.inner(), &id).await.is_err() {
                        online::sync_soon(state.inner(), &id);
                    }
                    blocking(move || accounts::by_id(&db, &id))
                        .await
                        .map_err(|e| AppError::new("internal", e.to_string()))?
                        .ok_or_else(|| AppError::new("bad_file", "the restored account is missing"))?
                }
                None => {
                    let created = blocking({
                        let (db, n, pw) = (db.clone(), name.clone(), new_password.clone());
                        move || accounts::create(&db, &n, &pw, true)
                    })
                    .await
                    .map_err(|e| AppError::new("internal", e.to_string()))?;
                    accounts::set_recovery_key(&db, &created.account.id, &new_code)?;
                    online::adopt(state.inner(), &created.account.id, &shown, &token, &key)?;
                    created.account
                }
            }
        },
    };
    state.lock.set_locked(false);
    set_current(&state, Some(account.clone()));
    Ok(Reset { account, recovery_key: new_code })
}

#[tauri::command]
pub fn sign_out(state: St) -> AppResult<()> {
    accounts::sign_out(&state.db)?;
    state.media.clear();
    // The next person to sign in starts with a normal session.
    state.private.store(false, std::sync::atomic::Ordering::Relaxed);
    state.lock.set_locked(false);
    set_current(&state, None);
    Ok(())
}

#[derive(Serialize)]
pub struct Settings {
    account: Map<String, Value>,
    device: Map<String, Value>,
}

fn rows_to_map(rows: Vec<(String, String)>) -> Map<String, Value> {
    rows.into_iter().filter_map(|(k, v)| serde_json::from_str(&v).ok().map(|v| (k, v))).collect()
}

#[tauri::command]
pub fn settings_load(state: St) -> AppResult<Settings> {
    let account = current(&state)?;
    let acc_rows = state.db.with(|c| {
        let mut s = c.prepare("SELECT key,value FROM account_settings WHERE account_id=?1")?;
        let rows = s.query_map([&account.id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect();
        rows
    })?;
    let dev_rows = state.db.with(|c| {
        // Preferences are stored as "pref.<key>" so internal device values never reach the UI.
        let mut s = c.prepare("SELECT substr(key,6),value FROM device_settings WHERE key LIKE 'pref.%'")?;
        let rows = s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect();
        rows
    })?;
    Ok(Settings { account: rows_to_map(acc_rows), device: rows_to_map(dev_rows) })
}

fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 64 && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '.')
}

#[tauri::command]
pub fn setting_set(state: St, scope: String, key: String, value: Value) -> AppResult<()> {
    if !valid_key(&key) {
        return Err(AppError::new("invalid_input", "bad setting key"));
    }
    let json = serde_json::to_string(&value)?;
    if json.len() > MAX_SETTING_BYTES {
        return Err(AppError::new("invalid_input", "setting too large"));
    }
    match scope.as_str() {
        "device" => {
            state.db.device_set(&format!("pref.{key}"), &json)?;
            match key.as_str() {
                "maxCacheGb" => crate::storage::enforce_cache_limit(&state),
                "downloadLimitGb" | "autoDownloadLiked" => crate::storage::sync(state.inner()),
                "autoBackup" | "backupFolder" => crate::backup::schedule(state.inner()),
                k => crate::desktop::on_setting(state.inner(), k),
            }
            Ok(())
        }
        "account" => {
            let account = current(&state)?;
            state.db.with(|c| {
                c.execute(
                    "INSERT INTO account_settings(account_id,key,value,updated_at) VALUES(?1,?2,?3,?4)
                     ON CONFLICT(account_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
                    params![account.id, key, json, now_secs()],
                )
            })?;
            Ok(())
        }
        _ => Err(AppError::new("invalid_input", "bad scope")),
    }
}

#[tauri::command]
pub async fn search(state: St<'_>, source: String, query: String, kind: SearchKind) -> AppResult<SearchResults> {
    search_in(state.inner(), &source, &query, kind).await
}

pub(crate) async fn search_in(state: &Arc<AppState>, source: &str, query: &str, kind: SearchKind) -> AppResult<SearchResults> {
    let query = query.trim().to_string();
    if query.is_empty() || query.chars().count() > 200 {
        return Err(AppError::new("invalid_input", "bad query"));
    }
    // Offline, a search would only sit through the library's retries; say so at once.
    if !crate::network::ensure_online(state).await {
        return Err(AppError::new("offline", "no internet connection"));
    }
    let search = async {
        match source {
            YOUTUBE => state.yt.search(&query, kind).await,
            SOUNDCLOUD => state.sc.search(&query, kind).await,
            _ => Err(AppError::new("invalid_input", "unknown source")),
        }
    };
    // rustypipe retries failed requests with backoff, which can add up to minutes.
    let result = tokio::time::timeout(SEARCH_TIMEOUT, search).await.unwrap_or_else(|_| Err(AppError::new("timeout", "search took too long")));
    if let Err(e) = &result {
        crate::network::suspect(state, e.code);
    }
    result
}

const SEARCH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

#[tauri::command]
pub fn search_history(state: St) -> AppResult<Vec<String>> {
    let account = current(&state)?;
    state.db.with(|c| {
        let mut s = c.prepare("SELECT query FROM search_history WHERE account_id=?1 ORDER BY updated_at DESC LIMIT ?2")?;
        let rows = s.query_map(params![account.id, HISTORY_LIMIT], |r| r.get(0))?.collect();
        rows
    })
}

#[tauri::command]
pub fn search_history_add(state: St, query: String) -> AppResult<()> {
    let account = current(&state)?;
    let query = query.trim();
    // A private session leaves no trace, searches included.
    if query.is_empty() || query.chars().count() > 200 || state.private.load(std::sync::atomic::Ordering::Relaxed) {
        return Ok(());
    }
    let now = crate::util::now_millis();
    state.db.with(|c| {
        c.execute(
            "INSERT INTO search_history(id,account_id,query,created_at,updated_at) VALUES(?1,?2,?3,?4,?4)
             ON CONFLICT(account_id,query) DO UPDATE SET updated_at=excluded.updated_at",
            params![uuid_v4(), account.id, query, now],
        )
    })?;
    Ok(())
}

#[tauri::command]
pub fn search_history_clear(state: St) -> AppResult<()> {
    let account = current(&state)?;
    state.db.with(|c| c.execute("DELETE FROM search_history WHERE account_id=?1", [&account.id]))?;
    Ok(())
}

#[tauri::command]
pub async fn collection_tracks(state: St<'_>, source: String, kind: String, id: String) -> AppResult<Vec<Track>> {
    if id.is_empty() || id.len() > 128 {
        return Err(AppError::new("invalid_input", "bad id"));
    }
    match source.as_str() {
        YOUTUBE => state.yt.collection_tracks(&kind, &id).await,
        SOUNDCLOUD => state.sc.collection_tracks(&kind, &id).await,
        _ => Err(AppError::new("invalid_input", "unknown source")),
    }
}

/// Similar songs to continue with when the queue runs out, and for radio: the song's radio
/// mixed with the artists' other songs from this account's history.
#[tauri::command]
pub async fn autoplay_tracks(state: St<'_>, track: Track) -> AppResult<Vec<Track>> {
    if !track.is_sane() {
        return Err(AppError::new("invalid_input", "bad track"));
    }
    let account = current(&state)?.id;
    let hidden = crate::library::hidden(&state.db, &account)?;
    let mut tracks = crate::mixes::autoplay_for(&state, &account, &track).await?;
    tracks.retain(|t| !crate::library::is_hidden(&hidden, t));
    Ok(tracks)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prepared {
    url: String,
    loudness_db: Option<f32>,
    /// Set when another source's version plays because the song's own source failed.
    stand_in: Option<Track>,
    /// The song whose audio plays, when it isn't the requested one (imported songs play
    /// their YouTube/SoundCloud match).
    via: Option<Track>,
}

#[tauri::command]
pub async fn prepare_track(state: St<'_>, track: Track, quality: Quality, retry: bool) -> AppResult<Prepared> {
    if !track.is_sane() {
        return Err(AppError::new("invalid_input", "bad track"));
    }
    state.db.upsert_track(&track)?;
    let buf = streams::prepare(state.inner(), &track, quality, retry).await?;
    Ok(Prepared {
        url: streams::stream_url(&track.id),
        loudness_db: buf.loudness_db,
        stand_in: buf.stand_in.then(|| buf.played.clone()),
        via: (buf.played.id != track.id).then(|| buf.played.clone()),
    })
}

/// Starts resolving and downloading the next song so it can start without a gap.
#[tauri::command]
pub fn prefetch_track(state: St, track: Track, quality: Quality) -> AppResult<()> {
    if !track.is_sane() {
        return Err(AppError::new("invalid_input", "bad track"));
    }
    state.db.upsert_track(&track)?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        // A failed prefetch is retried (and reported) when the song actually starts.
        let _ = streams::prepare(&state, &track, quality, false).await;
    });
    Ok(())
}

/// Looks a song up before it's likely played (pointer on it, first songs of an opened list), so
/// clicking it starts at once. No download. At most WARM_AT_ONCE lookups run; a request beyond
/// that is turned down (false) rather than queued, so the page can ask again later.
#[tauri::command]
pub fn warm_track(state: St, track: Track, quality: Quality) -> AppResult<bool> {
    if !track.is_sane() {
        return Err(AppError::new("invalid_input", "bad track"));
    }
    if track.source == crate::sources::LOCAL || state.streams.get(&track.id).is_some() {
        return Ok(true);
    }
    // Not "done": the page asks again once the connection is back.
    if !state.net.online() {
        return Ok(false);
    }
    let Ok(permit) = WARMING.clone().try_acquire_owned() else { return Ok(false) };
    let state = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        let _permit = permit;
        if matches!(crate::storage::on_disk(&state, &track.id), Ok(Some(_))) {
            return;
        }
        let _ = state.db.upsert_track(&track);
        let _ = crate::resolver::warm(&state, &track, quality).await;
    });
    Ok(true)
}

const WARM_AT_ONCE: usize = 3;
static WARMING: std::sync::LazyLock<Arc<tokio::sync::Semaphore>> = std::sync::LazyLock::new(|| Arc::new(tokio::sync::Semaphore::new(WARM_AT_ONCE)));

#[tauri::command]
pub async fn account_change_password(state: St<'_>, current_password: String, new_password: String) -> AppResult<()> {
    let id = current(&state)?.id;
    if crate::online::username(&state.db, &id).is_some() {
        let check = (state.db.clone(), id.clone(), current_password.clone());
        blocking(move || accounts::check_password(&check.0, &check.1, &check.2)).await?;
        crate::online::change_password(state.inner(), &id, &current_password, &new_password).await?;
    }
    let db = state.db.clone();
    let (cur, new_pw, id2) = (current_password.clone(), new_password.clone(), id.clone());
    blocking(move || accounts::change_password(&db, &id2, &cur, &new_pw)).await?;
    // The saved online keys came from the old password; remake them with the new one.
    if let Some(name) = online::pending(&state.db, &id) {
        online::prepare(state.inner(), &id, &name, &new_password, None).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn account_new_recovery_key(state: St<'_>, password: String) -> AppResult<String> {
    let id = current(&state)?.id;
    let (db, id2) = (state.db.clone(), id.clone());
    let key = blocking(move || accounts::renew_recovery_key(&db, &id2, &password)).await?;
    // The cloud keeps the same code (hashed), so a reset works from any PC.
    if online::username(&state.db, &id).is_some() {
        online::set_recovery(state.inner(), &id, &key).await?;
    }
    Ok(key)
}

// ---- app lock ------------------------------------------------------------------------------

#[tauri::command]
pub fn lock_status(state: St) -> AppResult<crate::applock::Status> {
    crate::applock::status(&state.db, &state.lock, &signed_in(&state)?.id)
}

#[tauri::command]
pub async fn lock_set_pin(state: St<'_>, password: String, pin: String) -> AppResult<()> {
    let id = current(&state)?.id;
    let db = state.db.clone();
    blocking(move || crate::applock::set_pin(&db, &id, &password, &pin)).await
}

#[tauri::command]
pub async fn lock_off(state: St<'_>, password: String) -> AppResult<()> {
    let id = current(&state)?.id;
    let db = state.db.clone();
    blocking(move || crate::applock::turn_off(&db, &id, &password)).await
}

#[tauri::command]
pub fn lock_set_hello(state: St, on: bool) -> AppResult<()> {
    crate::applock::set_hello(&state.db, &current(&state)?.id, on)
}

#[tauri::command]
pub async fn lock_unlock_pin(state: St<'_>, pin: String) -> AppResult<()> {
    let id = signed_in(&state)?.id;
    let st = state.inner().clone();
    blocking(move || crate::applock::unlock_with_pin(&st.db, &st.lock, &id, &pin)).await
}

/// Windows Hello over Relay's window; unlocks when it says yes.
#[tauri::command]
pub async fn lock_unlock_hello(app: tauri::AppHandle, state: St<'_>, message: String) -> AppResult<bool> {
    use tauri::Manager;
    let id = signed_in(&state)?.id;
    if !crate::applock::settings_of(&state.db, &id)?.1 {
        return Err(AppError::new("no_hello", ""));
    }
    let window = app.get_webview_window("main").and_then(|w| w.hwnd().ok()).map(|h| h.0 as isize).ok_or_else(|| AppError::new("internal", "no window"))?;
    let message: String = message.chars().take(200).collect();
    let ok = blocking(move || crate::applock::verify_with_hello(window, &message)).await?;
    if ok {
        state.lock.set_locked(false);
    }
    Ok(ok)
}

/// Clears listening history: "hour", "day", "week" or "all".
#[tauri::command]
pub fn history_clear(state: St, range: String) -> AppResult<usize> {
    let account = current(&state)?.id;
    let since = match range.as_str() {
        "hour" => Some(now_secs() - 3600),
        "day" => Some(now_secs() - 86_400),
        "week" => Some(now_secs() - 7 * 86_400),
        "all" => None,
        _ => return Err(AppError::new("invalid_input", "unknown range")),
    };
    crate::history::clear(&state.db, &account, since)
}

/// "Download" on the recovery key page: the page's text (the key with a short note) as a .txt
/// file where the user chooses. False when the dialog was cancelled.
#[tauri::command]
pub async fn recovery_key_save(app: tauri::AppHandle, text: String) -> AppResult<bool> {
    if text.is_empty() || text.len() > MAX_RECOVERY_FILE {
        return Err(AppError::new("invalid_input", "bad recovery file"));
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    crate::util::file_dialog(&app).set_file_name(format!("{} recovery key.txt", crate::app_name())).add_filter("Text", &["txt"]).save_file(move |p| {
        let _ = tx.send(p);
    });
    let Some(Some(path)) = rx.await.ok() else { return Ok(false) };
    let path = path.into_path().map_err(|e| AppError::new("io", e.to_string()))?;
    // Windows line endings, so Notepad on any Windows version shows it right.
    tokio::fs::write(path, text.replace('\n', "\r\n")).await?;
    Ok(true)
}

const MAX_RECOVERY_FILE: usize = 2048;

/// Songs found by a line of their lyrics.
#[tauri::command]
pub async fn lyrics_search(state: St<'_>, query: String) -> AppResult<Vec<crate::lyrics::LyricHit>> {
    if !crate::network::ensure_online(state.inner()).await {
        return Err(AppError::new("offline", "no internet"));
    }
    crate::lyrics::search_by_line(&state, &query).await
}

/// The playable version of a song found by its lyrics: the best match on YouTube.
#[tauri::command]
pub async fn lyrics_hit_track(state: St<'_>, hit: crate::lyrics::LyricHit) -> AppResult<Track> {
    let wanted = Track::imported("lyrics", &format!("{}-{}", hit.artist, hit.title), &hit.title, vec![hit.artist.clone()], hit.duration_ms, None, hit.album.clone());
    let query = format!("{} {}", hit.artist, hit.title);
    let results = state.yt.search(&query, crate::sources::SearchKind::Songs).await?;
    let best = crate::matcher::best_match(&wanted, &results.tracks).or(results.tracks.first()).cloned();
    best.ok_or_else(|| AppError::new("no_match", "not found on YouTube"))
}

#[tauri::command]
pub fn queue_save(state: St, queue: Value) -> AppResult<()> {
    let account = current(&state)?;
    let json = serde_json::to_string(&queue)?;
    if json.len() > MAX_QUEUE_BYTES {
        return Err(AppError::new("invalid_input", "queue too large"));
    }
    state.db.with(|c| {
        c.execute(
            "INSERT INTO queue_state(account_id,state,updated_at) VALUES(?1,?2,?3)
             ON CONFLICT(account_id) DO UPDATE SET state=excluded.state, updated_at=excluded.updated_at",
            params![account.id, json, now_secs()],
        )
    })?;
    Ok(())
}

#[tauri::command]
pub fn queue_load(state: St) -> AppResult<Option<Value>> {
    let account = current(&state)?;
    let raw: Option<String> = state.db.with(|c| {
        use rusqlite::OptionalExtension;
        c.query_row("SELECT state FROM queue_state WHERE account_id=?1", [&account.id], |r| r.get(0)).optional()
    })?;
    Ok(raw.and_then(|r| serde_json::from_str(&r).ok()))
}

#[tauri::command]
pub fn media_track(state: St, now_playing: NowPlaying) {
    crate::desktop::on_track(state.inner(), now_playing);
}

#[tauri::command]
pub fn media_state(state: St, playing: bool, position_ms: u64, duration_ms: u64) {
    crate::desktop::on_state(state.inner(), playing, position_ms, duration_ms);
}

/// Opens a web link in the user's browser; the app window itself never leaves the app.
#[tauri::command]
pub fn open_external(url: String) -> AppResult<()> {
    let ok = url.starts_with("https://") && url.len() < 2048 && !url.contains(['"', ' ', '\n', '\r']);
    if !ok {
        return Err(AppError::new("invalid_input", "only plain https links can be opened"));
    }
    crate::util::open_external(&url)?;
    Ok(())
}

/// Async so the last tidy-up (which may wait on Windows) never blocks the UI thread.
#[tauri::command]
pub async fn exit_app(app: tauri::AppHandle, state: St<'_>) -> AppResult<()> {
    let state = state.inner().clone();
    let _ = tokio::task::spawn_blocking(move || crate::desktop::before_exit(&state)).await;
    app.exit(0);
    Ok(())
}
