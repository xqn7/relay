//! Playlist covers the user picked. The picture is kept in the library itself (as hex text, a
//! small cropped JPEG), not as a file: that way backups and Relay Online sync carry it along,
//! and deleting the playlist deletes it too.

use crate::covers::{respond, sniff};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::util::{now_secs, uuid_v4};
use rusqlite::{params, OptionalExtension};
use tauri::http::{Response, StatusCode};

pub const URL_PREFIX: &str = "http://relay.localhost/plcover/";
/// The app crops to 400×400 first, which stays far below this.
const MAX_BYTES: usize = 300 * 1024;

fn to_hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

fn from_hex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.is_ascii() {
        return None;
    }
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok()).collect()
}

/// Sets (or with None, removes) the picked cover of one of this account's playlists.
pub fn set(db: &Db, account: &str, playlist: &str, image: Option<&[u8]>) -> AppResult<()> {
    if let Some(bytes) = image {
        if bytes.len() > MAX_BYTES {
            return Err(AppError::new("too_large", "image is too large"));
        }
        if !matches!(sniff(bytes), Some("image/jpeg" | "image/png" | "image/webp")) {
            return Err(AppError::new("bad_file", "not a supported image"));
        }
    }
    db.transaction(|c| {
        let mine = c
            .query_row("SELECT 1 FROM playlists WHERE id=?1 AND account_id=?2 AND deleted_at IS NULL", params![playlist, account], |_| Ok(()))
            .optional()?;
        if mine.is_none() {
            return Err(AppError::new("not_found", "playlist not found"));
        }
        match image {
            // A new version each time, so the page never shows the old picture from its cache.
            Some(bytes) => c.execute(
                "INSERT OR REPLACE INTO playlist_covers(playlist_id,account_id,version,image,updated_at) VALUES(?1,?2,?3,?4,?5)",
                params![playlist, account, uuid_v4(), to_hex(bytes), now_secs()],
            )?,
            None => c.execute("DELETE FROM playlist_covers WHERE playlist_id=?1", [playlist])?,
        };
        Ok(())
    })
}

/// The picture behind a cover URL's `<playlist id>?v=…` part.
pub fn read(db: &Db, rest: &str) -> AppResult<Option<Vec<u8>>> {
    let id = rest.split('?').next().unwrap_or(rest);
    let image: Option<String> = db.with(|c| c.query_row("SELECT image FROM playlist_covers WHERE playlist_id=?1", [id], |r| r.get(0)).optional())?;
    Ok(image.as_deref().and_then(from_hex))
}

pub fn serve(db: &Db, path: &str) -> Response<Vec<u8>> {
    let found = read(db, path.trim_start_matches("/plcover/")).ok().flatten();
    match found.and_then(|b| sniff(&b).map(|m| (m, b))) {
        Some((mime, bytes)) => respond(StatusCode::OK, mime, bytes),
        None => respond(StatusCode::NOT_FOUND, "text/plain", b"no cover".to_vec()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{accounts, backup, library};

    const JPEG: [u8; 7] = [0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3];

    fn cover_of(db: &Db, account: &str) -> Option<String> {
        library::overview(db, account).unwrap().playlists[0].cover.clone()
    }

    #[test]
    fn a_picked_cover_shows_changes_and_goes() {
        let db = Db::in_memory();
        let me = accounts::create(&db, "me@example.com", "longenough", true).unwrap().account.id;
        let list = library::create_playlist(&db, &me, "Mine", None).unwrap();
        assert_eq!(set(&db, &me, &list, Some(b"nope")).unwrap_err().code, "bad_file");
        assert_eq!(set(&db, "someone else", &list, Some(&JPEG)).unwrap_err().code, "not_found");
        set(&db, &me, &list, Some(&JPEG)).unwrap();
        let first = cover_of(&db, &me).unwrap();
        let rest = first.strip_prefix(URL_PREFIX).unwrap();
        assert_eq!(read(&db, rest).unwrap().as_deref(), Some(&JPEG[..]));
        set(&db, &me, &list, Some(&JPEG)).unwrap();
        assert_ne!(cover_of(&db, &me).unwrap(), first, "a new picture gets a new address");
        set(&db, &me, &list, None).unwrap();
        assert_eq!(cover_of(&db, &me), None);
    }

    #[test]
    fn a_backup_carries_the_cover() {
        let db = Db::in_memory();
        let me = accounts::create(&db, "me@example.com", "longenough", true).unwrap().account.id;
        let list = library::create_playlist(&db, &me, "Mine", None).unwrap();
        set(&db, &me, &list, Some(&JPEG)).unwrap();
        for saved in [backup::export(&db).unwrap(), backup::export_account(&db, &me).unwrap()] {
            let other = Db::in_memory();
            backup::restore(&other, &saved).unwrap();
            assert_eq!(read(&other, &list).unwrap().as_deref(), Some(&JPEG[..]));
        }
    }

    #[test]
    fn broken_hex_is_no_picture() {
        assert_eq!(from_hex("ffd8").as_deref(), Some(&[0xFF, 0xD8][..]));
        assert!(from_hex("ffd").is_none() && from_hex("zz").is_none() && from_hex("éé").is_none());
    }
}
