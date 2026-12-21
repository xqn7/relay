// Relay Online: the account, the friends, the shares and the room.
//
// Everything here is optional. Without a server (or without an online account) Relay stays
// a local player: the store simply has nothing in it.
import { api, artistLine, type OnlineCollab, type OnlineFriend, type OnlineFriends, type OnlineShare, type OnlineStatus, type SourceId, type Track } from "../api";
import { t } from "../i18n/index.svelte";
import type { QueueState } from "../player/queue";
import { RoomClient, type RoomState } from "../online/room.svelte";
import { player } from "./player.svelte";
import { library } from "./library.svelte";
import { ui } from "./ui.svelte";

class OnlineStore {
  /** Whether a Relay Online server is there at all. */
  available = $state(false);
  status = $state<OnlineStatus | null>(null);
  friends = $state<OnlineFriends | null>(null);
  /** Whether friends may see what this account plays. */
  /** Whether friends may see what this account plays. */
  activityOn = $state(false);
  /** The last room this account was in, so getting back in is one tap. */
  lastRoom = $state<string | null>(localStorage.getItem("relay.room.last"));
  /** The songs friends sent this account. */
  shares = $state<OnlineShare[] | null>(null);
  /** How many shares arrived since this account last looked. */
  sharesUnseen = $state(0);
  /** The listen-together room. */
  room = new RoomClient();
  /** The last state that came from the room, and the moment it arrived here. */
  private roomState: RoomState | null = null;
  private roomStateAt = 0;
  /** True while the room's song is still loading on this Relay: playback snaps to the
   *  room's exact moment the instant the sound starts. */
  private pendingLock = false;
  /** When a pending lock gives up waiting for the sound (a load that never comes). */
  private pendingLockUntil = 0;
  /** What was playing before the room took the queue over, to hand it back on leaving. */
  private savedQueue: { queue: QueueState; positionMs: number } | null = null;
  private events: WebSocket | null = null;
  private eventsWanted = false;
  private eventsRetryMs = 3000;
  /** Bumped on every open and close, so a connect or retry started before it gives up. */
  private eventsGen = 0;
  /** The generation whose connect is waiting for the server, so a focus or retry doesn't start
   *  a second one. Per generation: a connect left over from before a reopen never blocks it. */
  private eventsConnecting: number | null = null;
  /** Counts the pulse beats: every third one speaks even when all seems well. */
  private beat = 0;

  constructor() {
    this.room.onState = (state, receivedAt) => this.applyRoomState(state, receivedAt);
    this.room.sendState = () => {
      // An empty room waits for its host's first song.
      if (this.isHost()) this.sendRoomState(true);
    };
    this.room.onKicked = () => {
      this.leaveRoom();
      ui.toast(t("online.kickedYou"), "info");
    };
    player.onPlaybackChange = (reason) => this.onPlaybackChange(reason);
    // In a room only its host runs on by itself: a guest's autoplay would drag the whole
    // room to a random "similar song" at every song's end. Outside a room nothing is
    // gated: your own listening runs on as always.
    player.autoGate = () => !this.room.code || this.isHost();
    // A room hears the plain song: trims and auto-jumps would fight the others' positions.
    player.roomActive = () => !!this.room.code;
    // Back from sleep or another app: what friends are up to, again, and a fresh socket
    // if the old one quietly died.
    window.addEventListener("focus", () => {
      if (!this.status?.username) return;
      void this.refreshFriends();
      void this.refreshShares();
      if (this.eventsWanted && !this.events) void this.connectEvents();
    });
    // The room's pulse: every couple of seconds the host says where it is, so everyone
    // stays on the same moment instead of drifting apart between song changes. Only a
    // host whose own song is really playing speaks: a loading, buffering or broken one
    // would drag the whole room back to its stale moment. Every third beat goes out even
    // when all seems well, so anyone who wandered off is pulled back within seconds.
    window.setInterval(() => {
      if (!this.room.code || !this.room.connected) return;
      if (!this.isHost()) return;
      if (this.pendingLock || player.loading || player.buffering) return;
      if (!player.isLoaded) return;
      this.beat = (this.beat + 1) % 3;
      this.sendRoomState(this.beat === 0);
    }, 2000);
  }

  /** Reads what the server knows about this account. */
  async load(): Promise<void> {
    this.available = await api.onlineAvailable().catch(() => false);
    if (!this.available) return;
    this.status = await api.onlineStatus().catch(() => null);
    if (!this.status?.username) {
      this.closeEvents();
      return;
    }
    // When the server can't be reached the last known state stays on screen.
    this.activityOn = await api.onlineActivityOn().catch(() => this.activityOn);
    await this.refreshFriends();
    this.refreshShares();
    void this.refreshCollabs();
    this.openEvents();
  }

