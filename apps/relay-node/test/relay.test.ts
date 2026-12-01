import { CLOSE, LIMITS } from '@core/relay-core';
import { relayContract } from '@core/relay-core/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { RelayEnvError, parseRelayEnv } from '../src/env.ts';
import { createRelay, type Relay, type RelayOptions } from '../src/relay.ts';

const ORIGIN = 'http://localhost:5200';
const WAIT_MS = 5_000;
const consoleCalls: string[] = [];

beforeAll(() => {
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      consoleCalls.push(`${method}: ${args.map(String).join(' ')}`);
    });
  }
});

async function startRelay(options: Partial<RelayOptions> = {}): Promise<{ relay: Relay; port: number }> {
  const relay = createRelay({ allowedOrigins: [ORIGIN], ...options });
  const port = await relay.listen(0, '127.0.0.1');
  return { relay, port };
}

// The contract sends the client address in X-Forwarded-For, as a proxy in front would.
relayContract(async () => {
  const { relay, port } = await startRelay({ trustProxyHeader: 'x-forwarded-for' });
  return { url: (roomId) => `ws://127.0.0.1:${port}/r/${roomId}`, origin: ORIGIN, stop: () => relay.close() };
});

const running: Relay[] = [];
afterEach(async () => {
  for (const relay of running.splice(0)) await relay.close();
});

