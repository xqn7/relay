// The phone remote, seen from the player: tells the backend's little web server what's playing,
// and does what a paired phone asks for (src-tauri/src/remote).
import { listen } from "@tauri-apps/api/event";
import { api, type Track } from "../api";
import { plain } from "../api/helpers";
import type { RemoteStatus } from "../api/types";
import { DEV_BUILD } from "../brand";
import type { Key } from "../i18n/en";
import { i18n, t } from "../i18n/index.svelte";
import * as Q from "../player/queue";
import { history } from "./history.svelte";
import { library } from "./library.svelte";
import { player } from "./player.svelte";
import { session } from "./session.svelte";
import { settings } from "./settings.svelte";
import { ui } from "./ui.svelte";

/** Songs of the queue a phone gets to see. */
const QUEUE_MAX = 300;
/** A position this far from where the phone expects it counts as a jump. */
const DRIFT_MS = 1500;
const PUBLISH_MS = 120;

/** The phone page's texts: its name for each, and the key here. */
const TEXTS = {
  library: "phone.web.library",
  search: "phone.web.search",
  queue: "phone.web.queue",
  liked: "phone.web.liked",
  local: "phone.web.local",
  playlists: "phone.web.playlists",
  songs: "phone.web.songs",
  play: "phone.web.play",
  pause: "phone.web.pause",
  next: "phone.web.next",
  previous: "phone.web.previous",
  shuffle: "phone.web.shuffle",
  repeat: "phone.web.repeat",
  like: "phone.web.like",
  volume: "phone.web.volume",
  position: "phone.web.position",
  back: "phone.web.back",
  close: "phone.web.close",
  playOn: "phone.web.playOn",
  thePc: "phone.web.thePc",
  thisPhone: "phone.web.thisPhone",
  nowPlaying: "phone.web.nowPlaying",
  nothingPlaying: "phone.web.nothingPlaying",
  addToQueue: "phone.web.addToQueue",
  added: "phone.web.added",
  empty: "phone.web.empty",
  queueEmpty: "phone.web.queueEmpty",
  searchHint: "phone.web.searchHint",
  searching: "phone.web.searching",
  nothingFound: "phone.web.nothingFound",
  noConnection: "phone.web.noConnection",
  locked: "phone.web.locked",
  otherAccount: "phone.web.otherAccount",
  failed: "phone.web.failed",
  cantPlay: "phone.web.cantPlay",
  tapPlay: "phone.web.tapPlay",
  connectTitle: "phone.web.connectTitle",
  connectHow: "phone.web.connectHow",
  connect: "phone.web.connect",
  code: "phone.web.code",
  wrongCode: "phone.web.wrongCode",
  codeExpired: "phone.web.codeExpired",
} satisfies Record<string, Key>;

type Command =
  | { action: "toggle" | "play" | "pause" | "next" | "previous" | "shuffle" | "repeat" }
  | { action: "seek"; ms: number }
  | { action: "volume"; value: number }
  | { action: "jump"; uid: string }
  | { action: "playTracks"; tracks: Track[]; start: number; positionMs: number | null; playlist: string | null }
  | { action: "addTracks" | "playNext"; tracks: Track[] }
  | { action: "like"; track: Track; on: boolean }
  | { action: "listened"; track: Track; ms: number };

class RemoteStore {
  status = $state<RemoteStatus>({ on: false, addresses: [], phones: [] });
  private attached = false;
  private timer = 0;
  private sentQueue: Q.QueueItem[] | null = null;
  private sentIndex = -1;
  private sentAt = 0;
  private sentPosition = 0;
  private sentPlaying = false;

