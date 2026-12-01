import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { CLOSE, HEARTBEAT, LIMITS } from '@core/relay-core';
import { relayContract } from '@core/relay-core/testing';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Room } from '../src/index';
import { recordStorageCalls } from './storage-recorder';
import { RELAY_HOST, RELAY_ORIGIN, WorkerWebSocket, startWorkerRelay } from './worker-relay';

const WAIT_MS = 5_000;
let storageCalls: string[] = [];
const consoleCalls: string[] = [];

beforeAll(async () => {
  const health = await exports.default.fetch(`http://${RELAY_HOST}/health`);
  await health.body?.cancel();
  await new Promise<void>((resolve) => {
    const warm = new WorkerWebSocket(`ws://${RELAY_HOST}/r/warm-up-room-0000000000000000`, { headers: { Origin: RELAY_ORIGIN } });
    const done = () => resolve();
    warm.addEventListener('open', () => warm.close(1000, 'warm'));
    warm.addEventListener('close', done);
    warm.addEventListener('error', done);
  });
  storageCalls = await recordStorageCalls(env.ROOM.getByName('storage-probe-room-0000000000'));
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      consoleCalls.push(`${method}: ${args.map(String).join(' ')}`);
    });
  }
}, 120_000);

relayContract(startWorkerRelay, { webSocket: WorkerWebSocket as unknown as typeof WebSocket });

function newRoomId(): string {
  return crypto.randomUUID().replaceAll('-', '');
}

async function until(ready: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function minutesAgo<T>(minutes: number, step: () => Promise<T>): Promise<T> {
  const now = Date.now.bind(Date);
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() - minutes * 60_000);
  try {
    return await step();
  } finally {
    clock.mockRestore();
  }
}

interface TestClient {
  ws: WorkerWebSocket;
  binaries: Uint8Array[];
  texts: string[];
  closed: number | null;
  opened: boolean;
}

function connect(roomId: string, headers: Record<string, string> = {}): TestClient {
  const ws = new WorkerWebSocket(`ws://${RELAY_HOST}/r/${roomId}`, { headers: { Origin: RELAY_ORIGIN, ...headers } });
  const client: TestClient = { ws, binaries: [], texts: [], closed: null, opened: false };
  ws.addEventListener('open', () => (client.opened = true));
  ws.addEventListener('message', (event) => {
    const data: unknown = Reflect.get(event, 'data');
    if (typeof data === 'string') client.texts.push(data);
    else if (data instanceof ArrayBuffer) client.binaries.push(new Uint8Array(data));
  });
  ws.addEventListener('close', (event) => (client.closed = Number(Reflect.get(event, 'code'))));
  return client;
}

async function join(roomId: string, headers: Record<string, string> = {}): Promise<TestClient> {
  const client = connect(roomId, headers);
  await until(() => client.opened || client.closed !== null, 'the socket to open');
  await new Promise((resolve) => setTimeout(resolve, 20));
  if (client.closed !== null) throw new Error(`closed with ${client.closed}`);
  return client;
}

interface HalfOpenClient { socket: WebSocket; texts: string[]; closed: number | null }

async function halfOpen(roomId: string, address: string): Promise<HalfOpenClient> {
  const response = await exports.default.fetch(`http://${RELAY_HOST}/r/${roomId}`, {
    headers: { Origin: RELAY_ORIGIN, Upgrade: 'websocket', 'CF-Connecting-IP': address },
  });
  const socket = response.webSocket;
  if (!socket) throw new Error(`no socket, status ${response.status}`);
  const client: HalfOpenClient = { socket, texts: [], closed: null };
  socket.addEventListener('message', (event) => {
    if (typeof event.data === 'string') client.texts.push(event.data);
  });
  socket.addEventListener('close', (event) => {
    client.closed = event.code;
  });
  socket.accept({ allowHalfOpen: true });
  return client;
}

