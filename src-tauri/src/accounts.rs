//! Local accounts: a name + password, Argon2id hashes, one-time recovery key. Nothing leaves the PC.

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::util::{now_secs, random_bytes, uuid_v4};
use argon2::password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use rusqlite::{params, OptionalExtension};
use serde::Serialize;

const SIGNED_IN_KEY: &str = "signed_in_account";
const MIN_PASSWORD: usize = 8;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub email: String,
    pub display_name: String,
    /// Profile picture and banner, as app URLs.
    pub avatar: Option<String>,
    pub banner: Option<String>,
}

const ACCOUNT_COLS: &str = "id,email,display_name,avatar_path,banner_path";

fn account_row(r: &rusqlite::Row) -> rusqlite::Result<Account> {
    let url = |file: Option<String>| file.map(|f| crate::profile::file_url(&f));
    Ok(Account { id: r.get(0)?, email: r.get(1)?, display_name: r.get(2)?, avatar: url(r.get(3)?), banner: url(r.get(4)?) })
}

pub fn by_id(db: &Db, id: &str) -> AppResult<Option<Account>> {
    db.with(|c| c.query_row(&format!("SELECT {ACCOUNT_COLS} FROM accounts WHERE id=?1"), [id], account_row).optional())
}

/// The account signed in with this name, if this PC knows it.
pub fn by_name(db: &Db, name: &str) -> AppResult<Option<Account>> {
    db.with(|c| c.query_row(&format!("SELECT {ACCOUNT_COLS} FROM accounts WHERE email=?1"), [&normalize_name(name)], account_row).optional())
}

/// For an account restored from the cloud after a password reset: this PC gets the new
/// password directly (the recovery code that authorized the reset proved it).
pub fn set_password(db: &Db, account_id: &str, password: &str) -> AppResult<()> {
    validate_password(password)?;
    let pw_hash = hash(password)?;
    db.with(|c| c.execute("UPDATE accounts SET password_hash=?1, updated_at=?2 WHERE id=?3", params![pw_hash, now_secs(), account_id]))?;
    Ok(())
}

/// Puts a recovery code on an account that has none (a fresh account on a new PC), or
/// replaces it. The old one stops working.
pub fn set_recovery_key(db: &Db, account_id: &str, code: &str) -> AppResult<()> {
    let rk_hash = hash(&normalize_recovery_key(code))?;
    db.with(|c| c.execute("UPDATE accounts SET recovery_hash=?1, updated_at=?2 WHERE id=?3", params![rk_hash, now_secs(), account_id]))?;
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Created {
    pub account: Account,
    pub recovery_key: String,
}

fn hash(secret: &str) -> AppResult<String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(secret.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| AppError::new("internal", e.to_string()))
}

fn verify(secret: &str, stored: &str) -> bool {
    PasswordHash::new(stored).is_ok_and(|h| Argon2::default().verify_password(secret.as_bytes(), &h).is_ok())
}

pub fn normalize_name(name: &str) -> String {
    name.trim().to_lowercase()
}

/// Deliberately loose: the name is only what the user types to sign in, so anything
/// without spaces works.
pub fn is_valid_name(name: &str) -> bool {
    !name.is_empty() && name.chars().count() <= 64 && !name.contains(char::is_whitespace)
}

/// 20 characters from an unambiguous alphabet, grouped for reading aloud / writing down.
pub fn new_recovery_key() -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let bytes = random_bytes::<20>();
    let chars: Vec<char> = bytes.iter().map(|b| ALPHABET[(*b as usize) % ALPHABET.len()] as char).collect();
    chars.chunks(4).map(|c| c.iter().collect::<String>()).collect::<Vec<_>>().join("-")
}

fn normalize_recovery_key(key: &str) -> String {
    key.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_uppercase()).collect()
}

fn validate_password(password: &str) -> AppResult<()> {
    if password.chars().count() < MIN_PASSWORD {
        return Err(AppError::new("password_too_short", ""));
    }
    Ok(())
}

