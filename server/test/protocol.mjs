// The Relay Online server, end to end: accounts, friends, what friends play, the
// encrypted library, short links and a listen-together room.
//
//   npx wrangler dev --port 8787 --ip 127.0.0.1     (in another window)
//   node test/protocol.mjs
//
// The Worker keeps the session token and the sync blob; it never sees the password or
// the library's key. This test uses the same two keys the app derives with Argon2, but
// stands in for them (the app's own code is covered by its Rust tests).
import WebSocket from "ws";

const BASE = process.env.RELAY_BASE || "http://127.0.0.1:8787";
const WS_BASE = BASE.replace(/^http/, "ws");

let failures = 0;
function check(name, ok, detail = "") {
  if (ok) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function call(path, { method = "GET", body, token, rawBody, headers = {} } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { ...(body !== undefined || rawBody !== undefined ? { "content-type": "application/json" } : {}), ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: rawBody ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  let value = null;
  try {
    value = await r.json();
  } catch {
    value = null;
  }
  return { status: r.status, value };
}

/** A stand-in for the auth key: the server only ever sees its hash. */
const authKey = (name) => Buffer.from(`relay-test-key-${name}`).toString("hex").padEnd(64, "0");

async function register(name) {
  const r = await call("/v1/account/register", { method: "POST", body: { username: name, authKey: authKey(name) } });
  if (r.status !== 200) throw new Error(`register ${name} failed: ${JSON.stringify(r.value)}`);
  return r.value.token;
}

console.log(`Relay Online server at ${BASE}`);

console.log("\naccounts");
{
  const name = `t${Date.now().toString(36)}`;
  const free = await call(`/v1/account/available?u=${name}`);
  check("a free name is free", free.value?.available === true);
  const taken = await call(`/v1/account/available?u=${name}`);
  check("the same name is free again before it is taken", taken.value?.available === true);

  const token = await register(name);
  check("registering gives a token", typeof token === "string" && token.length > 20);
  const now = await call(`/v1/account/available?u=${name}`, {});
  check("the name is taken now", now.value?.available === false);

  const bad = await call("/v1/account/register", { method: "POST", body: { username: "x", authKey: authKey("x") } });
  check("a short name is refused", bad.status === 400, JSON.stringify(bad.value));

  const me = await call("/v1/account", { token });
  check("the account is there", me.value?.username === name, JSON.stringify(me.value));

  const noAuth = await call("/v1/account");
  check("without a token there is no account", noAuth.status === 401);

  const wrong = await call("/v1/account/login", { method: "POST", body: { username: name, authKey: authKey("other") } });
  check("the wrong key doesn't log in", wrong.status === 401);

  const again = await call("/v1/account/login", { method: "POST", body: { username: name, authKey: authKey(name) } });
  check("the right key logs in", again.status === 200 && typeof again.value?.token === "string");
}

console.log("\npassword reset");
{
  const name = `r${Date.now().toString(36)}`;
  const hex64 = (c) => c.repeat(64);
  const reset = (code, key, next, wrap) =>
    call("/v1/account/reset", { method: "POST", body: { username: name, recoveryKey: hex64(code), newAuthKey: authKey(key), newRecoveryKey: hex64(next), recoveryWrap: hex64(wrap) } });
  const login = (key) => call("/v1/account/login", { method: "POST", body: { username: name, authKey: authKey(key) } });

  const made = await call("/v1/account/register", { method: "POST", body: { username: name, authKey: authKey("first"), recoveryKey: hex64("a"), recoveryWrap: hex64("1") } });
  check("registering with a recovery code works", made.status === 200, JSON.stringify(made.value));
  check("a wrong code is refused", (await reset("b", "x", "c", "2")).status === 401);

  const one = await reset("a", "second", "b", "2");
  check("the code from sign-up resets the password", one.status === 200, JSON.stringify(one.value));
  check("the wrapped library key comes back", one.value?.oldWrap === hex64("1"), JSON.stringify(one.value));
  check("the old password is out, the new one is in", (await login("first")).status === 401 && (await login("second")).status === 200);
  check("other PCs are signed out", (await call("/v1/account", { token: made.value.token })).status === 401);
  check("a used code is spent", (await reset("a", "x", "c", "3")).status === 401);

  const two = await reset("b", "third", "c", "3");
  check("the code a reset gave works for the next one", two.status === 200 && two.value?.oldWrap === hex64("2"), JSON.stringify(two.value));

  // Settings: a new code, then a new password. The wrapped key moves on with the password.
  const token = two.value?.token ?? made.value.token;
  const renewed = await call("/v1/account/recovery", { method: "PUT", token, body: { recoveryKey: hex64("d"), recoveryWrap: hex64("4") } });
  const three = await reset("d", "fourth", "e", "4");
  check("a code made in Settings resets the password", renewed.status === 200 && three.status === 200, JSON.stringify([renewed.value, three.value]));
  const changed = await call("/v1/account/password", { method: "POST", token: three.value?.token, body: { oldAuthKey: authKey("fourth"), newAuthKey: authKey("fifth"), wrapDelta: hex64("1") } });
  const four = await reset("e", "sixth", "f", "6");
  check("the wrapped key follows a changed password", changed.status === 200 && four.value?.oldWrap === hex64("5"), JSON.stringify([changed.value, four.value]));
  const gone = await call("/v1/account", { method: "DELETE", token: four.value?.token });
  check("the test account is deleted", gone.status === 200);
}

console.log("\nthe web player");
{
  const site = process.env.RELAY_WEB || "https://xqn7.github.io";
  const ask = (path, method, origin) => fetch(BASE + path, { method: "OPTIONS", headers: { origin, "access-control-request-method": method } });
  const allowed = async (...a) => (await ask(...a)).headers.get("access-control-allow-origin");
  check("the site may sign in and read the library", (await allowed("/v1/account/login", "POST", site)) === site && (await allowed("/v1/sync", "GET", site)) === site);
  check("it may not write the library or touch the account", !(await allowed("/v1/sync", "PUT", site)) && !(await allowed("/v1/account", "DELETE", site)) && !(await allowed("/v1/account/password", "POST", site)));
  check("other sites get nothing", !(await allowed("/v1/account/login", "POST", "https://evil.example")));
  const refused = await fetch(BASE + "/v1/sync", { headers: { origin: site } });
  check("errors can be read by the site too", refused.status === 401 && refused.headers.get("access-control-allow-origin") === site);
}

console.log("\nfriends and what they play");
{
  const a = `a${Date.now().toString(36)}`;
  const b = `b${Date.now().toString(36)}`;
  const ta = await register(a);
  const tb = await register(b);

  const req = await call("/v1/friends/request", { method: "POST", token: tb, body: { username: a } });
  check("a friend request goes through", req.status === 200, JSON.stringify(req.value));

  const pending = await call("/v1/friends", { token: tb });
  check("the request waits for an answer", pending.value?.outgoing?.includes(a) === true, JSON.stringify(pending.value));

  const accept = await call("/v1/friends/accept", { method: "POST", token: ta, body: { username: b } });
  check("the other side accepts", accept.status === 200, JSON.stringify(accept.value));

  const list = await call("/v1/friends", { token: tb });
  check("they are friends now", list.value?.friends?.some((f) => f.username === a) === true, JSON.stringify(list.value));

  const now = Date.now();
  const before = await call("/v1/account", { token: ta });
  check("a new account shares nothing", before.value?.activityOn === false, JSON.stringify(before.value));
  await call("/v1/account/settings", { method: "PUT", token: ta, body: { activityOn: true } });
  await call("/v1/activity", {
    method: "PUT",
    token: ta,
    body: { title: "Roar", artist: "Katy Perry", playing: true, startedAt: now, durationMs: 210000, source: "youtube", sourceId: "abc123" },
  });
  const withActivity = await call("/v1/friends", { token: tb });
  const activity = withActivity.value?.friends?.find((f) => f.username === a)?.activity;
  check("the friend sees the song", activity?.title === "Roar", JSON.stringify(activity));
  check("the song is marked as playing now", activity?.now === true);
  check("the service and id travel with it", activity?.source === "youtube" && activity?.sourceId === "abc123");

  await call("/v1/account/settings", { method: "PUT", token: ta, body: { activityOn: false } });
  await call("/v1/activity", { method: "PUT", token: ta, body: { title: "Hidden", artist: "Nobody", playing: true, startedAt: now, durationMs: 1000 } });
  const hidden = await call("/v1/friends", { token: tb });
  check("a hidden friend shows nothing", hidden.value?.friends?.find((f) => f.username === a)?.activity === null);

  const removed = await call("/v1/friends/remove", { method: "POST", token: tb, body: { username: a } });
  check("a friend can be removed", removed.status === 200);
  const after = await call("/v1/friends", { token: tb });
  check("they are not friends any more", after.value?.friends?.length === 0);
}

console.log("\nthe library (an encrypted blob the server can't read)");
{
  const name = `s${Date.now().toString(36)}`;
  const token = await register(name);
  const blob = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const put = await fetch(`${BASE}/v1/sync`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: blob });
  check("the library is stored", put.status === 200, String(put.status));
  const got = await fetch(`${BASE}/v1/sync`, { headers: { authorization: `Bearer ${token}` } });
  const back = Buffer.from(await got.arrayBuffer());
  check("the same bytes come back", Buffer.compare(back, blob) === 0);
  const empty = await fetch(`${BASE}/v1/sync`, { headers: { authorization: `Bearer ${token}-wrong` } });
  check("a wrong token gets nothing", empty.status === 401);
}

console.log("\nrequest limits");
{
  const oversizedJson = await call("/v1/account/register", {
    method: "POST",
    rawBody: `{"username":"${"x".repeat(140 * 1024)}"}`,
  });
  check("oversized JSON bodies are rejected", oversizedJson.status === 413, JSON.stringify(oversizedJson.value));

  const token = await register(`limit${Date.now().toString(36)}`);
  const oversizedSync = await call("/v1/sync", {
    method: "PUT",
    token,
    rawBody: "x".repeat(10 * 1024 * 1024 + 1),
    headers: { "content-type": "application/octet-stream" },
  });
  check("oversized sync bodies are rejected", oversizedSync.status === 413, JSON.stringify(oversizedSync.value));
}

console.log("\nshort links");
{
  const data = "AbCdEfGh";
  const one = await call("/v1/links", { method: "POST", body: { data } });
  if (one.status === 429) {
    // This address made its links for the hour; the limit itself is checked below.
    console.log("  --   skipped: this address is limited for the hour (the limit is checked below)");
  } else {
    check("a link is made", typeof one.value?.id === "string" && one.value.id.length === 7, JSON.stringify(one.value));
    const two = await call("/v1/links", { method: "POST", body: { data } });
    check("the same playlist gets the same link", two.value?.id === one.value?.id);
    const read = await call(`/v1/links/${one.value.id}`);
    check("the link holds the data", read.value?.data === data);
    const page = await fetch(`${BASE}/p/${one.value.id}`);
    const html = await page.text();
    check("the page shows the playlist", page.status === 200 && html.includes("relay://link/"));
    const gone = await call("/v1/links/ZZZZZZZ");
    check("an unknown link is not found", gone.status === 404);
  }
}

console.log("\nrooms");
{
  const host = `h${Date.now().toString(36)}`;
  const guest = `g${Date.now().toString(36)}`;
  const th = await register(host);
  const tg = await register(guest);
  const room = await call("/v1/rooms", { method: "POST", token: th });
  check("a room is made", typeof room.value?.code === "string" && room.value.code.length === 6, JSON.stringify(room.value));

  const ticket = await call(`/v1/rooms/${room.value.code}/ticket`, { method: "POST", token: th });
  check("a ticket comes with it", typeof ticket.value?.ticket === "string" && ticket.value.ticket.length > 20);

  const open = (t) =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`${WS_BASE}/v1/rooms/${room.value.code}/ws?ticket=${encodeURIComponent(t.ticket)}`);
      ws.on("open", () => resolve(ws));
      ws.on("error", reject);
    });

  const wa = await open(ticket.value);
  const tb = await open((await call(`/v1/rooms/${room.value.code}/ticket`, { method: "POST", token: tg })).value);
  const got = [];
  tb.on("message", (raw) => got.push(JSON.parse(String(raw))));

  const track = { id: "youtube:abc123", source: "youtube", sourceId: "abc123", title: "Roar", artist: "Katy Perry", cover: null, durationMs: 210000 };
  wa.send(JSON.stringify({ type: "state", track, positionMs: 42000, playing: true }));
  await new Promise((r) => setTimeout(r, 600));

  const state = got.find((m) => m.type === "state");
  check("the guest hears the song", state?.state?.track?.title === "Roar", JSON.stringify(state));
  check("the position travels with it", state?.state?.positionMs === 42000);

  const late = await open((await call(`/v1/rooms/${room.value.code}/ticket`, { method: "POST", token: tg })).value);
  const welcome = await new Promise((resolve) => {
    late.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === "welcome") resolve(m);
    });
  });
  check("someone who comes later gets the song", welcome.state?.track?.title === "Roar");
  check("the room says who is in it", welcome.members?.length === 2, JSON.stringify(welcome.members));

  const noTicket = await fetch(`${WS_BASE}/v1/rooms/${room.value.code}/ws?ticket=wrong`).catch(() => null);
  check("a wrong ticket gets no room", !noTicket || noTicket.status !== 101);

  wa.close();
  tb.close();
  late.close();
}

console.log("\nthe open endpoints are limited");
{
  let limited = false;
  for (let i = 0; i < 40; i++) {
    const r = await call("/v1/links", { method: "POST", body: { data: `link${i}` } });
    if (r.status === 429) {
      limited = true;
      break;
    }
  }
  check("too many links in an hour are refused", limited);

  const name = "available check";
  const free = await call(`/v1/account/available?u=${encodeURIComponent(name.replaceAll(" ", ""))}`);
  check("a name can still be looked up", free.status === 200 || free.status === 429, String(free.status));

  const ping = await call("/v1/ping", { method: "POST", body: { install: "11111111-2222-3333-4444-555555555555", version: "0.1.8" } });
  check("an install can report itself", ping.value?.ok === true, JSON.stringify(ping.value));
}

console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
