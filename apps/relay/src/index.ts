import { DurableObject } from 'cloudflare:workers';
import { HEARTBEAT, isAllowedOrigin, onBinary, onJoin, onText, parseRoomPath, type Action, type Peer } from '@core/relay-core';

const ADDRESS_HEADER = 'X-Relay-Address';

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function parseAllowedOrigins(raw: unknown): { origins: string[] } | { problem: string } {
  if (raw === undefined || raw === null) return { problem: 'ALLOWED_ORIGINS is not set' };
  if (typeof raw !== 'string') return { problem: 'ALLOWED_ORIGINS is not a string' };
  if (raw === '') return { problem: 'ALLOWED_ORIGINS is empty' };
  const origins: string[] = [];
  for (const [index, entry] of raw.split(',').entries()) {
    const origin = entry.trim();
    if (origin === '') return { problem: `ALLOWED_ORIGINS entry ${index + 1} is blank` };
    if (origin !== '*' && originOf(origin) !== origin) {
      return { problem: `ALLOWED_ORIGINS entry ${index + 1} "${origin}" is not a bare origin (scheme://host[:port], lower case, no path or trailing slash) or "*"` };
    }
    origins.push(origin);
  }
  return { origins };
}

let checked: { raw: unknown; result: ReturnType<typeof parseAllowedOrigins> } | null = null;

function allowedOrigins(env: Env): ReturnType<typeof parseAllowedOrigins> {
  const raw: unknown = env.ALLOWED_ORIGINS;
  if (checked === null || checked.raw !== raw) {
    checked = { raw, result: parseAllowedOrigins(raw) };
    if ('problem' in checked.result) console.error(`relay misconfigured: ${checked.result.problem}`);
  }
  return checked.result;
}

function text(status: number, body = ''): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/plain' } });
}

export default {
  async fetch(request, env): Promise<Response> {
    const allowed = allowedOrigins(env);
    if ('problem' in allowed) return text(500, `relay misconfigured: ${allowed.problem}`);
    const path = new URL(request.url).pathname;
    if (path === '/health') return text(200, 'ok');
    if (!path.startsWith('/r/')) return text(404);
    const room = parseRoomPath(path);
    if (!room) return text(400);
    if (!isAllowedOrigin(request.headers.get('Origin'), allowed.origins)) return text(403);
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return text(426);
    const headers = new Headers(request.headers);
    headers.set(ADDRESS_HEADER, request.headers.get('CF-Connecting-IP') ?? 'unknown');
    return env.ROOM.getByName(room.roomId).fetch(new Request(request, { headers }));
  },
} satisfies ExportedHandler<Env>;

const SILENT_MS = 5 * 60_000;
const SILENT_CLOSE = 1001;

interface Attachment extends Peer { joined: number | null }

function attachmentOf(ws: WebSocket): Attachment | null {
  const value: unknown = ws.deserializeAttachment();
  if (typeof value !== 'object' || value === null) return null;
  const { id, address, recent, joined } = value as Partial<Attachment>;
  if (typeof id !== 'string' || typeof address !== 'string' || !Array.isArray(recent)) return null;
  return { id, address, recent, joined: typeof joined === 'number' ? joined : null };
}

export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(HEARTBEAT.request, HEARTBEAT.response));
  }

  private peers(): { ws: WebSocket; peer: Attachment }[] {
    return this.ctx.getWebSockets().flatMap((ws) => {
      if (ws.readyState !== WebSocket.OPEN) return [];
      const peer = attachmentOf(ws);
      return peer ? [{ ws, peer }] : [];
    });
  }

  private livePeers(now: number): Peer[] {
    return this.peers().flatMap(({ ws, peer }) => {
      if (peer.joined === null) {
        ws.serializeAttachment({ ...peer, joined: now } satisfies Attachment);
        return [peer];
      }
      const lastSign = Math.max(peer.joined, peer.recent.at(-1) ?? 0, this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0);
      if (now - lastSign <= SILENT_MS) return [peer];
      ws.close(SILENT_CLOSE, 'silent');
      return [];
    });
  }

  override async fetch(request: Request): Promise<Response> {
    const address = request.headers.get(ADDRESS_HEADER) ?? 'unknown';
    const id = crypto.randomUUID();
    const now = Date.now();
    const verdict = onJoin(this.livePeers(now), { id, address });
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server);
    if (verdict.type === 'reject') {
      server.close(verdict.code, 'refused');
    } else {
      server.serializeAttachment({ id, address, recent: [], joined: now } satisfies Attachment);
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: ArrayBuffer | string): Promise<void> {
    if (ws.readyState !== WebSocket.OPEN) return;
    const me = attachmentOf(ws);
    if (!me) return;
    if (typeof message === 'string') {
      this.apply(ws, onText(message), message, []);
      return;
    }
    const peers = this.peers();
    const result = onBinary(peers.map((p) => p.peer), me.id, message.byteLength, Date.now());
    if (result.action.type === 'forward') ws.serializeAttachment({ ...me, recent: result.recent } satisfies Attachment);
    this.apply(ws, result.action, message, peers);
  }

  private apply(ws: WebSocket, action: Action, message: ArrayBuffer | string, peers: { ws: WebSocket; peer: Peer }[]): void {
    switch (action.type) {
      case 'forward':
        for (const { ws: peer, peer: state } of peers) {
          if (!action.to.includes(state.id)) continue;
          try {
            peer.send(message);
          } catch {}
        }
        return;
      case 'reply':
        ws.send(action.text);
        return;
      case 'close':
        ws.close(action.code, 'closed by relay');
        return;
      case 'accept':
      case 'reject':
      case 'nothing':
        return;
    }
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      if (code >= 1000 && code < 5000 && code !== 1004 && code !== 1005 && code !== 1006 && code !== 1015) ws.close(code, 'closing');
      else ws.close();
    } catch {}
  }

  override async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    try {
      ws.close(1011, 'error');
    } catch {}
  }
}
