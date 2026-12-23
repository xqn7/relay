//! Relay Online: a unique username (picked at sign-up) that friends add, what friends listen
//! to, encrypted library sync between PCs, short share links, listen-together rooms and an
//! anonymous install count. The server is the Cloudflare Worker in `server/`.
//!
//! The password never leaves this PC: two keys are derived from it with Argon2. One proves
//! the account to the server (which keeps only its hash); the other encrypts the synced
//! library, so the server can't read it. The session token and the sync key are kept in
//! Windows' Credential Manager, per local account.

use crate::error::{AppError, AppResult};
use crate::AppState;
use argon2::Argon2;
use chacha20poly1305::aead::{Aead, AeadCore, KeyInit, OsRng};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// The server's address, set at build time from `server/url.txt`.
const URL: Option<&str> = option_env!("RELAY_ONLINE_URL");
const TIMEOUT: Duration = Duration::from_secs(20);
/// Sync blobs start with this, then a 24-byte nonce, then the encrypted, compressed library.
const SYNC_MAGIC: &[u8; 4] = b"RLS1";
/// Library changes are uploaded after things have been quiet this long.
const SYNC_SETTLE: Duration = Duration::from_secs(90);
/// Activity changes (play, pause, next song) are sent after this, so skipping fast sends one.
const ACTIVITY_SETTLE: Duration = Duration::from_millis(1500);
/// The install count is refreshed at most this often.
const PING_EVERY_SECS: i64 = 24 * 3600;

#[derive(Default)]
pub struct Online {
    activity_seq: AtomicU64,
    sync_seq: AtomicU64,
    collab_seq: AtomicU64,
    /// When a shared-playlist push was last asked for (it goes out after a settle):
    /// a read waits for it, so a concurrent edit isn't eaten by an older picture.
    collab_push_at: std::sync::atomic::AtomicI64,
    /// The listen-together room this account is in, shown to friends so they can join.
    pub room: Mutex<Option<String>>,
}

pub fn base(db: &crate::db::Db) -> AppResult<String> {
    configured(db).ok_or_else(|| AppError::new("online_unavailable", "this build has no Relay Online address"))
}

/// The address in use: the one this build knows, or one the user set for a server of their
/// own. Only https, and loopback for a Worker running on this PC.
pub fn configured(db: &crate::db::Db) -> Option<String> {
    let own = db.device_get("online.url").ok().flatten().map(|u| u.trim().trim_end_matches('/').to_string());
    let build = URL.map(|u| u.trim().trim_end_matches('/').to_string());
    own.into_iter().chain(build).find(|u| valid_base(u))
}

/// The address this build was made with (empty when it has none).
pub fn build_address() -> Option<String> {
    URL.map(|u| u.trim().trim_end_matches('/').to_string())
}

fn valid_base(u: &str) -> bool {
    let Some(rest) = u.strip_prefix("https://").or_else(|| u.strip_prefix("http://")) else {
        return false;
    };
    if rest.is_empty() || rest.contains(char::is_whitespace) {
        return false;
    }
    u.starts_with("https://") || u.starts_with("http://127.0.0.1") || u.starts_with("http://localhost")
}

/// Sets (or clears) the address of a server of the user's own.
pub fn set_address(state: &AppState, url: Option<&str>) -> AppResult<()> {
    let before = configured(&state.db);
    let Some(url) = url.map(str::trim).filter(|u| !u.is_empty()) else {
        state.db.device_delete("online.url")?;
        after_address_change(state, before, configured(&state.db));
        return Ok(());
    };
    let url = url.trim_end_matches('/');
    if !valid_base(url) {
        return Err(AppError::new("bad_url", ""));
    }
    state.db.device_set("online.url", url)?;
    after_address_change(state, before, configured(&state.db));
    Ok(())
}

/// Another server means another account: the token belongs to the old one, so every
/// online account on this PC is signed out.
fn after_address_change(state: &AppState, before: Option<String>, after: Option<String>) {
    if before == after {
        return;
    }
    for key in state.db.device_keys("online.user.").unwrap_or_default() {
        if let Some(account) = key.strip_prefix("online.user.") {
            forget(state, account);
        }
    }
}

pub fn available(db: &crate::db::Db) -> bool {
    configured(db).is_some()
}

// ---- keys ----------------------------------------------------------------------------------

fn derive(username: &str, password: &str, purpose: &str) -> AppResult<[u8; 32]> {
    let salt: [u8; 32] = Sha256::digest(format!("relay-online-{purpose}:{}", username.to_lowercase())).into();
    let mut out = [0u8; 32];
    Argon2::default().hash_password_into(password.as_bytes(), &salt[..16], &mut out).map_err(|e| AppError::new("internal", e.to_string()))?;
    Ok(out)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    s.len().is_multiple_of(2).then(|| (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()).flatten()
}

/// The key that proves the account to the server.
pub fn auth_key(username: &str, password: &str) -> AppResult<String> {
    Ok(hex(&derive(username, password, "auth")?))
}

fn sync_key(username: &str, password: &str) -> AppResult<[u8; 32]> {
    derive(username, password, "sync")
}

/// What friends type: 3–20 letters, digits, "_" or ".", starting with a letter or digit.
pub fn valid_username(name: &str) -> bool {
    let n = name.trim();
    (3..=20).contains(&n.chars().count())
        && n.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.')
}

// ---- what's stored on this PC ----------------------------------------------------------------

fn token_name(account: &str) -> String {
    format!("online.{account}.token")
}
fn key_name(account: &str) -> String {
    format!("online.{account}.sync")
}
fn user_setting(account: &str) -> String {
    format!("online.user.{account}")
}
fn sync_setting(account: &str) -> String {
    format!("online.sync.{account}")
}
fn activity_setting(account: &str) -> String {
    format!("online.activity.{account}")
}
fn pending_setting(account: &str) -> String {
    format!("online.pending.{account}")
}
/// The keys made from the password at sign-up, kept for finishing the account later.
fn pending_secret(account: &str) -> String {
    format!("online.{account}.pending")
}

/// The name picked at sign-up while the online account itself could not be made yet.
pub fn pending(db: &crate::db::Db, account: &str) -> Option<String> {
    db.device_get(&pending_setting(account)).ok().flatten()
}

/// The name to use when none was chosen: the email prefix, cleaned to what the server
/// accepts.
pub fn derived_name(display: &str) -> Option<String> {
    let n: String = display
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '.')
        .collect();
    let n = n.trim_matches(|c: char| !c.is_ascii_alphanumeric()).to_string();
    valid_username(&n).then_some(n)
}

