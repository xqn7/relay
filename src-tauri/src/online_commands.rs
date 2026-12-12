//! Commands for Relay Online (see online.rs): the account, friends, sync and rooms.

use crate::commands::{current, St};
use crate::error::{AppError, AppResult};
use crate::online::{self, Friends, Status};
use serde::Serialize;

/// Whether Relay Online is there at all. Works signed out: the sign-in screen asks for it.
#[tauri::command]
pub fn online_available(state: St) -> bool {
    online::available(&state.db)
}

/// The address of the server in use, and the one this build knows.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Server {
    current: Option<String>,
    build: Option<String>,
}

#[tauri::command]
pub fn online_server(state: St) -> Server {
    Server { current: online::configured(&state.db), build: online::build_address() }
}

/// Points Relay at a server of the user's own (or back to the one this build knows).
#[tauri::command]
pub fn online_server_set(state: St, url: Option<String>) -> AppResult<()> {
    online::set_address(&state, url.as_deref())?;
    // A server that just appeared finishes whatever sign-up saved for it.
    if online::available(&state.db) {
        let s = state.inner().clone();
        tauri::async_runtime::spawn(async move { online::finish_all(s).await });
    }
    Ok(())
}

#[tauri::command]
pub fn online_status(state: St) -> AppResult<Status> {
    Ok(online::status(&state, &current(&state)?.id))
}

/// Whether a username is free (the sign-up form asks as it's typed).
#[tauri::command]
pub async fn online_username_free(state: St<'_>, username: String) -> AppResult<bool> {
    online::username_free(&state, &username).await
}

/// Settings → Account: create the online account for an account made before Relay Online.
/// The Relay password is confirmed first and becomes the online password too.
#[tauri::command]
pub async fn online_register(state: St<'_>, username: String, password: String) -> AppResult<String> {
    let id = current(&state)?.id;
    check_password(&state, &id, &password).await?;
    let name = online::register(&state, &id, &username, &password, None).await?;
    online::sync_soon(state.inner(), &id);
    Ok(name)
}

/// Finishes the online account with the password typed here, for an account made before
/// the two were linked: the name comes from sign-up, or from the email prefix.
#[tauri::command]
pub async fn online_finish(state: St<'_>, password: String) -> AppResult<String> {
    let account = current(&state)?;
    let id = account.id;
    check_password(&state, &id, &password).await?;
    let name = match online::pending(&state.db, &id) {
        Some(n) => n,
        None => online::derived_name(&account.display_name).ok_or_else(|| AppError::new("bad_username", ""))?,
    };
    online::register(&state, &id, &name, &password, None).await?;
    online::clear_pending(state.inner(), &id);
    online::sync_soon(state.inner(), &id);
    Ok(name)
}

/// Settings → Account: link an online account that already exists (another PC made it).
#[tauri::command]
pub async fn online_sign_in(state: St<'_>, username: String, password: String) -> AppResult<String> {
    let id = current(&state)?.id;
    online::sign_in(&state, &id, &username, &password).await
}

#[tauri::command]
pub async fn online_sign_out(state: St<'_>) -> AppResult<()> {
    let id = current(&state)?.id;
    online::sign_out(&state, &id).await;
    Ok(())
}

/// Deletes the online account with friends, activity and the synced library. The Relay
/// password is confirmed first. Nothing on this PC is touched.
#[tauri::command]
pub async fn online_delete(state: St<'_>, password: String) -> AppResult<()> {
    let id = current(&state)?.id;
    check_password(&state, &id, &password).await?;
    online::delete_account(&state, &id).await
}

async fn check_password(state: &St<'_>, account: &str, password: &str) -> AppResult<()> {
    let (db, account, password) = (state.db.clone(), account.to_string(), password.to_string());
    tokio::task::spawn_blocking(move || crate::accounts::check_password(&db, &account, &password))
        .await
        .map_err(|e| AppError::new("internal", e.to_string()))?
}