  /** The friends and their requests, again. */
  async refreshFriends(): Promise<void> {
    if (!this.status?.username) {
      this.friends = null;
      return;
    }
    this.friends = await api.onlineFriends().catch(() => null);
  }

  /** The songs friends sent, again. */
  async refreshShares(): Promise<void> {
    if (!this.status?.username) {
      this.shares = null;
      return;
    }
    const r = await api.onlineShares().catch(() => null);
    this.shares = r?.shares ?? null;
    const seen = Number(localStorage.getItem("relay.shares.seen") ?? 0);
    this.sharesUnseen = this.shares?.filter((s) => s.id > seen).length ?? 0;
  }

  /** Marks everything shared as seen and throws it away on the server too. */
  async clearShares(): Promise<void> {
    await api.onlineSharesClear();
    localStorage.setItem("relay.shares.seen", String(Number.MAX_SAFE_INTEGER));
    this.sharesUnseen = 0;
    await this.refreshShares();
  }

  /** The friends page is open: nothing there is new any more (the list itself stays). */
  markSharesSeen(): void {
    const last = this.shares?.reduce((max, s) => Math.max(max, s.id), 0) ?? 0;
    localStorage.setItem("relay.shares.seen", String(last));
    this.sharesUnseen = 0;
  }

  /** Plays the song a friend is hearing right now, at the moment they're at. */
  playFriendSong(friend: OnlineFriend): void {
    const a = friend.activity;
    if (!a?.source || !a.sourceId) return;
    const track: Track = {
      id: `${a.source}:${a.sourceId}`,
      source: a.source as SourceId,
      sourceId: a.sourceId,
      title: a.title,
      artists: [{ id: null, name: a.artist }],
      album: null,
      durationMs: a.durationMs > 0 ? a.durationMs : null,
      cover: a.cover,
      isVideo: false,
      link: null,
    };
    // Where they are: the song's start, plus what passed since it started. The two
    // machines' clocks differ a little; a snap to their exact moment isn't possible here,
    // so anything past the song's end starts it from the top.
    const started = Number.isFinite(a.startedAt) ? a.startedAt : Date.now();
    const elapsed = Math.max(0, Date.now() - started);
    const at = a.durationMs > 0 ? Math.min(elapsed, Math.max(0, a.durationMs - 2000)) : elapsed;
    player.playTrackAt(track, at, a.now);
  }

  /** Sends a song to a friend: one tap on their name in the song menu. */
  async sendTo(username: string, track: Track): Promise<void> {
    await api.onlineShareSend(username, {
      source: track.source,
      sourceId: track.sourceId,
      title: track.title,
      artist: artistLine(track),
      cover: track.cover,
    });
  }

  /** Plays a song a friend sent. */
  playShare(share: OnlineShare): void {
    if (!share.source || !share.sourceId) return;
    player.playTracks([
      {
        id: `${share.source}:${share.sourceId}`,
        source: share.source as SourceId,
        sourceId: share.sourceId,
        title: share.title,
        artists: [{ id: null, name: share.artist }],
        album: null,
        durationMs: null,
        cover: share.cover,
        isVideo: false,
        link: null,
      },
    ]);
  }

  // ---- live pushes --------------------------------------------------------------------------

  /** The playlists this account builds with friends, after the local copies caught up. */
  collabs = $state<OnlineCollab[] | null>(null);

  /** Reads the shared playlists; a brand-new one is announced in a toast. */
  async refreshCollabs(): Promise<void> {
    if (!this.status?.username) {
      this.collabs = null;
      return;
    }
    const first = this.collabs === null;
    const before = new Set((this.collabs ?? []).map((c) => c.id));
    const next = await api.onlineCollabSync().catch(() => null);
    if (!next) return;
    this.collabs = next;
    if (!first) {
      const fresh = next.find((c) => !before.has(c.id));
      if (fresh) ui.toast(t("playlists.added", { title: fresh.title, name: fresh.other }), "check");
    }
    // The sync made new playlists and changed copies behind the library's back.
    await library.refresh();
  }

  /** Ends one shared playlist: the other side hears about it too. */
  async leaveCollab(serverId: number): Promise<void> {
    await api.onlineCollabLeave(serverId);
    this.collabs = (this.collabs ?? []).filter((c) => c.id !== serverId);
  }

  /** Opens the socket the server pushes "friends changed" and "a share arrived" on. */
  private openEvents(): void {
    this.closeEvents();
    this.eventsWanted = true;
    this.eventsRetryMs = 3000;
    void this.connectEvents(0, this.eventsGen);
  }