  async attach(): Promise<void> {
    await this.refresh();
    // Another account's queue may have been sent before.
    this.sentQueue = null;
    if (this.attached) return this.schedule();
    this.attached = true;
    await listen<Command>("remote-command", ({ payload }) => this.run(payload));
    await listen<string | null>("remote-phones", ({ payload }) => {
      this.refresh();
      if (payload) ui.toast(t("phone.connected", { name: payload }), "phone");
    });
    $effect.root(() => {
      $effect(() => {
        if (!this.status.on) return;
        void i18n.lang;
        const texts: Record<string, string> = { lang: i18n.lang, app: DEV_BUILD ? "Relay Dev" : "Relay" };
        for (const [name, key] of Object.entries(TEXTS)) texts[name] = t(key);
        api.remoteTexts(texts).catch(() => {});
      });
      $effect(() => {
        if (!this.status.on) return;
        void [player.queue, player.playing, player.loading, player.durationMs, player.volume, player.muted, settings.values.speed];
        this.schedule();
      });
      // Phones work the position out themselves; only jumps are news.
      $effect(() => {
        const at = player.positionMs;
        if (!this.status.on) return;
        const expected = this.sentPosition + (this.sentPlaying ? (Date.now() - this.sentAt) * settings.values.speed : 0);
        if (Math.abs(at - expected) > DRIFT_MS) this.schedule();
      });
    });
  }

  async refresh(): Promise<void> {
    this.status = await api.remoteStatus();
  }

  async setOn(on: boolean): Promise<void> {
    await api.remoteSetOn(on);
    this.sentQueue = null;
    await this.refresh();
  }

  async removePhone(id: string): Promise<void> {
    await api.remotePhoneRemove(id);
    await this.refresh();
  }

  private schedule(): void {
    if (!this.timer) this.timer = window.setTimeout(() => this.publish(), PUBLISH_MS);
  }

  private publish(): void {
    this.timer = 0;
    if (!this.status.on || !session.account) return;
    const { items, index, shuffle, repeat } = player.queue;
    const cur = player.current;
    this.sentAt = Date.now();
    this.sentPosition = player.positionMs;
    this.sentPlaying = player.playing;
    const queue = items !== this.sentQueue || index !== this.sentIndex ? items.slice(Math.max(0, index), Math.max(0, index) + QUEUE_MAX).map((i) => ({ uid: i.uid, track: plain(i.track) })) : null;
    this.sentQueue = items;
    this.sentIndex = index;
    const state = {
      uid: cur?.uid ?? null,
      track: cur ? plain(cur.track) : null,
      playing: player.playing,
      loading: player.loading,
      positionMs: Math.round(player.positionMs),
      durationMs: Math.round(player.durationMs),
      speed: settings.values.speed,
      volume: player.volume,
      muted: player.muted,
      shuffle,
      repeat,
    };
    api.remotePublish(state, queue).catch((e) => console.error("telling the phone failed", e));
  }

  private run(c: Command): void {
    // The backend already refuses phones then; a command could still be on its way.
    if (!session.account || session.locked) return;
    switch (c.action) {
      case "toggle":
        return player.toggle();
      case "play":
        return void player.play();
      case "pause":
        return void player.pause();
      case "next":
        return player.next();
      case "previous":
        return player.previous();
      case "shuffle":
        return player.toggleShuffle();
      case "repeat":
        return player.cycleRepeat();
      case "seek":
        return player.seek(c.ms);
      case "volume":
        return player.setVolume(c.value);
      case "jump":
        return player.jumpTo(c.uid);
      case "playTracks":
        if (c.positionMs == null) player.playTracks(c.tracks, c.start, c.playlist ?? undefined);
        else player.playListAt(c.tracks, c.start, c.positionMs);
        return;
      case "addTracks":
        return player.addTracks(c.tracks);
      case "playNext":
        return player.playNextTracks(c.tracks);
      case "like":
        if (library.isLiked(c.track) !== c.on) library.toggleLike(c.track);
        return;
      case "listened":
        history.record(c.track, c.ms).catch((e) => console.error("recording the phone's play failed", e));
    }
  }
}

export const remote = new RemoteStore();