/// Saves what finishing the online account later needs: the name and the keys derived
/// from the password, plus the recovery code's hash and the wrapped sync key, so the
/// account made later can still be reset from any PC. They wait in the Credential Manager
/// (where the session token lives anyway) until the server can be reached; the password
/// itself is never kept on disk.
pub async fn prepare(state: &AppState, account: &str, name: &str, password: &str, recovery_code: Option<&str>) {
    let name = name.trim();
    let Ok((auth, key)) = keys(name, password).await else { return };
    let (code, wrap) = match recovery_code {
        Some(c) => (code_key(c), hex(&wrap_key(name, c, &key))),
        None => (String::new(), String::new()),
    };
    let _ = crate::secrets::set(&pending_secret(account), &format!("{auth}:{}:{code}:{wrap}", hex(&key)));
    let _ = state.db.device_set(&pending_setting(account), name);
}

/// Scrapes a saved account: gone when the username is real now, kept for the next
/// attempt otherwise.
pub fn clear_pending(state: &AppState, account: &str) {
    crate::secrets::delete(&pending_secret(account));
    let _ = state.db.device_delete(&pending_setting(account));
}

/// Creates the saved online account when the server answers. Called at start and when a
/// server address is set, so sign-up never has to wait for one.
pub async fn finish_pending(state: &AppState, account: &str) -> Option<String> {
    if username(&state.db, account).is_some() {
        clear_pending(state, account);
        return None;
    }
    let name = pending(&state.db, account)?;
    let stored = crate::secrets::get(&pending_secret(account))?;
    let parts: Vec<&str> = stored.split(':').collect();
    let (auth, key) = (parts.first().copied()?, parts.get(1).copied()?);
    let key = unhex(key)?;
    // A sign-up saved before recovery went to the cloud has no code here; its account
    // simply registers without one.
    let recovery = match (parts.get(2).copied(), parts.get(3).copied()) {
        (Some(c), Some(w)) if !c.is_empty() && !w.is_empty() => Some((c.to_string(), w.to_string())),
        _ => None,
    };
    match register_with(state, account, &name, auth, key.try_into().ok()?, recovery).await {
        Ok(shown) => {
            clear_pending(state, account);
            Some(shown)
        }
        // The name and keys stay saved for the next start, or for when a server is set.
        Err(_) => None,
    }
}

/// Tries the saved account of everyone who has one: after a start or a new server address.
pub async fn finish_all(state: Arc<AppState>) {
    let pending_of = |db: &crate::db::Db| -> Vec<String> {
        db.device_keys("online.pending.").unwrap_or_default().iter().filter_map(|k| k.strip_prefix("online.pending.").map(str::to_string)).collect()
    };
    for account in pending_of(&state.db) {
        let _ = finish_pending(&state, &account).await;
    }
}

/// At start: the account in use gets its saved online name made when the server answers.
pub async fn link_on_start(state: Arc<AppState>) {
    if !available(&state.db) {
        return;
    }
    if let Ok(account) = crate::commands::current(&state) {
        let _ = finish_pending(&state, &account.id).await;
    }
}

/// The username linked to a local account, if any.
pub fn username(db: &crate::db::Db, account: &str) -> Option<String> {
    db.device_get(&user_setting(account)).ok().flatten()
}

fn token(account: &str) -> AppResult<String> {
    crate::secrets::get(&token_name(account)).ok_or_else(|| AppError::new("online_signed_out", "not signed in to Relay Online"))
}

/// Keeps what this PC needs to use the online account without asking for the password again.
fn remember(state: &AppState, account: &str, username: &str, token: &str, key: &[u8; 32]) -> AppResult<()> {
    crate::secrets::set(&token_name(account), token)?;
    crate::secrets::set(&key_name(account), &hex(key))?;
    state.db.device_set(&user_setting(account), username)?;
    // The name is real now; the sign-up copy of it is no longer needed.
    let _ = state.db.device_delete(&pending_setting(account));
    Ok(())
}

pub fn forget(state: &AppState, account: &str) {
    crate::secrets::delete(&token_name(account));
    crate::secrets::delete(&key_name(account));
    let _ = state.db.device_delete(&user_setting(account));
    let _ = state.db.device_delete(&sync_setting(account));
    let _ = state.db.device_delete(&activity_setting(account));
}

/// Whether the library goes to the server (off until the user turns it on).
pub fn sync_on(db: &crate::db::Db, account: &str) -> bool {
    username(db, account).is_some() && db.device_get(&sync_setting(account)).ok().flatten().as_deref() == Some("1")
}

pub fn set_sync(db: &crate::db::Db, account: &str, on: bool) -> AppResult<()> {
    db.device_set(&sync_setting(account), if on { "1" } else { "0" })
}

// ---- talking to the server -------------------------------------------------------------------

/// The server's error codes, as the app knows them (anything else is a service problem).
fn server_code(code: &str) -> &'static str {
    match code {
        "username_taken" => "username_taken",
        "bad_username" => "bad_username",
        "wrong_login" => "wrong_login",
        "wrong_code" => "wrong_recovery_key",
        "too_many_tries" => "too_many_tries",
        "no_user" => "no_user",
        "self" => "self_friend",
        "no_request" => "not_found",
        "signed_out" => "online_signed_out",
        "no_sync" => "no_sync",
        "too_large" => "too_large",
        "no_room" => "no_room",
        "not_found" => "not_found",
        "too_many" => "too_many",
        _ => "service_error",
    }
}

async fn call(state: &AppState, method: Method, path: &str, auth: Option<&str>, body: Option<Value>) -> AppResult<Value> {
    let url = format!("{}{path}", base(&state.db)?);
    let mut req = state.http.client.request(method, &url).timeout(TIMEOUT);
    if let Some(t) = auth {
        req = req.bearer_auth(t);
    }
    if let Some(b) = body {
        req = req.json(&b);
    }
    let resp = req.send().await?;
    let status = resp.status();
    let value: Value = match resp.json().await {
        Ok(v) => v,
        Err(e) if status.is_success() => return Err(AppError::new("invalid_response", format!("malformed JSON: {e}"))),
        Err(_) => Value::Null,
    };
    if status.is_success() {
        return Ok(value);
    }
    let code = value["error"].as_str().unwrap_or("");
    Err(AppError::new(server_code(code), format!("Relay Online: HTTP {status} {code}")))
}