  private closeEvents(): void {
    this.eventsWanted = false;
    this.eventsGen++;
    this.events?.close();
    this.events = null;
  }

  /** One socket at a time: a call while one is open or connecting, or from before the last
   *  open/close (`gen`), does nothing. Without this, a window focus during a reconnect started
   *  a second chain, and the extra sockets stayed open even after signing out. */
  private async connectEvents(retry = 0, gen = this.eventsGen): Promise<void> {
    if (!this.eventsWanted || gen !== this.eventsGen || this.events || this.eventsConnecting === gen) return;
    this.eventsConnecting = gen;
    const socket = await api
      .onlineEventsSocket()
      .then((url) => new WebSocket(url))
      .catch(() => null);
    // Cleared in the same step that sets `events` below, so nothing can slip in between.
    if (this.eventsConnecting === gen) this.eventsConnecting = null;
    if (!this.eventsWanted || gen !== this.eventsGen) {
      socket?.close();
      return;
    }
    if (!socket) {
      // The server is out of reach: try again in a while, easing off each time.
      const wait = Math.min(this.eventsRetryMs * (retry + 1), 60_000);
      window.setTimeout(() => void this.connectEvents(Math.min(retry + 1, 10), gen), wait);
      return;
    }
    this.eventsRetryMs = 3000;
    this.events = socket;
    socket.onmessage = (event) => {
      const message = String(event.data);
      if (message === "pong") return;
      try {
        const m = JSON.parse(message) as { type?: string };
        if (m.type === "friends") void this.refreshFriends();
        if (m.type === "share") void this.refreshShares();
        if (m.type === "activity") void this.refreshFriends();
        if (m.type === "playlists") void this.refreshCollabs();
      } catch {
        // Anything unexpected says nothing.
      }
    };
    socket.onclose = () => {
      if (this.events === socket) this.events = null;
      // Back on when the connection drops, unless the account signed out in between.
      if (this.eventsWanted && gen === this.eventsGen) window.setTimeout(() => void this.connectEvents(0, gen), this.eventsRetryMs);
    };
    // Keep the socket warm through idle periods.
    const ping = window.setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send("ping");
      else window.clearInterval(ping);
    }, 30_000);
  }

  /** Starts or stops sharing what this account plays. */
  async setActivity(on: boolean): Promise<void> {
    await api.onlineSetActivity(on);
    this.activityOn = on;
  }

  // ---- room -------------------------------------------------------------------------------

  /** Opens a room and joins it. */
  async hostRoom(): Promise<string> {
    // Hosting keeps my own queue; nothing is taken over, so nothing is handed back.
    this.savedQueue = null;
    const code = await this.room.create();
    this.rememberRoom(code);
    return code;
  }

  /** Joins a room by its code. */
  async joinRoom(code: string): Promise<void> {
    this.savedQueue = null;
    await this.room.join(code);
    this.rememberRoom(code);
  }

  /** Gets back into the last room (after a restart or a crash). */
  async rejoinRoom(): Promise<void> {
    if (!this.lastRoom) return;
    try {
      await this.joinRoom(this.lastRoom);
    } catch (e) {
      // The room is gone (or this account was removed): forget it, the button goes too.
      this.forgetLastRoom();
      throw e;
    }
  }

  private rememberRoom(code: string): void {
    this.lastRoom = code;
    localStorage.setItem("relay.room.last", code);
  }

  private forgetLastRoom(): void {
    this.lastRoom = null;
    localStorage.removeItem("relay.room.last");
  }

  /** Leaves the room and gives back the queue it took over. */
  leaveRoom(restoreQueue = true): void {
    this.roomState = null;
    this.pendingLock = false;
    this.pendingLockUntil = 0;
    this.forgetLastRoom();
    const saved = this.savedQueue;
    this.savedQueue = null;
    this.room.leave();
    // Only when the room still owns the queue untouched; anything the user queued in the
    // meantime is theirs and stays.
    if (restoreQueue && saved && player.current && player.queue.items.length === 1) {
      player.restoreSavedQueue(saved.queue, saved.positionMs);
    }
  }

  /** Whether this account runs the room (only the host leads the listening). */
  isHost(): boolean {
    return !!this.room.host && this.room.host === this.status?.username;
  }

  /** The song as it travels to the room. */
  private roomTrack(): { id: string; source: string; sourceId: string; title: string; artist: string; cover: string | null; durationMs: number | null } | null {
    // The song that actually plays: an imported song plays through its match.
    const track = player.via ?? player.current?.track;
    if (!track) return null;
    return {
      id: track.id,
      source: track.source,
      sourceId: track.sourceId,
      title: track.title,
      artist: artistLine(track),
      cover: track.cover,
      durationMs: track.durationMs,
    };
  }

  /** Sends what this Relay plays to the room. `manual` is a change someone here made
   *  (a pause, a seek, a new song); the automatic pulse stays quiet while it matches what
   *  the room already believes — a real difference (a lost seek, a stall) still speaks. */
  private sendRoomState(manual: boolean): void {
    if (!this.room.code || !this.room.connected || !this.room.canSend()) return;
    const track = this.roomTrack();
    if (!track) return;
    const positionMs = player.livePositionMs();
    const playing = player.playing;
    // The song the room is playing, exactly where the room says it is: that is not news.
    // Anything else (a new song, a pause, a jump) is.
    const room = this.roomState;
    if (!manual && room && room.track.id === track.id && room.playing === playing) {
      const expected = room.positionMs + Math.max(0, Date.now() - this.roomStateAt);
      if (Math.abs(expected - positionMs) < 1200) return;
    }
    this.room.send(track, positionMs, playing);
  }

  /** Local playback changed. */
  private onPlaybackChange(reason: "track" | "state" | "seek"): void {
    if (this.pendingLock && Date.now() < this.pendingLockUntil && reason !== "seek" && player.playing && this.roomState) {
      this.pendingLock = false;
      this.room.guard(1500);
      const expected = Math.max(0, this.roomState.positionMs + Math.max(0, Date.now() - this.roomStateAt));
      if (Math.abs(player.livePositionMs() - expected) > 150) player.seek(expected);
    }
    // A member choosing their own song is off to listen on their own: they leave the
    // room quietly and the party carries on with what the host is playing.
    if (reason === "track" && this.room.code && !this.isHost() && !this.pendingLock && this.roomState
        && player.current?.track.id !== this.roomState.track.id) {
      this.leaveRoom(false);
      return;
    }
    // Only the host's listening leads the room. A guest's pause or seek stays theirs —
    // the room's next word pulls them back to the shared moment.
    if (this.room.code && !this.isHost()) return;
    this.sendRoomState(true);
  }

  /** Follows what the room plays. Positions are anchored to the moment the state arrived
   *  here, so the two PCs' clocks never enter the maths — only the wire, which is fast. */
  private applyRoomState(state: RoomState, receivedAt = Date.now()): void {
    this.roomState = state;
    this.roomStateAt = receivedAt;
    const track = toTrack(state.track);
    const current = player.current?.track;
    // Where the room is now: where it was when the state arrived, plus what passed here since.
    const expected = Math.max(0, state.positionMs + Math.max(0, Date.now() - receivedAt));
    if (!current || current.id !== track.id) {
      // Their song, still loading: own events stay quiet so the catching-up doesn't echo.
      // What was playing here is kept aside: leaving the room hands the queue back.
      if (player.current && !this.savedQueue) {
        this.savedQueue = { queue: $state.snapshot(player.queue), positionMs: player.livePositionMs() };
      }
      this.room.guard(6000);
      this.pendingLock = true;
      this.pendingLockUntil = Date.now() + 15_000;
      player.playTrackAt(track, expected, state.playing);
      return;
    }
    // My copy is on its way (the room switched while it loads): the pending lock snaps to
    // the room's exact moment the instant the sound starts. Tugging at a loading player
    // only restarts the load. A lock whose load never comes lets itself go.
    if (this.pendingLock && Date.now() >= this.pendingLockUntil) this.pendingLock = false;
    if (this.pendingLock || player.loading) return;
    // Their changes don't echo back out while they settle.
    this.room.guard(1500);
    let changed = false;
    // A third of a second apart is already audible side by side; anything more snaps back in line.
    if (Math.abs(player.livePositionMs() - expected) > 300) {
      player.seek(expected);
      changed = true;
    }
    if (state.playing && !player.playing) {
      player.play();
      changed = true;
    } else if (!state.playing && player.playing) {
      player.pause();
      changed = true;
    }
    if (changed) this.room.guard(1200);
  }
}

/** The room's song as a track Relay can play. */
function toTrack(t: RoomState["track"]): Track {
  return {
    id: t.id,
    source: t.source as SourceId,
    sourceId: t.sourceId,
    title: t.title,
    artists: [{ id: null, name: t.artist }],
    album: null,
    durationMs: t.durationMs,
    cover: t.cover,
    isVideo: false,
    link: null,
  };
}

export const online = new OnlineStore();
