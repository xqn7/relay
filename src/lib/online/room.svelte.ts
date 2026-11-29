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
}

interface Members {
  type: "members";
  members: string[];
}

interface IncomingState {
  type: "state";
  state: RoomState;
}

export type RoomMessage = Welcome | Members | IncomingState;

/** Reads a message from the room. Anything unexpected is ignored. */
export function parseRoomMessage(raw: string): RoomMessage | null {
  let message: unknown;
  try {
    message = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!message || typeof message !== "object") return null;
  const type = (message as { type?: unknown }).type;
  if (type !== "welcome" && type !== "members" && type !== "state") return null;
  return message as RoomMessage;
}

/** How long a state that came from the room isn't sent back. */
const ECHO_GUARD_MS = 700;

export class RoomClient {
  code = $state<string | null>(null);
  members = $state<string[]>([]);
  connected = $state(false);
  /** Set by the app: applies the room's state to the player. */
  onState: ((state: RoomState) => void) | null = null;
  /** Set by the app: sends what this Relay plays to the room. */
  sendState: (() => void) | null = null;
  private socket: WebSocket | null = null;
  /** Until this moment, changes are not sent back to the room. */
  private echoUntil = 0;
  /** Whether this connection starts the room's song (the one who opened it). */
  private seeds = false;

  /** Opens a new room and joins it. */
  async host(): Promise<string> {
    const code = await api.onlineRoomCreate();
    await this.join(code, true);
    return code;
  }

  /** Joins a room by its code. */
  async join(code: string, host = false): Promise<void> {
    this.leave(false);
    const url = await api.onlineRoomSocket(code);
    this.code = code;
    this.seeds = host;
    const socket = new WebSocket(url);
    this.socket = socket;
    socket.onopen = () => {
      this.connected = true;
      // The one who opened the room sets the song: a guest follows what the room plays.
      if (this.seeds) {
        this.seeds = false;
        this.sendState?.();
      }
    };
    socket.onclose = () => {
      this.connected = false;
    };
    socket.onerror = () => {
      this.connected = false;
    };
    socket.onmessage = (event) => this.receive(String(event.data));
    // So friends see which room this account is in.
    api.onlineRoomSet(code).catch(() => {});
  }

  /** Leaves the room. */
  leave(tellServer = true): void {
    this.socket?.close();
    this.socket = null;
    this.code = null;
    this.members = [];
    this.connected = false;
    if (tellServer) api.onlineRoomSet(null).catch(() => {});
  }

  /** Sends the current song to the room. */
  send(track: RoomTrack, positionMs: number, playing: boolean): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    // A change that came from the room is not sent back: that would start a loop.
    if (Date.now() < this.echoUntil) return;
    this.socket.send(JSON.stringify({ type: "state", track, positionMs: Math.round(positionMs), playing }));
  }

  private receive(raw: string): void {
    const message = parseRoomMessage(raw);
    if (!message) return;
    if (message.type === "welcome") {
      this.members = message.members ?? [];
      if (message.state) this.apply(message.state);
      // A room with nothing in it: whoever is there sets the song.
      else this.sendState?.();
      return;
    }
    if (message.type === "members") {
      this.members = message.members ?? [];
      return;
    }
    if (message.type === "state") this.apply(message.state);
  }

  private apply(state: RoomState): void {
    this.echoUntil = Date.now() + ECHO_GUARD_MS;
    this.onState?.(state);
  }
}
