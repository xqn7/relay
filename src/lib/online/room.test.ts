// The listen-together room: what it sends, what it takes in, and the echo guard that
// stops two Relays from pushing the same song back and forth.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const roomSet = vi.fn();
const roomSocket = vi.fn();
const roomCreate = vi.fn();

vi.mock("../api", () => ({
  api: {
    onlineRoomSet: (...args: unknown[]) => roomSet(...args),
    onlineRoomSocket: (...args: unknown[]) => roomSocket(...args),
    onlineRoomCreate: (...args: unknown[]) => roomCreate(...args),
  },
}));

import { parseRoomMessage, RoomClient, type RoomState } from "./room.svelte";

/** A WebSocket that only remembers what was sent to it, and opens right away. */
class FakeSocket {
  static OPEN = 1;
  /** The socket the client opened last. */
  static last: FakeSocket | null = null;
  readyState = FakeSocket.OPEN;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.last = this;
    queueMicrotask(() => this.opens());
  }
  /** The moment the connection comes up; refused sockets never open. */
  opens(): void {
    this.onopen?.();
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

/** A socket the room refuses: it closes without ever saying hello. */
class RefusedSocket extends FakeSocket {
  opens(): void {}
  constructor(url: string) {
    super(url);
    queueMicrotask(() => this.onclose?.());
  }
}

const state: RoomState = {
  track: { id: "youtube:abc", source: "youtube", sourceId: "abc", title: "Roar", artist: "Katy Perry", cover: null, durationMs: 210000 },
  positionMs: 42000,
  playing: true,
  at: Date.now(),
  by: "host",
};

beforeEach(() => {
  FakeSocket.last = null;
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;
  roomSocket.mockResolvedValue("ws://127.0.0.1:8787/v1/rooms/ABC123/ws?ticket=x");
  roomCreate.mockResolvedValue("ABC123");
  roomSet.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
});
describe("the room's messages", () => {
  it("reads what the room sends", () => {
    expect(parseRoomMessage(JSON.stringify({ type: "members", members: ["a", "b"] }))).toEqual({ type: "members", members: ["a", "b"], host: undefined });
    expect(parseRoomMessage(JSON.stringify({ type: "state", state }))?.type).toBe("state");
  });

  it("ignores anything else and malformed room payloads", () => {
    expect(parseRoomMessage("not json")).toBeNull();
    expect(parseRoomMessage("[]")).toBeNull();
    expect(parseRoomMessage(JSON.stringify({ type: "chat", text: "hi" }))).toBeNull();
    expect(parseRoomMessage(JSON.stringify({ nope: 1 }))).toBeNull();
    expect(parseRoomMessage(JSON.stringify({ type: "members", members: [1] }))).toBeNull();
    expect(parseRoomMessage(JSON.stringify({ type: "welcome", state: { ...state, positionMs: -1 }, members: [] }))).toBeNull();
    expect(parseRoomMessage(JSON.stringify({ type: "state", state: { track: {}, positionMs: 0 } }))).toBeNull();
    expect(parseRoomMessage(JSON.stringify({ type: "state", state: { ...state, track: { ...state.track, durationMs: -1 } } }))).toBeNull();
    expect(parseRoomMessage(JSON.stringify({ type: "state", state: { ...state, positionMs: Number.MAX_VALUE } }))).toBeNull();
  });
});

describe("the room client", () => {
  it("joins with a ticket and tells the server the room", async () => {
    const client = new RoomClient();
    await client.join("abc123");
    expect(roomSocket).toHaveBeenCalledWith("abc123");
    expect(client.code).toBe("abc123");
    expect(roomSet).toHaveBeenCalledWith("abc123");
  });

  it("does not let a delayed ticket replace a newer room", async () => {
    let resolveTicket!: (url: string) => void;
    roomSocket.mockReturnValueOnce(new Promise<string>((resolve) => (resolveTicket = resolve)));
    const client = new RoomClient();
    const oldJoin = client.join("OLD123");
    await client.join("NEW123");
    const currentSocket = FakeSocket.last;
    resolveTicket("ws://127.0.0.1:8787/v1/rooms/OLD123/ws?ticket=old");
    await oldJoin;
    expect(client.code).toBe("NEW123");
    expect(FakeSocket.last).toBe(currentSocket);
  });

  it("leaves no trace when the room refuses the join", async () => {
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = RefusedSocket;
    const client = new RoomClient();
    await expect(client.join("ABC123")).rejects.toThrow();
    expect(client.code).toBeNull();
    expect(client.connected).toBe(false);
    expect(roomSet).toHaveBeenLastCalledWith(null);
  });

  it("finds the room again on its own after the line drops", async () => {
    vi.useFakeTimers();
    try {
      const client = new RoomClient();
      await client.join("ABC123");
      const first = FakeSocket.last!;
      first.close();
      expect(client.connected).toBe(false);
      expect(client.code).toBe("ABC123");
      await vi.advanceTimersByTimeAsync(1000);
      expect(FakeSocket.last).not.toBe(first);
      expect(client.connected).toBe(true);
      expect(roomSocket).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops looking for the room once it is left", async () => {
    vi.useFakeTimers();
    try {
      const client = new RoomClient();
      await client.join("ABC123");
      FakeSocket.last!.close();
      client.leave();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(roomSocket).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends the song, and not the answer to the room", async () => {
    const client = new RoomClient();
    await client.join("ABC123");
    const socket = FakeSocket.last!;
    client.send(state.track, 42000, true);
    expect(socket.sent).toHaveLength(1);
    expect(JSON.parse(socket.sent[0])).toMatchObject({ type: "state", positionMs: 42000, playing: true });

    // The room answers with the same state: the app applies it and guards the echo, so
    // nothing of that goes back out.
    socket.onmessage?.({ data: JSON.stringify({ type: "state", state }) });
    client.guard(1200);
    client.send(state.track, 43000, true);
    expect(socket.sent).toHaveLength(1);
  });

  it("takes the song over when the room has one", async () => {
    const client = new RoomClient();
    const seen: RoomState[] = [];
    client.onState = (s) => seen.push(s);
    await client.join("ABC123");
    FakeSocket.last!.onmessage?.({ data: JSON.stringify({ type: "welcome", state, members: ["host", "guest"] }) });
    expect(seen).toHaveLength(1);
    expect(seen[0].track.title).toBe("Roar");
    expect(client.members).toEqual(["host", "guest"]);
  });

  it("leaves the room and forgets it", async () => {
    const client = new RoomClient();
    await client.join("ABC123");
    client.leave();
    expect(client.code).toBeNull();
    expect(client.connected).toBe(false);
    expect(roomSet).toHaveBeenLastCalledWith(null);
  });

  it("sets the song when it opens the room", async () => {
    const client = new RoomClient();
    const seed = vi.fn();
    client.sendState = seed;
    await client.create();
    // The socket opens by the time the join resolves; the opener sets the song.
    expect(seed).toHaveBeenCalledTimes(1);
  });

  it("follows the room's song instead of setting its own", async () => {
    const client = new RoomClient();
    const seed = vi.fn();
    client.sendState = seed;
    await client.join("ABC123");
    FakeSocket.last!.onmessage?.({ data: JSON.stringify({ type: "welcome", state, members: ["host"] }) });
    expect(seed).not.toHaveBeenCalled();
  });

  it("sets the song when it comes to an empty room", async () => {
    const client = new RoomClient();
    const seed = vi.fn();
    client.sendState = seed;
    await client.join("ABC123");
    FakeSocket.last!.onmessage?.({ data: JSON.stringify({ type: "welcome", state: null, members: ["host"] }) });
    expect(seed).toHaveBeenCalledTimes(1);
  });
});
