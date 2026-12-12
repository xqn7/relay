// One listen-together room (a Durable Object). Everyone in it is connected by WebSocket; any
// of them can change the song, play, pause or jump, and the room passes that on to the
// others with the time it happened, so each Relay can catch up to the exact position.
// Uses the hibernation API: an idle room costs nothing while people just listen.

const MAX_MEMBERS = 10;
const MAX_MESSAGE = 16 * 1024;
const ROOM_LIFE_MS = 24 * 60 * 60 * 1000;

export class Room {
  constructor(ctx) {
    this.ctx = ctx;
  }

  async fetch(request) {
    const user = request.headers.get("x-user") || "?";
    const existing = this.ctx.getWebSockets();
    const kicked = (await this.ctx.storage.get("kicked")) || [];
    if (kicked.includes(user)) return new Response("removed from this room", { status: 403 });
    // A fresh connection from someone already here (the app restarted, the line came
    // back): the old socket is stale, so it steps aside for the new one.
    const others = existing.filter((socket) => {
      if (socket.deserializeAttachment()?.user !== user) return true;
      try {
        socket.close(4000, "rejoined");
      } catch {
        // Already gone.
      }
      return false;
    });
    if (others.length >= MAX_MEMBERS) return new Response("room is full", { status: 409 });
    // Whoever opened the room runs it: only they can remove people from it.
    let host = await this.ctx.storage.get("host");
    if (!host) {
      host = user;
      await this.ctx.storage.put("host", host);
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [user]);
    server.serializeAttachment({ user });
    const state = await this.ctx.storage.get("state");
    server.send(JSON.stringify({ type: "welcome", state: state ?? null, members: this.members(), host }));
    this.broadcast({ type: "members", members: this.members(), host }, server);
    return new Response(null, { status: 101, webSocket: client });
  }

  members(excludingWs) {
    const sockets = excludingWs ? this.ctx.getWebSockets().filter((s) => s !== excludingWs) : this.ctx.getWebSockets();
    return [...new Set(sockets.map((ws) => ws.deserializeAttachment()?.user).filter(Boolean))];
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
    if (msg.type === "kick") {
      // Only the room's host removes people, and never themselves.
      const host = await this.ctx.storage.get("host");
      const target = typeof msg.user === "string" ? msg.user.slice(0, 40) : "";
      if (!host || from !== host || !target || target === host) return;
      const kicked = ((await this.ctx.storage.get("kicked")) || []).filter((u) => u !== target);
      kicked.push(target);
      await this.ctx.storage.put("kicked", kicked);
      for (const socket of this.ctx.getWebSockets()) {
        if (socket.deserializeAttachment()?.user === target) {
          socket.send(JSON.stringify({ type: "kicked" }));
          socket.close(1000, "kicked");
        }
      }
      this.broadcast({ type: "members", members: this.members(), host });
      return;
    }
    if (msg.type === "state" && msg.track && typeof msg.track.id === "string" && typeof msg.track.title === "string") {
      const pos = Number(msg.positionMs);
      const positionMs = Number.isFinite(pos) && pos >= 0 ? Math.min(Math.floor(pos), 24 * 60 * 60 * 1000) : 0;
      const track = {
        id: String(msg.track.id).slice(0, 100),
        title: String(msg.track.title).slice(0, 300),
        artist: typeof msg.track.artist === "string" ? msg.track.artist.slice(0, 300) : "",
        cover: typeof msg.track.cover === "string" && /^https?:\/\//.test(msg.track.cover) ? msg.track.cover.slice(0, 800) : null,
        durationMs: Number.isFinite(msg.track.durationMs) ? Math.max(0, Math.min(Math.floor(msg.track.durationMs), 24 * 3600 * 1000)) : 0,
        source: typeof msg.track.source === "string" ? msg.track.source.slice(0, 20) : null,
        sourceId: typeof msg.track.sourceId === "string" ? msg.track.sourceId.slice(0, 120) : null,
      };
      // The room keeps the latest state for people who join later.
      const state = { track, positionMs, playing: !!msg.playing, at: Date.now(), by: from };
      await this.ctx.storage.put("state", state);
      await this.ctx.storage.setAlarm(state.at + ROOM_LIFE_MS);
      this.broadcast({ type: "state", state }, ws);
    }
  }

  async webSocketClose(ws) {
    try {
      ws.close();
    } catch {
      // Already closed.
    }
    const currentMembers = this.members(ws);
    if (currentMembers.length === 0) {
      await this.ctx.storage.delete("state");
      await this.ctx.storage.deleteAlarm();
    }
    this.broadcast({ type: "members", members: currentMembers }, ws);
  }

  async webSocketError(ws, _error) {
    await this.webSocketClose(ws);
  }

  async alarm() {
    const state = await this.ctx.storage.get("state");
    if (!state) return;
    const expiresAt = state.at + ROOM_LIFE_MS;
    if (expiresAt <= Date.now()) {
      await this.ctx.storage.delete("state");
      return;
    }
    await this.ctx.storage.setAlarm(expiresAt);
  }
}
