// The phone remote. Everything shown comes from Relay on the PC; text goes in as text, never
// as HTML. Two players share one screen: the PC's, driven by commands, and the phone's own
// (an <audio> element with its own queue). `output` says which one the buttons mean.
"use strict";

const $ = (id) => document.getElementById(id);
const audio = $("audio");
let T = {};
const t = (key) => T[key] ?? "";

const store = {
  get(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem("relay." + key)) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem("relay." + key, JSON.stringify(value));
    } catch {
      /* private mode or full: it just isn't remembered */
    }
  },
};

const ICONS = {
  play: ['<path d="M7 4.5v15l13-7.5z"/>', 1],
  pause: ['<path d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z"/>', 1],
  next: ['<path d="M5 4.5v15l11-7.5z"/><path d="M19 5v14"/>', 1],
  prev: ['<path d="M19 4.5v15L8 12z"/><path d="M5 5v14"/>', 1],
  shuffle: ['<path d="m18 14 4 4-4 4"/><path d="m18 2 4 4-4 4"/><path d="M2 18h2a4 4 0 0 0 3.3-1.7l5.4-8.6A4 4 0 0 1 16 6h6"/><path d="M2 6h2a4 4 0 0 1 3.6 2.2M22 18h-6a4 4 0 0 1-3.3-1.8l-.4-.5"/>'],
  repeat: ['<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>'],
  one: ['<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/><path d="M11 10h1v4"/>'],
  heart: ['<path d="M20.8 5.6a5.5 5.5 0 0 0-7.8 0L12 6.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 22l8.8-8.6a5.5 5.5 0 0 0 0-7.8z"/>'],
  library: ['<path d="m16 6 4 14M12 6v14M8 8v12M4 4v16"/>'],
  search: ['<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>'],
  queue: ['<path d="M3 6h18M3 12h12M3 18h8"/><path d="m17 14 5 3-5 3z"/>'],
  add: ['<path d="M5 12h14M12 5v14"/>'],
  down: ['<path d="m6 9 6 6 6-6"/>'],
  back: ['<path d="m15 18-6-6 6-6"/>'],
  volume: ['<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>'],
  music: ['<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>'],
};
function icon(name, solid = false) {
  const [paths, always] = ICONS[name];
  const box = document.createElement("template");
  // Only the fixed drawings above, never data.
  box.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
  const svg = box.content.firstChild;
  if (always || solid) svg.classList.add("solid");
  return svg;
}

/** Builds an element: h("button.pill", {onclick}, "text", child). */
function h(kind, props = {}, ...children) {
  const [tag, ...classes] = kind.split(".");
  const el = document.createElement(tag || "div");
  if (classes.length) el.className = classes.join(" ");
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on") || k === "value" || k === "hidden" || k === "disabled") el[k] = v;
    else if (v != null) el.setAttribute(k, v);
  }
  el.append(...children.filter((c) => c != null && c !== false));
  return el;
}
const iconButton = (name, label, onclick, cls = "", solid = false) => h("button.icon" + (cls ? "." + cls : ""), { "aria-label": label, onclick }, icon(name, solid));

let toastTimer = 0;
function toast(text) {
  $("toast").textContent = text;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 2600);
}

const artists = (track) => track.artists.map((a) => a.name).join(", ");
function time(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "0:00";
  const s = Math.floor(ms / 1000);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}
