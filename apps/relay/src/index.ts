// The Openleaf relay on Cloudflare Workers. The Worker checks the route and the origin,
// then hands the upgrade to the room's Durable Object. The object forwards opaque binary
// frames between the sockets of one room and stores nothing: no storage call, no log.
//
// Cost model: an object is billed for duration only while it is awake. A room being typed
// in stays awake; an idle room must be free to hibernate. So nothing lives in memory:
//  - per-socket state (id, address, join time, recent message times) is in the socket's attachment;
//  - the peer list is rebuilt from ctx.getWebSockets() on every event;
//  - the heartbeat is answered by the runtime's automatic response, which does not wake
//    the object. The runtime keeps the time of the last answer per socket, which is how a join
//    finds the sockets that vanished without a close: no timer and no alarm wakes the object.
//
// Configuration: ALLOWED_ORIGINS (the `vars` of wrangler.jsonc; the release uses
// infra/release/proposed/relay.wrangler.jsonc) is required. Each comma-separated entry is a
// bare origin (https://openleaf.seba.zip) or "*". When it is missing, empty or has a wrong
// entry, the Worker answers every request, /health included, with 500 and a line naming the
// variable, logs that line once with console.error, and reaches no room: no origin list is
// put in its place, so a deploy without it fails its health check instead of refusing the site.
// Docs read on 2026-11-29:
//  https://developers.cloudflare.com/durable-objects/best-practices/websockets/
//  https://developers.cloudflare.com/durable-objects/api/state/
//  https://developers.cloudflare.com/durable-objects/platform/pricing/
import { DurableObject } from 'cloudflare:workers';
import { HEARTBEAT, isAllowedOrigin, onBinary, onJoin, onText, parseRoomPath, type Action, type Peer } from '@core/relay-core';

/** Set by the Worker for the object; a client cannot reach the object directly. */
const ADDRESS_HEADER = 'X-Relay-Address';

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/** The origin list, or the sentence that says what is wrong with ALLOWED_ORIGINS. */
function parseAllowedOrigins(raw: unknown): { origins: string[] } | { problem: string } {
  if (raw === undefined || raw === null) return { problem: 'ALLOWED_ORIGINS is not set' };
  if (typeof raw !== 'string') return { problem: 'ALLOWED_ORIGINS is not a string' };
  if (raw === '') return { problem: 'ALLOWED_ORIGINS is empty' };
  const origins: string[] = [];
  for (const [index, entry] of raw.split(',').entries()) {
    const origin = entry.trim();
    if (origin === '') return { problem: `ALLOWED_ORIGINS entry ${index + 1} is blank` };
    // The browser's Origin header is compared as is, so a trailing slash, a path or capitals would refuse the site.
    if (origin !== '*' && originOf(origin) !== origin) {
      return { problem: `ALLOWED_ORIGINS entry ${index + 1} "${origin}" is not a bare origin (scheme://host[:port], lower case, no path or trailing slash) or "*"` };
    }
    origins.push(origin);
  }
  return { origins };
}

/** The last value read and its result: a deployed Worker's vars do not change, so it is read, and reported, once. */
let checked: { raw: unknown; result: ReturnType<typeof parseAllowedOrigins> } | null = null;

function allowedOrigins(env: Env): ReturnType<typeof parseAllowedOrigins> {
  // Typed from wrangler.jsonc as always present; a deploy with another file may lack it.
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
    // Cloudflare sets CF-Connecting-IP to the client's address at the edge.
    // https://developers.cloudflare.com/fundamentals/reference/http-headers/
    const headers = new Headers(request.headers);
    headers.set(ADDRESS_HEADER, request.headers.get('CF-Connecting-IP') ?? 'unknown');
    return env.ROOM.getByName(room.roomId).fetch(new Request(request, { headers }));
  },
} satisfies ExportedHandler<Env>;

/**
 * A socket that gave no sign of life for this long (no frame, no heartbeat answered, not just joined) is
 * closed when someone joins, and does not count. Nothing else notices one whose network vanished without
 * a close, and it would hold a place under the caps. A live client pings after 15 s without hearing
 * anything, and one that hears the others sends its presence every 15 s; a background tab whose timers
 * run once a minute pings about every two minutes. So this is more than two pings of the slowest of them.
 */
const SILENT_MS = 5 * 60_000;
/** "Going away". Not a code the client takes for a refusal or for a limit it broke: if it lives, it connects again. */
const SILENT_CLOSE = 1001;

/**
 * What a socket carries through hibernation. At most 16,384 bytes serialized. `joined` is null for a
 * socket accepted by a version that did not keep it: hibernating sockets stay connected across a deploy.
 */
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
    // Answered by the runtime "without waking WebSockets in hibernation and incurring
    // billable duration charges" (api/state). Set in the constructor, which runs on every wake.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(HEARTBEAT.request, HEARTBEAT.response));
  }

  /** The room's open sockets, rebuilt from the runtime on every event. */
  private peers(): { ws: WebSocket; peer: Attachment }[] {
    return this.ctx.getWebSockets().flatMap((ws) => {
      // getWebSockets() can still return a socket after close() was called on it.
      if (ws.readyState !== WebSocket.OPEN) return [];
      const peer = attachmentOf(ws);
      return peer ? [{ ws, peer }] : [];
    });
  }

  /** The peers that count at a join at time `now`. Closes the ones that have been silent for too long. */
  private livePeers(now: number): Peer[] {
    return this.peers().flatMap(({ ws, peer }) => {
      if (peer.joined === null) {
        ws.serializeAttachment({ ...peer, joined: now } satisfies Attachment);
        return [peer];
      }
      // `recent` keeps at least the last message, whatever its age.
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
      // A browser cannot read the status of a refused upgrade, so the refusal is a close
      // code. The socket has no attachment and never counts as a peer.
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
      // Only reached by text other than the exact heartbeat, which the auto-response answers.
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
          } catch {
            // A peer that just went away; the runtime reports it with webSocketClose or webSocketError.
          }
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
    // Nothing to clean up: the room is the set of open sockets. Complete the closing
    // handshake as the websockets best-practices page shows; 1005, 1006 and 1015 cannot
    // be sent in a close frame.
    try {
      if (code >= 1000 && code < 5000 && code !== 1004 && code !== 1005 && code !== 1006 && code !== 1015) ws.close(code, 'closing');
      else ws.close();
    } catch {
      // Already closed.
    }
  }

  override async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    // Drop the socket: once closed it is no longer OPEN and leaves the peer list.
    try {
      ws.close(1011, 'error');
    } catch {
      // Already closed.
    }
  }
}
