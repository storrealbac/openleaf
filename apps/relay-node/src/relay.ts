// The OpenLeaf relay on Node, for a home server: the same rules as the Cloudflare Worker
// (`@core/relay-core`), on `ws`. It forwards opaque binary frames between the sockets of
// one room and stores nothing: rooms live in memory only while they have a socket, and
// nothing is written to disk or to a log.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { isAllowedOrigin, onBinary, onJoin, onText, parseRoomPath, type Action, type Peer } from '@core/relay-core';

export const DEFAULT_PORT = 8788;
export const DEFAULT_ALLOWED_ORIGINS = 'http://localhost:5200,http://localhost:5201,http://localhost:5203';
/** How often the relay pings each socket; a socket that missed the previous ping is dropped. */
export const DEFAULT_HEARTBEAT_MS = 30_000;
/**
 * ws refuses larger frames itself (close 1009) before the room rules see them. Above the
 * room limit, so a frame of 262,145 bytes still gets the rule's 4002. Cloudflare's own cap
 * is 32 MiB; 4 MiB keeps a home server's memory small.
 */
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;

export interface RelayOptions {
  /** Exact origins; "*" allows any. */
  allowedOrigins: readonly string[];
  /**
   * The request header that carries the client address when a proxy or tunnel sits in front
   * (`x-forwarded-for`, last entry, or `cf-connecting-ip`). Unset: the TCP peer address.
   * Set it only behind a proxy that overwrites the header, or clients choose their address.
   */
  trustProxyHeader?: string;
  heartbeatMs?: number;
}

export interface Relay {
  readonly server: Server;
  listen(port: number, host?: string): Promise<number>;
  close(): Promise<void>;
  /** Test-only view of what the process holds: rooms and sockets in memory. */
  held(): { rooms: number; sockets: number };
}

/** `ALLOWED_ORIGINS` as a list: comma-separated, blanks dropped. */
export function parseOrigins(raw: string | undefined): string[] {
  return (raw || DEFAULT_ALLOWED_ORIGINS).split(',').map((o) => o.trim()).filter((o) => o !== '');
}

interface Member { ws: WebSocket; peer: Peer; alive: boolean }

function refuse(socket: Duplex, status: number, reason: string): void {
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: 0\r\n\r\n`);
}

function toBytes(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.isBuffer(data) ? data : Buffer.from(data);
}

export function createRelay(options: RelayOptions): Relay {
  const rooms = new Map<string, Map<WebSocket, Member>>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  const proxyHeader = options.trustProxyHeader?.toLowerCase();
  let nextId = 0;

  function addressOf(request: IncomingMessage): string {
    if (proxyHeader) {
      const raw = request.headers[proxyHeader];
      const value = (Array.isArray(raw) ? raw.join(',') : raw)?.split(',').pop()?.trim();
      if (value) return value;
    }
    return request.socket.remoteAddress ?? 'unknown';
  }

  /** The route and origin checks shared by plain requests and upgrades. */
  function check(request: IncomingMessage): { status: number; reason: string } | { roomId: string } {
    const path = new URL(request.url ?? '/', 'http://relay').pathname;
    if (!path.startsWith('/r/')) return { status: 404, reason: 'Not Found' };
    const room = parseRoomPath(path);
    if (!room) return { status: 400, reason: 'Bad Request' };
    if (!isAllowedOrigin(request.headers.origin ?? null, options.allowedOrigins)) return { status: 403, reason: 'Forbidden' };
    return room;
  }

  const server = createServer((request, response) => {
    if (new URL(request.url ?? '/', 'http://relay').pathname === '/health') {
      response.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
      return;
    }
    const result = check(request);
    response.writeHead('status' in result ? result.status : 426, { 'content-type': 'text/plain' }).end();
  });

  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    const result = check(request);
    if ('status' in result) return refuse(socket, result.status, result.reason);
    const address = addressOf(request);
    wss.handleUpgrade(request, socket, head, (ws) => join(result.roomId, ws, address));
  });

  function join(roomId: string, ws: WebSocket, address: string): void {
    const room = rooms.get(roomId) ?? new Map<WebSocket, Member>();
    const me: Member = { ws, peer: { id: String(nextId++), address, recent: [] }, alive: true };
    ws.on('error', () => ws.terminate());
    const verdict = onJoin([...room.values()].map((m) => m.peer), me.peer);
    if (verdict.type === 'reject') {
      // A browser cannot read the status of a refused upgrade, so the refusal is a close code.
      ws.close(verdict.code, 'refused');
      return;
    }
    room.set(ws, me);
    rooms.set(roomId, room);

    const leave = () => {
      room.delete(ws);
      if (room.size === 0 && rooms.get(roomId) === room) rooms.delete(roomId);
    };
    const apply = (action: Action, data?: Buffer) => {
      switch (action.type) {
        case 'forward':
          for (const member of room.values()) {
            if (data && action.to.includes(member.peer.id)) member.ws.send(data, { binary: true });
          }
          return;
        case 'reply':
          ws.send(action.text);
          return;
        case 'close':
          // Out of the room at once, so nothing else from this socket is forwarded.
          leave();
          ws.close(action.code, 'closed by relay');
          return;
        case 'accept':
        case 'reject':
        case 'nothing':
          return;
      }
    };

    ws.on('pong', () => {
      me.alive = true;
    });
    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (!room.has(ws)) return;
      const bytes = toBytes(data);
      if (!isBinary) return apply(onText(bytes.toString('utf8')));
      const result = onBinary([...room.values()].map((m) => m.peer), me.peer.id, bytes.byteLength, Date.now());
      me.peer = { ...me.peer, recent: result.recent };
      apply(result.action, bytes);
    });
    ws.on('close', leave);
  }

  // A socket that vanishes without a close frame (a laptop lid) never sends 'close'. The
  // relay pings every socket each interval and drops one that did not answer the last ping.
  const heartbeat = setInterval(() => {
    for (const room of rooms.values()) {
      for (const member of room.values()) {
        if (!member.alive) {
          member.ws.terminate();
          continue;
        }
        member.alive = false;
        member.ws.ping();
      }
    }
  }, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  heartbeat.unref();

  return {
    server,
    listen: (port, host) =>
      new Promise<number>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve((server.address() as AddressInfo).port);
        });
      }),
    close: async () => {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
    held: () => {
      let sockets = 0;
      for (const room of rooms.values()) sockets += room.size;
      return { rooms: rooms.size, sockets };
    },
  };
}
