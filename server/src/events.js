// Live pushes for one account: a small socket that says "friends changed" or "a share
// arrived" the moment something happens, so the page doesn't have to keep asking.
//
// Tickets are verified by the router before the connection reaches this class: the user
// id arrives in the `x-user` header, exactly like rooms do.
export class Events {
  constructor(ctx) {
    this.ctx = ctx;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/notify") {
      const message = await request.text();
      for (const socket of this.ctx.getWebSockets()) socket.send(message);
      return new Response("ok");
    }
    if (request.headers.get("upgrade") !== "websocket") return new Response("bad_request", { status: 426 });
    const user = request.headers.get("x-user");
    if (!user) return new Response("forbidden", { status: 403 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [user]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  // The client pings to keep the socket warm through idle periods; nothing to answer.
  async webSocketMessage(_ws, raw) {
    if (raw === "ping") _ws.send("pong");
  }
}