async function answersToPing(client: HalfOpenClient): Promise<string[]> {
  const handler = vi.spyOn(Room.prototype, 'webSocketMessage');
  try {
    client.socket.send(HEARTBEAT.request);
    client.socket.send(new Uint8Array([7]));
    await until(() => handler.mock.calls.length > 0, 'the frame after the ping');
    const health = await exports.default.fetch(`http://${RELAY_HOST}/health`);
    await health.body?.cancel();
    return [...client.texts];
  } finally {
    handler.mockRestore();
  }
}

async function exchange(a: TestClient, b: TestClient, tag: number): Promise<void> {
  const [atA, atB] = [a.binaries.length, b.binaries.length];
  a.ws.send(new Uint8Array([tag, 1]));
  await until(() => b.binaries.length > atB, 'a frame from a');
  expect(b.binaries.at(-1)).toEqual(new Uint8Array([tag, 1]));
  b.ws.send(new Uint8Array([tag, 2]));
  await until(() => a.binaries.length > atA, 'a frame from b');
  expect(a.binaries.at(-1)).toEqual(new Uint8Array([tag, 2]));
}

describe('Worker relay', { timeout: 20_000 }, () => {
  it('answers 404 outside /health and /r/', async () => {
    const response = await exports.default.fetch(`http://${RELAY_HOST}/`);
    expect(response.status).toBe(404);
    await response.body?.cancel();
  });

  it('takes the address from CF-Connecting-IP, never from a header the client chooses', async () => {
    const room = newRoomId();
    for (let i = 0; i < LIMITS.maxPeersPerAddress; i++) {
      await join(room, { 'CF-Connecting-IP': '192.0.2.1', 'X-Relay-Address': `10.9.9.${i}` });
    }
    const refused = connect(room, { 'CF-Connecting-IP': '192.0.2.1', 'X-Relay-Address': '10.9.9.200' });
    await until(() => refused.closed !== null, 'the refusal');
    expect(refused.closed).toBe(CLOSE.tooManyFromAddress);
  });

  it('drops a socket that errors from the peer list', async () => {
    const room = newRoomId();
    const address = { 'CF-Connecting-IP': '192.0.2.2' };
    const clients: TestClient[] = [];
    for (let i = 0; i < LIMITS.maxPeersPerAddress; i++) clients.push(await join(room, address));

    const stub = env.ROOM.getByName(room);
    await runInDurableObject(stub, async (instance: Room, state) => {
      const sockets = state.getWebSockets();
      expect(sockets).toHaveLength(LIMITS.maxPeersPerAddress);
      const target = sockets[1];
      if (!target) throw new Error('no socket');
      await instance.webSocketError(target, new Error('simulated'));
    });
    await until(() => clients.some((client) => client.closed !== null), 'the broken socket to close');
    const broken = clients.find((client) => client.closed !== null);
    const [first, third] = clients.filter((client) => client.closed === null);
    if (!first || !broken || !third) throw new Error('missing clients');
    expect(broken.closed).toBe(1011);
    expect(clients.filter((client) => client.closed === null)).toHaveLength(LIMITS.maxPeersPerAddress - 1);

    const replacement = await join(room, address);
    await exchange(first, replacement, 1);
    await exchange(third, first, 2);
    expect(broken.binaries).toEqual([]);
  });

  it('answers the heartbeat without running the object\'s handler', async () => {
    const spy = vi.spyOn(Room.prototype, 'webSocketMessage');
    try {
      const room = newRoomId();
      const a = await join(room);
      a.ws.send(HEARTBEAT.request);
      await until(() => a.texts.length > 0, 'pong');
      expect(a.texts).toEqual([HEARTBEAT.response]);
      expect(spy).not.toHaveBeenCalled();
      const b = await join(room);
      await exchange(a, b, 3);
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps the sockets, their state and delivery when the object is evicted, and a heartbeat does not wake it', async () => {
    const room = newRoomId();
    const stub = env.ROOM.getByName(room);
    const a = await join(room, { 'CF-Connecting-IP': '192.0.2.3' });
    const b = await join(room, { 'CF-Connecting-IP': '192.0.2.4' });
    const c = await join(room, { 'CF-Connecting-IP': '192.0.2.5' });
    await exchange(a, b, 4);
    await until(() => c.binaries.length === 2, 'both frames at c');

    const marker = Symbol('instance');
    const before = await runInDurableObject(stub, (instance: Room, state) => {
      Reflect.set(instance, marker, true);
      return state.getWebSockets().map((ws) => ws.deserializeAttachment() as { id: string; address: string; recent: number[] });
    });

    await evictDurableObject(stub, { webSockets: 'hibernate' });

    a.ws.send(HEARTBEAT.request);
    await until(() => a.texts.length > 0, 'pong while hibernated');
    expect(a.texts).toEqual([HEARTBEAT.response]);
    await expect(evictDurableObject(stub)).rejects.toThrow();

    await exchange(b, a, 5);
    await until(() => c.binaries.length === 4, 'frames after the wake at c');
    expect(c.binaries.map((frame) => Array.from(frame))).toEqual([
      [4, 1],
      [4, 2],
      [5, 1],
      [5, 2],
    ]);
    const after = await runInDurableObject(stub, (instance: Room, state) => ({
      sameInstance: Reflect.get(instance, marker) === true,
      attachments: state.getWebSockets().map((ws) => ws.deserializeAttachment() as { id: string; address: string; recent: number[] }),
    }));
    expect(after.sameInstance).toBe(false);
    expect(after.attachments.map(({ id, address }) => ({ id, address }))).toEqual(before.map(({ id, address }) => ({ id, address })));
    const recentOf = (list: { address: string; recent: number[] }[], address: string) =>
      list.find((entry) => entry.address === address)?.recent.length ?? -1;
    expect(recentOf(before, '192.0.2.3')).toBe(1);
    expect(recentOf(after.attachments, '192.0.2.3')).toBeGreaterThanOrEqual(1);
    expect(recentOf(after.attachments, '192.0.2.4')).toBeGreaterThanOrEqual(1);
    expect([a.closed, b.closed, c.closed]).toEqual([null, null, null]);
  });

  it.each([
    ['the places of its address', LIMITS.maxPeersPerAddress, CLOSE.tooManyFromAddress, () => '192.0.2.30'],
    ['the places of the room', LIMITS.maxPeersPerRoom, CLOSE.roomFull, (i: number) => `198.51.100.${i + 1}`],
  ])('closes a socket that gave no sign of life for more than 5 minutes when someone joins, so it does not hold one of %s', async (_what, places, refusal, addressOf) => {
    const room = newRoomId();
    const joinAs = (i: number) => join(room, { 'CF-Connecting-IP': addressOf(i) });
    const [ghost, pings, talks, pingsHibernated] = await minutesAgo(6, async () => [await joinAs(0), await joinAs(1), await joinAs(2), await joinAs(3)] as const);
    const young = await minutesAgo(4, async () => {
      const joined: TestClient[] = [];
      for (let i = 4; i < places; i++) joined.push(await joinAs(i));
      return joined;
    });
    pings.ws.send(HEARTBEAT.request);
    await until(() => pings.texts.length > 0, 'pong');
    talks.ws.send(new Uint8Array([1]));
    await until(() => pings.binaries.length > 0, 'the frame');
    await evictDurableObject(env.ROOM.getByName(room), { webSockets: 'hibernate' });
    pingsHibernated.ws.send(HEARTBEAT.request);
    await until(() => pingsHibernated.texts.length > 0, 'pong while hibernated');

    const replacement = await joinAs(places);
    await until(() => ghost.closed !== null, 'the silent socket to be closed');
    expect(ghost.closed).toBe(1001);
    const live = [pings, talks, pingsHibernated, ...young, replacement];
    expect(live.map((client) => client.closed)).toEqual(live.map(() => null));
    await exchange(talks, replacement, 2);

    const oneTooMany = connect(room, { 'CF-Connecting-IP': addressOf(places + 1) });
    await until(() => oneTooMany.closed !== null, 'the refusal');
    expect(oneTooMany.closed).toBe(refusal);
    expect(live.map((client) => client.closed)).toEqual(live.map(() => null));
  });

  it('keeps a socket that joined under a version without join times, and dates it from the next join', async () => {
    const room = newRoomId();
    const undated = await join(room, { 'CF-Connecting-IP': '192.0.2.31' });
    await runInDurableObject(env.ROOM.getByName(room), (_instance: Room, state) => {
      for (const ws of state.getWebSockets()) {
        const { id, address, recent } = ws.deserializeAttachment() as { id: string; address: string; recent: number[] };
        ws.serializeAttachment({ id, address, recent });
      }
    });
    const other = await minutesAgo(6, () => join(room, { 'CF-Connecting-IP': '192.0.2.32' }));
    other.ws.send(new Uint8Array([1]));
    await until(() => undated.binaries.length > 0, 'a frame at the socket without a join time');
    expect(undated.closed).toBeNull();

    await join(room, { 'CF-Connecting-IP': '192.0.2.33' });
    await until(() => undated.closed !== null, 'the silent socket to be closed');
    expect(undated.closed).toBe(1001);
    expect(other.closed).toBeNull();
  });

  describe('the automatic heartbeat answer on a socket that the client has not finished closing', () => {
    it('comes back while the relay keeps the socket (the check can fail)', async () => {
      const client = await halfOpen(newRoomId(), '192.0.2.20');
      expect(await answersToPing(client)).toEqual([HEARTBEAT.response]);
      expect(client.closed).toBeNull();
    });

    it('does not come back after the relay refused the socket at the join', async () => {
      const room = newRoomId();
      for (let i = 0; i < LIMITS.maxPeersPerAddress; i++) await join(room, { 'CF-Connecting-IP': '192.0.2.21' });
      const client = await halfOpen(room, '192.0.2.21');
      await until(() => client.closed !== null, 'the refusal');
      expect(client.closed).toBe(CLOSE.tooManyFromAddress);
      expect(await answersToPing(client)).toEqual([]);
    });

    it('does not come back after the relay closed the socket, nor after the object was evicted on top of that', async () => {
      const room = newRoomId();
      const stub = env.ROOM.getByName(room);
      const client = await halfOpen(room, '192.0.2.22');
      await runInDurableObject(stub, (_instance: Room, state) => {
        for (const ws of state.getWebSockets()) ws.close(1001, 'closed by the test');
      });
      await until(() => client.closed !== null, 'the close');
      expect(await answersToPing(client)).toEqual([]);

      await evictDurableObject(stub, { webSockets: 'hibernate' });
      expect(await answersToPing(client)).toEqual([]);
      const states = await runInDurableObject(stub, (_instance: Room, state) => state.getWebSockets().map((ws) => ws.readyState));
      expect(states).not.toContain(WebSocket.OPEN);
    });
  });
});

describe('stores nothing', () => {
  it('made no Durable Object storage call in any test above', () => {
    expect(storageCalls).toEqual([]);
  });

  it('wrote no log line in any test above', () => {
    expect(consoleCalls).toEqual([]);
  });

  it('would have seen a storage call and a log line (the checks can fail)', async () => {
    await runInDurableObject(env.ROOM.getByName('storage-probe-room-0000000001'), async (_instance, state) => {
      await state.storage.get('probe');
      state.storage.sql.exec('SELECT 1');
      console.log('probe');
    });
    expect(storageCalls).toContain('storage.get');
    expect(storageCalls).toContain('storage.sql.exec');
    expect(consoleCalls).toEqual(['log: probe']);
  });
});