pub fn create(db: &Db, name: &str, password: &str, keep_signed_in: bool) -> AppResult<Created> {
    let name = normalize_name(name);
    if !is_valid_name(&name) {
        return Err(AppError::new("invalid_name", ""));
    }
    validate_password(password)?;
    // The `email` column keeps its name for older databases: it holds the sign-in name.
    let exists: bool =
        db.with(|c| c.query_row("SELECT 1 FROM accounts WHERE email=?1", [&name], |_| Ok(true)).optional())?.is_some();
    if exists {
        return Err(AppError::new("name_taken", ""));
    }
    let recovery_key = new_recovery_key();
    let account = Account { id: uuid_v4(), display_name: name.clone(), email: name, avatar: None, banner: None };
    let (pw_hash, rk_hash) = (hash(password)?, hash(&normalize_recovery_key(&recovery_key))?);
    let now = now_secs();
    db.with(|c| {
        c.execute(
            "INSERT INTO accounts(id,email,password_hash,recovery_hash,display_name,created_at,updated_at)
             VALUES(?1,?2,?3,?4,?5,?6,?6)",
            params![account.id, account.email, pw_hash, rk_hash, account.display_name, now],
        )
    })?;
    remember(db, &account, keep_signed_in)?;
    Ok(Created { account, recovery_key })
}

pub fn sign_in(db: &Db, name: &str, password: &str, keep_signed_in: bool) -> AppResult<Account> {
    let name = normalize_name(name);
    let row: Option<(Account, String)> = db.with(|c| {
        c.query_row(
            &format!("SELECT {ACCOUNT_COLS},password_hash FROM accounts WHERE email=?1"),
            [&name],
            |r| Ok((account_row(r)?, r.get(5)?)),
        )
        .optional()
    })?;
    let Some((account, stored)) = row else {
        return Err(AppError::new("no_account", ""));
    };
    if !verify(password, &stored) {
        return Err(AppError::new("wrong_password", ""));
    }
    remember(db, &account, keep_signed_in)?;
    Ok(account)
}

/// A forgotten password, reset with the recovery code. The code is spent here: `new_code`
/// replaces it (the same code goes to the server when the account is linked there).
pub fn reset_password(db: &Db, name: &str, recovery_key: &str, new_password: &str, new_code: &str) -> AppResult<Account> {
    let name = normalize_name(name);
    validate_password(new_password)?;
    let row: Option<(Account, String)> = db.with(|c| {
        c.query_row(
            &format!("SELECT {ACCOUNT_COLS},recovery_hash FROM accounts WHERE email=?1"),
            [&name],
            |r| Ok((account_row(r)?, r.get(5)?)),
        )
        .optional()
    })?;
    let Some((account, stored)) = row else {
        return Err(AppError::new("no_account", ""));
    };
    if !verify(&normalize_recovery_key(recovery_key), &stored) {
        return Err(AppError::new("wrong_recovery_key", ""));
    }
    let (pw_hash, rk_hash) = (hash(new_password)?, hash(&normalize_recovery_key(new_code))?);
    db.with(|c| {
        c.execute(
            "UPDATE accounts SET password_hash=?1,recovery_hash=?2,updated_at=?3 WHERE id=?4",
            params![pw_hash, rk_hash, now_secs(), account.id],
        )
    })?;
    remember(db, &account, true)?;
    Ok(account)
}

/// The stored password and recovery hashes of a signed-in account.
fn secrets_of(db: &Db, account_id: &str) -> AppResult<(String, String)> {
    db.with(|c| c.query_row("SELECT password_hash,recovery_hash FROM accounts WHERE id=?1", [account_id], |r| Ok((r.get(0)?, r.get(1)?))).optional())?
        .ok_or_else(|| AppError::new("no_account", ""))
}

/// Confirms the signed-in account's password (before changing the app lock).
pub fn check_password(db: &Db, account_id: &str, password: &str) -> AppResult<()> {
    let (stored, _) = secrets_of(db, account_id)?;
    if verify(password, &stored) {
        Ok(())
    } else {
        Err(AppError::new("wrong_password", ""))
    }
}

/// The same slow hash as passwords, for the app lock PIN.
pub fn hash_secret(secret: &str) -> AppResult<String> {
    hash(secret)
}

pub fn matches_secret(secret: &str, stored: &str) -> bool {
    verify(secret, stored)
}

