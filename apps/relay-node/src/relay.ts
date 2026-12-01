import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { isAllowedOrigin, onBinary, onJoin, onText, parseRoomPath, type Action, type Peer } from '@core/relay-core';

export const DEFAULT_PORT = 8788;
export const DEFAULT_HEARTBEAT_MS = 30_000;
const ANSWER_WITHIN_MS = 5_000;
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
const REPORT_EVERY_MS = 60_000;

export interface RelayOptions {
  allowedOrigins: readonly string[];
  trustProxyHeader?: string;
  report?: (line: string) => void;
  heartbeatMs?: number;
}

export interface Relay {
  readonly server: Server;
  listen(port: number, host?: string): Promise<number>;
  close(): Promise<void>;
  held(): { rooms: number; sockets: number };
}

interface Member { ws: WebSocket; peer: Peer; alive: boolean }
type Members = Map<WebSocket, Member>;

interface Check { unheard: Set<WebSocket>; finish(): void; done: Promise<void> }

function refuse(socket: Duplex, status: number, reason: string, body = ''): void {
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
}

function toBytes(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.isBuffer(data) ? data : Buffer.from(data);
}

export function createRelay(options: RelayOptions): Relay {
  const rooms = new Map<string, Members>();
  const checks = new Map<Members, Check>();
  const waiting = new Set<Duplex>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  const proxyHeader = options.trustProxyHeader?.toLowerCase();
  let nextId = 0;
  let reportedAt: number | null = null;

  function addressOf(request: IncomingMessage): { address: string } | { missingHeader: string } {
    if (proxyHeader === undefined) return { address: request.socket.remoteAddress ?? 'unknown' };
    const raw = request.headers[proxyHeader];
    const address = (Array.isArray(raw) ? raw.join(',') : raw)?.split(',').pop()?.trim();
    return address ? { address } : { missingHeader: proxyHeader };
  }

  function reportMissingHeader(header: string): void {
    const now = performance.now();
    if (reportedAt !== null && now - reportedAt < REPORT_EVERY_MS) return;
    reportedAt = now;
    options.report?.(`relay refused a connection without the header ${header} (TRUST_PROXY_HEADER): the proxy in front must send it, and nothing may reach this port around the proxy. Said once a minute at most.`);
  }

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
    const from = addressOf(request);
    if ('missingHeader' in from) {
      reportMissingHeader(from.missingHeader);
      return refuse(socket, 400, 'Bad Request', `This relay takes connections through a proxy that sends the header ${from.missingHeader}, and this one came without it.`);
    }
    const { address } = from;
    const upgrade = () => wss.handleUpgrade(request, socket, head, (ws) => join(result.roomId, ws, address));
    const room = rooms.get(result.roomId);
    if (!room || onJoin(peersOf(room), { id: '', address }).type !== 'reject') return upgrade();
    waiting.add(socket);
    void dropVanished(room).then(() => {
      waiting.delete(socket);
      upgrade();
    });
  });

  function peersOf(room: Members): Peer[] {
    return [...room.values()].map((member) => member.peer);
  }

  function dropVanished(room: Members): Promise<void> {
    const running = checks.get(room);
    if (running) return running.done;
    const unheard = new Set(room.keys());
    let resolve = () => {};
    const done = new Promise<void>((settle) => (resolve = settle));
    const finish = () => {
      clearTimeout(timer);
      checks.delete(room);
      for (const ws of unheard) {
        room.delete(ws);
        ws.terminate();
      }
      resolve();
    };
    const timer = setTimeout(finish, ANSWER_WITHIN_MS);
    timer.unref();
    checks.set(room, { unheard, finish, done });
    for (const ws of unheard) ws.ping();
    return done;
  }

  function heard(room: Members, ws: WebSocket): void {
    const check = checks.get(room);
    if (check?.unheard.delete(ws) && check.unheard.size === 0) check.finish();
  }

  function join(roomId: string, ws: WebSocket, address: string): void {
    const room: Members = rooms.get(roomId) ?? new Map<WebSocket, Member>();
    const me: Member = { ws, peer: { id: String(nextId++), address, recent: [] }, alive: true };
    ws.on('error', () => ws.terminate());
    const verdict = onJoin(peersOf(room), me.peer);
    if (verdict.type === 'reject') {
      ws.close(verdict.code, 'refused');
      return;
    }
    room.set(ws, me);
    rooms.set(roomId, room);

    const leave = () => {
      room.delete(ws);
      heard(room, ws);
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
      heard(room, ws);
    });
    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (!room.has(ws)) return;
      const bytes = toBytes(data);
      if (!isBinary) return apply(onText(bytes.toString('utf8')));
      const result = onBinary(peersOf(room), me.peer.id, bytes.byteLength, Date.now());
      me.peer = { ...me.peer, recent: result.recent };
      apply(result.action, bytes);
    });
    ws.on('close', leave);
  }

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
      for (const socket of waiting) socket.destroy();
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
