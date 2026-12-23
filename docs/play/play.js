// Relay's web player: signs in to Relay Online, opens the synced library in this browser and
// plays its songs through YouTube's and SoundCloud's own players.
//
// The password never leaves this page. Like the app (src-tauri/src/online.rs), two keys are
// made from it with Argon2: one proves the account to the server, the other opens the library,
// which the server only has encrypted.
import { argon2idAsync, sha256, xchacha20poly1305 } from "./crypto.js";

const SERVER = "https://relay.desires-c82.workers.dev";
/** Whether SoundCloud songs play here. Off, they show as songs that only play in the app. */
const SOUNDCLOUD = true;
const STORE = "relay.web";
/** After this many songs in a row that won't play, stop instead of skipping on. */
const MAX_SKIPS = 4;
const SKIP_MS = 2500;

const app = document.getElementById("app");

// ---- small helpers --------------------------------------------------------------------------

function h(tag, props = {}, ...children) {
  const [name, ...classes] = tag.split(".");
  const el = document.createElement(name || "div");
  if (classes.length) el.className = classes.join(" ");
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on") || k === "value" || k === "hidden" || k === "disabled" || k === "checked") el[k] = v;
    else if (v != null) el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c != null));
  return el;
}

const ICONS = {
  play: "M8 5v14l11-7z",
  pause: "M6 5h4v14H6zM14 5h4v14h-4z",
  next: "M6 5v14l9-7zM16 5h3v14h-3z",
  prev: "M18 5v14l-9-7zM5 5h3v14H5z",
  shuffle: "M17 3l5 4-5 4V8.500h-2.200L6.500 18H2v-3h3.100L13.400 5.500H17zM2 6h4.500l2.400 2.700-2 2.300L5.100 9H2zM12.900 13.300 14.800 15.500H17V13l5 4-5 4v-2.500h-3.600l-2.500-2.900z",
  heart: "M12 21C5 15.500 2.500 12.200 2.500 8.500A5 5 0 0 1 12 6.200a5 5 0 0 1 9.500 2.300C21.500 12.200 19 15.500 12 21z",
  music: "M9 4v11.200A3.500 3.500 0 1 0 11 18.300V8h7V4z",
};
function svg(viewBox, ...shapes) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  el.setAttribute("viewBox", viewBox);
  el.setAttribute("aria-hidden", "true");
  for (const [name, attrs] of shapes) {
    const shape = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
    el.append(shape);
  }
  return el;
}
const icon = (name) => svg("0 0 24 24", ["path", { d: ICONS[name] }]);
const logo = () =>
  svg("12 28 76 60", ["path", { d: "M24 58a26 26 0 0 1 52 0z" }], ["rect", { x: 14, y: 64, width: 72, height: 7, rx: 3.5, "fill-opacity": 0.44 }], ["rect", { x: 31, y: 77, width: 38, height: 7, rx: 3.5, "fill-opacity": 0.22 }]);

const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (s) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
const time = (ms) => (ms > 0 ? `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}` : "");
const songs = (n) => `${n} ${n === 1 ? "song" : "songs"}`;
const fold = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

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

/** Playlists and liked songs, each song with where it can play from. */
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
  const song = (id) => {
    const track = tracks.get(id);
    if (!track) return null;
    const own = track.source === "youtube" || track.source === "soundcloud";
    // Imported songs play through the match the app found for them.
    const from = own ? id : (matches.get(id) ?? "");
    const [source, ...rest] = from.split(":");
    const sourceId = rest.join(":");
    const plays = (source === "youtube" && /^[\w-]{11}$/.test(sourceId)) || (SOUNDCLOUD && source === "soundcloud" && /^\d+$/.test(sourceId));
    return {
      title: track.title,
      artist: (track.artists ?? []).map((a) => a.name).join(", "),
      cover: /^https:\/\//.test(track.cover ?? "") ? track.cover : null,
      ms: track.durationMs,
      source: plays ? source : null,
      sourceId,
    };
  };
  const pictures = new Map(rows("playlist_covers").map((c) => [c.playlist_id, c.image]));
  const items = Map.groupBy ? Map.groupBy(rows("playlist_items"), (i) => i.playlist_id) : groupBy(rows("playlist_items"), "playlist_id");
  const playlists = rows("playlists")
    .filter((p) => !p.deleted_at)
    .sort((a, b) => a.position - b.position || a.created_at - b.created_at)
    .map((p) => {
      const list = (items.get(p.id) ?? []).sort((a, b) => a.position - b.position).map((i) => song(i.track_id)).filter(Boolean);
      const picture = pictures.get(p.id);
      const cover = picture ? URL.createObjectURL(new Blob([fromHex(picture)])) : /^https:\/\//.test(p.cover ?? "") ? p.cover : (list.find((s) => s.cover)?.cover ?? null);
      return { name: p.name, cover, songs: list };
    });
  const liked = rows("likes").sort((a, b) => b.liked_at - a.liked_at).map((l) => song(l.track_id)).filter(Boolean);
  return [{ name: "Liked Songs", liked: true, cover: null, songs: liked }, ...playlists];
}