async fn call_as(state: &AppState, account: &str, method: Method, path: &str, body: Option<Value>) -> AppResult<Value> {
    let t = token(account)?;
    let result = call(state, method, path, Some(&t), body).await;
    if matches!(&result, Err(e) if e.code == "online_signed_out") {
        // Signed out on the server (password changed elsewhere, account deleted): forget it here.
        forget(state, account);
    }
    result
}

// ---- account ---------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub available: bool,
    pub username: Option<String>,
    /// The name chosen at sign-up when the online account could not be made yet.
    pub pending: Option<String>,
    pub sync_on: bool,
    /// The address in use (a server of the user's own, or the one this build knows).
    pub server: Option<String>,
    /// When the library was last uploaded, in seconds since the epoch.
    pub synced_at: Option<i64>,
}

/// When the library was last uploaded, in seconds since the epoch.
fn synced_at(state: &AppState, account: &str) -> Option<i64> {
    state.db.device_get(&format!("online.synced.{account}")).ok().flatten().and_then(|v| v.parse().ok())
}

pub fn status(state: &AppState, account: &str) -> Status {
    Status {
        available: available(&state.db),
        username: username(&state.db, account),
        pending: pending(&state.db, account),
        sync_on: sync_on(&state.db, account),
        server: configured(&state.db),
        synced_at: synced_at(state, account),
    }
}

pub async fn username_free(state: &AppState, name: &str) -> AppResult<bool> {
    if !valid_username(name) {
        return Ok(false);
    }
    let path = format!("/v1/account/available?u={}", crate::util::encode_query(name.trim()));
    Ok(call(state, Method::GET, &path, None, None).await?["available"].as_bool() == Some(true))
}

/// Creates the online account (at sign-up, or later from Settings) and links it to `account`.
/// The recovery code, when given, goes to the server as a hash plus the sync key wrapped
/// with it — that is what makes a password reset work from any PC.
pub async fn register(state: &AppState, account: &str, name: &str, password: &str, recovery_code: Option<&str>) -> AppResult<String> {
    if !valid_username(name) {
        return Err(AppError::new("bad_username", ""));
    }
    let name = name.trim().to_string();
    let (auth, key) = keys(&name, password).await?;
    let recovery = recovery_code.map(|c| (code_key(c), hex(&wrap_key(&name, c, &key))));
    register_with(state, account, &name, &auth, key, recovery).await
}

/// Registers with keys already made (saved at sign-up). The password is never needed here.
async fn register_with(state: &AppState, account: &str, name: &str, auth: &str, key: [u8; 32], recovery: Option<(String, String)>) -> AppResult<String> {
    let r = call(
        state,
        Method::POST,
        "/v1/account/register",
        None,
        Some(match recovery {
            Some((code, wrap)) => json!({ "username": name, "authKey": auth, "recoveryKey": code, "recoveryWrap": wrap }),
            None => json!({ "username": name, "authKey": auth }),
        }),
    )
    .await?;
    let token = r["token"].as_str().ok_or_else(|| AppError::new("bad_response", "no token"))?;
    let shown = r["username"].as_str().unwrap_or(name).to_string();
    remember(state, account, &shown, token, &key)?;
    Ok(shown)
}

/// Links an existing online account to `account` (a second PC, or after signing out).
pub async fn sign_in(state: &AppState, account: &str, name: &str, password: &str) -> AppResult<String> {
    let name = name.trim().to_string();
    let (auth, key) = keys(&name, password).await?;
    let r = call(state, Method::POST, "/v1/account/login", None, Some(json!({ "username": name, "authKey": auth }))).await?;
    let token = r["token"].as_str().ok_or_else(|| AppError::new("bad_response", "no token"))?;
    let shown = r["username"].as_str().unwrap_or(&name).to_string();
    remember(state, account, &shown, token, &key)?;
    Ok(shown)
}

/// Argon2 is deliberately slow; both keys are made off the async workers.
async fn keys(name: &str, password: &str) -> AppResult<(String, [u8; 32])> {
    let (n, p) = (name.to_string(), password.to_string());
    tokio::task::spawn_blocking(move || Ok((auth_key(&n, &p)?, sync_key(&n, &p)?)))
        .await
        .map_err(|e| AppError::new("internal", e.to_string()))?
}

/// The recovery code as the server stores it: cleaned the way it's typed, then hashed. The
/// code is ~100 random bits, so a fast hash is enough (unlike the password's Argon2).
fn code_key(code: &str) -> String {
    let n: String = code.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_uppercase()).collect();
    hex(&Sha256::digest(n))
}

/// Hides the sync key inside the server (which can't be trusted with readable keys): the
/// key XORed with a key made from the recovery code. Only someone with the code gets the
/// library back after a password reset.
fn wrap_key(name: &str, code: &str, sync: &[u8; 32]) -> [u8; 32] {
    xor(sync, &derive(name, code, "recovery").expect("recovery key derivation"))
}

fn xor(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
    std::array::from_fn(|i| a[i] ^ b[i])
}

/// The reverse: the sync key, back out of the wrap with the code it was hidden with.
fn unwrap_key(name: &str, code: &str, wrap: &[u8]) -> Option<[u8; 32]> {
    let mask = derive(name, code, "recovery").ok()?;
    Some(xor(wrap.try_into().ok()?, &mask))
}

