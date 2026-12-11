// A listen-together room: everyone in it hears the same song at the same moment.
//
// The account's token never goes into the page: the backend hands out a one-minute ticket
// for the room's WebSocket, and the page opens that. The room keeps the last state, so
// someone who joins later comes in at the right second.
import { api } from "../api";

/** The song in the room, as it travels between the Relays. */
export interface RoomTrack {
  id: string;
  source: string;
  sourceId: string;
  title: string;
  artist: string;
  cover: string | null;
  durationMs: number | null;
}

export interface RoomState {
  track: RoomTrack;
  positionMs: number;
  playing: boolean;
  at: number;
  by: string;
}

interface Welcome {
  type: "welcome";
  state: RoomState | null;
  members: string[];
  /** The member who opened the room: only they can remove people. */
  host?: string;
}

interface Members {
  type: "members";
  members: string[];
  host?: string;
}

interface Kicked {
  type: "kicked";
}

interface IncomingState {
  type: "state";
  state: RoomState;
}

export type RoomMessage = Welcome | Members | IncomingState | Kicked;

function isRoomState(value: unknown): value is RoomState {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<RoomState>;
  const track = state.track;
  return (
    !!track &&
    typeof track === "object" &&
    typeof track.id === "string" &&
    track.id.length > 0 &&
    track.id.length <= 100 &&
    typeof track.source === "string" &&
    track.source.length <= 20 &&
    typeof track.sourceId === "string" &&
    track.sourceId.length <= 120 &&
    typeof track.title === "string" &&
    track.title.length <= 300 &&
    typeof track.artist === "string" &&
    track.artist.length <= 300 &&
    (typeof track.cover === "string" ? track.cover.length <= 800 && /^https?:\/\//.test(track.cover) : track.cover === null) &&
    (typeof track.durationMs === "number"
      ? Number.isFinite(track.durationMs) && track.durationMs >= 0 && track.durationMs <= 24 * 60 * 60 * 1000
      : track.durationMs === null) &&
    Number.isFinite(state.positionMs) &&
    (state.positionMs as number) >= 0 &&
    (state.positionMs as number) <= 24 * 60 * 60 * 1000 &&
    typeof state.playing === "boolean" &&
    Number.isFinite(state.at) &&
    typeof state.by === "string"
  );
}

/** Reads a message from the room. Anything unexpected is ignored. */
export function parseRoomMessage(raw: string): RoomMessage | null {
  let message: unknown;
  try {
    message = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!message || typeof message !== "object") return null;
  const value = message as { type?: unknown; state?: unknown; members?: unknown; host?: unknown };
  if (value.type === "kicked") return { type: "kicked" };
  if (value.type === "members") {
    return Array.isArray(value.members) && value.members.every((member) => typeof member === "string")
      ? { type: "members", members: value.members, host: typeof value.host === "string" ? value.host : undefined }
      : null;
  }
  if (value.type === "state") return isRoomState(value.state) ? { type: "state", state: value.state } : null;
  if (value.type === "welcome") {
    if (!Array.isArray(value.members) || !value.members.every((member) => typeof member === "string")) return null;
    if (value.state !== null && !isRoomState(value.state)) return null;
    return { type: "welcome", state: value.state, members: value.members, host: typeof value.host === "string" ? value.host : undefined };
  }
  return null;
}

export class RoomClient {
  code = $state<string | null>(null);
  members = $state<string[]>([]);
  /** The member who opened the room; only they see the remove buttons. */
  host = $state<string | null>(null);
  connected = $state(false);
  /** Set by the app: the room removed this Relay (the host's doing). */
  onKicked: (() => void) | null = null;
  /** Set by the app: applies the room's state to the player. Gets the moment it arrived. */
  onState: ((state: RoomState, receivedAt: number) => void) | null = null;
  /** Set by the app: sends what this Relay plays to the room. */
  sendState: (() => void) | null = null;
  private socket: WebSocket | null = null;
  private connectionRevision = 0;
  /** Until this moment, changes are not sent back to the room. */
  private echoUntil = 0;
  /** Whether this connection starts the room's song (the one who opened it). */
  private seeds = false;

  /** Opens a new room and joins it as the one who runs it. */
  async create(): Promise<string> {
    this.leave(false);
    const revision = this.connectionRevision;
    const code = await api.onlineRoomCreate();
    if (revision === this.connectionRevision) await this.join(code, true);
    return code;
  }

  /** Joins a room by its code. */
  async join(code: string, host = false): Promise<void> {
    this.leave(false);
    const revision = this.connectionRevision;
    const url = await api.onlineRoomSocket(code);
    if (revision !== this.connectionRevision) return;
    this.code = code;
    this.seeds = host;
    const socket = new WebSocket(url);
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.connected = true;
      // The one who opened the room sets the song: a guest follows what the room plays.
      if (this.seeds) {
        this.seeds = false;
        this.sendState?.();
      }
    };
    socket.onclose = () => {
      if (this.socket === socket) this.connected = false;
    };
    socket.onerror = () => {
      if (this.socket === socket) this.connected = false;
    };
    socket.onmessage = (event) => {
      if (this.socket === socket) this.receive(String(event.data));
    };
    // So friends see which room this account is in.
    api.onlineRoomSet(code).catch(() => {});
  }

  /** Leaves the room. */
  leave(tellServer = true): void {
    this.connectionRevision += 1;
    this.socket?.close();
    this.socket = null;
    this.code = null;
    this.members = [];
    this.host = null;
    this.connected = false;
    if (tellServer) api.onlineRoomSet(null).catch(() => {});
  }

  /** Sends the current song to the room. Nothing goes out while an applied state is
   *  still echoing (that would start a loop), so heartbeats pause for a moment too. */
  send(track: RoomTrack, positionMs: number, playing: boolean): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    if (Date.now() < this.echoUntil) return;
    this.socket.send(JSON.stringify({ type: "state", track, positionMs: Math.round(positionMs), playing }));
  }

  /** Keeps own changes out of the room for a moment, after applying theirs or while loading. */
  guard(ms: number): void {
    this.echoUntil = Math.max(this.echoUntil, Date.now() + ms);
  }

  /** Whether own changes may go out again. */
  canSend(): boolean {
    return Date.now() >= this.echoUntil;
  }

  /** The host removes a member from the room. */
  kick(user: string): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: "kick", user }));
  }

  private receive(raw: string): void {
    const message = parseRoomMessage(raw);
    if (!message) return;
    if (message.type === "kicked") {
      this.onKicked?.();
      return;
    }
    if (message.type === "welcome") {
      this.members = message.members ?? [];
      this.host = message.host ?? null;
      if (message.state) this.apply(message.state);
      // A room with nothing in it: whoever is there sets the song.
      else this.sendState?.();
      return;
    }
    if (message.type === "members") {
      this.members = message.members ?? [];
      this.host = message.host ?? this.host;
      return;
    }
    if (message.type === "state") this.apply(message.state);
  }

  private apply(state: RoomState): void {
    this.onState?.(state, Date.now());
  }
}
