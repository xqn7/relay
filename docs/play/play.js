// Relay's web player: signs in to Relay Online, opens the synced library in this browser and
// plays its songs through YouTube's and SoundCloud's own players. It looks like the app: the
// sizes and colors in play.css come from src/tokens.css and the app's components.
//
// The password never leaves this page. Like the app (src-tauri/src/online.rs), two keys are
// made from it with Argon2: one proves the account to the server, the other opens the library,
// which the server only has encrypted.
import { argon2idAsync, sha256, xchacha20poly1305 } from "./crypto.js";
import { icons } from "./icons.js?v=3";

const SERVER = "https://relay.desires-c82.workers.dev";
/** Whether SoundCloud songs play here. Off, they show as songs that only play in the app. */
const SOUNDCLOUD = true;
const STORE = "relay.web";
const VOLUME = "relay.web.volume";
/** After this many songs in a row that won't play, stop instead of skipping on. */
const MAX_SKIPS = 4;
const SKIP_MS = 2500;
/** Going back restarts the song when it has played longer than this, like the app. */
const RESTART_MS = 3000;
const MAX_RESULTS = 100;
/** A song that hasn't started after this long gets its player shown. */
const WAIT_MS = 4000;
/** Resting on a song this long gets it ready to play, like in the app. */
const REST_MS = 120;
/** Up to this width the page is laid out for phones (the same number as in play.css). */
const PHONE = 760;

const app = document.getElementById("app");

// ---- small helpers --------------------------------------------------------------------------

