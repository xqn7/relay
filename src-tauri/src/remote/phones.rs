//! Which phones may use the remote. A phone trades a one-time code for a token; only the
//! token's hash is stored here.

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::util::{hex_lower, now_secs, random_bytes, uuid_v4};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

const KEY: &str = "remote.phones";
pub const CODE_LIFE: Duration = Duration::from_secs(5 * 60);
/// After this many wrong tries the code is thrown away.
const MAX_TRIES: u32 = 5;
const MAX_PHONES: usize = 20;
/// No 0/O or 1/I/L: the code can also be typed. 32 of them, so a byte maps evenly.
const LETTERS: &[u8; 32] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789+";
const CODE_LEN: usize = 8;

pub struct Pairing {
    pub code: String,
    account: String,
    made: Instant,
    tries: u32,
}

impl Pairing {
    pub fn new(account: &str) -> Self {
        // '+' only fills the alphabet up to 32; codes with it are drawn again.
        let code = loop {
            let code: String = random_bytes::<CODE_LEN>().iter().map(|b| LETTERS[(b & 31) as usize] as char).collect();
            if !code.contains('+') {
                break code;
            }
        };
        Self { code, account: account.into(), made: Instant::now(), tries: 0 }
    }

    /// The account this code opens, if it's right. The caller drops the code when it's used
    /// or when no tries are left.
    pub fn check(&mut self, code: &str) -> AppResult<String> {
        if self.made.elapsed() > CODE_LIFE || self.tries >= MAX_TRIES {
            return Err(AppError::new("code_expired", ""));
        }
        self.tries += 1;
        let typed: String = code.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_uppercase()).collect();
        if hash(&typed) != hash(&self.code) {
            return Err(AppError::new("wrong_code", ""));
        }
        Ok(self.account.clone())
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Stored {
    id: String,
    account: String,
    name: String,
    hash: String,
    added: i64,
}

/// A paired phone as Settings shows it.
#[derive(Debug, Serialize)]
pub struct Phone {
    pub id: String,
    pub name: String,
    pub added: i64,
}

fn hash(token: &str) -> String {
    hex_lower(&Sha256::digest(token.as_bytes()))
}

fn load(db: &Db) -> AppResult<Vec<Stored>> {
    Ok(db.device_get(KEY)?.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default())
}

fn save(db: &Db, phones: &[Stored]) -> AppResult<()> {
    db.device_set(KEY, &serde_json::to_string(phones)?)
}

/// Pairs a phone and returns its token, which is not kept.
pub fn add(db: &Db, account: &str, name: &str) -> AppResult<String> {
    let mut phones = load(db)?;
    if phones.len() >= MAX_PHONES {
        return Err(AppError::new("too_many", ""));
    }
    let token = hex_lower(&random_bytes::<32>());
    let name: String = name.chars().filter(|c| !c.is_control()).take(40).collect();
    let name = if name.trim().is_empty() { "Phone".to_string() } else { name.trim().to_string() };
    phones.push(Stored { id: uuid_v4(), account: account.into(), name, hash: hash(&token), added: now_secs() });
    save(db, &phones)?;
    Ok(token)
}

/// The phone and account a token belongs to.
pub fn find(db: &Db, token: &str) -> AppResult<Option<(String, String)>> {
    let wanted = hash(token);
    Ok(load(db)?.into_iter().find(|p| p.hash == wanted).map(|p| (p.id, p.account)))
}

pub fn list(db: &Db, account: &str) -> AppResult<Vec<Phone>> {
    Ok(load(db)?.into_iter().filter(|p| p.account == account).map(|p| Phone { id: p.id, name: p.name, added: p.added }).collect())
}

pub fn remove(db: &Db, account: &str, id: &str) -> AppResult<()> {
    let mut phones = load(db)?;
    phones.retain(|p| p.id != id || p.account != account);
    save(db, &phones)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_code_works_as_typed_but_not_forever() {
        let mut p = Pairing::new("me");
        assert_eq!(p.code.len(), CODE_LEN);
        assert_eq!(p.check("nope").unwrap_err().code, "wrong_code");
        let typed = format!("{} {}", p.code[..4].to_lowercase(), &p.code[4..]);
        assert_eq!(p.check(&typed).unwrap(), "me");
        for _ in 0..MAX_TRIES {
            let _ = p.check("nope");
        }
        let right = p.code.clone();
        assert_eq!(p.check(&right).unwrap_err().code, "code_expired", "guessing burns the code");
    }

    #[test]
    fn a_removed_phone_is_out() {
        let db = Db::in_memory();
        let token = add(&db, "me", "  Pixel\n ").unwrap();
        let (id, account) = find(&db, &token).unwrap().unwrap();
        assert_eq!(account, "me");
        assert_eq!(list(&db, "me").unwrap()[0].name, "Pixel");
        assert!(list(&db, "other").unwrap().is_empty());
        assert!(find(&db, "guess").unwrap().is_none());
        assert!(!db.device_get(KEY).unwrap().unwrap().contains(&token), "the token itself is never stored");
        remove(&db, "other", &id).unwrap();
        assert!(find(&db, &token).unwrap().is_some());
        remove(&db, "me", &id).unwrap();
        assert!(find(&db, &token).unwrap().is_none());
    }
}