/// Resets the password with the recovery code, on the server, from any PC. Returns the
/// account's shown name, the new session token and sync key, plus the old sync key
/// unwrapped with the code (when the account kept its library wrapped there), so what was
/// synced stays readable.
pub async fn reset_password(state: &AppState, name: &str, code: &str, new_password: &str, new_code: &str) -> AppResult<(String, String, [u8; 32], Option<[u8; 32]>)> {
    let name = name.trim().to_string();
    let (auth, key) = keys(&name, new_password).await?;
    let r = call(
        state,
        Method::POST,
        "/v1/account/reset",
        None,
        Some(json!({
            "username": name,
            "recoveryKey": code_key(code),
            "newAuthKey": auth,
            "newRecoveryKey": code_key(new_code),
            "recoveryWrap": hex(&wrap_key(&name, new_code, &key)),
        })),
    )
    .await?;
    let token = r["token"].as_str().ok_or_else(|| AppError::new("bad_response", "no token"))?.to_string();
    let shown = r["username"].as_str().unwrap_or(name.as_str()).to_string();
    let old_key = r["oldWrap"].as_str().and_then(unhex).and_then(|w| unwrap_key(&name, code, &w));
    Ok((shown, token, key, old_key))
}

/// Links a local account to the session a reset (or a cloud sign-in) just made.
pub fn adopt(state: &AppState, account: &str, name: &str, token: &str, key: &[u8; 32]) -> AppResult<()> {
    remember(state, account, name, token, key)
}

/// A new recovery code, set by a signed-in PC (Settings renews it after the password check).
pub async fn set_recovery(state: &Arc<AppState>, account: &str, code: &str) -> AppResult<()> {
    let name = username(&state.db, account).ok_or_else(|| AppError::new("no_user", "not linked"))?;
    let key = unhex(&crate::secrets::get(&key_name(account)).ok_or_else(|| AppError::new("no_user", "no sync key"))?)
        .and_then(|k| <[u8; 32]>::try_from(k).ok())
        .ok_or_else(|| AppError::new("no_user", "bad sync key"))?;
    call_as(state, account, Method::PUT, "/v1/account/recovery", Some(json!({ "recoveryKey": code_key(code), "recoveryWrap": hex(&wrap_key(&name, code, &key)) }))).await?;
    Ok(())
}

pub async fn sign_out(state: &AppState, account: &str) {
    if let Ok(t) = token(account) {
        let _ = call(state, Method::POST, "/v1/account/logout", Some(&t), None).await;
    }
    forget(state, account);
    // A deliberate sign-out stays: the saved keys go too, so start-up doesn't undo it.
    clear_pending(state, account);
}

pub async fn delete_account(state: &AppState, account: &str) -> AppResult<()> {
    call_as(state, account, Method::DELETE, "/v1/account", None).await?;
    forget(state, account);
    clear_pending(state, account);
    Ok(())
}

/// After the local password changed: the online keys follow, and the library is re-encrypted.
pub async fn change_password(state: &Arc<AppState>, account: &str, old: &str, new: &str) -> AppResult<()> {
    let Some(name) = username(&state.db, account) else { return Ok(()) };
    let (old_auth, old_key) = keys(&name, old).await?;
    let (new_auth, new_key) = keys(&name, new).await?;
    call_as(state, account, Method::POST, "/v1/account/password", Some(json!({ "oldAuthKey": old_auth, "newAuthKey": new_auth, "wrapDelta": hex(&xor(&old_key, &new_key)) }))).await?;
    crate::secrets::set(&key_name(account), &hex(&new_key))?;
    sync_soon(state, account);
    Ok(())
}

pub async fn set_activity_on(state: &AppState, account: &str, on: bool) -> AppResult<()> {
    call_as(state, account, Method::PUT, "/v1/account/settings", Some(json!({ "activityOn": on }))).await?;
    state.db.device_set(&activity_setting(account), if on { "1" } else { "0" })?;
    Ok(())
}

pub async fn activity_on(state: &AppState, account: &str) -> AppResult<bool> {
    let on = call_as(state, account, Method::GET, "/v1/account", None).await?["activityOn"].as_bool().unwrap_or(false);
    state.db.device_set(&activity_setting(account), if on { "1" } else { "0" })?;
    Ok(on)
}

/// Whether this account shares what it plays (off until the user turns it on).
fn sharing(db: &crate::db::Db, account: &str) -> bool {
    db.device_get(&activity_setting(account)).ok().flatten().as_deref() == Some("1")
}

// ---- friends ---------------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Friends {
    pub friends: Vec<Friend>,
    pub incoming: Vec<String>,
    pub outgoing: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Friend {
    pub username: String,
    pub activity: Option<Activity>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub title: String,
    pub artist: String,
    pub cover: Option<String>,
    pub link: Option<String>,
    pub now: bool,
    pub updated_at: i64,
    pub room: Option<String>,
    /// The service the song plays from and its id there (so it can be played in Relay).
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub source_id: Option<String>,
}

pub async fn friends(state: &AppState, account: &str) -> AppResult<Friends> {
    let v = call_as(state, account, Method::GET, "/v1/friends", None).await?;
    serde_json::from_value(v).map_err(|e| AppError::new("bad_response", e.to_string()))
}

/// "add", "accept" or "remove" (also declines a request, or takes one back).
pub async fn friend_action(state: &AppState, account: &str, action: &str, name: &str) -> AppResult<()> {
    let path = match action {
        "add" => "/v1/friends/request",
        "accept" => "/v1/friends/accept",
        "remove" => "/v1/friends/remove",
        _ => return Err(AppError::new("invalid_input", "unknown friend action")),
    };
    if !valid_username(name) {
        return Err(AppError::new("no_user", ""));
    }
    call_as(state, account, Method::POST, path, Some(json!({ "username": name.trim() }))).await?;
    Ok(())
}

// ---- songs shared between friends ------------------------------------------------------------

/// Sends a song to a friend: it lands in their "shared with you" list.
pub async fn share_send(state: &AppState, account: &str, username: &str, track: &Value) -> AppResult<()> {
    if !valid_username(username) {
        return Err(AppError::new("no_user", ""));
    }
    call_as(
        state,
        account,
        Method::POST,
        "/v1/share",
        Some(json!({
            "username": username.trim(),
            "source": track["source"],
            "sourceId": track["sourceId"],
            "title": track["title"],
            "artist": track["artists"][0]["name"],
            "cover": track["cover"],
        })),
    )
    .await?;
    Ok(())
}

/// The songs friends sent this account, newest first.
pub async fn shares(state: &AppState, account: &str) -> AppResult<Value> {
    call_as(state, account, Method::GET, "/v1/shares", None).await
}