/// Settings → Account: a new password, after the current one is confirmed.
pub fn change_password(db: &Db, account_id: &str, current: &str, new_password: &str) -> AppResult<()> {
    let (stored, _) = secrets_of(db, account_id)?;
    if !verify(current, &stored) {
        return Err(AppError::new("wrong_password", ""));
    }
    validate_password(new_password)?;
    let pw_hash = hash(new_password)?;
    db.with(|c| c.execute("UPDATE accounts SET password_hash=?1, updated_at=?2 WHERE id=?3", params![pw_hash, now_secs(), account_id]))?;
    Ok(())
}

/// Settings → Account: a new recovery key (the old one stops working), after the password is
/// confirmed, so someone at an unlocked PC can't take over the account with it.
pub fn renew_recovery_key(db: &Db, account_id: &str, password: &str) -> AppResult<String> {
    let (stored, _) = secrets_of(db, account_id)?;
    if !verify(password, &stored) {
        return Err(AppError::new("wrong_password", ""));
    }
    let key = new_recovery_key();
    let rk_hash = hash(&normalize_recovery_key(&key))?;
    db.with(|c| c.execute("UPDATE accounts SET recovery_hash=?1, updated_at=?2 WHERE id=?3", params![rk_hash, now_secs(), account_id]))?;
    Ok(key)
}

/// Only the account id is remembered: the DB already lives in the user's own profile folder,
/// so a separate session token would protect nothing extra.
fn remember(db: &Db, account: &Account, keep: bool) -> AppResult<()> {
    if keep {
        db.device_set(SIGNED_IN_KEY, &account.id)
    } else {
        db.device_delete(SIGNED_IN_KEY)
    }
}

/// Keeps an account signed in on this PC (after restoring it from Relay Online).
pub fn remember_signed_in(db: &Db, id: &str) -> AppResult<()> {
    db.device_set(SIGNED_IN_KEY, id)
}

pub fn remembered(db: &Db) -> AppResult<Option<Account>> {
    let Some(id) = db.device_get(SIGNED_IN_KEY)? else { return Ok(None) };
    by_id(db, &id)
}

pub fn sign_out(db: &Db) -> AppResult<()> {
    db.device_delete(SIGNED_IN_KEY)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn name_validation() {
        assert!(is_valid_name("sam"));
        assert!(!is_valid_name("sa m"));
        assert!(!is_valid_name(""));
        assert!(!is_valid_name(&"x".repeat(65)));
    }

    #[test]
    fn account_lifecycle() {
        let db = Db::in_memory();
        let created = create(&db, "  Sam ", "longenough", true).unwrap();
        assert_eq!(created.account.email, "sam");
        assert_eq!(created.recovery_key.len(), 24);
        assert_eq!(remembered(&db).unwrap().unwrap().id, created.account.id);

        assert_eq!(create(&db, "sam", "longenough", true).unwrap_err().code, "name_taken");
        assert_eq!(create(&db, "x@y.com", "longenough", true).is_ok(), true);
        assert_eq!(create(&db, "other", "short", true).unwrap_err().code, "password_too_short");
        assert_eq!(sign_in(&db, "sam", "wrong-pass", true).unwrap_err().code, "wrong_password");
        assert_eq!(sign_in(&db, "who", "whatever1", true).unwrap_err().code, "no_account");

        sign_out(&db).unwrap();
        assert!(remembered(&db).unwrap().is_none());
        sign_in(&db, "SAM", "longenough", false).unwrap();
        assert!(remembered(&db).unwrap().is_none());

        let key = created.recovery_key.to_lowercase().replace('-', " ");
        assert_eq!(reset_password(&db, "sam", "AAAA", "newpassword", "NEW-CODE-1234-5678-ABCD").unwrap_err().code, "wrong_recovery_key");
        reset_password(&db, "sam", &key, "newpassword", "NEW-CODE-1234-5678-ABCD").unwrap();
        sign_in(&db, "sam", "newpassword", true).unwrap();
        // The old code is spent: the new one is the only one in town.
        assert_eq!(reset_password(&db, "sam", &key, "again12345", "NEW-CODE-1234-5678-ABCD").unwrap_err().code, "wrong_recovery_key");
        reset_password(&db, "sam", "NEW-CODE-1234-5678-ABCD", "again12345", "NEXT-CODE-1234-5678-ABCD").unwrap();
        sign_in(&db, "sam", "again12345", true).unwrap();
    }
}
