// Spike relay on Cloudflare Workers + Durable Objects (WebSocket Hibernation API).
// Behavior: join a room by URL path (/room/<id>), broadcast each binary message to every
// other socket in the room, hold nothing. No storage calls. The relay never sees plaintext.
import { DurableObject } from "cloudflare:workers";

const MAX_PEERS = 32;
const MAX_MESSAGE_BYTES = 256 * 1024;
const MAX_MESSAGES_PER_SECOND = 50;

interface Env {
  ROOM: DurableObjectNamespace<Room>;
  DEBUG_ENDPOINTS?: string;
}

// Spike-only switch that simulates the free-plan over-cap state: every new connection gets 429.
let overCap = false;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const debug = env.DEBUG_ENDPOINTS === "1";

    if (debug && url.pathname === "/__debug/overcap") {
      overCap = url.searchParams.get("on") === "1";
      const room = url.searchParams.get("room");
      if (overCap && room) {
        // Existing sockets also stop working when the daily cap is hit (incoming messages are requests).
        await env.ROOM.get(env.ROOM.idFromName(room)).fetch("https://do/__close-all");
      }
      return Response.json({ overCap });
    }

    const match = url.pathname.match(/^\/(room|__debug\/room)\/([A-Za-z0-9_-]{1,64})$/);
    if (!match) return new Response("not found", { status: 404 });
    if (match[1] === "__debug/room") {
      if (!debug) return new Response("not found", { status: 404 });
      return env.ROOM.get(env.ROOM.idFromName(match[2])).fetch("https://do/__info");
    }
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    if (overCap) return new Response("over cap", { status: 429 });
    return env.ROOM.get(env.ROOM.idFromName(match[2])).fetch(request);
  },
};

interface Attachment {
  id: string;
}

export class Room extends DurableObject<Env> {
  // In-memory only; lost on hibernation, which is fine: nothing here is document state.
  private instanceId = crypto.randomUUID();
  private bornAt = Date.now();
  private messagesSinceWake = 0;
  private rate = new Map<string, { windowStart: number; count: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Heartbeat answered by the runtime without waking the object (no billed duration).
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/__info") {
      return Response.json({
        instanceId: this.instanceId,
        bornAt: this.bornAt,
        messagesSinceWake: this.messagesSinceWake,
        sockets: this.ctx.getWebSockets().length,
      });
    }
    if (url.pathname === "/__close-all") {
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.close(1013, "over cap");
        } catch {}
      }
      return Response.json({ closed: true });
    }

    if (this.ctx.getWebSockets().length >= MAX_PEERS) {
      return new Response("room full", { status: 503 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id: crypto.randomUUID() } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: ArrayBuffer | string): Promise<void> {
    this.messagesSinceWake++;
    if (typeof message === "string") {
      ws.close(1003, "binary only");
      return;
    }
    if (message.byteLength > MAX_MESSAGE_BYTES) {
      ws.close(1009, "message too big");
      return;
    }
    const me = (ws.deserializeAttachment() as Attachment | null)?.id ?? "";
    const now = Date.now();
    const r = this.rate.get(me);
    if (!r || now - r.windowStart >= 1000) {
      this.rate.set(me, { windowStart: now, count: 1 });
    } else if (++r.count > MAX_MESSAGES_PER_SECOND) {
      ws.close(1008, "rate limit");
      return;
    }
    for (const peer of this.ctx.getWebSockets()) {
      const id = (peer.deserializeAttachment() as Attachment | null)?.id;
      if (id === me) continue;
      try {
        peer.send(message);
      } catch {}
    }
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    const me = (ws.deserializeAttachment() as Attachment | null)?.id ?? "";
    this.rate.delete(me);
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, "closing");
    } catch {}
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "error");
    } catch {}
  }
}