async function until(ready: () => boolean, what: string, waitMs = WAIT_MS): Promise<void> {
  const deadline = Date.now() + waitMs;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

interface TestClient { ws: WebSocket; frames: Buffer[]; closed: number | null; opened: boolean }

function connect(port: number, roomId: string, options: { headers?: Record<string, string>; autoPong?: boolean } = {}): TestClient {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/r/${roomId}`, {
    origin: ORIGIN,
    ...(options.headers ? { headers: options.headers } : {}),
    autoPong: options.autoPong ?? true,
  });
  const client: TestClient = { ws, frames: [], closed: null, opened: false };
  ws.on('open', () => (client.opened = true));
  ws.on('message', (data, isBinary) => {
    if (isBinary && Buffer.isBuffer(data)) client.frames.push(data);
  });
  ws.on('close', (code) => (client.closed = code));
  ws.on('error', () => {});
  return client;
}

async function join(port: number, roomId: string, options: Parameters<typeof connect>[2] = {}): Promise<TestClient> {
  const client = connect(port, roomId, options);
  await until(() => client.opened || client.closed !== null, 'the socket to open');
  await new Promise((resolve) => setTimeout(resolve, 20));
  if (client.closed !== null) throw new Error(`closed with ${client.closed}`);
  return client;
}

function roomId(n: number): string {
  return `room-${String(n).padStart(4, '0')}-${'x'.repeat(16)}`;
}

async function exchange(a: TestClient, b: TestClient, tag: number): Promise<void> {
  const [atA, atB] = [a.frames.length, b.frames.length];
  a.ws.send(Buffer.from([tag, 1]));
  await until(() => b.frames.length > atB, 'a frame at b');
  b.ws.send(Buffer.from([tag, 2]));
  await until(() => a.frames.length > atA, 'a frame at a');
  expect([...(b.frames.at(-1) ?? [])]).toEqual([tag, 1]);
  expect([...(a.frames.at(-1) ?? [])]).toEqual([tag, 2]);
}

describe('Node relay', { timeout: 30_000 }, () => {
  it('reads ALLOWED_ORIGINS as a comma-separated list, with no list in its place when it is missing', () => {
    expect(parseRelayEnv({ ALLOWED_ORIGINS: ' https://a.example , https://b.example' }).allowedOrigins).toEqual(['https://a.example', 'https://b.example']);
    expect(() => parseRelayEnv({})).toThrow(RelayEnvError);
    expect(() => parseRelayEnv({ ALLOWED_ORIGINS: '' })).toThrow(RelayEnvError);
    expect(() => parseRelayEnv({ ALLOWED_ORIGINS: 'https://a.example,,' })).toThrow(RelayEnvError);
  });

  it('holds no room after its last socket leaves', async () => {
    const { relay, port } = await startRelay();
    running.push(relay);
    const a = await join(port, roomId(1));
    const b = await join(port, roomId(1));
    const c = await join(port, roomId(2));
    expect(relay.held()).toEqual({ rooms: 2, sockets: 3 });
    await exchange(a, b, 1);
    a.ws.close();
    await until(() => relay.held().sockets === 2, 'a to leave');
    expect(relay.held()).toEqual({ rooms: 2, sockets: 2 });
    b.ws.close();
    c.ws.terminate();
    await until(() => relay.held().rooms === 0, 'every room to go');
    expect(relay.held()).toEqual({ rooms: 0, sockets: 0 });
  });

  it('holds nothing for a refused socket or a socket closed by a rule', async () => {
    const { relay, port } = await startRelay();
    running.push(relay);
    const members: TestClient[] = [];
    for (let i = 0; i < LIMITS.maxPeersPerAddress; i++) members.push(await join(port, roomId(3)));
    const refused = connect(port, roomId(3));
    await until(() => refused.closed !== null, 'the refusal');
    expect(refused.closed).toBe(CLOSE.tooManyFromAddress);
    expect(relay.held()).toEqual({ rooms: 1, sockets: LIMITS.maxPeersPerAddress });
    const [first] = members;
    first?.ws.send('not the heartbeat');
    await until(() => first?.closed !== null, 'the text sender to be closed');
    expect(first?.closed).toBe(CLOSE.unsupportedData);
    expect(relay.held().sockets).toBe(LIMITS.maxPeersPerAddress - 1);
    for (const member of members) member.ws.close();
    await until(() => relay.held().rooms === 0, 'the room to go');
  });

  it('drops a socket that vanished without a close frame after a missed heartbeat, and it stops counting', async () => {
    // Long enough that the joins and the early check below finish inside the first interval.
    const heartbeatMs = 1_000;
    const { relay, port } = await startRelay({ heartbeatMs });
    running.push(relay);
    const room = roomId(4);
    // One client never answers pings, like a laptop that closed its lid: no close frame, no pong.
    const vanished = await join(port, room, { autoPong: false });
    const others: TestClient[] = [];
    for (let i = 1; i < LIMITS.maxPeersPerAddress; i++) others.push(await join(port, room));
    const [a, b] = others;
    if (!a || !b) throw new Error('missing clients');

    // While it still counts, the address is full.
    const early = connect(port, room);
    await until(() => early.closed !== null, 'the early refusal');
    expect(early.closed).toBe(CLOSE.tooManyFromAddress);

    // Gone within two intervals: one to send the ping, one to notice it went unanswered.
    await until(() => relay.held().sockets === LIMITS.maxPeersPerAddress - 1, 'the dead socket to be dropped', 20 * heartbeatMs);
    const replacement = await join(port, room);
    await exchange(a, replacement, 2);
    await exchange(b, a, 3);
    expect(others.every((client) => client.closed === null)).toBe(true);
    expect(relay.held().sockets).toBe(LIMITS.maxPeersPerAddress);
    expect(vanished.frames).toEqual([]);
  });

  it('ignores X-Forwarded-For unless told to trust it', async () => {
    const { relay, port } = await startRelay();
    running.push(relay);
    const room = roomId(5);
    for (let i = 0; i < LIMITS.maxPeersPerAddress; i++) await join(port, room, { headers: { 'X-Forwarded-For': `10.1.1.${i}` } });
    const refused = connect(port, room, { headers: { 'X-Forwarded-For': '10.1.1.200' } });
    await until(() => refused.closed !== null, 'the refusal');
    expect(refused.closed).toBe(CLOSE.tooManyFromAddress);
  });

  it('carries 200 sockets across 50 rooms without losing a frame', async () => {
    const { relay, port } = await startRelay();
    running.push(relay);
    const rooms = Array.from({ length: 50 }, (_, r) => roomId(100 + r));
    const clients = await Promise.all(rooms.flatMap((room) => Array.from({ length: 4 }, () => join(port, room))));
    expect(relay.held()).toEqual({ rooms: 50, sockets: 200 });
    const perSender = 10;
    clients.forEach((client, index) => {
      for (let seq = 0; seq < perSender; seq++) client.ws.send(Buffer.from([index & 0xff, index >> 8, seq]));
    });
    const expected = 3 * perSender;
    await until(() => clients.every((client) => client.frames.length >= expected), 'every frame', 15_000);
    clients.forEach((client, index) => {
      expect(client.frames).toHaveLength(expected);
      const room = Math.floor(index / 4);
      const bySender = new Map<number, number[]>();
      for (const frame of client.frames) {
        const sender = (frame[0] ?? 0) | ((frame[1] ?? 0) << 8);
        expect(Math.floor(sender / 4)).toBe(room);
        expect(sender).not.toBe(index);
        bySender.set(sender, [...(bySender.get(sender) ?? []), frame[2] ?? -1]);
      }
      for (const seqs of bySender.values()) expect(seqs).toEqual(Array.from({ length: perSender }, (_, i) => i));
    });
    for (const client of clients) client.ws.close();
    await until(() => relay.held().rooms === 0, 'every room to go');
  });
});

describe('stores nothing', () => {
  it('wrote no log line in any test above', () => {
    expect(consoleCalls).toEqual([]);
  });
});
