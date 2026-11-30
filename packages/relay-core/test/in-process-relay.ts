// A minimal relay built from the pure rules, only to run the contract suite inside this
// package: it proves the suite passes against the rules, and that it fails when one rule
// is broken. The deployable relays are apps/relay and apps/relay-node.
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { isAllowedOrigin, onBinary, onJoin, onText, parseRoomPath, type Action, type Peer } from '../src/index';
import type { RelayUnderTest } from '../src/testing/relay-contract';

const ORIGIN = 'http://localhost:5200';

function refuse(socket: Duplex, status: number, text: string): void {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** The contract suite sends the client address the way a proxy would. */
function addressOf(request: IncomingMessage): string {
  const forwarded = request.headers['x-forwarded-for'];
  const last = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded)?.split(',').pop()?.trim();
  return last || request.socket.remoteAddress || 'unknown';
}

function toBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return Buffer.concat(data);
  return data instanceof ArrayBuffer ? new Uint8Array(data) : data;
}

export async function startInProcessRelay(): Promise<RelayUnderTest> {
  const rooms = new Map<string, Map<WebSocket, Peer>>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  let nextId = 0;

  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://relay').pathname;
    if (path === '/health') {
      response.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
      return;
    }
    if (!path.startsWith('/r/')) return void response.writeHead(404).end();
    if (!parseRoomPath(path)) return void response.writeHead(400).end();
    if (!isAllowedOrigin(request.headers.origin ?? null, [ORIGIN])) return void response.writeHead(403).end();
    response.writeHead(426).end();
  });

  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const parsed = parseRoomPath(new URL(request.url ?? '/', 'http://relay').pathname);
    if (!parsed) return refuse(socket, 400, 'Bad Request');
    if (!isAllowedOrigin(request.headers.origin ?? null, [ORIGIN])) return refuse(socket, 403, 'Forbidden');
    const address = addressOf(request);
    wss.handleUpgrade(request, socket, head, (ws) => join(parsed.roomId, ws, address));
  });

  function join(roomId: string, ws: WebSocket, address: string): void {
    const room = rooms.get(roomId) ?? new Map<WebSocket, Peer>();
    const me: Peer = { id: String(nextId++), address, recent: [] };
    const verdict = onJoin([...room.values()], me);
    if (verdict.type === 'reject') return ws.close(verdict.code);
    room.set(ws, me);
    rooms.set(roomId, room);

    const apply = (action: Action, data?: Uint8Array) => {
      if (action.type === 'forward' && data) {
        for (const [peer, state] of room) if (action.to.includes(state.id)) peer.send(data);
      } else if (action.type === 'reply') {
        ws.send(action.text);
      } else if (action.type === 'close') {
        leave();
        ws.close(action.code);
      }
    };
    const leave = () => {
      room.delete(ws);
      if (room.size === 0 && rooms.get(roomId) === room) rooms.delete(roomId);
    };

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (!room.has(ws)) return;
      const bytes = toBytes(data);
      if (!isBinary) return apply(onText(Buffer.from(bytes).toString('utf8')));
      const result = onBinary([...room.values()], me.id, bytes.byteLength, Date.now());
      me.recent = result.recent;
      apply(result.action, bytes);
    });
    ws.on('close', leave);
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: (roomId) => `ws://127.0.0.1:${port}/r/${roomId}`,
    origin: ORIGIN,
    stop: async () => {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