/// Throws away every song that was shared with this account.
pub async fn shares_clear(state: &AppState, account: &str) -> AppResult<()> {
    call_as(state, account, Method::DELETE, "/v1/shares", None).await?;
    Ok(())
}

/// The most played artists of this account, or of a friend when a name is given.
pub async fn taste(state: &AppState, account: &str, username: Option<&str>) -> AppResult<Value> {
    let path = match username {
        Some(name) if valid_username(name) => format!("/v1/taste/{}", name.trim()),
        _ => "/v1/taste".to_string(),
    };
    call_as(state, account, Method::GET, &path, None).await
}

/// The WebSocket address for live pushes ("friends changed", "a share arrived"):
/// a one-minute ticket, never the token.
pub async fn events_socket(state: &AppState, account: &str) -> AppResult<String> {
    let r = call_as(state, account, Method::POST, "/v1/events/ticket", None).await?;
    let ticket = r["ticket"].as_str().ok_or_else(|| AppError::new("bad_response", "no ticket"))?;
    let ws = base(&state.db)?.replacen("https://", "wss://", 1).replacen("http://", "ws://", 1);
    Ok(format!("{ws}/v1/events/ws?ticket={}", crate::util::encode_query(ticket)))
}

// ---- activity (what friends see) -------------------------------------------------------------

/// Quitting while in a room: one last activity report that no longer names the room, so
/// friends don't see a ghost in it. Best effort, briefly awaited.
pub fn report_room_goodbye(state: &AppState) {
    let Ok(account) = crate::commands::current(state).map(|a| a.id) else { return };
    if username(&state.db, &account).is_none() || !sharing(&state.db, &account) || state.private.load(Ordering::Relaxed) {
        return;
    }
    let Some(body) = activity_body(state) else { return };
    let _ = tauri::async_runtime::block_on(tokio::time::timeout(
        std::time::Duration::from_millis(1200),
        call_as(state, &account, Method::PUT, "/v1/activity", Some(body)),
    ));
}

/// Called on a new song, play or pause. Sent shortly after, once, unless the session is private
/// or this account isn't online.
pub fn on_playback(state: &Arc<AppState>) {
    let Ok(account) = crate::commands::current(state).map(|a| a.id) else { return };
    if username(&state.db, &account).is_none() {
        return;
    }
    // Nothing is sent while the user keeps this to themselves.
    if !sharing(&state.db, &account) {
        return;
    }
    let seq = state.online.activity_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let state = state.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(ACTIVITY_SETTLE).await;
        if state.online.activity_seq.load(Ordering::SeqCst) != seq {
            return;
        }
        if !matches!(crate::commands::current(&state), Ok(current) if current.id == account) {
            return;
        }
        if !sharing(&state.db, &account) {
            return;
        }
        let private = state.private.load(Ordering::Relaxed);
        let body = if private { None } else { activity_body(&state) };
        let result = match body {
            Some(b) => call_as(&state, &account, Method::PUT, "/v1/activity", Some(b)).await,
            None => call_as(&state, &account, Method::DELETE, "/v1/activity", None).await,
        };
        if let Err(e) = result {
            eprintln!("activity not sent: {e}");
        }
    });
}

fn activity_body(state: &AppState) -> Option<Value> {
    let np = state.desktop.now.lock().unwrap_or_else(|p| p.into_inner()).clone()?;
    let playing = state.desktop.playing.load(Ordering::SeqCst);
    let (position, duration) = *state.desktop.position.lock().unwrap_or_else(|p| p.into_inner());
    let now = crate::util::now_secs() * 1000;
    let link = np.links.youtube.clone().or(np.links.soundcloud.clone()).or(np.links.spotify.clone());
    let cover = np.cover.clone().filter(|c| c.starts_with("https://"));
    let room = state.online.room.lock().unwrap_or_else(|p| p.into_inner()).clone();
    Some(json!({
        "title": np.title, "artist": np.artist, "cover": cover, "link": link, "playing": playing,
        "startedAt": now - position as i64, "durationMs": duration.max(np.duration_ms), "room": room,
        "source": np.source, "sourceId": np.source_id,
    }))
}

pub fn set_room(state: &Arc<AppState>, room: Option<String>) {
    *state.online.room.lock().unwrap_or_else(|p| p.into_inner()) = room;
    on_playback(state);
}

// ---- playlists built together ----------------------------------------------------------------

const COLLAB_SETTLE: Duration = Duration::from_millis(2000);
const COLLAB_MAX_TRACKS: usize = 500;

fn collab_setting(playlist: &str) -> String {
    format!("online.collab.playlist.{playlist}")
}

fn collab_local_setting(server_id: u64) -> String {
    format!("online.collab.server.{server_id}")
}

/** Only songs from a service can travel to the other account. */
fn collab_track_json(t: &crate::sources::Track) -> Value {
    json!({
        "source": t.source, "sourceId": t.source_id, "title": t.title,
        "artist": t.artist_line(), "cover": t.cover, "durationMs": t.duration_ms,
    })
}

fn collab_track_of(v: &Value) -> Option<crate::sources::Track> {
    let source = v["source"].as_str()?.to_string();
    let source_id = v["sourceId"].as_str()?.to_string();
    if source == crate::sources::LOCAL {
        return None;
    }
    let artist = v["artist"].as_str().unwrap_or("");
    Some(crate::sources::Track {
        id: crate::sources::Track::make_id(&source, &source_id),
        source,
        source_id,
        title: v["title"].as_str().unwrap_or("").to_string(),
        artists: if artist.is_empty() { Vec::new() } else { vec![crate::sources::ArtistRef { id: None, name: artist.to_string() }] },
        album: None,
        duration_ms: v["durationMs"].as_u64(),
        cover: v["cover"].as_str().map(|c| c.to_string()),
        is_video: false,
        link: None,
        via: None,
        listens: None,
    })
}

