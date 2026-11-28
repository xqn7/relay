// One listen-together room (a Durable Object). Everyone in it is connected by WebSocket; any
// of them can change the song, play, pause or jump, and the room passes that on to the
// others with the time it happened, so each Relay can catch up to the exact position.
// Uses the hibernation API: an idle room costs nothing while people just listen.

const MAX_MEMBERS = 10;
const MAX_MESSAGE = 16 * 1024;

export class Room {
  constructor(ctx) {
    this.ctx = ctx;
  }

  async fetch(request) {
    const user = request.headers.get("x-user") || "?";
    if (this.ctx.getWebSockets().length >= MAX_MEMBERS) return new Response("room is full", { status: 409 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [user]);
    server.serializeAttachment({ user });
    const state = await this.ctx.storage.get("state");
    server.send(JSON.stringify({ type: "welcome", state: state ?? null, members: this.members() }));
    this.broadcast({ type: "members", members: this.members() }, server);
    return new Response(null, { status: 101, webSocket: client });
  }

  members() {
    return [...new Set(this.ctx.getWebSockets().map((ws) => ws.deserializeAttachment()?.user).filter(Boolean))];
  }

  broadcast(message, except) {
    const text = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws !== except) {
        try {
          ws.send(text);
        } catch {
          // A closing socket; webSocketClose cleans it up.
        }
      }
    }
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string" || raw.length > MAX_MESSAGE) return;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const from = ws.deserializeAttachment()?.user ?? "?";
    if (msg.type === "state" && msg.track && typeof msg.track.id === "string") {
      // The room keeps the latest state for people who join later.
      const state = { track: msg.track, positionMs: Number(msg.positionMs) || 0, playing: !!msg.playing, at: Date.now(), by: from };
      await this.ctx.storage.put("state", state);
      this.broadcast({ type: "state", state }, ws);
    }
  }

  async webSocketClose(ws) {
    try {
      ws.close();
    } catch {
      // Already closed.
    }
    this.broadcast({ type: "members", members: this.members().filter((u) => u !== ws.deserializeAttachment()?.user) });
  }
}