function groupBy(rows, key) {
  const map = new Map();
  for (const r of rows) map.has(r[key]) ? map.get(r[key]).push(r) : map.set(r[key], [r]);
  return map;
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
let library = [];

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
// runs in this page, next to the signed-in session.
const YT = "https://www.youtube-nocookie.com";
const SC = "https://w.soundcloud.com";

const stage = h("div.stage");
let frame = null;
/** "youtube" or "soundcloud": whose player is in the stage. */
let framed = null;
let ytReady = false;
let ytHello = 0;

const say = (message, origin) => frame?.contentWindow?.postMessage(JSON.stringify(message), origin);
const ytDo = (func, ...args) => say({ event: "command", func, args, id: 1, channel: "widget" }, YT);

function show(source, src, title) {
  clearInterval(ytHello);
  ytReady = false;
  framed = source;
  frame = h("iframe", { src, title, allow: "autoplay; encrypted-media; fullscreen; picture-in-picture", allowfullscreen: "" });
  stage.replaceChildren(frame);
}

function start(song) {
  if (song.source === "youtube") {
    // The same player goes on to the next song: iPhones let it, after the first tap.
    if (framed === "youtube" && ytReady) return ytDo("loadVideoById", song.sourceId);
    const query = new URLSearchParams({ enablejsapi: "1", autoplay: "1", playsinline: "1", rel: "0", origin: location.origin });
    show("youtube", `${YT}/embed/${song.sourceId}?${query}`, "YouTube player");
    ytHello = setInterval(() => say({ event: "listening", id: 1, channel: "widget" }, YT), 250);
  } else {
    const query = new URLSearchParams({ url: `https://api.soundcloud.com/tracks/${song.sourceId}`, auto_play: "true", visual: "true", show_comments: "false", hide_related: "true" });
    show("soundcloud", `${SC}/player/?${query}`, "SoundCloud player");
  }
}

addEventListener("message", (e) => {
  if (!frame || e.source !== frame.contentWindow || e.origin !== (framed === "youtube" ? YT : SC)) return;
  let m;
  try {
    m = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
  } catch {
    return;
  }
  if (framed === "youtube") {
    if (!ytReady) {
      // It answers: from here on it takes commands, and reports what it is asked to.
      clearInterval(ytHello);
      ytReady = true;
      for (const name of ["onStateChange", "onError"]) ytDo("addEventListener", name);
    }
    if (m.event === "initialDelivery" || m.event === "infoDelivery") {
      if (m.info?.videoData?.errorCode && m.info.videoData.video_id === queue.current()?.sourceId) failed();
      ytState(m.info?.playerState, m.info?.videoData?.video_id);
    }
    if (m.event === "onStateChange") ytState(m.info);
    if (m.event === "onError") failed();
  } else {
    if (m.method === "ready") {
      for (const value of ["play", "pause", "finish", "error"]) say({ method: "addEventListener", value }, SC);
      say({ method: "play" }, SC);
    }
    if (m.method === "play") playing(true);
    if (m.method === "pause") playing(false);
    if (m.method === "finish") step(1);
    if (m.method === "error") failed();
  }
});

const YT_ENDED = 0;
let ytLast = YT_ENDED;
/** The state comes twice (as an event and in the status); only changes count. A song starts
 * out as "ended", so a late repeat about the one before doesn't skip it. */
function ytState(state, video) {
  if (state == null || state === ytLast) return;
  if (video && video !== queue.current()?.sourceId) return;
  ytLast = state;
  if (state === 1) playing(true);
  if (state === 2) playing(false);
  if (state === YT_ENDED) step(1);
}

// ---- the queue ------------------------------------------------------------------------------

const queue = {
  songs: [],
  at: -1,
  shuffle: false,
  /** The list in its own order, for when shuffle goes off again. */
  plain: [],
  current() {
    return this.songs[this.at];
  },
};
let isPlaying = false;
let skips = 0;
let skipTimer = 0;
/** The current song has already been reported as not playing. */
let broken = false;
let message = "";

function mix(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function playList(list, song) {
  queue.plain = list.filter((s) => s.source);
  if (!queue.plain.length) return;
  song ??= queue.shuffle ? queue.plain[Math.floor(Math.random() * queue.plain.length)] : queue.plain[0];
  queue.songs = queue.shuffle ? [song, ...mix(queue.plain.filter((s) => s !== song))] : queue.plain;
  queue.at = queue.songs.indexOf(song);
  skips = 0;
  playCurrent();
}

function playCurrent() {
  clearTimeout(skipTimer);
  message = "";
  isPlaying = false;
  ytLast = YT_ENDED;
  broken = false;
  start(queue.current());
  drawPlayer();
}

function step(by) {
  const to = queue.at + by;
  if (to < 0 || to >= queue.songs.length) {
    isPlaying = false;
    return drawPlayer();
  }
  queue.at = to;
  playCurrent();
}

function playing(on) {
  isPlaying = on;
  if (on) {
    skips = 0;
    message = "";
  }
  drawPlayer();
}

/** The song may not play outside its own site, or is gone. */
function failed() {
  if (broken) return;
  broken = true;
  isPlaying = false;
  const more = queue.at + 1 < queue.songs.length && ++skips <= MAX_SKIPS;
  message = more ? "This song can't play here. Skipping to the next one…" : "This song can't play here.";
  drawPlayer();
  if (more) skipTimer = setTimeout(() => step(1), SKIP_MS);
}

function toggle() {
  if (!queue.current()) return;
  if (framed === "youtube") ytDo(isPlaying ? "pauseVideo" : "playVideo");
  else say({ method: isPlaying ? "pause" : "play" }, SC);
}

function setShuffle(on) {
  queue.shuffle = on;
  const song = queue.current();
  if (song) {
    queue.songs = on ? [song, ...mix(queue.plain.filter((s) => s !== song))] : queue.plain;
    queue.at = queue.songs.indexOf(song);
  }
  drawPlayer();
}

// ---- screens --------------------------------------------------------------------------------

function art(cover, fallback = "music") {
  const blank = () => h("div.art", {}, icon(fallback));
  if (!cover) return blank();
  const img = h("img.art", { src: cover, alt: "", loading: "lazy", referrerpolicy: "no-referrer" });
  img.onerror = () => img.replaceWith(blank());
  return img;
}

function songRow(song, onclick) {
  const el = h("button.song", { type: "button", disabled: !song.source, onclick }, art(song.cover), h("div", {}, h("b", {}, song.title), h("span", {}, song.source ? song.artist : `${song.artist} · only plays in the app`)), h("time", {}, time(song.ms)));
  el.song = song;
  return el;
}

function drawSignIn(problem = "") {
  document.title = "Relay web player";
  const error = h("p.problem", { role: "alert", hidden: !problem }, problem);
  const name = h("input.field", { name: "username", autocomplete: "username", autocapitalize: "none", spellcheck: "false", required: "" });
  const password = h("input.field", { name: "password", type: "password", autocomplete: "current-password", required: "" });
  const keep = h("input", { type: "checkbox" });
  const button = h("button.primary", { type: "submit" }, "Sign in");
  const form = h("form", {}, h("label", {}, "Username", name), h("label", {}, "Password", password), h("label.keep", {}, keep, "Keep me signed in on this device"), error, button);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const user = name.value.trim();
    if (!user || !password.value) return;
    error.hidden = true;
    button.disabled = true;
    button.textContent = "Opening your library…";
    try {
      await signIn(user, password.value, keep.checked);
      drawApp();
    } catch (err) {
      if (!(err instanceof Problem)) console.error(err);
      error.textContent = err instanceof Problem ? err.message : "Your library couldn't be opened. Try again.";
      error.hidden = false;
      button.disabled = false;
      button.textContent = "Sign in";
    }
  };
  app.replaceChildren(
    h(
      "main.sign",
      {},
      h("div", {}, h("h1", {}, "Your Relay library"), h("p.dim", {}, "Sign in with your Relay Online account.")),
      form,
      h("small", {}, "Your password stays in this browser. No account yet? ", h("a", { href: "../" }, "Get Relay for Windows"), " and turn on library sync there."),
    ),
  );
}

const view = h("main.library");
const player = h("aside.player.empty", { "aria-label": "Player" });
const now = { title: h("h2"), artist: h("p.dim") };
const button = (name, label, onclick, cls = "") => h("button" + cls, { type: "button", "aria-label": label, title: label, onclick }, icon(name));
const controls = {
  shuffle: button("shuffle", "Shuffle", () => setShuffle(!queue.shuffle), ".small"),
  prev: button("prev", "Previous song", () => step(-1)),
  play: button("play", "Play", toggle, ".play"),
  next: button("next", "Next song", () => step(1)),
};
const note = h("p.message", { "aria-live": "polite" });
const upNext = h("div.next");

function drawPlayer() {
  const song = queue.current();
  player.classList.toggle("empty", !song);
  if (song) {
    now.title.textContent = song.title;
    now.artist.textContent = song.artist;
    document.title = isPlaying ? `${song.title} · ${song.artist}` : "Relay web player";
  }
  controls.play.replaceChildren(icon(isPlaying ? "pause" : "play"));
  controls.play.ariaLabel = controls.play.title = isPlaying ? "Pause" : "Play";
  controls.shuffle.ariaPressed = String(queue.shuffle);
  controls.prev.disabled = queue.at <= 0;
  controls.next.disabled = queue.at + 1 >= queue.songs.length;
  note.textContent = message;
  if (message && song) {
    const href = song.source === "youtube" ? `https://www.youtube.com/watch?v=${song.sourceId}` : `https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/${song.sourceId}`;
    note.append(" ", h("a", { href, target: "_blank", rel: "noopener" }, song.source === "youtube" ? "Open on YouTube" : "Open on SoundCloud"));
  }
  const coming = queue.songs.slice(queue.at + 1, queue.at + 9);
  upNext.replaceChildren(
    ...(coming.length
      ? [
          h("h2", {}, "Up next"),
          h(
            "div.songs",
            {},
            coming.map((s, i) => {
              const at = queue.at + 1 + i;
              return songRow(s, () => {
                queue.at = at;
                skips = 0;
                playCurrent();
              });
            }),
          ),
        ]
      : []),
  );
  for (const row of view.querySelectorAll(".song")) row.ariaCurrent = String(row.song === song);
}

function bar(back) {
  const refresh = h("button.quiet", { type: "button" }, "Refresh");
  refresh.onclick = async () => {
    refresh.disabled = true;
    try {
      await load();
      drawLists();
    } catch (e) {
      e.code === "signed_out" ? leave(e.message) : ((message = e.message), drawPlayer());
    }
    refresh.disabled = false;
  };
  const out = h("button.quiet", { type: "button", onclick: () => leave() }, "Sign out");
  return h("div.bar", {}, back ?? h("strong", {}, logo(), "Relay"), back ? null : refresh, out);
}

function leave(problem) {
  if (session) signOutThere();
  saved.clear();
  library = [];
  clearTimeout(skipTimer);
  clearInterval(ytHello);
  Object.assign(queue, { songs: [], plain: [], at: -1 });
  frame = framed = null;
  drawSignIn(problem);
}

function drawLists() {
  view.replaceChildren(
    bar(),
    h("h1", {}, `Hi, ${session.username}`),
    h(
      "div.lists",
      {},
      library.map((list) => h("button", { type: "button", onclick: () => drawList(list) }, art(list.cover, list.liked ? "heart" : "music"), h("b", {}, list.name), h("span.dim", {}, songs(list.songs.length)))),
    ),
  );
}

function drawList(list) {
  const rows = h("div.songs", {}, list.songs.map((s) => songRow(s, () => playList(list.songs, s))));
  const search = h("input.field", { type: "text", inputmode: "search", placeholder: "Search in this list", "aria-label": "Search in this list" });
  search.oninput = () => {
    const words = fold(search.value).split(/\s+/).filter(Boolean);
    for (const row of rows.children) {
      const text = fold(`${row.song.title} ${row.song.artist}`);
      row.hidden = !words.every((w) => text.includes(w));
    }
  };
  const any = list.songs.some((s) => s.source);
  view.replaceChildren(
    bar(h("button.quiet.back", { type: "button", onclick: drawLists }, "← Library")),
    h("div.head", {}, h("h1", {}, list.name), h("p.dim", {}, songs(list.songs.length)), h("div.row", {}, h("button.primary", { type: "button", disabled: !any, onclick: () => playList(list.songs) }, "Play all")), list.songs.length > 8 ? search : null),
    rows,
  );
  // A list opens at its top, not where the library was scrolled to.
  scrollTo(0, 0);
  drawPlayer();
}

function drawApp() {
  stage.replaceChildren(h("p.idle", {}, "Pick a song from your library."));
  player.replaceChildren(stage, h("div.now", {}, now.title, now.artist), h("div.controls", {}, controls.shuffle, controls.prev, controls.play, controls.next), note, upNext);
  now.title.textContent = now.artist.textContent = "";
  app.replaceChildren(h("div.shell", {}, view, player));
  drawLists();
  drawPlayer();
}

session = saved.read();
if (session?.token) {
  app.replaceChildren(h("main.sign", {}, h("p.dim", {}, "Opening your library…")));
  load().then(drawApp, (e) => {
    // Without internet the sign-in stays saved for the next visit.
    if (e.code === "signed_out") saved.clear();
    drawSignIn(e instanceof Problem ? e.message : "Your library couldn't be opened. Please sign in again.");
  });
} else drawSignIn();
