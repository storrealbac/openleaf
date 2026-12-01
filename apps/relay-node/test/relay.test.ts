import { request } from 'node:http';
import { CLOSE, LIMITS } from '@core/relay-core';
import { relayContract } from '@core/relay-core/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { RelayEnvError, parseRelayEnv } from '../src/env.ts';
import { createRelay, type Relay, type RelayOptions } from '../src/relay.ts';

const ORIGIN = 'http://localhost:5200';
const WAIT_MS = 5_000;
/** The relay's wait for the pong it asks of a room's members before a cap refuses someone. */
const ANSWER_MS = 5_000;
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
  vi.useRealTimers();
  for (const relay of running.splice(0)) await relay.close();
});

/** The real one: some tests move the relay's timers by hand while the sockets stay real. */
const realTimeout = setTimeout;

async function until(ready: () => boolean, what: string, waitMs = WAIT_MS): Promise<void> {
  const deadline = Date.now() + waitMs;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => realTimeout(resolve, 10));
  }
}

interface TestClient { ws: WebSocket; frames: Buffer[]; pings: number; closed: number | null; opened: boolean }

function connect(port: number, roomId: string, options: { headers?: Record<string, string>; autoPong?: boolean } = {}): TestClient {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/r/${roomId}`, {
    origin: ORIGIN,
    ...(options.headers ? { headers: options.headers } : {}),
    autoPong: options.autoPong ?? true,
  });
  const client: TestClient = { ws, frames: [], pings: 0, closed: null, opened: false };
  ws.on('open', () => (client.opened = true));
  ws.on('ping', () => client.pings++);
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
  await new Promise((resolve) => realTimeout(resolve, 20));
  if (client.closed !== null) throw new Error(`closed with ${client.closed}`);
  return client;
}

/** Asks for a WebSocket and returns the HTTP answer when it is refused (a WebSocket client hides its body). */
function upgrade(port: number, room: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const asked = request({
      host: '127.0.0.1',
      port,
      path: `/r/${room}`,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', Origin: ORIGIN, ...headers },
    });
    asked.on('error', reject);
    asked.on('upgrade', (answer, socket) => {
      socket.destroy();
      resolve({ status: answer.statusCode ?? 0, body: '' });
    });
    asked.on('response', (answer) => {
      let body = '';
      answer.setEncoding('utf8');
      answer.on('data', (chunk: string) => (body += chunk));
      answer.on('end', () => resolve({ status: answer.statusCode ?? 0, body }));
    });
    asked.end();
  });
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

    // Gone within two intervals: one to send the ping, one to notice it went unanswered.
    await until(() => relay.held().sockets === LIMITS.maxPeersPerAddress - 1, 'the dead socket to be dropped', 20 * heartbeatMs);
    const replacement = await join(port, room);
    await exchange(a, replacement, 2);
    await exchange(b, a, 3);
    expect(others.every((client) => client.closed === null)).toBe(true);
    expect(relay.held().sockets).toBe(LIMITS.maxPeersPerAddress);
    expect(vanished.frames).toEqual([]);
  });

  /** A room at its cap from one address. The first member answers no ping by itself; the rest do. */
  async function fullAddress(port: number, room: string): Promise<{ quiet: TestClient; live: TestClient[] }> {
    const quiet = await join(port, room, { autoPong: false });
    const live: TestClient[] = [];
    for (let i = 1; i < LIMITS.maxPeersPerAddress; i++) live.push(await join(port, room));
    return { quiet, live };
  }

  /** Every live member's pong has reached the relay: it was sent before a frame that was forwarded. */
  async function pongsArrived(live: TestClient[]): Promise<void> {
    await until(() => live.every((client) => client.pings > 0), 'the pings');
    for (const [i, client] of live.entries()) client.ws.send(Buffer.from([100 + i]));
    const heard = (client: TestClient, from: number) => client.frames.some((frame) => frame[0] === 100 + from);
    await until(() => live.every((client, i) => live.every((_, from) => from === i || heard(client, from))), 'a frame from each');
  }

  it('asks the members for a pong before a cap refuses someone, and one that vanished gives its place', async () => {
    const { relay, port } = await startRelay();
    running.push(relay);
    const room = roomId(6);
    // The quiet member vanished without a close frame, and no heartbeat interval passes here.
    const { quiet: ghost, live } = await fullAddress(port, room);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const late = connect(port, room);
    await until(() => late.closed !== null || ghost.pings > 0, 'the ping or the refusal');
    expect(late.closed).toBeNull();
    await pongsArrived(live);
    // Nothing is open before it is known whether there is a place.
    expect(late.opened).toBe(false);
    vi.advanceTimersByTime(ANSWER_MS);
    await until(() => late.opened && ghost.closed !== null, 'the place of the one that vanished');
    const [first] = live;
    if (!first) throw new Error('missing client');
    await exchange(first, late, 2);
    expect([...live, late].map((client) => client.closed)).toEqual([...live, late].map(() => null));
    expect(relay.held()).toEqual({ rooms: 1, sockets: LIMITS.maxPeersPerAddress });
  });

  it('refuses as soon as every member answered, and a slow answer keeps its place', async () => {
    const { relay, port } = await startRelay();
    running.push(relay);
    const room = roomId(7);
    const { quiet: slow, live } = await fullAddress(port, room);
    // Never moved on: the refusal must not wait for it.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const late = connect(port, room);
    await until(() => slow.pings > 0, 'the ping');
    await pongsArrived(live);
    expect([late.opened, late.closed]).toEqual([false, null]);
    slow.ws.pong();
    await until(() => late.closed !== null, 'the refusal');
    expect(late.closed).toBe(CLOSE.tooManyFromAddress);
    expect([slow, ...live].map((client) => client.closed)).toEqual([slow, ...live].map(() => null));
    expect(relay.held()).toEqual({ rooms: 1, sockets: LIMITS.maxPeersPerAddress });
  });

  it('asks once for joins that arrive together, and gives the one freed place to one of them', async () => {
    const { relay, port } = await startRelay();
    running.push(relay);
    const room = roomId(8);
    const { quiet: ghost, live } = await fullAddress(port, room);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const together = [connect(port, room), connect(port, room), connect(port, room)];
    await until(() => ghost.pings > 0, 'the ping');
    await pongsArrived(live);
    vi.advanceTimersByTime(ANSWER_MS);
    await until(() => together.filter((client) => client.closed !== null).length === 2, 'two refusals');
    expect(together.flatMap((client) => (client.closed === null ? [] : [client.closed]))).toEqual([CLOSE.tooManyFromAddress, CLOSE.tooManyFromAddress]);
    expect([ghost, ...live].map((client) => client.pings)).toEqual([ghost, ...live].map(() => 1));
    expect(relay.held()).toEqual({ rooms: 1, sockets: LIMITS.maxPeersPerAddress });
  });

  it('closes while a join waits for the members to answer', async () => {
    const { relay, port } = await startRelay();
    const { quiet: ghost } = await fullAddress(port, roomId(9));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const late = connect(port, roomId(9));
    await until(() => ghost.pings > 0, 'the ping');
    await relay.close();
    await until(() => late.closed !== null, 'the waiting socket to end');
    expect(late.opened).toBe(false);
    expect(relay.held()).toEqual({ rooms: 0, sockets: 0 });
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

  describe('told to trust a header', () => {
    it('refuses an upgrade that comes without that header with HTTP 400 naming it, and takes the next one that has it', async () => {
      const { relay, port } = await startRelay({ trustProxyHeader: 'CF-Connecting-IP' });
      running.push(relay);
      const room = roomId(6);
      const unnamed = await upgrade(port, room);
      expect(unnamed.status).toBe(400);
      expect(unnamed.body).toContain('cf-connecting-ip');
      // Another proxy's header is not this one, and an empty value or list entry names no client.
      expect((await upgrade(port, room, { 'X-Forwarded-For': '10.1.1.1' })).status).toBe(400);
      expect((await upgrade(port, room, { 'CF-Connecting-IP': '' })).status).toBe(400);
      expect((await upgrade(port, room, { 'CF-Connecting-IP': '10.1.1.1, ' })).status).toBe(400);
      expect(relay.held()).toEqual({ rooms: 0, sockets: 0 });
      await join(port, room, { headers: { 'CF-Connecting-IP': '10.1.1.1' } });
      expect(relay.held()).toEqual({ rooms: 1, sockets: 1 });
    });

    it('answers /health without that header', async () => {
      const { relay, port } = await startRelay({ trustProxyHeader: 'cf-connecting-ip' });
      running.push(relay);
      const health = await fetch(`http://127.0.0.1:${port}/health`);
      expect(health.status).toBe(200);
      expect(await health.text()).toBe('ok');
    });

    it('reports the missing header once a minute at most, without the room or the address', async () => {
      const lines: string[] = [];
      const { relay, port } = await startRelay({ trustProxyHeader: 'cf-connecting-ip', report: (line) => lines.push(line) });
      running.push(relay);
      const clock = vi.spyOn(performance, 'now').mockReturnValue(5_000);
      try {
        const room = roomId(7);
        for (let i = 0; i < 3; i++) await upgrade(port, room);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('cf-connecting-ip');
        expect(lines[0]).not.toContain(room);
        expect(lines[0]).not.toContain('127.0.0.1');
        clock.mockReturnValue(64_999);
        await upgrade(port, room);
        expect(lines).toHaveLength(1);
        clock.mockReturnValue(65_000);
        await upgrade(port, room);
        await upgrade(port, room);
        expect(lines).toHaveLength(2);
      } finally {
        clock.mockRestore();
      }
    });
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