/// Opens one of this account's playlists to a friend: both build it from now on.
pub async fn collab_share(state: &AppState, account: &str, playlist: &str, username: &str) -> AppResult<()> {
    let detail = crate::library::playlist_detail(&state.db, account, playlist)?;
    let tracks: Vec<Value> = detail
        .items
        .iter()
        .filter(|i| i.track.source != crate::sources::LOCAL)
        .take(COLLAB_MAX_TRACKS)
        .map(|i| collab_track_json(&i.track))
        .collect();
    if tracks.is_empty() {
        return Err(AppError::new("nothing_playable", "only local songs in this playlist"));
    }
    let r = call_as(state, account, Method::POST, "/v1/playlists/collab", Some(json!({ "username": username, "title": detail.playlist.name, "tracks": tracks }))).await?;
    let server_id = r["id"].as_u64().ok_or_else(|| AppError::new("bad_response", "no collab id"))?;
    state.db.device_set(&collab_setting(playlist), &server_id.to_string())?;
    state.db.device_set(&collab_local_setting(server_id), playlist)?;
    Ok(())
}

/// Reads every playlist this account builds with someone and makes the local copies match.
pub async fn collab_sync(state: &AppState, account: &str) -> AppResult<Value> {
    // A push asked for in the last seconds is still on its way: let it finish first, so
    // this read carries the newest songs instead of the ones before them.
    for _ in 0..8 {
        let since = crate::util::now_secs().saturating_sub(state.online.collab_push_at.load(Ordering::SeqCst));
        if since >= 3 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    let r = call_as(state, account, Method::GET, "/v1/playlists/collab", None).await?;
    let mut out: Vec<Value> = Vec::new();
    for row in r["playlists"].as_array().cloned().unwrap_or_default() {
        let Some(server_id) = row["id"].as_u64() else { continue };
        let mapped = state.db.device_get(&collab_local_setting(server_id)).ok().flatten();
        let local_id = match mapped {
            Some(id) => id,
            None => {
                // A playlist a friend opened with this account: it lands in the library.
                let title = row["title"].as_str().unwrap_or("Shared playlist");
                let other = row["other"].as_str().unwrap_or("?");
                let name = format!("{title} · {other}");
                match crate::library::create_playlist(&state.db, account, &name, None) {
                    Ok(id) => {
                        let _ = state.db.device_set(&collab_setting(&id), &server_id.to_string());
                        let _ = state.db.device_set(&collab_local_setting(server_id), &id);
                        id
                    }
                    Err(_) => continue,
                }
            }
        };
        collab_apply(state, account, &local_id, row["tracks"].as_array().cloned().unwrap_or_default()).await;
        out.push(json!({ "id": server_id, "mine": row["mine"].as_bool() == Some(true), "title": row["title"], "other": row["other"], "localId": local_id }));
    }
    Ok(json!(out))
}

/// Makes the local playlist match the server's songs: missing ones join, gone ones leave
/// (songs only on this PC always stay).
async fn collab_apply(state: &AppState, account: &str, local_id: &str, server_tracks: Vec<Value>) {
    let Ok(detail) = crate::library::playlist_detail(&state.db, account, local_id) else { return };
    let server: Vec<crate::sources::Track> = server_tracks.iter().filter_map(collab_track_of).collect();
    let server_keys: std::collections::HashSet<String> = server.iter().map(|t| t.id.clone()).collect();
    let mut to_remove: Vec<String> = Vec::new();
    for item in &detail.items {
        if item.track.source != crate::sources::LOCAL && !server_keys.contains(&item.track.id) {
            to_remove.push(item.item_id.clone());
        }
    }
    let local_keys: std::collections::HashSet<String> = detail.items.iter().map(|i| i.track.id.clone()).collect();
    let to_add: Vec<crate::sources::Track> = server.into_iter().filter(|t| !local_keys.contains(&t.id)).collect();
    if !to_add.is_empty() {
        let _ = crate::library::add_tracks(&state.db, account, local_id, &to_add);
    }
    if !to_remove.is_empty() {
        let _ = crate::library::remove_items(&state.db, account, local_id, &to_remove);
    }
}

/** Ends one shared playlist: the link goes, the local copies keep their songs. */
pub async fn collab_leave(state: &AppState, account: &str, server_id: u64) -> AppResult<()> {
    let _ = call_as(state, account, Method::DELETE, &format!("/v1/playlists/collab/{server_id}"), None).await;
    if let Ok(Some(local)) = state.db.device_get(&collab_local_setting(server_id)) {
        let _ = state.db.device_delete(&collab_setting(&local));
    }
    let _ = state.db.device_delete(&collab_local_setting(server_id));
    Ok(())
}

/** A playlist this account shares was changed: the other side gets the new songs shortly. */
pub fn collab_maybe_push(state: &Arc<AppState>, account: &str, playlist: &str) {
    let mapped = state.db.device_get(&collab_setting(playlist)).ok().flatten();
    if mapped.is_none() {
        return;
    }
    state.online.collab_push_at.store(crate::util::now_secs(), Ordering::SeqCst);
    let seq = state.online.collab_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let (state, account, playlist) = (state.clone(), account.to_string(), playlist.to_string());
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(COLLAB_SETTLE).await;
        if state.online.collab_seq.load(Ordering::SeqCst) != seq {
            return;
        }
        if !matches!(crate::commands::current(&state), Ok(current) if current.id == account) {
            return;
        }
        let _ = collab_push(&state, &account, &playlist).await;
    });
}

async fn collab_push(state: &AppState, account: &str, playlist: &str) -> AppResult<()> {
    let Some(raw) = state.db.device_get(&collab_setting(playlist)).ok().flatten() else { return Ok(()) };
    let Ok(server_id) = raw.parse::<u64>() else { return Ok(()) };
    if let Some(detail) = crate::library::playlist_detail(&state.db, account, playlist).ok() {
        let tracks: Vec<Value> = detail
            .items
            .iter()
            .filter(|i| i.track.source != crate::sources::LOCAL)
            .take(COLLAB_MAX_TRACKS)
            .map(|i| collab_track_json(&i.track))
            .collect();
        call_as(state, account, Method::PUT, &format!("/v1/playlists/collab/{server_id}"), Some(json!({ "title": detail.playlist.name, "tracks": tracks }))).await?;
    }
    Ok(())
}

// ---- sync ------------------------------------------------------------------------------------

fn sync_cipher(account: &str) -> AppResult<XChaCha20Poly1305> {
    let key = crate::secrets::get(&key_name(account)).and_then(|k| unhex(&k)).filter(|k| k.len() == 32).ok_or_else(|| AppError::new("online_signed_out", "no sync key"))?;
    XChaCha20Poly1305::new_from_slice(&key).map_err(|e| AppError::new("internal", e.to_string()))
}