/** h("button.play", { onclick }, …children): an element with classes, properties and children. */
function h(tag, props = {}, ...children) {
  const [name, ...classes] = tag.split(".");
  const el = document.createElement(name || "div");
  if (classes.length) el.className = classes.join(" ");
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on") || k === "value" || k === "hidden" || k === "disabled" || k === "checked") el[k] = v;
    else if (v != null) el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

const SOLID = new Set(["play", "pause", "prev", "next"]);
const drawn = new Map();
/** One of the app's icons. Each is parsed once and cloned after that. */
function icon(name, size = 20, fill = SOLID.has(name)) {
  const key = `${name}:${fill}`;
  if (!drawn.has(key)) {
    const t = document.createElement("template");
    const look = SOLID.has(name) ? 'fill="currentColor"' : `fill="${fill ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"`;
    t.innerHTML = `<svg viewBox="0 0 24 24" ${look} aria-hidden="true">${icons[name]}</svg>`;
    drawn.set(key, t.content.firstChild);
  }
  const el = drawn.get(key).cloneNode(true);
  el.setAttribute("width", size);
  el.setAttribute("height", size);
  return el;
}
function logo(size) {
  const t = document.createElement("template");
  t.innerHTML = `<svg viewBox="12 28 76 60" width="${size}" fill="currentColor" aria-hidden="true"><path d="M24 58a26 26 0 0 1 52 0z"/><rect x="14" y="64" width="72" height="7" rx="3.5" fill-opacity=".44"/><rect x="31" y="77" width="38" height="7" rx="3.5" fill-opacity=".22"/></svg>`;
  return t.content.firstChild;
}

const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (s) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
const time = (ms) => (ms >= 0 ? `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}` : "");
const count = (n) => `${n} ${n === 1 ? "song" : "songs"}`;
const fold = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const https = (url) => (/^https:\/\//.test(url ?? "") ? url : null);

function length(list) {
  const min = Math.round(list.reduce((sum, s) => sum + (s.ms || 0), 0) / 60000);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} hr ${min % 60} min`;
}

// ---- account and library --------------------------------------------------------------------

class Problem extends Error {}

async function call(path, options = {}) {
  let r;
  try {
    r = await fetch(SERVER + path, { ...options, referrerPolicy: "no-referrer" });
  } catch {
    throw new Problem("Relay's server can't be reached. Check your internet connection.");
  }
  if (r.ok) return r;
  const code = (await r.json().catch(() => ({}))).error;
  const text = {
    wrong_login: "That username and password don't match.",
    too_many_tries: "Too many wrong tries. Wait 10 minutes, then try again.",
    too_many: "Too many tries. Wait 15 minutes, then try again.",
    no_sync: "Your library isn't online yet. In Relay on your PC, turn on Library sync in Settings → Account, then come back.",
    signed_out: "You've been signed out. Please sign in again.",
  }[code];
  throw Object.assign(new Problem(text ?? "Something went wrong on Relay's server. Try again in a moment."), { code });
}

/** The same keys the app makes (Argon2id with its defaults). */
function derive(username, password, purpose) {
  const salt = sha256(new TextEncoder().encode(`relay-online-${purpose}:${username.toLowerCase()}`)).slice(0, 16);
  return argon2idAsync(new TextEncoder().encode(password), salt, { t: 2, m: 19456, p: 1, dkLen: 32, version: 0x13 });
}

async function openLibrary(blob, key) {
  if (blob.length < 28 || new TextDecoder().decode(blob.subarray(0, 4)) !== "RLS1") throw new Problem("Your online library can't be read.");
  let packed;
  try {
    packed = xchacha20poly1305(key, blob.subarray(4, 28)).decrypt(blob.subarray(28));
  } catch {
    throw new Problem("Your library was saved with another password. Open Relay on your PC once, so it saves it again.");
  }
  const plain = new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return readLibrary(JSON.parse(await new Response(plain).text()).tables ?? {});
}

/** What the page shows: the playlists, liked songs and what was played lately. */
function readLibrary(tables) {
  const rows = (name) => tables[name] ?? [];
  const tracks = new Map();
  for (const row of rows("tracks")) {
    try {
      tracks.set(row.id, JSON.parse(row.data));
    } catch {
      // One broken row doesn't take the library with it.
    }
  }
  const matches = new Map(rows("matches").map((m) => [`${m.source}:${m.source_id}`, m.track_id]));
  const likes = rows("likes").sort((a, b) => b.liked_at - a.liked_at);
  const likedIds = new Set(likes.map((l) => l.track_id));

  const songs = new Map();
  const song = (id) => {
    if (songs.has(id)) return songs.get(id);
    const track = tracks.get(id);
    if (!track) return null;
    const own = track.source === "youtube" || track.source === "soundcloud";
    // Imported songs play through the match the app found for them.
    const from = own ? id : (matches.get(id) ?? "");
    const [source, ...rest] = from.split(":");
    const sourceId = rest.join(":");
    const plays = (source === "youtube" && /^[\w-]{11}$/.test(sourceId)) || (SOUNDCLOUD && source === "soundcloud" && /^\d+$/.test(sourceId));
    const made = {
      title: track.title,
      artist: (track.artists ?? []).map((a) => a.name).join(", "),
      album: track.album?.name ?? "",
      cover: https(track.cover),
      ms: track.durationMs,
      liked: likedIds.has(id),
      source: plays ? source : null,
      sourceId,
    };
    songs.set(id, made);
    return made;
  };
  const all = (ids) => ids.map(song).filter(Boolean);

  const pictures = new Map(rows("playlist_covers").map((c) => [c.playlist_id, c.image]));
  const items = new Map();
  for (const i of rows("playlist_items")) items.has(i.playlist_id) ? items.get(i.playlist_id).push(i) : items.set(i.playlist_id, [i]);
  const playlists = rows("playlists")
    .filter((p) => !p.deleted_at)
    .sort((a, b) => a.position - b.position || a.created_at - b.created_at)
    .map((p) => {
      const list = all((items.get(p.id) ?? []).sort((a, b) => a.position - b.position).map((i) => i.track_id));
      const picture = pictures.get(p.id);
      const own = picture ? URL.createObjectURL(new Blob([fromHex(picture)])) : https(p.cover);
      return { id: p.id, kind: "Playlist", name: p.name, cover: own ?? list.find((s) => s.cover)?.cover ?? null, songs: list };
    });
  const liked = { id: "liked", kind: "Collection", name: "Liked Songs", icon: "heart", cover: null, songs: all(likes.map((l) => l.track_id)) };

  const plays = rows("plays").sort((a, b) => b.played_at - a.played_at);
  const times = new Map();
  for (const p of plays) times.set(p.track_id, (times.get(p.track_id) ?? 0) + 1);
  const most = [...times].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
  return {
    name: rows("accounts")[0]?.display_name ?? "",
    lists: [liked, ...playlists],
    recent: all([...times.keys()].slice(0, 60)).slice(0, 12),
    most: all(most.slice(0, 60).map(([id]) => id)).slice(0, 10),
    songs: all([...tracks.keys()].filter((id) => likedIds.has(id) || times.has(id) || [...items.values()].some((list) => list.some((i) => i.track_id === id)))),
  };
}

// Kept for this tab only, or on this device when "Keep me signed in" is ticked.
const saved = {
  read() {
    try {
      return JSON.parse(sessionStorage.getItem(STORE) ?? localStorage.getItem(STORE));
    } catch {
      return null;
    }
  },
  write(session, keep) {
    this.clear();
    (keep ? localStorage : sessionStorage).setItem(STORE, JSON.stringify(session));
  },
  clear() {
    sessionStorage.removeItem(STORE);
    localStorage.removeItem(STORE);
  },
};

let session = null;
let library = null;

async function load() {
  const r = await call("/v1/sync", { headers: { authorization: `Bearer ${session.token}` } });
  library = await openLibrary(new Uint8Array(await r.arrayBuffer()), fromHex(session.key));
}

async function signIn(username, password, keep) {
  const [auth, key] = [await derive(username, password, "auth"), await derive(username, password, "sync")];
  const r = await call("/v1/account/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, authKey: toHex(auth) }),
  });
  const { token, username: shown } = await r.json();
  session = { token, username: shown, key: toHex(key) };
  try {
    await load();
  } catch (e) {
    signOutThere();
    throw e;
  }
  saved.write(session, keep);
}

/** Ends the session on the server; quietly, the page is done with it either way. */
function signOutThere() {
  call("/v1/account/logout", { method: "POST", headers: { authorization: `Bearer ${session.token}` } }).catch(() => {});
  session = null;
}

// ---- the players ----------------------------------------------------------------------------

// Both players sit in frames of their own and are driven by messages, so none of their code
// runs in this page, next to the signed-in session. They are loaded before a song is picked
// and stay out of sight; one only shows when a song doesn't start by itself (see `reveal`).
const YT = "https://www.youtube-nocookie.com";
const SC = "https://w.soundcloud.com";

const stage = h("div.stage", { inert: "" });
/** "youtube" or "soundcloud": whose player the current song uses. */
let framed = null;
/** YouTube's player: one for all songs. `want` is a song picked before it was ready. */
let yt = null;
/** SoundCloud's: one per song, the current one and the one prepared for later. */
let sc = null;
let ahead = null;

const say = (player, message, origin) => player?.el.contentWindow?.postMessage(JSON.stringify(message), origin);
const ytDo = (func, ...args) => say(yt, { event: "command", func, args, id: 1, channel: "widget" }, YT);
const scDo = (method, value) => say(sc, { method, value }, SC);

function player(src, title) {
  const el = h("iframe", { src, title, allow: "autoplay; encrypted-media; fullscreen; picture-in-picture", allowfullscreen: "" });
  stage.append(el);
  return { el, ready: false };
}

/** Loads YouTube's player without a song, so the first one only has to load itself. */
function openYouTube() {
  const query = new URLSearchParams({ enablejsapi: "1", playsinline: "1", rel: "0", origin: location.origin });
  yt = player(`${YT}/embed/?${query}`, "YouTube player");
  yt.hello = setInterval(() => say(yt, { event: "listening", id: 1, channel: "widget" }, YT), 100);
}

/** Loads a SoundCloud song's player ahead of time. YouTube's needs nothing for that. */
function prepare(song) {
  if (song?.source !== "soundcloud" || ahead?.song === song || sc?.song === song) return;
  ahead?.el.remove();
  const query = new URLSearchParams({ url: `https://api.soundcloud.com/tracks/${song.sourceId}`, auto_play: "false", visual: "true", show_comments: "false", hide_related: "true" });
  ahead = Object.assign(player(`${SC}/player/?${query}`, "SoundCloud player"), { song });
}

function start(song) {
  framed = song.source;
  if (song.source === "youtube") {
    sc?.el.remove();
    sc = null;
    if (yt.ready) playYouTube(song);
    else yt.want = song;
  } else {
    yt.want = null;
    ytDo("pauseVideo");
    if (sc?.song === song) {
      scDo("seekTo", 0);
      return scDo("play");
    }
    prepare(song);
    sc?.el.remove();
    sc = ahead;
    ahead = null;
    if (sc.ready) playSoundCloud();
  }
}

function playYouTube(song) {
  yt.want = null;
  // The volume first, so a muted page stays silent from the first moment.
  applyVolume();
  ytDo("loadVideoById", song.sourceId);
}

function playSoundCloud() {
  applyVolume();
  scDo("play");
}

/** Shows the player when a song needs a tap in it or an ad is in the way; hides it again. */
function reveal(on) {
  document.body.classList.toggle("show-player", on);
  stage.inert = !on;
  for (const p of [yt, sc, ahead]) if (p) p.el.hidden = on && p !== (framed === "youtube" ? yt : sc);
}

addEventListener("message", (e) => {
  const from = e.origin === YT ? yt : e.origin === SC ? [sc, ahead].find((p) => p?.el.contentWindow === e.source) : null;
  if (!from || from.el.contentWindow !== e.source) return;
  let m;
  try {
    m = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
  } catch {
    return;
  }
  if (from === yt) fromYouTube(m);
  else fromSoundCloud(m, from);
});

function fromYouTube(m) {
  if (!yt.ready) {
    // It answers: from here on it takes commands, and reports what it is asked to.
    clearInterval(yt.hello);
    yt.ready = true;
    for (const name of ["onStateChange", "onError"]) ytDo("addEventListener", name);
    if (yt.want) playYouTube(yt.want);
  }
  if (framed !== "youtube") return;
  if (m.event === "initialDelivery" || m.event === "infoDelivery") {
    const { videoData, playerState, currentTime, duration } = m.info ?? {};
    if (videoData?.errorCode && videoData.video_id === current()?.sourceId) failed();
    ytState(playerState, videoData?.video_id);
    // Until the new song plays, times still belong to the one before.
    if (currentTime != null && ytLast !== YT_ENDED) moved(currentTime * 1000, duration * 1000);
  }
  if (m.event === "onStateChange") ytState(m.info);
  if (m.event === "onError") failed();
}

const YT_ENDED = 0;
const YT_UNSTARTED = -1;
const YT_PAUSED = 2;
let ytLast = YT_ENDED;
/** The state comes twice (as an event and in the status); only changes count. A song starts
 * out as "ended", so a late repeat about the one before doesn't skip it. */
function ytState(state, video) {
  if (state == null || state === ytLast) return;
  if (video && video !== current()?.sourceId) return;
  ytLast = state;
  if (state === 1) playing(true);
  // While a song loads, a pause is still the one before it stopping.
  if (state === YT_PAUSED && !loading) playing(false);
  if (state === YT_ENDED) ended();
}

function fromSoundCloud(m, from) {
  if (m.method === "ready") {
    from.ready = true;
    for (const value of ["play", "pause", "finish", "error", "playProgress"]) say(from, { method: "addEventListener", value }, SC);
    if (from === sc) playSoundCloud();
  }
  if (from !== sc) return;
  if (m.method === "play") playing(true);
  if (m.method === "pause") playing(false);
  if (m.method === "playProgress") moved(m.value?.currentPosition, current()?.ms);
  if (m.method === "finish") ended();
  if (m.method === "error") failed();
}

let volume = Math.min(100, Math.max(0, Number(localStorage.getItem(VOLUME) ?? 80) || 0));
let lastVolume = volume || 80;

function applyVolume() {
  if (framed === "youtube") {
    ytDo(volume ? "unMute" : "mute");
    ytDo("setVolume", volume);
  } else scDo("setVolume", volume);
}

function setVolume(v) {
  volume = v;
  if (v) lastVolume = v;
  localStorage.setItem(VOLUME, v);
  applyVolume();
  drawVolume();
}

function seek(ms) {
  if (framed === "youtube") ytDo("seekTo", ms / 1000, true);
  else scDo("seekTo", ms);
  position = ms;
  drawTime();
}

// ---- the queue ------------------------------------------------------------------------------

// Entries are { song }, one per place in the list, so a song that is in it twice is two places.
/** The list in its own order, for when shuffle goes off again. */
let plain = [];
let queue = [];
let at = -1;
let shuffle = false;
/** "off", "all" or "one" */
let repeat = "off";
const current = () => queue[at]?.song;

let isPlaying = false;
let loading = false;
let position = 0;
let duration = 0;
let skips = 0;
let skipTimer = 0;
let waitTimer = 0;
/** The current song has been heard: its time has moved. */
let started = false;
/** The current song has already been reported as not playing. */
let broken = false;

function mix(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** The queue around one entry: shuffled behind it, or in the list's order. */
function arrange(entry) {
  queue = shuffle ? [entry, ...mix(plain.filter((e) => e !== entry))] : plain;
  at = queue.indexOf(entry);
}

/** Plays a list, from the song at `index` or from the top (anywhere when shuffled). */
function playList(songs, index) {
  const places = songs.map((song) => ({ song }));
  const picked = places[index];
  plain = places.filter((e) => e.song.source);
  if (!plain.length) return;
  arrange(picked ?? (shuffle ? plain[Math.floor(Math.random() * plain.length)] : plain[0]));
  skips = 0;
  playCurrent();
}

function playCurrent() {
  clearTimeout(skipTimer);
  isPlaying = false;
  loading = true;
  position = 0;
  started = false;
  reveal(false);
  duration = current().ms || 0;
  ytLast = YT_ENDED;
  broken = false;
  tell("");
  start(current());
  drawSong();
  clearTimeout(waitTimer);
  waitTimer = setTimeout(() => {
    loading = false;
    reveal(true);
    // Stopped before its first moment it is only black; this brings the picture and a play button.
    if (framed === "youtube" && (ytLast === YT_UNSTARTED || ytLast === YT_PAUSED)) ytDo("cueVideoById", current().sourceId);
    tell("This song is waiting. Tap play in the small player, or skip the ad there.");
    drawState();
  }, WAIT_MS);
}

function jump(to) {
  at = to;
  skips = 0;
  playCurrent();
}

function next() {
  if (at + 1 < queue.length) jump(at + 1);
  else if (repeat !== "off" && queue.length) jump(0);
}

function previous() {
  if (position > RESTART_MS || at <= 0) seek(0);
  else jump(at - 1);
}

function ended() {
  isPlaying = false;
  if (repeat === "one") return playCurrent();
  if (at + 1 < queue.length) {
    at++;
    return playCurrent();
  }
  if (repeat === "all") return jump(0);
  drawState();
}

function playing(on) {
  isPlaying = on;
  loading = false;
  if (on) skips = 0;
  drawState();
}

function moved(ms, total) {
  if (ms == null || !Number.isFinite(ms)) return;
  position = ms;
  if (total > 0) duration = total;
  if (!started && ms > 0) {
    started = true;
    clearTimeout(waitTimer);
    reveal(false);
    tell("");
    prepare(queue[at + 1]?.song);
  }
  drawTime();
}

/** The song may not play outside its own site, or is gone. */
function failed() {
  if (broken) return;
  broken = true;
  clearTimeout(waitTimer);
  reveal(false);
  isPlaying = loading = false;
  const more = at + 1 < queue.length && ++skips <= MAX_SKIPS;
  tell(more ? "This song can't play here. Skipping to the next one…" : "This song can't play here.", true);
  drawState();
  if (more) skipTimer = setTimeout(() => (at++, playCurrent()), SKIP_MS);
}

function toggle() {
  if (!current()) return;
  if (framed === "youtube") ytDo(isPlaying ? "pauseVideo" : "playVideo");
  else scDo(isPlaying ? "pause" : "play");
}

function setShuffle(on) {
  shuffle = on;
  if (queue[at]) arrange(queue[at]);
  drawSong();
}

function cycleRepeat() {
  repeat = { off: "all", all: "one", one: "off" }[repeat];
  drawSong();
}

// ---- pieces ---------------------------------------------------------------------------------

/** A cover, or an icon where there is none (or it is gone). */
function art(cover, size, fallback = "music") {
  const box = h("div.cover", {});
  const blank = () => box.replaceChildren(icon(fallback, Math.max(14, Math.round(size * 0.38)), fallback === "heart"));
  if (cover) box.append(h("img", { src: cover, alt: "", loading: "lazy", decoding: "async", draggable: "false", referrerpolicy: "no-referrer", onerror: blank }));
  else blank();
  return box;
}

const iconButton = (name, label, onclick, size = 18) => h("button.icon-btn", { type: "button", "aria-label": label, title: label, onclick }, icon(name, size));
const action = (name, label, onclick, props = {}) => h("button.btn" + (props.primary ? ".primary" : ""), { type: "button", onclick, disabled: !!props.disabled }, icon(name, 16), h("span", {}, label));
const bars = () => h("span.eq", { "aria-hidden": "true" }, h("i"), h("i"), h("i"));

function badge(song) {
  const [name, label] = { youtube: ["youtube", "YouTube"], soundcloud: ["cloud", "SoundCloud"] }[song.source] ?? ["alert", "Only plays in the app"];
  return h("span.badge", { title: label }, icon(name, 11));
}

/** A song in a list. */
function row(song, play, compact = false) {
  const el = h(
    "button.row" + (compact ? ".compact" : ""),
    { type: "button", disabled: !song.source, onclick: () => (song === current() ? toggle() : play()) },
    h("span.art", {}, art(song.cover, 44), bars()),
    h("span.text", {}, h("span.title", {}, song.title), h("span.artist", {}, badge(song), h("span.cut", {}, song.artist, song.source ? null : " · only plays in the app"))),
    compact ? null : h("span.album", {}, song.album),
    compact ? null : h("span.heart", song.liked ? { title: "Liked" } : {}, song.liked ? icon("heart", 16, true) : null),
    compact ? null : h("span.time", {}, song.ms ? time(song.ms) : ""),
  );
  el.song = song;
  readyOnRest(el);
  return el;
}

let restTimer = 0;
function readyOnRest(el) {
  el.onpointerenter = () => {
    clearTimeout(restTimer);
    restTimer = setTimeout(() => prepare(el.song), REST_MS);
  };
  el.onpointerleave = () => clearTimeout(restTimer);
}

function tile(title, sub, cover, onclick, fallback = "list", song = null) {
  const el = h("button.tile", { type: "button", onclick, disabled: !!song && !song.source }, h("span.art", {}, art(cover, 120, fallback), bars()), h("span.title", {}, title), h("span.sub", {}, sub));
  el.song = song;
  if (song) readyOnRest(el);
  return el;
}

function searchBox(placeholder, oninput) {
  const input = h("input", { type: "text", inputmode: "search", enterkeyhint: "search", placeholder, "aria-label": placeholder, spellcheck: "false", autocomplete: "off" });
  input.oninput = () => oninput(fold(input.value).split(/\s+/).filter(Boolean));
  return h("label.search", {}, icon("search", 15), input);
}

const matching = (words) => (song) => {
  const text = fold(`${song.title} ${song.artist} ${song.album}`);
  return words.every((w) => text.includes(w));
};

const empty = (name, title, text) => h("div.empty", {}, h("span.glyph", {}, icon(name, 26)), h("h2", {}, title), h("p", {}, text));

// ---- the backdrop ---------------------------------------------------------------------------

// The app reads the cover's colors. Here the cover itself lies behind everything, blurred until
// only its colors are left: other sites' pictures can be shown, but not read.
const backdrop = h("div.backdrop", { "aria-hidden": "true" }, h("div.shade"));
document.body.prepend(backdrop);
let glowing = null;

function glow(cover) {
  if (cover === glowing) return;
  glowing = cover;
  const old = backdrop.querySelectorAll(".glow");
  const leave = () => {
    for (const el of old) {
      el.classList.remove("on");
      setTimeout(() => el.remove(), 900);
    }
  };
  if (!cover) return leave();
  const img = h("img", { alt: "", referrerpolicy: "no-referrer" });
  const el = h("div.glow", {}, img);
  img.onload = () => {
    if (glowing !== cover) return el.remove();
    leave();
    el.classList.add("on");
  };
  img.src = cover;
  backdrop.prepend(el);
}

// ---- signing in -----------------------------------------------------------------------------

function drawSignIn(problem = "") {
  document.title = "Relay web player";
  document.body.className = "";
  glow(null);
  const error = h("p.problem", { role: "alert", hidden: !problem }, problem);
  const name = h("input", { name: "username", autocomplete: "username", autocapitalize: "none", spellcheck: "false", required: "" });
  const password = h("input", { name: "password", type: "password", autocomplete: "current-password", required: "" });
  const keep = h("input", { type: "checkbox", role: "switch" });
  const text = h("span", {}, "Sign in");
  const button = h("button.btn.primary.full", { type: "submit" }, text);
  const form = h("form", {}, h("label.field", {}, h("span", {}, "Username"), name), h("label.field", {}, h("span", {}, "Password"), password), h("label.keep", {}, h("span", {}, "Keep me signed in"), keep), error, button);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const user = name.value.trim();
    if (!user || !password.value) return;
    error.hidden = true;
    button.disabled = true;
    text.textContent = "Opening your library…";
    try {
      await signIn(user, password.value, keep.checked);
      drawApp();
    } catch (err) {
      if (!(err instanceof Problem)) console.error(err);
      error.textContent = err instanceof Problem ? err.message : "Your library couldn't be opened. Try again.";
      error.hidden = false;
      button.disabled = false;
      text.textContent = "Sign in";
    }
  };
  app.replaceChildren(
    h(
      "main.sign",
      {},
      h("div.panel.glass", {}, h("div.mark", {}, logo(54)), h("h1", {}, "Welcome back"), h("p.sub", {}, "Sign in with your Relay account to play your library here."), form),
      h("p.foot", {}, "Your password stays in this browser. No account yet? ", h("a", { href: "../" }, "Get Relay for Windows")),
    ),
  );
}

// ---- the app --------------------------------------------------------------------------------

const view = h("main.view");
const rail = h("div.rail.lists");
const nav = h("nav.sidebar", { "aria-label": "Library" });
const queueList = h("div.queue");
const side = h("aside.side.glass", { "aria-label": "Queue", hidden: true }, queueList);

const now = h("div.now");
const seekBar = h("input.seek", { type: "range", min: "0", max: "1000", value: 0, "aria-label": "Seek", disabled: true });
const elapsed = h("span.time");
const total = h("span.time");
const playButton = h("button.play", { type: "button", onclick: toggle, disabled: true });
const prevButton = iconButton("prev", "Previous", previous);
const nextButton = iconButton("next", "Next", next);
const modes = h("div.modes");
const queueButton = iconButton("queue", "Queue", () => setQueue(!document.body.classList.contains("queue-open")));
const muteButton = iconButton("volume", "Mute", () => setVolume(volume ? 0 : lastVolume));
const volumeBar = h("input", { type: "range", min: "0", max: "100", "aria-label": "Volume" });
const note = h("div.toast.glass", { role: "status", hidden: true });
const bar = h(
  "footer.bar.glass",
  {},
  seekBar,
  now,
  h("div.transport", {}, elapsed, prevButton, playButton, nextButton, total),
  h("div.tools", {}, modes, h("div.volume", {}, muteButton, volumeBar), queueButton),
);

const fillBar = (el, share) => el.style.setProperty("--p", `${Math.min(1, Math.max(0, share || 0)) * 100}%`);

let seeking = false;
seekBar.oninput = () => {
  seeking = true;
  elapsed.textContent = time((seekBar.value / 1000) * duration);
  fillBar(seekBar, seekBar.value / 1000);
};
seekBar.onchange = () => {
  seeking = false;
  seek((seekBar.value / 1000) * duration);
};
volumeBar.oninput = () => setVolume(Number(volumeBar.value));

function setQueue(open) {
  document.body.classList.toggle("queue-open", open);
  queueButton.ariaPressed = String(open);
}

function tell(text, link = false) {
  const song = current();
  note.hidden = !text;
  note.replaceChildren(icon("alert", 16), h("span", {}, text));
  if (link && song) {
    const [href, label] = song.source === "youtube" ? [`https://www.youtube.com/watch?v=${song.sourceId}`, "Open on YouTube"] : [`${SC}/player/?url=https%3A//api.soundcloud.com/tracks/${song.sourceId}`, "Open on SoundCloud"];
    note.append(h("a", { href, target: "_blank", rel: "noopener" }, label));
  }
}

/** Shuffle and repeat, as they are now. In the bar, and on phones in the queue. */
function modeButtons() {
  const mixed = iconButton("shuffle", "Shuffle", () => setShuffle(!shuffle));
  mixed.ariaPressed = String(shuffle);
  const again = iconButton(repeat === "one" ? "repeatOne" : "repeat", { off: "Repeat", all: "Repeating the queue", one: "Repeating this song" }[repeat], cycleRepeat);
  again.ariaPressed = String(repeat !== "off");
  return [mixed, again];
}

/** Everything that changes with the song, the queue or its modes. */
function drawSong() {
  const song = current();
  document.body.classList.toggle("has-song", !!song);
  side.hidden = !song;
  now.replaceChildren(
    ...(song
      ? [art(song.cover, 44), h("div.text", {}, h("div.title", {}, song.title), h("div.artist", {}, badge(song), h("span.cut", {}, song.artist))), song.liked ? h("span.heart", { title: "Liked" }, icon("heart", 17, true)) : null].filter(Boolean)
      : [art(null, 44), h("div.text", {}, h("div.title.dim", {}, "Nothing playing"))]),
  );
  glow(song?.cover ?? library?.lists.find((l) => l.cover)?.cover ?? null);
  modes.replaceChildren(...modeButtons());
  prevButton.disabled = playButton.disabled = seekBar.disabled = !song;
  nextButton.disabled = !song || (at + 1 >= queue.length && repeat === "off");
  const coming = queue.slice(at + 1, at + 51);
  queueList.replaceChildren(h("div.queue-head", {}, h("h3", {}, "Next up"), modeButtons()), ...(coming.length ? coming.map((e, i) => row(e.song, () => jump(at + 1 + i), true)) : [h("p.none", {}, "Nothing queued.")]));
  queueList.scrollTop = 0;
  drawTime();
  drawState();
}

/** Playing, paused or loading. */
function drawState() {
  const song = current();
  document.title = song && isPlaying ? `${song.title} · ${song.artist}` : "Relay web player";
  document.body.classList.toggle("playing", isPlaying);
  playButton.replaceChildren(loading ? h("span.spinner") : icon(isPlaying ? "pause" : "play", 18));
  playButton.title = playButton.ariaLabel = isPlaying ? "Pause" : "Play";
  for (const el of view.querySelectorAll(".row, .tile")) if (el.song) el.ariaCurrent = String(el.song === song);
}

function drawTime() {
  const song = current();
  if (seeking) return;
  elapsed.textContent = song ? time(position) : "";
  total.textContent = song && duration ? time(duration) : "";
  seekBar.value = duration ? Math.round((position / duration) * 1000) : 0;
  seekBar.setAttribute("aria-valuetext", time(position));
  fillBar(seekBar, position / duration);
}

function drawVolume() {
  volumeBar.value = volume;
  fillBar(volumeBar, volume / 100);
  muteButton.replaceChildren(icon(volume ? (volume < 50 ? "volumeLow" : "volume") : "volumeOff", 18));
  muteButton.title = muteButton.ariaLabel = volume ? "Mute" : "Unmute";
}

// ---- pages ----------------------------------------------------------------------------------

const open = (list) => () => (location.hash = `list/${encodeURIComponent(list.id)}`);
const shelf = (title, tiles, cls = "") => h("section", {}, h("h2", {}, title), h("div.tiles" + cls, {}, tiles));
const listTile = (list) => tile(list.name, count(list.songs.length), list.cover, open(list), list.icon ?? "list");

function homePage() {
  const hour = new Date().getHours();
  const hello = hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const { lists, recent, most } = library;
  const songTiles = (songs) => songs.map((s, i) => tile(s.title, s.artist, s.cover, () => (s === current() ? toggle() : playList(songs, i)), "music", s));
  return [
    h("h1.page-title", {}, `${hello}, ${library.name || session.username}`),
    h("div.quick", {}, lists.slice(0, 6).map((l) => h("button", { type: "button", onclick: open(l) }, art(l.cover, 56, l.icon ?? "list"), h("span", {}, l.name)))),
    recent.length ? shelf("Recently played", songTiles(recent), ".one") : null,
    lists.length > 1 ? shelf("Your playlists", lists.slice(1, 13).map(listTile)) : null,
    most.length ? h("section", {}, h("h2", {}, "Most played"), h("div.rows", {}, most.map((s, i) => row(s, () => playList(most, i))))) : null,
  ];
}

function libraryPage() {
  const songs = library.songs.length;
  return [h("h1.page-title", {}, "Library"), h("p.lead", {}, `${library.lists.length - 1} ${library.lists.length === 2 ? "playlist" : "playlists"} · ${count(songs)}`), h("div.tiles", {}, library.lists.map(listTile))];
}

function searchPage() {
  const results = h("div.results", {});
  const draw = (words) => {
    if (!words.length) return results.replaceChildren(empty("search", "Search your library", "Find any song, artist or playlist you have in Relay."));
    const lists = library.lists.filter((l) => words.every((w) => fold(l.name).includes(w)));
    const songs = library.songs.filter(matching(words)).slice(0, MAX_RESULTS);
    results.replaceChildren(
      ...[
        lists.length ? shelf("Playlists", lists.map(listTile)) : null,
        songs.length ? h("section", {}, h("h2", {}, "Songs"), h("div.rows", {}, songs.map((s, i) => row(s, () => playList(songs, i))))) : null,
        lists.length || songs.length ? null : empty("search", "Nothing found", "Try another word, or part of the name."),
      ].filter(Boolean),
    );
    drawState();
  };
  draw([]);
  const box = searchBox("Songs, artists and playlists", draw);
  box.classList.add("big");
  setTimeout(() => box.querySelector("input").focus());
  return [h("h1.page-title", {}, "Search"), box, results];
}

function listPage(list) {
  const rows = h("div.rows", {}, list.songs.map((s, i) => row(s, () => playList(list.songs, i))));
  const none = h("p.none", { hidden: true }, "No song in this list matches.");
  const any = list.songs.some((s) => s.source);
  const play = (mixed) => {
    shuffle = mixed;
    playList(list.songs);
  };
  return [
    h(
      "header.list-head",
      {},
      art(list.cover, 168, list.icon ?? "list"),
      h(
        "div.info",
        {},
        h("span.kind", {}, list.kind),
        h("h1", { title: list.name }, list.name),
        h("div.chips", {}, h("span.chip", {}, icon("music", 13), `${count(list.songs.length)} · ${length(list.songs)}`)),
        h(
          "div.actions",
          {},
          action("play", "Play all", () => play(false), { primary: true, disabled: !any }),
          action("shuffle", "Shuffle", () => play(true), { disabled: !any }),
          list.songs.length > 8
            ? searchBox("Search in this list", (words) => {
                const fits = matching(words);
                for (const el of rows.children) el.hidden = !fits(el.song);
                none.hidden = [...rows.children].some((el) => !el.hidden);
              })
            : null,
        ),
      ),
    ),
    list.songs.length ? rows : empty(list.icon ?? "music", list.id === "liked" ? "Songs you like show up here" : "This playlist is empty", "Add songs in Relay on your PC. They appear here after the next sync."),
    none,
  ];
}

function drawPage() {
  if (!session || !library) return;
  const [name, id] = location.hash.slice(1).split("/");
  const list = name === "list" && library.lists.find((l) => l.id === decodeURIComponent(id ?? ""));
  const page = list ? listPage(list) : name === "library" ? libraryPage() : name === "search" ? searchPage() : homePage();
  view.replaceChildren(h("div.page", {}, page));
  const here = list ? `list/${id}` : ["library", "search"].includes(name) ? name : "home";
  for (const el of nav.querySelectorAll("[data-to]")) el.ariaCurrent = el.dataset.to === here ? "page" : null;
  // On a phone the queue covers the page that was just opened.
  if (innerWidth <= PHONE) setQueue(false);
  scrollTo(0, 0);
  drawState();
}

function drawNav() {
  const go = (to, name, label) => h("button", { type: "button", "data-to": to, title: label, "aria-label": label, onclick: () => (location.hash = to) }, icon(name, 20), h("span", {}, label));
  const refresh = h("button", { type: "button", title: "Refresh your library", "aria-label": "Refresh your library" }, icon("refresh", 19), h("span", {}, "Refresh"));
  refresh.onclick = async () => {
    refresh.disabled = true;
    try {
      await load();
      drawNav();
      drawPage();
    } catch (e) {
      if (e.code === "signed_out") return leave(e.message);
      tell(e instanceof Problem ? e.message : "Your library couldn't be refreshed.");
      setTimeout(() => tell(""), 6000);
    }
    refresh.disabled = false;
  };
  rail.replaceChildren(
    ...library.lists.flatMap((l) => [
      h("button", { type: "button", "data-to": `list/${encodeURIComponent(l.id)}`, title: l.name, "aria-label": l.name, onclick: open(l) }, art(l.cover, 36, l.icon ?? "list")),
      ...(l.icon ? [h("div.sep")] : []),
    ]),
  );
  nav.replaceChildren(
    h("div.logo", {}, logo(32)),
    h("div.rail", {}, go("home", "home", "Home"), go("search", "search", "Search"), go("library", "library", "Library")),
    rail,
    h("div.end", {}, refresh, h("button", { type: "button", title: `Sign out ${session.username}`, "aria-label": "Sign out", onclick: () => (innerWidth > PHONE || confirm("Sign out of Relay on this phone?")) && leave() }, icon("logout", 19), h("span", {}, "Sign out"))),
  );
}

function leave(problem) {
  if (session) signOutThere();
  saved.clear();
  library = null;
  clearTimeout(skipTimer);
  clearTimeout(waitTimer);
  clearInterval(yt?.hello);
  plain = queue = [];
  at = -1;
  isPlaying = loading = false;
  framed = yt = sc = ahead = null;
  stage.replaceChildren();
  tell("");
  drawSong();
  history.replaceState(null, "", location.pathname);
  drawSignIn(problem);
}

function drawApp() {
  app.replaceChildren(nav, view, side, note, bar, stage);
  openYouTube();
  // The first SoundCloud player takes longest; after this one the browser knows its files.
  prepare(library.songs.find((s) => s.source === "soundcloud"));
  document.body.className = "signed-in";
  setQueue(innerWidth > PHONE);
  drawVolume();
  drawNav();
  drawSong();
  drawPage();
}

addEventListener("hashchange", drawPage);
addEventListener("keydown", (e) => {
  if (!session || !library || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.target.closest?.("input, button, a")) return;
  if (e.key === " ") toggle();
  else if (e.key === "/") location.hash = "search";
  else return;
  e.preventDefault();
});

session = saved.read();
if (session?.token) {
  app.replaceChildren(h("main.sign", {}, h("div.opening", {}, logo(54), h("span.spinner"))));
  load().then(drawApp, (e) => {
    // Without internet the sign-in stays saved for the next visit.
    if (e.code === "signed_out") saved.clear();
    else if (!(e instanceof Problem)) console.error(e);
    drawSignIn(e instanceof Problem ? e.message : "Your library couldn't be opened. Please sign in again.");
  });
} else drawSignIn();