#[tauri::command]
pub async fn online_activity_on(state: St<'_>) -> AppResult<bool> {
    online::activity_on(&state, &current(&state)?.id).await
}

#[tauri::command]
pub async fn online_set_activity(state: St<'_>, on: bool) -> AppResult<()> {
    let id = current(&state)?.id;
    online::set_activity_on(&state, &id, on).await?;
    if on {
        online::on_playback(state.inner());
    }
    Ok(())
}

#[tauri::command]
pub async fn online_friends(state: St<'_>) -> AppResult<Friends> {
    online::friends(&state, &current(&state)?.id).await
}

/// "add", "accept" or "remove".
#[tauri::command]
pub async fn online_friend(state: St<'_>, action: String, username: String) -> AppResult<()> {
    online::friend_action(&state, &current(&state)?.id, &action, &username).await
}

/// Sends the song to a friend. The track arrives as the page's JSON and is forwarded as-is.
#[tauri::command]
pub async fn online_share_send(state: St<'_>, username: String, track: serde_json::Value) -> AppResult<()> {
    online::share_send(&state, &current(&state)?.id, &username, &track).await
}

#[tauri::command]
pub async fn online_shares(state: St<'_>) -> AppResult<serde_json::Value> {
    online::shares(&state, &current(&state)?.id).await
}

#[tauri::command]
pub async fn online_shares_clear(state: St<'_>) -> AppResult<()> {
    online::shares_clear(&state, &current(&state)?.id).await
}

/// The most played artists of this account, or of a friend when a name is given.
#[tauri::command]
pub async fn online_taste(state: St<'_>, username: Option<String>) -> AppResult<serde_json::Value> {
    online::taste(&state, &current(&state)?.id, username.as_deref()).await
}

/// Opens one of this account's playlists to a friend: both build it from now on.
#[tauri::command]
pub async fn online_collab_share(state: St<'_>, playlist_id: String, username: String) -> AppResult<()> {
    online::collab_share(&state, &current(&state)?.id, &playlist_id, &username).await
}

/// Reads every shared playlist and makes the local copies match.
#[tauri::command]
pub async fn online_collab_sync(state: St<'_>) -> AppResult<serde_json::Value> {
    online::collab_sync(&state, &current(&state)?.id).await
}

/// Ends one shared playlist (the local copies keep their songs).
#[tauri::command]
pub async fn online_collab_leave(state: St<'_>, server_id: u64) -> AppResult<()> {
    online::collab_leave(&state, &current(&state)?.id, server_id).await
}

/// The address the page connects to for live pushes (a one-minute ticket).
#[tauri::command]
pub async fn online_events_socket(state: St<'_>) -> AppResult<String> {
    online::events_socket(&state, &current(&state)?.id).await
}

#[tauri::command]
pub async fn online_set_sync(state: St<'_>, on: bool) -> AppResult<()> {
    let id = current(&state)?.id;
    online::set_sync(&state.db, &id, on)?;
    if on {
        online::sync_soon(state.inner(), &id);
    }
    Ok(())
}

/// "Sync now": uploads the library at once. Returns when it was saved (seconds).
#[tauri::command]
pub async fn online_sync_now(state: St<'_>) -> AppResult<i64> {
    online::upload(&state, &current(&state)?.id).await
}

#[tauri::command]
pub async fn online_room_create(state: St<'_>) -> AppResult<String> {
    online::room_create(&state, &current(&state)?.id).await
}

/// The address the page connects to for a room (with a one-minute ticket).
#[tauri::command]
pub async fn online_room_socket(state: St<'_>, code: String) -> AppResult<String> {
    online::room_socket(&state, &current(&state)?.id, &code).await
}

/// The room this account is in now (None when it left), shown to friends so they can join.
#[tauri::command]
pub fn online_room_set(state: St, code: Option<String>) {
    let code = code.map(|c| c.trim().to_uppercase()).filter(|c| c.len() == 6 && c.chars().all(|ch| ch.is_ascii_alphanumeric()));
    online::set_room(state.inner(), code);
}