fn seal(account: &str, plain: &[u8]) -> AppResult<Vec<u8>> {
    let cipher = sync_cipher(account)?;
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    let packed = miniz_oxide::deflate::compress_to_vec(plain, 6);
    let sealed = cipher.encrypt(&nonce, packed.as_slice()).map_err(|_| AppError::new("internal", "encryption failed"))?;
    Ok([SYNC_MAGIC.as_slice(), nonce.as_slice(), sealed.as_slice()].concat())
}

fn open(key: &[u8; 32], blob: &[u8]) -> AppResult<Vec<u8>> {
    let bad = || AppError::new("bad_file", "the synced library can't be opened with this password");
    if blob.len() < 28 || &blob[..4] != SYNC_MAGIC {
        return Err(bad());
    }
    let cipher = XChaCha20Poly1305::new_from_slice(key).map_err(|e| AppError::new("internal", e.to_string()))?;
    let packed = cipher.decrypt(XNonce::from_slice(&blob[4..28]), &blob[28..]).map_err(|_| bad())?;
    miniz_oxide::inflate::decompress_to_vec_with_limit(&packed, 64 * 1024 * 1024).map_err(|_| bad())
}

/// The library changed: upload it once things have been quiet for a bit.
pub fn sync_soon(state: &Arc<AppState>, account: &str) {
    if !sync_on(&state.db, account) {
        return;
    }
    let seq = state.online.sync_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let (state, account) = (state.clone(), account.to_string());
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SYNC_SETTLE).await;
        if state.online.sync_seq.load(Ordering::SeqCst) == seq {
            if !sync_on(&state.db, &account) {
                return;
            }
            if let Err(e) = upload(&state, &account).await {
                eprintln!("sync upload failed: {e}");
            }
        }
    });
}

pub async fn upload(state: &AppState, account: &str) -> AppResult<i64> {
    let plain = serde_json::to_vec(&crate::backup::export_account(&state.db, account)?)?;
    let blob = seal(account, &plain)?;
    let url = format!("{}/v1/sync", base(&state.db)?);
    let resp = state.http.client.put(&url).bearer_auth(token(account)?).timeout(Duration::from_secs(60)).body(blob).send().await?;
    if !resp.status().is_success() {
        let code: Value = resp.json().await.unwrap_or(Value::Null);
        return Err(AppError::new(server_code(code["error"].as_str().unwrap_or("")), "sync upload refused"));
    }
    let updated = crate::util::now_secs();
    state.db.device_set(&format!("online.synced.{account}"), &updated.to_string())?;
    Ok(updated)
}

/// A new PC: signs in to the online account, downloads the synced library and restores it.
/// Returns the local account that now holds it.
pub async fn restore(state: &AppState, name: &str, password: &str) -> AppResult<String> {
    let name = name.trim().to_string();
    let (auth, key) = keys(&name, password).await?;
    let r = call(state, Method::POST, "/v1/account/login", None, Some(json!({ "username": name, "authKey": auth }))).await?;
    let token = r["token"].as_str().ok_or_else(|| AppError::new("bad_response", "no token"))?.to_string();
    let shown = r["username"].as_str().unwrap_or(&name).to_string();
    let account = pull_library(state, &token, &key).await?;
    remember(state, &account, &shown, &token, &key)?;
    Ok(account)
}

/// Downloads the synced library and restores it. Returns the account id inside it.
pub async fn pull_library(state: &AppState, token: &str, key: &[u8; 32]) -> AppResult<String> {
    let url = format!("{}/v1/sync", base(&state.db)?);
    let resp = state.http.client.get(&url).bearer_auth(token).timeout(Duration::from_secs(60)).send().await?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(AppError::new("no_sync", "nothing synced yet"));
    }
    crate::http::check_status(&resp)?;
    let blob = resp.bytes().await?;
    let backup: Value = serde_json::from_slice(&open(key, &blob)?).map_err(|_| AppError::new("bad_file", "not a Relay library"))?;
    let account = backup["tables"]["accounts"][0]["id"].as_str().ok_or_else(|| AppError::new("bad_file", "no account in the library"))?.to_string();
    crate::backup::restore(&state.db, &backup)?;
    Ok(account)
}

// ---- short share links -------------------------------------------------------------------------

/// Stores a packed playlist and returns its short link (`<server>/p/<id>`).
pub async fn short_link(state: &AppState, data: &str) -> AppResult<String> {
    let r = call(state, Method::POST, "/v1/links", None, Some(json!({ "data": data }))).await?;
    let id = r["id"].as_str().filter(|i| i.len() == 7 && i.chars().all(|c| c.is_ascii_alphanumeric())).ok_or_else(|| AppError::new("bad_response", "no link id"))?;
    Ok(format!("{}/p/{id}", base(&state.db)?))
}

/// The packed playlist behind a short link's id.
pub async fn link_data(state: &AppState, id: &str) -> AppResult<String> {
    if id.len() != 7 || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(AppError::new("not_found", "bad link id"));
    }
    let r = call(state, Method::GET, &format!("/v1/links/{id}"), None, None).await?;
    r["data"].as_str().map(str::to_string).ok_or_else(|| AppError::new("bad_response", "no link data"))
}

/// The short link's id, from `<server>/p/<id>` or `relay://link/<id>`.
pub fn short_id(link: &str) -> Option<&str> {
    short_id_at(link, URL)
}

/// The same, for the server this PC is set to use.
pub fn short_id_for<'a>(db: &crate::db::Db, link: &'a str) -> Option<&'a str> {
    short_id_at(link, configured(db).as_deref())
}

pub fn short_id_at<'a>(link: &'a str, server: Option<&str>) -> Option<&'a str> {
    let t = link.trim();
    let id = t.strip_prefix("relay://link/").or_else(|| t.strip_prefix("relay-dev://link/")).or_else(|| server.and_then(|u| t.strip_prefix(u)).and_then(|r| r.strip_prefix("/p/")))?;
    let id = id.trim_end_matches('/');
    (id.len() == 7 && id.chars().all(|c| c.is_ascii_alphanumeric())).then_some(id)
}

// ---- listen together ---------------------------------------------------------------------------