function coverUrl(url, size) {
  if (/googleusercontent\.com|ggpht\.com/.test(url)) url = url.replace(/=w\d+-h\d+[^&?#]*$/, `=w${size}-h${size}-l90-rj`);
  return "/cover?u=" + encodeURIComponent(url);
}
function art(url, size = 120, cls = "") {
  const blank = () => h("div.art" + cls, {}, icon("music"));
  if (!url) return blank();
  const img = h("img.art" + cls, { alt: "", loading: "lazy", src: coverUrl(url, size) });
  img.onerror = () => img.replaceWith(blank());
  return img;
}

// ---- talking to the PC ----------------------------------------------------------------------

class ApiError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
async function api(path, body, signal) {
  let res;
  try {
    res = await fetch("/api/" + path, body === undefined ? { signal } : { method: "POST", headers: { "x-relay": "1", "content-type": "application/json" }, body: JSON.stringify(body), signal });
  } catch {
    throw new ApiError("no_connection");
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  if (data.error === "not_paired") showPairing();
  throw new ApiError(data.error ?? "failed");
}
const problemText = (e) => (e.code === "no_connection" ? t("noConnection") : e.code === "locked" ? t("locked") : t("failed"));
const complain = (e) => toast(problemText(e));
const send = (action, extra = {}) => api("command", { action, ...extra }).catch(complain);

let pc = {};
let pcAt = 0;
let pcQueue = [];
let queueRev = -1;
let link = "ok";
let liked = new Set();
let polling = null;

/** Waits for news from the PC, over and over, while the page is visible. */
async function poll() {
  polling?.abort();
  const mine = (polling = new AbortController());
  let since = 0;
  while (!mine.signal.aborted) {
    try {
      const news = await api("state?since=" + since, undefined, mine.signal);
      if (mine.signal.aborted) return;
      since = news.seq;
      pc = news.player;
      pcAt = Date.now();
      if (news.queueRev !== queueRev) {
        pcQueue = await api("queue", undefined, mine.signal);
        queueRev = news.queueRev;
        if (output === "pc" && view.name === "queue") draw();
      }
      setLink("ok");
      refresh();
    } catch (e) {
      if (mine.signal.aborted || !paired) return;
      setLink(e.code);
      since = 0;
      await new Promise((r) => setTimeout(r, 2500));
    }
  }
}
function setLink(state) {
  if (state === link) return;
  const wasBad = link !== "ok";
  link = state;
  // Whatever the lists failed to load meanwhile is loaded now.
  if (wasBad && state === "ok") loadLibrary();
  drawBanner();
}
function drawBanner() {
  document.querySelector(".banner")?.remove();
  if (link === "ok") return;
  const text = link === "locked" || link === "signed_out" ? t("locked") : link === "other_account" ? t("otherAccount") : t("noConnection");
  $("app").prepend(h("div.banner", {}, text));
}

// ---- the phone's own player -------------------------------------------------------------------

let output = store.get("output", "pc");
/** The phone's queue; survives the browser throwing the page away. */
const mine = Object.assign({ items: [], index: 0, positionMs: 0, shuffle: false, repeat: "off" }, store.get("queue", {}));
/** What this phone needs: 0 plays everything as it is, 1 needs some songs converted. */
const baseFit = audio.canPlayType('audio/webm; codecs="opus"') ? 0 : 1;
let fit = baseFit;
let loadedAt = -1;
let startAt = 0;
let wantsPlay = false;
let heard = 0;
let heardFrom = 0;
let counted = false;
let failsInARow = 0;
let retried = false;

const song = () => mine.items[mine.index] ?? null;
function saveMine() {
  mine.positionMs = audio.currentTime * 1000 || startAt * 1000 || 0;
  store.set("queue", { ...mine, items: mine.items.slice(0, 500) });
}
/** Loads the current song. Called straight from a tap or from "ended", so phones allow sound. */
function load(play, at = 0) {
  const s = song();
  if (!s) return;
  fit = baseFit;
  retried = false;
  heard = 0;
  counted = false;
  loadedAt = mine.index;
  setSource(at);
  if (play) resume();
  showOnLockScreen(s);
  saveMine();
  refresh();
}
function setSource(at) {
  startAt = at;
  audio.src = `/audio?id=${encodeURIComponent(song().id)}&fit=${fit}`;
}
function resume() {
  if (!song()) return;
  wantsPlay = true;
  if (loadedAt !== mine.index) return load(true, mine.positionMs / 1000);
  audio.play().catch((e) => {
    if (e.name === "NotAllowedError") {
      wantsPlay = false;
      toast(t("tapPlay"));
      refresh();
    }
  });
}
function halt() {
  wantsPlay = false;
  audio.pause();
  saveMine();
}
function step(by, auto = false) {
  if (auto && mine.repeat === "one") return load(true);
  let i = mine.index + by;
  if (i >= mine.items.length) {
    if (mine.repeat !== "all") {
      if (auto) wantsPlay = false;
      return refresh();
    }
    i = 0;
  }
  mine.index = Math.max(0, i);
  load(true);
  if (view.name === "queue") draw();
}
function shuffleList(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}
function setMine(tracks, start, at = 0, play = true) {
  mine.items = tracks.slice();
  mine.index = start;
  if (mine.shuffle) {
    const [first] = mine.items.splice(start, 1);
    mine.items = [first, ...shuffleList(mine.items)];
    mine.index = 0;
  }
  load(play, at);
}

audio.addEventListener("loadedmetadata", () => {
  if (startAt > 0 && startAt < audio.duration) audio.currentTime = startAt;
  startAt = 0;
});
/** The song's real length in seconds. iPhones report twice that for some of YouTube's files,
 *  and would go on silently after the end. */
function length() {
  const known = (song()?.durationMs ?? 0) / 1000;
  return known > 10 && audio.duration > known * 1.7 ? audio.duration / 2 : audio.duration;
}
audio.addEventListener("ended", () => step(1, true));
audio.addEventListener("playing", () => {
  failsInARow = 0;
  heardFrom = audio.currentTime;
  // The PC fetches the next song now, so it starts without a gap.
  const next = mine.items[mine.index + 1];
  if (next) api("prepare", { id: next.id, fit: baseFit }).catch(() => {});
  refresh();
});
audio.addEventListener("pause", refresh);
audio.addEventListener("waiting", refresh);
audio.addEventListener("timeupdate", () => {
  const moved = audio.currentTime - heardFrom;
  heardFrom = audio.currentTime;
  if (length() < audio.duration && audio.currentTime >= length()) return step(1, true);
  if (moved > 0 && moved < 2) heard += moved;
  // The same rule as on the PC: half a minute, or half of a short song.
  if (!counted && song() && heard >= Math.min(30, (length() || 60) / 2)) {
    counted = true;
    send("listened", { id: song().id, ms: Math.round(heard * 1000) });
  }
});
audio.addEventListener("error", async () => {
  if (!song() || !audio.getAttribute("src")) return;
  const at = audio.currentTime || startAt;
  const uid = mine.index;
  if (!retried || fit < 2) {
    // Relay may have been restarted and forgotten the songs, or the phone can't play the format.
    if (retried) fit = 2;
    retried = true;
    await api("known", { tracks: mine.items.slice(0, 5000) }).catch(() => {});
    if (uid !== mine.index || output !== "phone") return;
    setSource(at);
    if (wantsPlay) audio.play().catch(() => {});
    return;
  }
  toast(t("cantPlay") + " " + song().title);
  failsInARow += 1;
  if (failsInARow < 3 && link === "ok") step(1, true);
  else {
    wantsPlay = false;
    loadedAt = -1;
    refresh();
  }
});
setInterval(() => output === "phone" && !audio.paused && saveMine(), 5000);

function showOnLockScreen(s) {
  if (!("mediaSession" in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: s.title,
    artist: artists(s),
    album: s.album?.name ?? "",
    artwork: s.cover ? [{ src: location.origin + coverUrl(s.cover, 512), sizes: "512x512" }] : [],
  });
}
if ("mediaSession" in navigator) {
  const on = (name, run) => {
    try {
      navigator.mediaSession.setActionHandler(name, run);
    } catch {
      /* this phone doesn't know that button */
    }
  };
  on("play", resume);
  on("pause", halt);
  on("nexttrack", () => step(1));
  on("previoustrack", () => control.previous());
  on("seekto", (d) => (audio.currentTime = d.seekTime));
}

// ---- one set of buttons for both players --------------------------------------------------------

function now() {
  if (output === "phone") {
    const s = song();
    return {
      track: s,
      playing: !audio.paused || (wantsPlay && audio.readyState < 3),
      positionMs: loadedAt === mine.index ? (audio.currentTime || startAt) * 1000 : mine.positionMs,
      durationMs: Number.isFinite(audio.duration) && loadedAt === mine.index ? length() * 1000 : (s?.durationMs ?? 0),
      shuffle: mine.shuffle,
      repeat: mine.repeat,
    };
  }
  const on = pc.playing === true;
  const at = (pc.positionMs ?? 0) + (on ? (Date.now() - pcAt) * (pc.speed ?? 1) : 0);
  return { ...pc, track: pc.track ?? null, playing: on || pc.loading === true, positionMs: Math.min(at, pc.durationMs || at) };
}
/** Shows a command's effect at once; the PC's answer follows a moment later. */
function guess(change) {
  pc = { ...pc, positionMs: now().positionMs, ...change };
  pcAt = Date.now();
  refresh();
}
const control = {
  toggle() {
    const playing = now().playing;
    if (output === "phone") return playing ? halt() : resume();
    if (!pc.track) return;
    guess({ playing: !playing, loading: false });
    send(playing ? "pause" : "play");
  },
  next: () => (output === "phone" ? step(1) : send("next")),
  previous() {
    if (output === "pc") return send("previous");
    if (audio.currentTime > 3) audio.currentTime = 0;
    else step(-1);
  },
  seek(ms) {
    if (output === "phone") {
      if (loadedAt === mine.index) audio.currentTime = ms / 1000;
      else mine.positionMs = ms;
      return refresh();
    }
    guess({ positionMs: ms });
    send("seek", { ms: Math.round(ms) });
  },
  shuffle() {
    if (output === "pc") return guess({ shuffle: !pc.shuffle }), send("shuffle");
    mine.shuffle = !mine.shuffle;
    if (mine.shuffle) mine.items = [...mine.items.slice(0, mine.index + 1), ...shuffleList(mine.items.slice(mine.index + 1))];
    saveMine();
    refresh();
    if (view.name === "queue") draw();
  },
  repeat() {
    if (output === "pc") return send("repeat");
    mine.repeat = { off: "all", all: "one", one: "off" }[mine.repeat] ?? "off";
    saveMine();
    refresh();
  },
  playList(tracks, start, playlist) {
    if (output === "phone") return setMine(tracks, start);
    send("playTracks", { ids: tracks.slice(0, 5000).map((x) => x.id), start: Math.min(start, 4999), playlist });
  },
  add(track) {
    if (output === "phone") {
      mine.items.push(track);
      saveMine();
      if (mine.items.length === 1) load(true);
    } else send("addTracks", { ids: [track.id] });
    toast(t("added"));
  },
  like() {
    const s = now().track;
    if (!s) return;
    const on = !liked.has(s.id);
    if (on) liked.add(s.id);
    else liked.delete(s.id);
    refresh();
    send("like", { id: s.id, on });
  },
};

/** Moves the music between the PC and the phone, going on where it was. */
function setOutput(to) {
  if (to === output) return;
  const was = now();
  if (to === "phone") {
    output = to;
    if (was.track) {
      const queue = pcQueue.length ? pcQueue.map((i) => i.track) : [was.track];
      const at = Math.max(0, pcQueue.findIndex((i) => i.uid === pc.uid));
      mine.shuffle = false;
      setMine(queue, at, was.positionMs / 1000, was.playing);
      if (was.playing) send("pause");
    }
  } else {
    halt();
    const ids = mine.items.slice(mine.index, mine.index + 5000).map((x) => x.id);
    output = to;
    if (was.playing && ids.length) send("playTracks", { ids, start: 0, positionMs: Math.round(was.positionMs) });
  }
  store.set("output", output);
  drawPlayer();
  for (const b of document.querySelectorAll("[data-output]")) b.setAttribute("aria-pressed", String(b.dataset.output === output));
  draw();
  refresh();
}

// ---- screens ----------------------------------------------------------------------------------

let paired = false;
let view = { name: "library" };
let library = { playlists: [], liked: [], local: 0 };
let playerOpen = false;
let search = { q: "", key: "", source: "youtube", tracks: null, busy: false, problem: "" };
let searchTurn = 0;
let searchTimer = 0;

function go(next) {
  view = next;
  history.pushState({ view: next.name === "list" ? next : { name: next.name } }, "");
  draw();
  scrollTo(0, 0);
}
addEventListener("popstate", (e) => {
  if (playerOpen) return showPlayer(false, true);
  view = e.state?.view ?? { name: "library" };
  draw();
});

async function loadLibrary() {
  try {
    library = await api("library");
    liked = new Set(library.liked);
    if (view.name === "library") draw();
    refresh();
  } catch {
    /* the banner says why */
  }
}
async function openList(kind, title, id) {
  const list = { name: "list", kind, id, title, tracks: null };
  go(list);
  await fillList(list);
}
async function fillList(list) {
  try {
    const tracks = await api(`list?kind=${list.kind}&id=${encodeURIComponent(list.id ?? "")}`);
    if (view.name !== "list" || view.id !== list.id || view.kind !== list.kind) return;
    view = { ...list, tracks };
    draw();
  } catch (e) {
    complain(e);
  }
}

function songRow(track, onclick, current = false, extra = true) {
  return h(
    "div.row" + (current ? ".now" : ""),
    {},
    h("button.main", { onclick }, art(track.cover), h("div.text", {}, h("div.title.cut", {}, track.title), h("small.cut", {}, artists(track)))),
    extra && iconButton("add", t("addToQueue"), () => control.add(track), "off"),
  );
}
/** Long lists are drawn in parts as you scroll down. */
function longList(items, row) {
  const box = h("div");
  let shown = 0;
  const end = h("div", {});
  const more = () => {
    end.before(...items.slice(shown, shown + 60).map((x, i) => row(x, shown + i)));
    shown += 60;
    if (shown >= items.length) watch.disconnect();
  };
  const watch = new IntersectionObserver((seen) => seen[0].isIntersecting && more(), { rootMargin: "800px" });
  box.append(end);
  more();
  if (shown < items.length) watch.observe(end);
  return box;
}

const screens = {
  library() {
    const row = (title, note, cover, name, open) =>
      h("div.row", {}, h("button.main", { onclick: open }, cover ? art(cover) : h("div.art", {}, icon(name)), h("div.text", {}, h("div.cut", {}, title), h("small", {}, note))));
    const count = (n) => `${n} ${t("songs")}`;
    return [
      h("h1", {}, t("library")),
      row(t("liked"), count(library.liked.length), null, "heart", () => openList("liked", t("liked"))),
      library.local > 0 && row(t("local"), count(library.local), null, "music", () => openList("local", t("local"))),
      library.playlists.length > 0 && h("h2", {}, t("playlists")),
      ...library.playlists.map((p) => row(p.name, count(p.count), p.cover, "music", () => openList("playlist", p.name, p.id))),
    ];
  },
  list() {
    const { title, tracks, id, kind } = view;
    const head = h("div.top", {}, iconButton("back", t("back"), () => history.back(), "back"), h("h1.cut", {}, title));
    if (!tracks) return [head, h("div.note", {}, "…")];
    if (!tracks.length) return [head, h("div.note", {}, t("empty"))];
    const playlist = kind === "playlist" ? id : undefined;
    return [
      head,
      h(
        "div.actions",
        {},
        h("button.pill.strong", { onclick: () => control.playList(tracks, 0, playlist) }, icon("play"), t("play")),
        h("button.pill", { onclick: () => control.playList(shuffleList(tracks.slice()), 0, playlist) }, icon("shuffle"), t("shuffle")),
      ),
      longList(tracks, (x, i) => songRow(x, () => control.playList(tracks, i, playlist))),
    ];
  },
  search() {
    const results = h("div", { "aria-live": "polite" });
    // Only the results are redrawn: replacing the field while it's typed in loses the
    // keyboard on iPhones.
    const show = () => {
      if (search.problem) results.replaceChildren(h("div.note", {}, search.problem));
      else if (search.busy) results.replaceChildren(h("div.note", {}, t("searching")));
      else if (!search.tracks) results.replaceChildren();
      else if (!search.tracks.length) results.replaceChildren(h("div.note", {}, t("nothingFound")));
      else results.replaceChildren(...search.tracks.map((x, i) => songRow(x, () => control.playList(search.tracks, i))));
    };
    const run = async () => {
      clearTimeout(searchTimer);
      const q = input.value.trim();
      const key = search.source + " " + q;
      if (key === search.key && !search.problem) return;
      const turn = ++searchTurn;
      Object.assign(search, { key, tracks: null, problem: "", busy: !!q });
      show();
      if (!q) return;
      try {
        const tracks = await api(`search?source=${search.source}&q=${encodeURIComponent(q)}`);
        if (turn !== searchTurn) return;
        search.tracks = tracks;
      } catch (e) {
        if (turn !== searchTurn) return;
        search.problem = problemText(e);
      }
      search.busy = false;
      // The screen may have been left and opened again meanwhile.
      if (results.isConnected) show();
      else if (view.name === "search") draw();
    };
    const input = h("input.field", { type: "text", inputmode: "search", enterkeyhint: "search", autocomplete: "off", autocorrect: "off", spellcheck: "false", placeholder: t("searchHint"), "aria-label": t("search"), value: search.q });
    input.oninput = () => {
      search.q = input.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(run, 450);
    };
    const form = h("form", { action: "/" }, input);
    form.onsubmit = (e) => {
      e.preventDefault();
      input.blur();
      run();
    };
    const source = (id, name) => {
      const b = h("button", { "aria-pressed": String(search.source === id) }, name);
      b.onclick = () => {
        search.source = id;
        for (const other of b.parentNode.children) other.setAttribute("aria-pressed", String(other === b));
        run();
      };
      return b;
    };
    show();
    return [h("h1", {}, t("search")), form, h("div.seg.gap", {}, source("youtube", "YouTube"), source("soundcloud", "SoundCloud")), results];
  },
  queue() {
    const items = output === "phone" ? mine.items.map((track, i) => ({ track, i })) : pcQueue;
    const isNow = (x) => (output === "phone" ? x.i === mine.index : x.uid === pc.uid);
    const at = Math.max(0, items.findIndex(isNow));
    const jump = (x) => {
      if (output === "pc") return send("jump", { uid: x.uid });
      mine.index = x.i;
      load(true);
      draw();
    };
    if (!items.length) return [h("h1", {}, t("queue")), h("div.note", {}, t("queueEmpty"))];
    return [h("h1", {}, t("queue")), longList(items.slice(at), (x) => songRow(x.track, () => jump(x), isNow(x), false))];
  },
};

function outputSwitch() {
  const one = (id, name) => h("button", { "data-output": id, "aria-pressed": String(output === id), onclick: () => setOutput(id) }, name);
  return h("div.seg", { role: "group", "aria-label": t("playOn") }, one("pc", t("thePc")), one("phone", t("thisPhone")));
}

let shownQueue = "";
function draw() {
  if (!paired) return;
  const main = document.querySelector("main");
  main.replaceChildren(...screens[view.name]().filter(Boolean));
  for (const b of document.querySelectorAll(".tabs button")) {
    const tab = view.name === "list" ? "library" : view.name;
    if (b.dataset.tab === tab) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
}

function build() {
  const tab = (name, label, ic) => {
    const b = h("button", { onclick: () => (showPlayer(false), go({ name })) }, icon(ic), label);
    b.dataset.tab = name;
    return b;
  };
  $("app").replaceChildren(
    h("main"),
    h("div.dock", {}, h("div.where", {}, h("span", {}, t("playOn")), outputSwitch()), h("div.mini", { hidden: true }), h("div.tabs", {}, tab("library", t("library"), "library"), tab("search", t("search"), "search"), tab("queue", t("queue"), "queue"))),
    h("div.player", { hidden: true, role: "dialog", "aria-label": t("nowPlaying") }),
  );
  drawBanner();
  drawPlayer();
  draw();
}

/** The full player's fixed parts; `refresh` fills in what changes. */
let ui = null;
function drawPlayer() {
  const box = document.querySelector(".player");
  if (!box) return;
  const slider = (label, onset) => {
    const el = h("input", { type: "range", min: 0, max: 1000, step: 1, "aria-label": label });
    el.held = false;
    el.oninput = () => ((el.held = true), fill(el), el.live?.());
    el.onchange = () => ((el.held = false), onset(el.value / 1000));
    return el;
  };
  ui = {
    art: h("div"),
    title: h("b.cut"),
    artist: h("span.cut"),
    like: h("div"),
    seek: slider(t("position"), (v) => control.seek(v * (now().durationMs || 0))),
    at: h("span"),
    length: h("span"),
    shuffle: h("div"),
    play: h("div"),
    repeat: h("div"),
    volume: slider(t("volume"), (v) => (guess({ volume: v }), send("volume", { value: v }))),
    drawn: "",
  };
  ui.seek.live = () => (ui.at.textContent = time((ui.seek.value / 1000) * now().durationMs));
  // Phones set their own volume with their buttons (iPhones don't let a page do it).
  const volume = output === "pc" && h("div.vol", {}, icon("volume"), ui.volume);
  box.replaceChildren(
    h(
      "div",
      {},
      h("div.top", {}, iconButton("down", t("close"), () => showPlayer(false)), h("div", { style: null })),
      outputSwitch(),
      ui.art,
      h("div.names", {}, h("div", {}, ui.title, ui.artist), ui.like),
      h("div", {}, ui.seek, h("div.times", {}, ui.at, ui.length)),
      h("div.controls", {}, ui.shuffle, iconButton("prev", t("previous"), control.previous), ui.play, iconButton("next", t("next"), control.next), ui.repeat),
      ...(volume ? [volume] : []),
    ),
  );
}
function fill(el) {
  el.style.setProperty("--fill", el.value / 10 + "%");
}
function showPlayer(open, fromBack = false) {
  if (open === playerOpen) return;
  playerOpen = open;
  document.querySelector(".player").hidden = !open;
  document.body.style.overflow = open ? "hidden" : "";
  // The phone's back button closes the player first.
  if (open) history.pushState({ view }, "");
  else if (!fromBack) history.replaceState({ view }, "");
  refresh();
}

/** Brings everything that follows the music up to date. */
function refresh() {
  const mini = document.querySelector(".mini");
  if (!mini || !ui) return;
  const n = now();
  const s = n.track;
  const isLiked = !!s && liked.has(s.id);
  const look = [s?.id, s?.cover, n.playing, n.shuffle, n.repeat, isLiked, output, link].join("|");
  if (look !== ui.drawn) {
    ui.drawn = look;
    const label = n.playing ? t("pause") : t("play");
    const playIcon = n.playing ? "pause" : "play";
    mini.hidden = !s;
    if (s) {
      mini.replaceChildren(
        h("button.main", { onclick: () => showPlayer(true) }, art(s.cover), h("div.text", { class: "text" }, h("div.cut", {}, s.title), h("small.cut", {}, `${artists(s)} · ${output === "pc" ? t("thePc") : t("thisPhone")}`))),
        iconButton(playIcon, label, control.toggle),
        iconButton("next", t("next"), control.next),
      );
    }
    ui.art.replaceWith((ui.art = art(s?.cover, 600, ".big")));
    ui.title.textContent = s?.title ?? t("nothingPlaying");
    ui.artist.textContent = s ? artists(s) : "";
    ui.like.replaceChildren(iconButton("heart", t("like"), control.like, isLiked ? "on" : "off", isLiked));
    ui.play.replaceChildren(iconButton(playIcon, label, control.toggle, "play"));
    ui.shuffle.replaceChildren(iconButton("shuffle", t("shuffle"), control.shuffle, n.shuffle ? "on" : "off"));
    ui.repeat.replaceChildren(iconButton(n.repeat === "one" ? "one" : "repeat", t("repeat"), control.repeat, n.repeat && n.repeat !== "off" ? "on" : "off"));
    if ("mediaSession" in navigator && output === "phone") navigator.mediaSession.playbackState = n.playing ? "playing" : "paused";
  }
  if (!ui.seek.held) {
    ui.seek.value = n.durationMs ? (n.positionMs / n.durationMs) * 1000 : 0;
    fill(ui.seek);
    ui.at.textContent = time(n.positionMs);
  }
  ui.length.textContent = time(n.durationMs);
  if (output === "pc" && !ui.volume.held) {
    ui.volume.value = (pc.muted ? 0 : (pc.volume ?? 0)) * 1000;
    fill(ui.volume);
  }
  // The queue marks the song that's on.
  const queueKey = output + (output === "pc" ? pc.uid : mine.index);
  if (queueKey !== shownQueue) {
    shownQueue = queueKey;
    if (view.name === "queue") draw();
  }
}
setInterval(() => playerOpen && refresh(), 500);

// ---- pairing ----------------------------------------------------------------------------------

function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  return /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "Mac" : "Phone";
}
async function pair(code) {
  try {
    await api("pair", { code, name: deviceName() });
    begin();
  } catch (e) {
    showPairing(e.code === "wrong_code" ? t("wrongCode") : e.code === "code_expired" ? t("codeExpired") : t("noConnection"));
  }
}
function showPairing(problem) {
  paired = false;
  polling?.abort();
  halt();
  audio.removeAttribute("src");
  const input = h("input.field", { placeholder: t("code"), "aria-label": t("code"), autocomplete: "off", autocapitalize: "characters", maxlength: 12 });
  input.onkeydown = (e) => e.key === "Enter" && pair(input.value);
  $("app").replaceChildren(
    h(
      "div.pair",
      {},
      h("img", { src: "/icon.png", alt: "" }),
      h("h1", {}, t("connectTitle")),
      h("p", {}, problem ?? t("connectHow")),
      input,
      h("button.pill.strong", { onclick: () => input.value.trim() && pair(input.value) }, t("connect")),
    ),
  );
}
function begin() {
  paired = true;
  link = "ok";
  history.replaceState({ view }, "");
  build();
  loadLibrary();
  poll();
}

// A page in the background gets no news; coming back asks again.
document.addEventListener("visibilitychange", () => {
  if (!paired) return;
  if (document.hidden) polling?.abort();
  else {
    poll();
    loadLibrary();
  }
});

(async () => {
  T = await api("texts").catch(() => ({}));
  document.documentElement.lang = T.lang ?? "en";
  document.title = T.app ?? "Relay";
  const code = location.hash.match(/^#k=([A-Z0-9]+)$/i)?.[1];
  if (code) history.replaceState(null, "", "/");
  try {
    // Already paired: a code scanned again isn't needed.
    await api("state?since=0");
    begin();
  } catch (e) {
    if (e.code === "not_paired") return code ? pair(code) : showPairing();
    begin();
    setLink(e.code);
  }
})();
