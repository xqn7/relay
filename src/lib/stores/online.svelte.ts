// Relay Online: the account, the friends and the room.
//
// Everything here is optional. Without a server (or without an online account) Relay stays
// a local player: the store simply has nothing in it.
import { api, artistLine, type OnlineFriends, type OnlineStatus, type SourceId, type Track } from "../api";
import { RoomClient, type RoomState } from "../online/room.svelte";
import { player } from "./player.svelte";

class OnlineStore {
  /** Whether a Relay Online server is there at all. */
  available = $state(false);
  status = $state<OnlineStatus | null>(null);
  friends = $state<OnlineFriends | null>(null);
  /** Whether friends may see what this account plays. */
  activityOn = $state(false);
  /** The listen-together room. */
  room = new RoomClient();
  /** The last state that came from the room. */
  private roomState: RoomState | null = null;

  constructor() {
    this.room.onState = (state) => this.applyRoomState(state);
    this.room.sendState = () => this.sendRoomState();
    player.onPlaybackChange = () => this.sendRoomState();
  }

  /** Reads what the server knows about this account. */
  async load(): Promise<void> {
    this.available = await api.onlineAvailable().catch(() => false);
    if (!this.available) return;
    this.status = await api.onlineStatus().catch(() => null);
    if (!this.status?.username) return;
    // When the server can't be reached the last known state stays on screen.
    this.activityOn = await api.onlineActivityOn().catch(() => this.activityOn);
    await this.refreshFriends();
  }

  /** The friends and their requests, again. */
  async refreshFriends(): Promise<void> {
    if (!this.status?.username) {
      this.friends = null;
      return;
    }
    this.friends = await api.onlineFriends().catch(() => null);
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
