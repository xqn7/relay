// Relay Online. Relay talks to this from its backend (never from the page, except a room's
// WebSocket, which uses a short-lived ticket instead of the account's token).
//
// Passwords never arrive here: Relay derives a key from the password with Argon2 on the
// user's PC and sends that; the server keeps only its SHA-256. Synced libraries are
// encrypted on the PC with a second key from the same password, so they can't be read here.

import { Room } from "./room.js";
import { Events } from "./events.js";
import { sharePage, adminPage } from "./pages.js";

export { Room, Events };

const USERNAME = /^[a-z0-9][a-z0-9_.]{2,19}$/;
const SESSION_IDLE_MS = 180 * 24 * 3600 * 1000;
const LOCK_AFTER = 8;
const LOCK_MS = 10 * 60 * 1000;
const MAX_SYNC_BYTES = 10 * 1024 * 1024;
const MAX_LINK_BYTES = 64 * 1024;
const MAX_JSON_BODY_BYTES = 128 * 1024;
const TICKET_MS = 60 * 1000;
/** A song counts as "listening now" until it would have ended, plus this. */
const NOW_GRACE_MS = 60 * 1000;
/** A short link is good for a month. */
const LINK_LIFE_MS = 30 * 24 * 3600 * 1000;
/** Open endpoints: how often one address may use them. */
const LIMIT_LINKS = { count: 30, windowMs: 3600 * 1000 };
const LIMIT_PING = { count: 4, windowMs: 24 * 3600 * 1000 };
const LIMIT_AVAILABLE = { count: 60, windowMs: 60 * 1000 };
const LIMIT_AUTH = { count: 20, windowMs: 15 * 60 * 1000 };
const LIMIT_ADMIN = { count: 10, windowMs: 5 * 60 * 1000 };
const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const CLEANUP_KEY = "maintenance.last_cleanup";

export default {
  async fetch(request, env) {
    const web = webHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: web ? 204 : 404, headers: web ?? {} });
    const response = await answer(request, env);
    for (const [name, value] of Object.entries(web ?? {})) response.headers.set(name, value);
    return response;
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(cleanup(env).catch((error) => console.error("scheduled cleanup failed", error)));
  },
};

async function answer(request, env) {
  try {
    return await route(request, env);
  } catch (e) {
    if (e instanceof Answer) return e.response;
    console.error(e);
    return json({ error: "internal" }, 500);
  }
}

/** The web player's address, and all it may use from a browser: signing in and out, and
 * reading the encrypted library. Every other page and endpoint stays closed to browsers. */
const WEB_ORIGIN = "https://xqn7.github.io";
const WEB_PATHS = { "/v1/account/login": "POST", "/v1/account/logout": "POST", "/v1/sync": "GET" };

function webHeaders(request, env) {
  const method = WEB_PATHS[new URL(request.url).pathname];
  const asked = request.method === "OPTIONS" ? request.headers.get("access-control-request-method") : request.method;
  const origin = request.headers.get("origin");
  if (!method || asked !== method || !origin || origin !== (env.WEB_ORIGIN || WEB_ORIGIN)) return null;
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": method,
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "86400",
    vary: "origin",
  };
}

class Answer extends Error {
  constructor(response) {
    super("answer");
    this.response = response;
  }
}
const fail = (code, status = 400) => {
  throw new Answer(json({ error: code }, status));
};

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
}

async function readLimitedBody(request, maxBytes) {
  const length = Number(request.headers.get("content-length"));
  if (length > maxBytes) fail("too_large", 413);
  if (!request.body) fail("bad_request");
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      fail("too_large", 413);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function body(request) {
  const bytes = await readLimitedBody(request, MAX_JSON_BODY_BYTES);
  let value;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    fail("bad_request");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("bad_request");
  return value;
}

const text = (v, max) => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);

async function sha256(s) {
  const bytes = typeof s === "string" ? new TextEncoder().encode(s) : s;
  return hex(await crypto.subtle.digest("SHA-256", bytes));
}
const xorHex = (a, b) => [...a].map((c, i) => (parseInt(c, 16) ^ parseInt(b[i], 16)).toString(16)).join("");
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/**
 * Keeps one key (an address or an install id) inside a limit: how often it may use an open
 * endpoint. The row is reset when its window is over, so the table stays small.
 */
