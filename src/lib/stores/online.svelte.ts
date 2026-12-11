// Relay Online: the account, the friends, the shares and the room.
//
// Everything here is optional. Without a server (or without an online account) Relay stays
// a local player: the store simply has nothing in it.
import { api, artistLine, type OnlineFriends, type OnlineShare, type OnlineStatus, type SourceId, type Track } from "../api";
import { RoomClient, type RoomState } from "../online/room.svelte";
import { player } from "./player.svelte";

class OnlineStore {
  /** Whether a Relay Online server is there at all. */
  available = $state(false);
  status = $state<OnlineStatus | null>(null);
  friends = $state<OnlineFriends | null>(null);
  /** Whether friends may see what this account plays. */
  activityOn = $state(false);
  /** The songs friends sent this account. */
  shares = $state<OnlineShare[] | null>(null);
  /** How many shares arrived since this account last looked. */
  sharesUnseen = $state(0);
  /** The listen-together room. */
  room = new RoomClient();
  /** The last state that came from the room. */
  private roomState: RoomState | null = null;
  private events: WebSocket | null = null;
  private eventsWanted = false;
  private eventsRetryMs = 3000;

  constructor() {
    this.room.onState = (state) => this.applyRoomState(state);
    this.room.sendState = () => this.sendRoomState();
    player.onPlaybackChange = () => this.sendRoomState();
    // Back from sleep or another app: what friends are up to, again, and a fresh socket
    // if the old one quietly died.
    window.addEventListener("focus", () => {
      if (!this.status?.username) return;
      void this.refreshFriends();
      void this.refreshShares();
      if (this.eventsWanted && !this.events) void this.connectEvents();
    });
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

  /** Opens the socket the server pushes "friends changed" and "a share arrived" on. */
  private openEvents(): void {
    this.closeEvents();
    this.eventsWanted = true;
    this.eventsRetryMs = 3000;
    void this.connectEvents();
  }

  private closeEvents(): void {
    this.eventsWanted = false;
    this.events?.close();
    this.events = null;
  }

  private async connectEvents(retry = 0): Promise<void> {
    if (!this.eventsWanted) return;
    const socket = await api
      .onlineEventsSocket()
      .then((url) => new WebSocket(url))
      .catch(() => null);
    if (!this.eventsWanted) {
      socket?.close();
      return;
    }
    if (!socket) {
      // The server is out of reach: try again in a while, easing off each time.
      const wait = Math.min(this.eventsRetryMs * (retry + 1), 60_000);
      window.setTimeout(() => void this.connectEvents(Math.min(retry + 1, 10)), wait);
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
      } catch {
        // Anything unexpected says nothing.
      }
    };
    socket.onclose = () => {
      if (this.events === socket) this.events = null;
      // Back on when the connection drops, unless the account signed out in between.
      if (this.eventsWanted) window.setTimeout(() => void this.connectEvents(), this.eventsRetryMs);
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
    return this.room.host();
  }

  /** Joins a room by its code. */
  async joinRoom(code: string): Promise<void> {
    await this.room.join(code);
  }

  /** Leaves the room. */
  leaveRoom(): void {
    this.roomState = null;
    this.room.leave();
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

  /** Sends what this Relay plays to the room. */
  private sendRoomState(): void {
    if (!this.room.code || !this.room.connected) return;
    const track = this.roomTrack();
    if (!track) return;
    const positionMs = player.livePositionMs();
    const playing = player.playing;
    // The song the room is playing, exactly where the room says it is: that is not news.
    // Anything else (a new song, a pause, a jump) is.
    const room = this.roomState;
    if (room && room.track.id === track.id && room.playing === playing) {
      const expected = room.positionMs + (Date.now() - room.at);
      if (Math.abs(expected - positionMs) < 2500) return;
    }
    this.room.send(track, positionMs, playing);
  }

  /** Follows what the room plays. */
  private applyRoomState(state: RoomState): void {
    this.roomState = state;
    const track = toTrack(state.track);
    const current = player.current?.track;
    // Where the room is now: the time it sent it, plus what passed since.
    const position = Math.max(0, state.positionMs + (Date.now() - state.at));
    if (!current || current.id !== track.id) {
      player.playTrackAt(track, position, state.playing);
      return;
    }
    if (Math.abs(player.livePositionMs() - position) > 1500) player.seek(position);
    if (state.playing && !player.playing) player.play();
    else if (!state.playing && player.playing) player.pause();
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