pub async fn room_create(state: &AppState, account: &str) -> AppResult<String> {
    let r = call_as(state, account, Method::POST, "/v1/rooms", None).await?;
    r["code"].as_str().map(str::to_string).ok_or_else(|| AppError::new("bad_response", "no room code"))
}

/// The WebSocket address the page opens for a room: a one-minute ticket, never the token.
pub async fn room_socket(state: &AppState, account: &str, code: &str) -> AppResult<String> {
    let code = code.trim().to_uppercase();
    if code.len() != 6 || !code.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(AppError::new("no_room", ""));
    }
    let r = call_as(state, account, Method::POST, &format!("/v1/rooms/{code}/ticket"), None).await?;
    let ticket = r["ticket"].as_str().ok_or_else(|| AppError::new("bad_response", "no ticket"))?;
    let ws = base(&state.db)?.replacen("https://", "wss://", 1).replacen("http://", "ws://", 1);
    Ok(format!("{ws}/v1/rooms/{code}/ws?ticket={}", crate::util::encode_query(ticket)))
}

// ---- install count -----------------------------------------------------------------------------

/// Once a day at most: a random id for this install and the version. Nothing about the person.
pub fn ping(state: &Arc<AppState>) {
    if !available(&state.db) {
        return;
    }
    let last: i64 = state.db.device_get("online.pinged").ok().flatten().and_then(|v| v.parse().ok()).unwrap_or(0);
    let now = crate::util::now_secs();
    if now - last < PING_EVERY_SECS {
        return;
    }
    let state = state.clone();
    tauri::async_runtime::spawn(async move {
        let id = match state.db.device_get("online.install").ok().flatten() {
            Some(id) => id,
            None => {
                let id = crate::util::uuid_v4();
                let _ = state.db.device_set("online.install", &id);
                id
            }
        };
        let mut version = state.app.package_info().version.to_string();
        if crate::is_dev() {
            version.push_str("-dev");
        }
        match call(&state, Method::POST, "/v1/ping", None, Some(json!({ "install": id, "version": version }))).await {
            Ok(_) => {
                let _ = state.db.device_set("online.pinged", &now.to_string());
            }
            Err(e) => eprintln!("install count not sent: {e}"),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usernames() {
        for ok in ["xqn7", "kolja.fan", "a_b", "Rap123"] {
            assert!(valid_username(ok), "{ok}");
        }
        for bad in ["ab", "_start", "has space", "toolong_toolong_toolong", "ümlaut", ""] {
            assert!(!valid_username(bad), "{bad}");
        }
    }

    #[test]
    fn keys_depend_on_name_and_password_not_case() {
        let a = auth_key("XQN7", "password1").unwrap();
        assert_eq!(a, auth_key("xqn7", "password1").unwrap());
        assert_ne!(a, auth_key("xqn7", "password2").unwrap());
        assert_ne!(a, hex(&sync_key("xqn7", "password1").unwrap()), "the server never gets the sync key");
        assert_eq!(a.len(), 64);
    }

    #[test]
    fn synced_library_opens_only_with_its_key() {
        let key = sync_key("xqn7", "password1").unwrap();
        let cipher = XChaCha20Poly1305::new_from_slice(&key).unwrap();
        let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
        let packed = miniz_oxide::deflate::compress_to_vec(b"{\"library\":1}", 6);
        let blob = [SYNC_MAGIC.as_slice(), nonce.as_slice(), cipher.encrypt(&nonce, packed.as_slice()).unwrap().as_slice()].concat();
        assert_eq!(open(&key, &blob).unwrap(), b"{\"library\":1}");
        let wrong = sync_key("xqn7", "password2").unwrap();
        assert_eq!(open(&wrong, &blob).unwrap_err().code, "bad_file");
    }

    #[test]
    fn the_recovery_code_opens_the_library_key_also_after_a_password_change() {
        let (old, new) = (sync_key("xqn7", "password1").unwrap(), sync_key("xqn7", "password2").unwrap());
        let wrap = wrap_key("xqn7", "ABCD-1234", &old);
        assert_eq!(unwrap_key("xqn7", "ABCD-1234", &wrap), Some(old));
        assert_ne!(unwrap_key("xqn7", "ABCD-1235", &wrap), Some(old));
        assert_eq!(unwrap_key("xqn7", "ABCD-1234", &wrap[..31]), None);
        // What the server does with the difference of the two keys.
        let moved = xor(&wrap, &xor(&old, &new));
        assert_eq!(unwrap_key("xqn7", "ABCD-1234", &moved), Some(new));
    }

    #[test]
    fn short_ids() {
        assert_eq!(short_id("relay://link/AbC2345"), Some("AbC2345"));
        assert_eq!(short_id("relay://link/bad"), None);
    }

    #[test]
    fn short_ids_of_a_server() {
        let server = Some("https://relay.example");
        assert_eq!(short_id_at("https://relay.example/p/AbC2345", server), Some("AbC2345"));
        assert_eq!(short_id_at("https://relay.example/p/AbC2345/", server), Some("AbC2345"));
        assert_eq!(short_id_at("https://other.example/p/AbC2345", server), None);
        assert_eq!(short_id_at("https://relay.example/p/short", server), None);
    }

    #[test]
    fn only_https_or_loopback_servers_are_accepted() {
        for ok in ["https://relay.example", "http://127.0.0.1:8787", "http://localhost:8787"] {
            assert!(valid_base(ok), "{ok}");
        }
        for bad in ["http://relay.example", "ftp://relay.example", "https://", "relay.example", "https:// relay.example"] {
            assert!(!valid_base(bad), "{bad}");
        }
    }

    #[test]
    fn nothing_is_shared_until_the_user_says_so() {
        let db = crate::db::Db::in_memory();
        let account = "account-1";
        // No online account yet: nothing is sent anywhere.
        assert!(!sync_on(&db, account));
        assert!(!sharing(&db, account));
        db.device_set(&user_setting(account), "xqn7").unwrap();
        assert!(!sync_on(&db, account), "the library sync is off by default");
        assert!(!sharing(&db, account), "what you play is off by default");
        set_sync(&db, account, true).unwrap();
        assert!(sync_on(&db, account));
        db.device_set(&activity_setting(account), "1").unwrap();
        assert!(sharing(&db, account));
    }
}