async function rateLimited(env, key, limit) {
  const now = Date.now();
  const resetAt = now + limit.windowMs;
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits(key,hits,reset_at) VALUES(?1,1,?2)
     ON CONFLICT(key) DO UPDATE SET
       hits=CASE WHEN rate_limits.reset_at<=?3 THEN 1 ELSE rate_limits.hits+1 END,
       reset_at=CASE WHEN rate_limits.reset_at<=?3 THEN excluded.reset_at ELSE rate_limits.reset_at END
     RETURNING hits`,
  ).bind(key, resetAt, now).first();
  return !row || row.hits > limit.count;
}

async function cleanup(env) {
  const now = Date.now();
  const last = await env.DB.prepare("SELECT value FROM maintenance WHERE key=?").bind(CLEANUP_KEY).first();
  if (last && now - Number(last.value) < CLEANUP_INTERVAL_MS) return;
  const cutoff = now - SESSION_IDLE_MS;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE last_seen<?").bind(cutoff),
    env.DB.prepare("DELETE FROM rooms WHERE created_at<?").bind(now - 24 * 60 * 60 * 1000),
    env.DB.prepare("DELETE FROM rate_limits WHERE reset_at<?").bind(now),
    env.DB.prepare("DELETE FROM links WHERE expires_at>0 AND expires_at<?").bind(now),
    env.DB.prepare("INSERT INTO maintenance(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(CLEANUP_KEY, String(now)),
  ]);
}

/** The address the request came from, for the rate limits. */
function addressOf(request) {
  return request.headers.get("cf-connecting-ip") || "unknown";
}

function randomId(len, alphabet = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789") {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
}

function base64url(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

// ---- routing --------------------------------------------------------------------------------

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const m = request.method;

  if (m === "GET" && path === "/") return json({ name: "Relay Online", ok: true });
  if (m === "GET" && path.startsWith("/p/")) return sharePage(env, path.slice(3));
  if (m === "GET" && path === "/admin") return adminPage();
  if (m === "GET" && path === "/admin/stats") return adminStats(request, env);

  if (m === "POST" && path === "/v1/ping") return ping(request, env);
  if (m === "GET" && path === "/v1/account/available") return available(request, env, url);
  if (m === "POST" && path === "/v1/account/register") return register(request, env);
  if (m === "POST" && path === "/v1/account/login") return login(request, env);
  if (m === "POST" && path === "/v1/account/reset") return resetPassword(request, env);
  if (m === "POST" && path === "/v1/links") return createLink(request, env);
  if (m === "GET" && path.startsWith("/v1/links/")) return readLink(env, path.slice(10));
  if (m === "GET" && /^\/v1\/rooms\/[A-Z0-9]{6}\/ws$/.test(path)) return joinRoom(request, env, path.split("/")[3], url.searchParams.get("ticket"));
  if (m === "GET" && path === "/v1/events/ws") return joinEvents(request, env, url.searchParams.get("ticket"));

  // Everything below needs a signed-in account.
  const user = await signedIn(request, env);
  if (m === "POST" && path === "/v1/account/logout") return logout(request, env);
  if (m === "POST" && path === "/v1/account/password") return changePassword(request, env, user);
  if (m === "PUT" && path === "/v1/account/recovery") return setRecovery(request, env, user);
  if (m === "DELETE" && path === "/v1/account") return deleteAccount(env, user);
  if (m === "GET" && path === "/v1/account") return json({ username: user.display, activityOn: !!user.activity_on });
  if (m === "PUT" && path === "/v1/account/settings") return settings(request, env, user);
  if (m === "GET" && path === "/v1/friends") return friends(env, user);
  if (m === "POST" && path === "/v1/friends/request") return requestFriend(request, env, user);
  if (m === "POST" && path === "/v1/friends/accept") return acceptFriend(request, env, user);
  if (m === "POST" && path === "/v1/friends/remove") return removeFriend(request, env, user);
  if (m === "PUT" && path === "/v1/activity") return putActivity(request, env, user);
  if (m === "DELETE" && path === "/v1/activity") return clearActivity(env, user);
  if (m === "PUT" && path === "/v1/sync") return putSync(request, env, user);
  if (m === "GET" && path === "/v1/sync") return getSync(env, user);
  if (m === "POST" && path === "/v1/share") return shareTrack(request, env, user);
  if (m === "GET" && path === "/v1/shares") return listShares(env, user);
  if (m === "DELETE" && path === "/v1/shares") return clearShares(env, user);
  if (m === "GET" && path === "/v1/taste") return tasteTop(env, user.id);
  if (m === "GET" && /^\/v1\/taste\/[^/]+$/.test(path)) return tasteFriend(env, user, path.split("/")[3]);
  if (m === "POST" && path === "/v1/playlists/collab") return collabShare(request, env, user);
  if (m === "GET" && path === "/v1/playlists/collab") return collabList(env, user);
  if (m === "PUT" && /^\/v1\/playlists\/collab\/\d+$/.test(path)) return collabUpdate(request, env, user, path.split("/")[4]);
  if (m === "DELETE" && /^\/v1\/playlists\/collab\/\d+$/.test(path)) return collabRemove(env, user, path.split("/")[4]);
  if (m === "POST" && path === "/v1/events/ticket") return eventsTicket(env, user);
  if (m === "POST" && path === "/v1/rooms") return createRoom(env, user);
  if (m === "POST" && /^\/v1\/rooms\/[A-Z0-9]{6}\/ticket$/.test(path)) return roomTicket(env, user, path.split("/")[3]);
  return json({ error: "not_found" }, 404);
}

// ---- accounts -------------------------------------------------------------------------------

function cleanUsername(raw) {
  const display = text(raw, 20);
  const username = display?.toLowerCase();
  return username && USERNAME.test(username) ? { username, display } : null;
}

/** The key Relay derived from the password: 64 hex characters. */
const authKey = (v) => (typeof v === "string" && /^[0-9a-f]{64}$/.test(v) ? v : null);

async function available(request, env, url) {
  const name = cleanUsername(url.searchParams.get("u"));
  if (!name) return json({ available: false, reason: "invalid" });
  // Open to anyone, so it may not be used to look up names one after another.
  if (await rateLimited(env, `available:${addressOf(request)}`, LIMIT_AVAILABLE)) fail("too_many", 429);
  const taken = await env.DB.prepare("SELECT 1 FROM users WHERE username=?").bind(name.username).first();
  return json({ available: !taken });
}

async function newSession(env, userId) {
  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,created_at,last_seen) VALUES(?,?,?,?)").bind(await sha256(token), userId, now, now).run();
  return token;
}

async function register(request, env) {
  if (await rateLimited(env, `register:${addressOf(request)}`, LIMIT_AUTH)) fail("too_many", 429);
  const b = await body(request);
  const name = cleanUsername(b.username);
  const key = authKey(b.authKey);
  if (!name) fail("bad_username");
  if (!key) fail("bad_request");
  // Without both there is no way back in with the recovery code until Settings makes a new one.
  const code = authKey(b.recoveryKey);
  const wrap = authKey(b.recoveryWrap);
  const recovery = code && wrap ? [await sha256(code), wrap] : [null, null];
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare("INSERT INTO users(id,username,display,auth_hash,activity_on,created_at,recovery_hash,recovery_wrap) VALUES(?,?,?,?,1,?,?,?)")
      .bind(id, name.username, name.display, await sha256(key), Date.now(), ...recovery)
      .run();
  } catch (e) {
    if (String(e).includes("UNIQUE")) fail("username_taken", 409);
    throw e;
  }
  return json({ token: await newSession(env, id), username: name.display });
}

async function login(request, env) {
  if (await rateLimited(env, `login:${addressOf(request)}`, LIMIT_AUTH)) fail("too_many", 429);
  const b = await body(request);
  const name = cleanUsername(b.username);
  const key = authKey(b.authKey);
  if (!name || !key) fail("wrong_login", 401);
  const user = await env.DB.prepare("SELECT * FROM users WHERE username=?").bind(name.username).first();
  if (!user) fail("wrong_login", 401);
  const now = Date.now();
  if (user.locked_until > now) fail("too_many_tries", 429);
  if ((await sha256(key)) !== user.auth_hash) {
    const failed = user.failed_logins + 1;
    const locked = failed >= LOCK_AFTER ? now + LOCK_MS : 0;
    await env.DB.prepare("UPDATE users SET failed_logins=?, locked_until=? WHERE id=?").bind(locked ? 0 : failed, locked, user.id).run();
    fail("wrong_login", 401);
  }
  await env.DB.prepare("UPDATE users SET failed_logins=0 WHERE id=?").bind(user.id).run();
  return json({ token: await newSession(env, user.id), username: user.display });
}

async function signedIn(request, env) {
  const auth = request.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token || token.length > 100) fail("signed_out", 401);
  const hash = await sha256(token);
  const row = await env.DB.prepare("SELECT u.*, s.last_seen AS seen FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?").bind(hash).first();
  const now = Date.now();
  if (!row || now - row.seen > SESSION_IDLE_MS) fail("signed_out", 401);
  // Written at most hourly, so reads stay cheap.
  if (now - row.seen > 3600 * 1000) await env.DB.prepare("UPDATE sessions SET last_seen=? WHERE token_hash=?").bind(now, hash).run();
  row.tokenHash = hash;
  return row;
}

async function logout(request, env) {
  const auth = request.headers.get("authorization") || "";
  await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await sha256(auth.slice(7))).run();
  return json({ ok: true });
}

/** A new password: the old key proves it's the owner; every other session signs out. */
async function changePassword(request, env, user) {
  const b = await body(request);
  const oldKey = authKey(b.oldAuthKey);
  const newKey = authKey(b.newAuthKey);
  if (!oldKey || !newKey) fail("bad_request");
  if ((await sha256(oldKey)) !== user.auth_hash) fail("wrong_login", 401);
  // The library's key changes with the password. Its wrapped copy is an XOR with a mask only
  // the recovery code gives, so the old and new key XORed together carry it over, code unseen.
  const delta = authKey(b.wrapDelta);
  const wrap = delta && user.recovery_wrap ? xorHex(user.recovery_wrap, delta) : user.recovery_wrap;
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET auth_hash=?, recovery_wrap=? WHERE id=?").bind(await sha256(newKey), wrap, user.id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id=? AND token_hash<>?").bind(user.id, user.tokenHash),
  ]);
  return json({ ok: true });
}

/** A new password with the recovery code, from any PC. The old code is spent: the request
 * brings its replacement, and the sync key wrapped with it, so the library stays readable. */
async function resetPassword(request, env) {
  if (await rateLimited(env, `reset:${addressOf(request)}`, LIMIT_AUTH)) fail("too_many", 429);
  const b = await body(request);
  const name = cleanUsername(b.username);
  const code = authKey(b.recoveryKey);
  const key = authKey(b.newAuthKey);
  const newCode = authKey(b.newRecoveryKey);
  const wrap = authKey(b.recoveryWrap);
  if (!name || !code || !key || !newCode || !wrap) fail("bad_request");
  const user = await env.DB.prepare("SELECT * FROM users WHERE username=?").bind(name.username).first();
  if (!user || !user.recovery_hash) fail("wrong_code", 401);
  const now = Date.now();
  if (user.locked_until > now) fail("too_many_tries", 429);
  if ((await sha256(code)) !== user.recovery_hash) {
    const failed = user.failed_logins + 1;
    const locked = failed >= LOCK_AFTER ? now + LOCK_MS : 0;
    await env.DB.prepare("UPDATE users SET failed_logins=?, locked_until=? WHERE id=?").bind(locked ? 0 : failed, locked, user.id).run();
    fail("wrong_code", 401);
  }
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET auth_hash=?, recovery_hash=?, recovery_wrap=?, failed_logins=0, locked_until=0 WHERE id=?")
      .bind(await sha256(key), await sha256(newCode), wrap, user.id),
    // A new password signs every other PC out.
    env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(user.id),
  ]);
  // The wrap that was just replaced came back with the request's code, so the client can
  // open the library that was saved under the old password.
  return json({ token: await newSession(env, user.id), username: user.display, oldWrap: user.recovery_wrap });
}

/** A new recovery code, set by a signed-in PC (Settings renews it after the password check). */
async function setRecovery(request, env, user) {
  const b = await body(request);
  const code = authKey(b.recoveryKey);
  const wrap = authKey(b.recoveryWrap);
  if (!code || !wrap) fail("bad_request");
  await env.DB.prepare("UPDATE users SET recovery_hash=?, recovery_wrap=? WHERE id=?").bind(await sha256(code), wrap, user.id).run();
  return json({ ok: true });
}

async function deleteAccount(env, user) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM friends WHERE a=? OR b=?").bind(user.id, user.id),
    env.DB.prepare("DELETE FROM activity WHERE user_id=?").bind(user.id),
    env.DB.prepare("DELETE FROM taste WHERE user_id=?").bind(user.id),
    env.DB.prepare("DELETE FROM shares WHERE receiver=?").bind(user.id),
    env.DB.prepare("DELETE FROM rooms WHERE host_id=?").bind(user.id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(user.id),
    env.DB.prepare("DELETE FROM users WHERE id=?").bind(user.id),
  ]);
  await env.SYNC.delete(`sync:${user.id}`);
  return json({ ok: true });
}

async function settings(request, env, user) {
  const b = await body(request);
  if (typeof b.activityOn === "boolean") {
    await env.DB.prepare("UPDATE users SET activity_on=? WHERE id=?").bind(b.activityOn ? 1 : 0, user.id).run();
    if (!b.activityOn) await env.DB.prepare("DELETE FROM activity WHERE user_id=?").bind(user.id).run();
  }
  return json({ ok: true });
}

// ---- friends --------------------------------------------------------------------------------

const pair = (x, y) => (x < y ? [x, y] : [y, x]);

async function userByName(env, raw) {
  const name = cleanUsername(raw);
  if (!name) fail("no_user", 404);
  const u = await env.DB.prepare("SELECT id, display FROM users WHERE username=?").bind(name.username).first();
  if (!u) fail("no_user", 404);
  return u;
}

async function friends(env, user) {
  const rows = await env.DB.prepare(
    `SELECT f.accepted, f.requested_by, u.id, u.display, u.activity_on,
            a.title, a.artist, a.cover, a.link, a.playing, a.started_at, a.duration_ms, a.room, a.updated_at,
            a.source, a.source_id
     FROM friends f JOIN users u ON u.id = CASE WHEN f.a=?1 THEN f.b ELSE f.a END
     LEFT JOIN activity a ON a.user_id=u.id
     WHERE f.a=?1 OR f.b=?1`,
  )
    .bind(user.id)
    .all();
  const now = Date.now();
  const out = { friends: [], incoming: [], outgoing: [] };
  for (const r of rows.results) {
    if (!r.accepted) {
      (r.requested_by === user.id ? out.outgoing : out.incoming).push(r.display);
      continue;
    }
    const activity =
      r.activity_on && r.title
        ? {
            title: r.title,
            artist: r.artist,
            cover: r.cover,
            link: r.link,
            now: !!r.playing && now < r.started_at + r.duration_ms + NOW_GRACE_MS,
            startedAt: r.started_at,
            durationMs: r.duration_ms,
            updatedAt: r.updated_at,
            room: r.room,
            source: r.source,
            sourceId: r.source_id,
          }
        : null;
    out.friends.push({ username: r.display, activity });
  }
  return json(out);
}

async function requestFriend(request, env, user) {
  const other = await userByName(env, (await body(request)).username);
  if (other.id === user.id) fail("self");
  const [a, b] = pair(user.id, other.id);
  const existing = await env.DB.prepare("SELECT accepted, requested_by FROM friends WHERE a=? AND b=?").bind(a, b).first();
  if (existing) {
    // They had already asked: asking back means yes.
    if (!existing.accepted && existing.requested_by !== user.id) await env.DB.prepare("UPDATE friends SET accepted=1 WHERE a=? AND b=?").bind(a, b).run();
    await notify(env, other.id, { type: "friends" });
    return json({ ok: true, accepted: !!existing.accepted || existing.requested_by !== user.id });
  }
  await env.DB.prepare("INSERT INTO friends(a,b,accepted,requested_by,created_at) VALUES(?,?,0,?,?)").bind(a, b, user.id, Date.now()).run();
  await notify(env, other.id, { type: "friends" });
  return json({ ok: true, accepted: false });
}

async function acceptFriend(request, env, user) {
  const other = await userByName(env, (await body(request)).username);
  const [a, b] = pair(user.id, other.id);
  const r = await env.DB.prepare("UPDATE friends SET accepted=1 WHERE a=? AND b=? AND requested_by<>?").bind(a, b, user.id).run();
  if (!r.meta.changes) fail("no_request", 404);
  await notify(env, other.id, { type: "friends" });
  return json({ ok: true });
}

/** Unfriend, decline or take back a request. */
async function removeFriend(request, env, user) {
  const other = await userByName(env, (await body(request)).username);
  const [a, b] = pair(user.id, other.id);
  await env.DB.prepare("DELETE FROM friends WHERE a=? AND b=?").bind(a, b).run();
  await notify(env, other.id, { type: "friends" });
  return json({ ok: true });
}

// ---- activity -------------------------------------------------------------------------------

async function putActivity(request, env, user) {
  if (!user.activity_on) return json({ ok: true, hidden: true });
  const b = await body(request);
  const title = text(b.title, 300);
  if (!title) fail("bad_request");
  const link = typeof b.link === "string" && /^https:\/\/[^\s]{1,500}$/.test(b.link) ? b.link : null;
  const cover = typeof b.cover === "string" && /^https:\/\/[^\s]{1,800}$/.test(b.cover) ? b.cover : null;
  const room = typeof b.room === "string" && /^[A-Z0-9]{6}$/.test(b.room) ? b.room : null;
  // The song's service and id, so a friend can play the same song in Relay.
  const source = typeof b.source === "string" && /^[a-z]{2,12}$/.test(b.source) ? b.source : null;
  const sourceId = typeof b.sourceId === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(b.sourceId) ? b.sourceId : null;
  const now = Date.now();
  const rawStarted = Number.isFinite(b.startedAt) ? Math.floor(b.startedAt) : now;
  const started = Math.max(now - 24 * 3600 * 1000, Math.min(now + 10 * 1000, rawStarted));
  const duration = Number.isFinite(b.durationMs) ? Math.max(0, Math.min(Math.floor(b.durationMs), 24 * 3600 * 1000)) : 0;
  const artist = text(b.artist, 300) ?? "";
  await env.DB.prepare(
    `INSERT INTO activity(user_id,title,artist,cover,link,playing,started_at,duration_ms,room,updated_at,source,source_id)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(user_id) DO UPDATE SET title=excluded.title, artist=excluded.artist, cover=excluded.cover, link=excluded.link,
       playing=excluded.playing, started_at=excluded.started_at, duration_ms=excluded.duration_ms, room=excluded.room,
       updated_at=excluded.updated_at, source=excluded.source, source_id=excluded.source_id`,
  )
    .bind(user.id, title, artist, cover, link, b.playing ? 1 : 0, started, duration, room, now, source, sourceId)
    .run();
  // What this account plays builds its taste, and pokes friends' pages so they stay live.
  if (artist) {
    await env.DB.prepare(
      `INSERT INTO taste(user_id,artist,plays,last) VALUES(?,?,1,?) ON CONFLICT(user_id,artist) DO UPDATE SET plays=plays+1, last=excluded.last`,
    )
      .bind(user.id, artist, now)
      .run();
  }
  for (const id of await friendIds(env, user.id)) await notify(env, id, { type: "activity" });
  return json({ ok: true });
}

async function clearActivity(env, user) {
  await env.DB.prepare("DELETE FROM activity WHERE user_id=?").bind(user.id).run();
  for (const id of await friendIds(env, user.id)) await notify(env, id, { type: "activity" });
  return json({ ok: true });
}

// ---- songs shared between friends ------------------------------------------------------------

/** Sends a song to a friend: it lands in their Relay's "shared with you" list. */
async function shareTrack(request, env, user) {
  const b = await body(request);
  const other = await userByName(env, b.username);
  if (other.id === user.id) fail("self");
  const title = text(b.title, 300);
  if (!title) fail("bad_request");
  const [a, c] = pair(user.id, other.id);
  const areFriends = await env.DB.prepare("SELECT 1 FROM friends WHERE a=? AND b=? AND accepted=1").bind(a, c).first();
  if (!areFriends) fail("no_friend", 404);
  const source = typeof b.source === "string" && /^[a-z]{2,12}$/.test(b.source) ? b.source : null;
  const sourceId = typeof b.sourceId === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(b.sourceId) ? b.sourceId : null;
  const cover = typeof b.cover === "string" && /^https:\/\/[^\s]{1,800}$/.test(b.cover) ? b.cover : null;
  const r = await env.DB.prepare(
    "INSERT INTO shares(sender,receiver,source,source_id,title,artist,cover,created_at) VALUES(?,?,?,?,?,?,?,?)",
  )
    .bind(user.display, other.id, source, sourceId, title, text(b.artist, 300) ?? "", cover, Date.now())
    .run();
  await notify(env, other.id, { type: "share" });
  return json({ id: r.meta.last_row_id });
}

// ---- playlists built together ----------------------------------------------------------------

const COLLAB_MAX_TRACKS = 500;

/** The songs of a shared playlist, cleaned to what can travel (no local files). */
function collabTracks(raw) {
  if (!Array.isArray(raw)) return null;
  return raw
    .slice(0, COLLAB_MAX_TRACKS)
    .map((t) => ({
      source: typeof t?.source === "string" && /^[a-z]{2,12}$/.test(t.source) && t.source !== "local" ? t.source : null,
      sourceId: typeof t?.sourceId === "string" ? t.sourceId.slice(0, 120) : null,
      title: typeof t?.title === "string" ? t.title.slice(0, 300) : "",
      artist: typeof t?.artist === "string" ? t.artist.slice(0, 300) : "",
      cover: typeof t?.cover === "string" && /^https:\/\//.test(t.cover) ? t.cover.slice(0, 800) : null,
      durationMs: Number.isFinite(t?.durationMs) ? Math.max(0, Math.floor(t.durationMs)) : null,
    }))
    .filter((t) => t.source && t.sourceId && t.title);
}

async function collabFriendRow(env, user, other) {
  const [a, c] = pair(user.id, other.id);
  const areFriends = await env.DB.prepare("SELECT 1 FROM friends WHERE a=? AND b=? AND accepted=1").bind(a, c).first();
  if (!areFriends) fail("no_friend", 404);
}

async function collabRow(env, user, rawId) {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) fail("not_found", 404);
  const row = await env.DB.prepare("SELECT id, owner, collaborator, title, tracks FROM collab_playlists WHERE id=?").bind(id).first();
  if (!row || (row.owner !== user.id && row.collaborator !== user.id)) fail("not_found", 404);
  return row;
}

/** Opens a shared playlist with a friend: both build it from now on. */
async function collabShare(request, env, user) {
  const b = await body(request);
  const other = await userByName(env, b.username);
  if (other.id === user.id) fail("self");
  await collabFriendRow(env, user, other);
  const title = text(b.title, 300);
  const tracks = collabTracks(b.tracks);
  if (!title || !tracks || tracks.length === 0) fail("bad_request");
  const r = await env.DB
    .prepare("INSERT INTO collab_playlists(owner,collaborator,title,tracks,updated_at) VALUES(?,?,?,?,?)")
    .bind(user.id, other.id, title, JSON.stringify(tracks), Date.now())
    .run();
  await notify(env, other.id, { type: "playlists" });
  return json({ id: r.meta.last_row_id });
}

/** Every playlist this account builds with someone. */
async function collabList(env, user) {
  const rows = await env.DB
    .prepare("SELECT id, owner, collaborator, title, tracks, updated_at FROM collab_playlists WHERE owner=?1 OR collaborator=?1 ORDER BY updated_at DESC")
    .bind(user.id)
    .all();
  const playlists = [];
  for (const r of rows.results) {
    const otherId = r.owner === user.id ? r.collaborator : r.owner;
    const other = await env.DB.prepare("SELECT display FROM users WHERE id=?").bind(otherId).first();
    let tracks = [];
    try {
      tracks = JSON.parse(r.tracks);
    } catch {
      // A broken row shows as an empty playlist rather than failing the whole list.
    }
    playlists.push({ id: r.id, mine: r.owner === user.id, title: r.title, tracks, other: other?.display ?? "?", updatedAt: r.updated_at });
  }
  return json({ playlists });
}

/** Either side may put the songs; the other side hears about it. */
async function collabUpdate(request, env, user, rawId) {
  const row = await collabRow(env, user, rawId);
  const b = await body(request);
  const tracks = collabTracks(b.tracks);
  const title = text(b.title, 300);
  if (!tracks) fail("bad_request");
  const updated = Date.now();
  await env.DB
    .prepare("UPDATE collab_playlists SET tracks=?1, title=?2, updated_at=?3 WHERE id=?4")
    .bind(JSON.stringify(tracks), title ?? row.title, updated, row.id)
    .run();
  await notify(env, row.owner === user.id ? row.collaborator : row.owner, { type: "playlists" });
  return json({ updatedAt: updated });
}

/** Either side may end the sharing; the other hears about it too. */
async function collabRemove(env, user, rawId) {
  const row = await collabRow(env, user, rawId);
  await env.DB.prepare("DELETE FROM collab_playlists WHERE id=?").bind(row.id).run();
  await notify(env, row.owner === user.id ? row.collaborator : row.owner, { type: "playlists" });
  return json({ ok: true });
}

/** The songs friends sent this account, newest first. */
async function listShares(env, user) {
  const rows = await env.DB.prepare(
    "SELECT id, sender, source, source_id AS sourceId, title, artist, cover, created_at AS createdAt FROM shares WHERE receiver=? ORDER BY id DESC LIMIT 50",
  )
    .bind(user.id)
    .all();
  return json({ shares: rows.results });
}

async function clearShares(env, user) {
  await env.DB.prepare("DELETE FROM shares WHERE receiver=?").bind(user.id).run();
  return json({ ok: true });
}

// ---- taste -----------------------------------------------------------------------------------

const TOP_ARTISTS = 20;

/** This account's most played artists. */
function tasteTop(env, userId) {
  return readTaste(env, userId, userId);
}

/** A friend's most played artists, but only while they share what they play. */
async function tasteFriend(env, user, raw) {
  const other = await userByName(env, raw);
  if (other.id === user.id) return tasteTop(env, user.id);
  const [a, b] = pair(user.id, other.id);
  const areFriends = await env.DB.prepare("SELECT 1 FROM friends WHERE a=? AND b=? AND accepted=1").bind(a, b).first();
  if (!areFriends) fail("no_friend", 404);
  const otherUser = await env.DB.prepare("SELECT activity_on FROM users WHERE id=?").bind(other.id).first();
  if (!otherUser?.activity_on) return json({ artists: [] });
  return readTaste(env, user.id, other.id);
}

async function readTaste(env, _viewerId, ofUserId) {
  const rows = await env.DB.prepare(
    "SELECT artist, plays FROM taste WHERE user_id=? ORDER BY plays DESC LIMIT ?",
  )
    .bind(ofUserId, TOP_ARTISTS)
    .all();
  return json({ artists: rows.results });
}

// ---- sync (encrypted on the PC; opaque here) -------------------------------------------------

async function putSync(request, env, user) {
  const bytes = await readLimitedBody(request, MAX_SYNC_BYTES);
  if (!bytes.byteLength) fail("too_large", 413);
  const updated = Date.now();
  await env.SYNC.put(`sync:${user.id}`, bytes, { metadata: { updated } });
  return json({ ok: true, updated });
}

async function getSync(env, user) {
  const { value, metadata } = await env.SYNC.getWithMetadata(`sync:${user.id}`, { type: "arrayBuffer" });
  if (!value) return json({ error: "no_sync" }, 404);
  return new Response(value, { headers: { "content-type": "application/octet-stream", "x-updated": String(metadata?.updated ?? 0) } });
}

// ---- short share links -------------------------------------------------------------------------

async function createLink(request, env) {
  // Open to anyone, so one address may not fill the table with links.
  if (await rateLimited(env, `links:${addressOf(request)}`, LIMIT_LINKS)) fail("too_many", 429);
  const b = await body(request);
  const data = typeof b.data === "string" && b.data.length <= MAX_LINK_BYTES && /^[A-Za-z0-9_-]+$/.test(b.data) ? b.data : null;
  if (!data) fail("bad_request");
  // The same playlist gets the same link back instead of a new row each time.
  const existing = await env.DB.prepare("SELECT id FROM links WHERE data=? AND (expires_at=0 OR expires_at>?)").bind(data, Date.now()).first();
  if (existing) return json({ id: existing.id });
  // Links that are older than their month are cleaned away here.
  await env.DB.prepare("DELETE FROM links WHERE expires_at>0 AND expires_at<=?").bind(Date.now()).run();
  for (let i = 0; i < 4; i++) {
    const id = randomId(7);
    try {
      await env.DB.prepare("INSERT INTO links(id,data,created_at,expires_at) VALUES(?,?,?,?)").bind(id, data, Date.now(), Date.now() + LINK_LIFE_MS).run();
      return json({ id });
    } catch (e) {
      if (!String(e).includes("UNIQUE")) throw e;
    }
  }
  fail("internal", 500);
}

async function readLink(env, id) {
  if (!/^[A-Za-z0-9]{7}$/.test(id)) fail("not_found", 404);
  const row = await env.DB.prepare("SELECT data FROM links WHERE id=? AND (expires_at=0 OR expires_at>?)").bind(id, Date.now()).first();
  if (!row) fail("not_found", 404);
  return json({ data: row.data });
}

// ---- install counts ---------------------------------------------------------------------------

async function ping(request, env) {
  const b = await body(request);
  const id = typeof b.install === "string" && /^[0-9a-f-]{36}$/.test(b.install) ? b.install : null;
  const version = typeof b.version === "string" && /^\d+\.\d+\.\d+(-dev)?$/.test(b.version) ? b.version : null;
  if (!id || !version) fail("bad_request");
  // Open to anyone, so rate limit by both IP address and install ID.
  if (await rateLimited(env, `ping_ip:${addressOf(request)}`, LIMIT_PING)) fail("too_many", 429);
  if (await rateLimited(env, `ping:${id}`, LIMIT_PING)) fail("too_many", 429);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO installs(id,version,first_seen,last_seen) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version, last_seen=excluded.last_seen",
  )
    .bind(id, version, now, now)
    .run();
  return json({ ok: true });
}

async function adminStats(request, env) {
  if (await rateLimited(env, `admin:${addressOf(request)}`, LIMIT_ADMIN)) fail("too_many", 429);
  const key = request.headers.get("x-admin-key") || "";
  if (!env.ADMIN_KEY) fail("forbidden", 403);
  const a = new TextEncoder().encode(key);
  const b = new TextEncoder().encode(env.ADMIN_KEY);
  const candidate = new Uint8Array(b.length);
  candidate.set(a.subarray(0, b.length));
  const matches = crypto.subtle.timingSafeEqual(candidate, b);
  if (a.length !== b.length || !matches) fail("forbidden", 403);
  const now = Date.now();
  const day = 24 * 3600 * 1000;
  const one = (sql, ...args) => env.DB.prepare(sql).bind(...args).first();
  const [total, d1, d7, d30, users, links, versions] = await Promise.all([
    one("SELECT COUNT(*) AS n FROM installs"),
    one("SELECT COUNT(*) AS n FROM installs WHERE last_seen>?", now - day),
    one("SELECT COUNT(*) AS n FROM installs WHERE last_seen>?", now - 7 * day),
    one("SELECT COUNT(*) AS n FROM installs WHERE last_seen>?", now - 30 * day),
    one("SELECT COUNT(*) AS n FROM users"),
    one("SELECT COUNT(*) AS n FROM links"),
    env.DB.prepare("SELECT version, COUNT(*) AS n FROM installs WHERE last_seen>? GROUP BY version ORDER BY n DESC").bind(now - 30 * day).all(),
  ]);
  return json({ installs: total.n, activeDay: d1.n, activeWeek: d7.n, activeMonth: d30.n, accounts: users.n, links: links.n, versions: versions.results });
}

// ---- listen together ----------------------------------------------------------------------------

async function createRoom(env, user) {
  for (let i = 0; i < 4; i++) {
    const code = randomId(6, "ABCDEFGHJKLMNPQRSTUVWXYZ23456789");
    try {
      await env.DB.prepare("INSERT INTO rooms(code,host_id,created_at) VALUES(?,?,?)").bind(code, user.id, Date.now()).run();
      return json({ code });
    } catch (e) {
      if (!String(e).includes("UNIQUE")) throw e;
    }
  }
  fail("internal", 500);
}

function unbase64url(s) {
  try {
    const bin = atob(s.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function hmac(env, message) {
  if (!env.TICKET_SECRET) fail("internal", 500);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.TICKET_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

async function verifyHmac(env, message, signature) {
  if (!env.TICKET_SECRET) return false;
  const sigBytes = unbase64url(signature);
  if (!sigBytes) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.TICKET_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, sigBytes, new TextEncoder().encode(message));
}

/** A one-minute ticket to open the room's connection from the page without the account token. */
async function roomTicket(env, user, code) {
  const room = await env.DB.prepare("SELECT 1 FROM rooms WHERE code=?").bind(code).first();
  if (!room) fail("no_room", 404);
  const claim = base64url(new TextEncoder().encode(JSON.stringify({ c: code, u: user.display, e: Date.now() + TICKET_MS })));
  return json({ ticket: `${claim}.${await hmac(env, claim)}` });
}

async function joinRoom(request, env, code, ticket) {
  if (request.headers.get("upgrade") !== "websocket") fail("bad_request", 426);
  const [claim, sig] = (ticket || "").split(".");
  if (!claim || !sig || !(await verifyHmac(env, claim, sig))) fail("forbidden", 403);
  let data;
  try {
    data = JSON.parse(atob(claim.replaceAll("-", "+").replaceAll("_", "/")));
  } catch {
    fail("forbidden", 403);
  }
  if (data.c !== code || data.e < Date.now()) fail("forbidden", 403);
  const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
  const forward = new Request(request.url, request);
  forward.headers.set("x-user", data.u);
  return stub.fetch(forward);
}

// ---- live pushes ------------------------------------------------------------------------------

/** A short ticket for the events socket, like rooms: never the account token. */
async function eventsTicket(env, user) {
  const claim = base64url(new TextEncoder().encode(JSON.stringify({ u: user.id, e: Date.now() + TICKET_MS })));
  return json({ ticket: `${claim}.${await hmac(env, claim)}` });
}

async function joinEvents(request, env, ticket) {
  if (request.headers.get("upgrade") !== "websocket") fail("bad_request", 426);
  const [claim, sig] = (ticket || "").split(".");
  if (!claim || !sig || !(await verifyHmac(env, claim, sig))) fail("forbidden", 403);
  let data;
  try {
    data = JSON.parse(atob(claim.replaceAll("-", "+").replaceAll("_", "/")));
  } catch {
    fail("forbidden", 403);
  }
  if (!data.u || data.e < Date.now()) fail("forbidden", 403);
  const stub = env.EVENTS.get(env.EVENTS.idFromName(data.u));
  const forward = new Request(request.url, request);
  forward.headers.set("x-user", data.u);
  return stub.fetch(forward);
}

/** Tells an account's open sockets something happened. Never fails the request that caused it. */
async function notify(env, userId, message) {
  if (!userId) return;
  try {
    await env.EVENTS.get(env.EVENTS.idFromName(userId)).fetch("https://events/notify", { method: "POST", body: JSON.stringify(message) });
  } catch (e) {
    console.error("notify failed", e);
  }
}

/** The ids of everyone who shares this account's friends list. */
async function friendIds(env, userId) {
  const rows = await env.DB.prepare("SELECT CASE WHEN a=?1 THEN b ELSE a END AS id FROM friends WHERE (a=?1 OR b=?1) AND accepted=1").bind(userId).all();
  return rows.results.map((r) => r.id);
}
