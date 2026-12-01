// The relay behaviour suite. It talks to a relay only through WebSocket URLs and plain
// HTTP requests, so the same tests prove the Cloudflare Worker (apps/relay), the Node
// server (apps/relay-node) and the in-process relay in this package behave alike.
//
// What the suite needs from the relay under test and from the WebSocket class:
//  - The WebSocket constructor takes `(url, { headers })`, the init form Node's built-in
//    WebSocket accepts. The suite uses it to send an `Origin` header (a browser sends one
//    by itself) and, for the address limits, a client address.
//  - The relay takes the client address from `X-Forwarded-For` or `CF-Connecting-IP`,
//    the way it does behind its proxy in production. Every socket the suite opens carries
//    both; those that name no address of their own all come from ONE_ADDRESS.
//  - `fetch` reaches the relay's HTTP side at the same host as `url()`, with ws: mapped to
//    http: and wss: to https:.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLOSE, HEARTBEAT, LIMITS } from '../index';

const ONE_ADDRESS = '192.0.2.1';

export interface RelayUnderTest { url(roomId: string): string; origin: string; stop(): Promise<void> }

/** The parts of a WebSocket the suite uses; standard in browsers, Node and workerd. */
interface SocketLike {
  binaryType?: string;
  readonly readyState: number;
  send(data: ArrayBuffer | Uint8Array | string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
}
type SocketConstructor = new (url: string, init: { headers: Record<string, string> }) => SocketLike;

/** How long the suite waits for something it expects. Sized for a loaded machine, not tuned per run. */
const WAIT_MS = 5_000;
/** How long the suite listens for something that must not arrive, after the evidence that it would have. */
const QUIET_MS = 300;
const TEST_MS = 20_000;

type Received = { kind: 'binary'; bytes: Uint8Array } | { kind: 'text'; text: string };

class Client {
  readonly received: Received[] = [];
  opened = false;
  closed: { code: number } | null = null;
  private waiters: (() => void)[] = [];
  /** Keeps Blob reads in arrival order when a runtime ignores binaryType. */
  private pending: Promise<void> = Promise.resolve();

  constructor(readonly socket: SocketLike) {
    try {
      socket.binaryType = 'arraybuffer';
    } catch {
      // Some runtimes have no binaryType; they deliver ArrayBuffer already.
    }
    socket.addEventListener('open', () => {
      this.opened = true;
      this.wake();
    });
    socket.addEventListener('message', (event) => {
      const data = (event as { data: unknown }).data;
      this.pending = this.pending.then(async () => {
        this.received.push(await toReceived(data));
        this.wake();
      });
    });
    socket.addEventListener('close', (event) => {
      const code = (event as { code?: unknown }).code;
      this.pending = this.pending.then(() => {
        this.closed = { code: typeof code === 'number' ? code : -1 };
        this.wake();
      });
    });
    socket.addEventListener('error', () => {
      // A close event follows; the code it carries is what the tests read.
    });
  }

  private wake(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const wake of waiters) wake();
  }

  /** Resolves once `ready()` is true; fails after WAIT_MS with `what` in the message. */
  until(ready: () => boolean, what: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), WAIT_MS);
      const check = () => {
        if (ready()) {
          clearTimeout(timer);
          resolve();
        } else {
          this.waiters.push(check);
        }
      };
      check();
    });
  }

  binaries(): Uint8Array[] {
    return this.received.flatMap((r) => (r.kind === 'binary' ? [r.bytes] : []));
  }

  texts(): string[] {
    return this.received.flatMap((r) => (r.kind === 'text' ? [r.text] : []));
  }

  waitOpen(): Promise<void> {
    return this.until(() => this.opened || this.closed !== null, 'the socket to open').then(() => {
      if (!this.opened) throw new Error(`socket closed with ${this.closed?.code} before it opened`);
    });
  }

  waitBinaries(count: number): Promise<Uint8Array[]> {
    return this.until(() => this.binaries().length >= count, `${count} binary frames`).then(() => this.binaries());
  }

  async waitClosed(): Promise<number> {
    await this.until(() => this.closed !== null, 'the socket to close');
    return this.closed?.code ?? -1;
  }

  send(bytes: Uint8Array): void {
    this.socket.send(bytes);
  }

  close(): void {
    this.socket.close(1000, 'done');
  }
}

async function toReceived(data: unknown): Promise<Received> {
  if (typeof data === 'string') return { kind: 'text', text: data };
  if (data instanceof ArrayBuffer) return { kind: 'binary', bytes: new Uint8Array(data.slice(0)) };
  if (ArrayBuffer.isView(data)) {
    return { kind: 'binary', bytes: new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)) };
  }
  if (typeof Blob !== 'undefined' && data instanceof Blob) return { kind: 'binary', bytes: new Uint8Array(await data.arrayBuffer()) };
  throw new Error(`unexpected message data: ${String(data)}`);
}

function newRoomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A frame that says who sent it and its sequence number, padded to `size` bytes. */
function frame(sender: number, seq: number, size = 8): Uint8Array {
  const bytes = new Uint8Array(Math.max(size, 8));
  const view = new DataView(bytes.buffer);
  view.setUint32(0, sender);
  view.setUint32(4, seq);
  for (let i = 8; i < bytes.length; i++) bytes[i] = (i * 31 + seq) & 0xff;
  return bytes;
}

function parseFrame(bytes: Uint8Array): { sender: number; seq: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { sender: view.getUint32(0), seq: view.getUint32(4) };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function httpBase(wsUrl: string): string {
  const url = new URL(wsUrl);
  const protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  return `${protocol}//${url.host}`;
}

/** Registers the relay behaviour suite with Vitest. */
export function relayContract(start: () => Promise<RelayUnderTest>, opts?: { webSocket?: typeof WebSocket }): void {
  describe('relay contract', () => {
    let relay: RelayUnderTest;
    const open: Client[] = [];
    const Socket = (opts?.webSocket ?? globalThis.WebSocket) as unknown as SocketConstructor;

    beforeAll(async () => {
      relay = await start();
    });

    afterAll(async () => {
      for (const client of open) {
        if (client.closed === null) client.close();
      }
      await relay?.stop();
    });

    function connect(roomId: string, options: { origin?: string | null; address?: string } = {}): Client {
      const address = options.address ?? ONE_ADDRESS;
      const headers: Record<string, string> = { 'X-Forwarded-For': address, 'CF-Connecting-IP': address };
      const origin = options.origin === undefined ? relay.origin : options.origin;
      if (origin !== null) headers['Origin'] = origin;
      const client = new Client(new Socket(relay.url(roomId), { headers }));
      open.push(client);
      return client;
    }

    async function join(roomId: string, options: { address?: string } = {}): Promise<Client> {
      const client = connect(roomId, options);
      await client.waitOpen();
      return client;
    }

    /** Proves `a` and `b` are both in the room and still forwarding, both ways. */
    async function stillForwarding(a: Client, b: Client): Promise<void> {
      const fromA = a.binaries().length;
      const fromB = b.binaries().length;
      b.send(frame(900, 1));
      await a.waitBinaries(fromA + 1);
      a.send(frame(901, 1));
      await b.waitBinaries(fromB + 1);
    }

    it('forwards binary frames both ways, byte for byte', { timeout: TEST_MS }, async () => {
      const room = newRoomId();
      const a = await join(room);
      const b = await join(room);
      const sent = new Uint8Array(4_096);
      for (let i = 0; i < sent.length; i++) sent[i] = i & 0xff;
      a.send(sent);
      const [atB] = await b.waitBinaries(1);
      expect(atB).toEqual(sent);
      const back = frame(2, 7, 1_000);
      b.send(back);
      const [atA] = await a.waitBinaries(1);
      expect(atA).toEqual(back);
      expect(a.texts()).toEqual([]);
      expect(b.texts()).toEqual([]);
    });

    it('never echoes a frame to its sender', { timeout: TEST_MS }, async () => {
      const room = newRoomId();
      const a = await join(room);
      const b = await join(room);
      const c = await join(room);
      a.send(frame(1, 1));
      await b.waitBinaries(1);
      await c.waitBinaries(1);
      // If the relay echoed, the echo was sent while it handled A's frame, before it
      // could handle B's reply, so it would arrive at A first.
      b.send(frame(2, 1));
      const atA = await a.waitBinaries(1);
      expect(atA.map(parseFrame)).toEqual([{ sender: 2, seq: 1 }]);
      await sleep(QUIET_MS);
      expect(a.binaries().map(parseFrame)).toEqual([{ sender: 2, seq: 1 }]);
      expect(c.binaries().map(parseFrame)).toEqual([
        { sender: 1, seq: 1 },
        { sender: 2, seq: 1 },
      ]);
    });

    it('keeps each sender\'s order across 500 frames', { timeout: 60_000 }, async () => {
      const room = newRoomId();
      const a = await join(room);
      const b = await join(room);
      const c = await join(room);
      const total = 500;
      // 25 frames a second per sender: two bursts never exceed the rate limit, even if a
      // slow machine delivers them close together.
      const burst = 25;
      for (let seq = 0; seq < total; seq += burst) {
        for (let i = seq; i < Math.min(seq + burst, total); i++) {
          a.send(frame(1, i, 64));
          b.send(frame(2, i, 64));
        }
        if (seq + burst < total) await sleep(1_000);
      }
      const atC = (await c.waitBinaries(2 * total)).map(parseFrame);
      const seqs = (sender: number, list: { sender: number; seq: number }[]) =>
        list.filter((f) => f.sender === sender).map((f) => f.seq);
      const expected = Array.from({ length: total }, (_, i) => i);
      expect(seqs(1, atC)).toEqual(expected);
      expect(seqs(2, atC)).toEqual(expected);
      expect(seqs(2, (await a.waitBinaries(total)).map(parseFrame))).toEqual(expected);
      expect(seqs(1, (await b.waitBinaries(total)).map(parseFrame))).toEqual(expected);
      expect(a.closed).toBeNull();
      expect(b.closed).toBeNull();
    });

    it('gives a late joiner only the frames sent after it joined', { timeout: TEST_MS }, async () => {
      const room = newRoomId();
      const a = await join(room);
      const b = await join(room);
      a.send(frame(1, 1));
      await b.waitBinaries(1);
      const late = await join(room);
      a.send(frame(1, 2));
      const atLate = await late.waitBinaries(1);
      expect(atLate.map(parseFrame)).toEqual([{ sender: 1, seq: 2 }]);
      await sleep(QUIET_MS);
      expect(late.binaries()).toHaveLength(1);
    });

    it('keeps rooms apart', { timeout: TEST_MS }, async () => {
      const first = newRoomId();
      const second = newRoomId();
      const a1 = await join(first);
      const b1 = await join(first);
      const a2 = await join(second);
      const b2 = await join(second);
      a1.send(frame(1, 1));
      await b1.waitBinaries(1);
      a2.send(frame(2, 1));
      await b2.waitBinaries(1);
      await sleep(QUIET_MS);
      expect(b1.binaries().map(parseFrame)).toEqual([{ sender: 1, seq: 1 }]);
      expect(b2.binaries().map(parseFrame)).toEqual([{ sender: 2, seq: 1 }]);
      expect(a1.binaries()).toEqual([]);
      expect(a2.binaries()).toEqual([]);
    });

    it(`forwards ${LIMITS.maxMessageBytes} bytes and closes a larger sender with ${CLOSE.messageTooLarge}`, { timeout: TEST_MS }, async () => {
      const room = newRoomId();
      const a = await join(room);
      const b = await join(room);
      const c = await join(room);
      const largest = frame(1, 1, LIMITS.maxMessageBytes);
      a.send(largest);
      const [atB] = await b.waitBinaries(1);
      expect(atB).toEqual(largest);
      a.send(frame(1, 2, LIMITS.maxMessageBytes + 1));
      expect(await a.waitClosed()).toBe(CLOSE.messageTooLarge);
      await stillForwarding(b, c);
      expect(b.binaries().map(parseFrame).filter((f) => f.sender === 1)).toEqual([{ sender: 1, seq: 1 }]);
    });

    it(`forwards ${LIMITS.maxMessagesPerSecond} messages in a second and closes the sender with ${CLOSE.rateLimited} at the next`, { timeout: TEST_MS }, async () => {
      const room = newRoomId();
      const flooder = await join(room);
      const b = await join(room);
      const c = await join(room);
      for (let i = 0; i <= LIMITS.maxMessagesPerSecond; i++) flooder.send(frame(1, i));
      expect(await flooder.waitClosed()).toBe(CLOSE.rateLimited);
      const fromFlooder = (await b.waitBinaries(LIMITS.maxMessagesPerSecond)).map(parseFrame);
      expect(fromFlooder.map((f) => f.seq)).toEqual(Array.from({ length: LIMITS.maxMessagesPerSecond }, (_, i) => i));
      await stillForwarding(b, c);
      expect(b.binaries().map(parseFrame).filter((f) => f.sender === 1)).toHaveLength(LIMITS.maxMessagesPerSecond);
    });

    it(`accepts ${LIMITS.maxPeersPerAddress} sockets from one address and closes the next with ${CLOSE.tooManyFromAddress}`, { timeout: TEST_MS }, async () => {
      const room = newRoomId();
      const accepted: Client[] = [];
      for (let i = 0; i < LIMITS.maxPeersPerAddress; i++) accepted.push(await join(room, { address: '203.0.113.7' }));
      const refused = connect(room, { address: '203.0.113.7' });
      expect(await refused.waitClosed()).toBe(CLOSE.tooManyFromAddress);
      const other = await join(room, { address: '203.0.113.8' });
      const [first] = accepted;
      if (!first) throw new Error('no socket was accepted');
      await stillForwarding(first, other);
      expect(accepted.every((client) => client.closed === null)).toBe(true);
    });

    it(`accepts ${LIMITS.maxPeersPerRoom} sockets in a room and closes the next with ${CLOSE.roomFull}`, { timeout: TEST_MS }, async () => {
      const room = newRoomId();
      const accepted: Client[] = [];
      for (let i = 0; i < LIMITS.maxPeersPerRoom; i++) accepted.push(await join(room, { address: `198.51.100.${i + 1}` }));
      const refused = connect(room, { address: '198.51.100.200' });
      expect(await refused.waitClosed()).toBe(CLOSE.roomFull);
      const [first, last] = [accepted[0], accepted[accepted.length - 1]];
      if (!first || !last) throw new Error('no socket was accepted');
      await stillForwarding(first, last);
      // A place frees up when a socket leaves.
      last.close();
      await last.waitClosed();
      const replacement = await joinWhenFreed(room, '198.51.100.201');
      await stillForwarding(first, replacement);
    });

    /** A leave reaches the relay a moment after the client sees its close; retry the join briefly. */
    async function joinWhenFreed(room: string, address: string): Promise<Client> {
      const deadline = Date.now() + WAIT_MS;
      for (;;) {
        const client = connect(room, { address });
        await client.until(() => client.opened || client.closed !== null, 'the socket to open or close');
        // An accepted socket may still be closed by a rejection right after open.
        await sleep(50);
        if (client.closed === null) return client;
        if (client.closed.code !== CLOSE.roomFull || Date.now() > deadline) {
          throw new Error(`join closed with ${client.closed.code}`);
        }
        await sleep(50);
      }
    }

    it('answers the heartbeat and closes any other text with 1003', { timeout: TEST_MS }, async () => {
      const room = newRoomId();
      const a = await join(room);
      const b = await join(room);
      a.socket.send(HEARTBEAT.request);
      await a.until(() => a.texts().length > 0, 'the heartbeat answer');
      expect(a.texts()).toEqual([HEARTBEAT.response]);
      await stillForwarding(a, b);
      expect(b.texts()).toEqual([]);
      b.socket.send('hello');
      expect(await b.waitClosed()).toBe(CLOSE.unsupportedData);
      expect(a.closed).toBeNull();
    });

    it('answers /health, a bad room id, a missing upgrade and a refused origin over HTTP', { timeout: TEST_MS }, async () => {
      const base = httpBase(relay.url(newRoomId()));
      const health = await fetch(`${base}/health`);
      expect(health.status).toBe(200);
      expect(await health.text()).toBe('ok');

      const badId = await fetch(`${base}/r/too-short`, { headers: { Origin: relay.origin } });
      expect(badId.status).toBe(400);
      await badId.body?.cancel();

      const noUpgrade = await fetch(`${base}/r/${newRoomId()}`, { headers: { Origin: relay.origin } });
      expect(noUpgrade.status).toBe(426);
      await noUpgrade.body?.cancel();

      const otherSite = await fetch(`${base}/r/${newRoomId()}`, { headers: { Origin: 'https://evil.example' } });
      expect(otherSite.status).toBe(403);
      await otherSite.body?.cancel();

      const noOrigin = await fetch(`${base}/r/${newRoomId()}`);
      expect(noOrigin.status).toBe(403);
      await noOrigin.body?.cancel();
    });

    it('refuses a WebSocket from another origin or with no origin at the upgrade', { timeout: TEST_MS }, async () => {
      const room = newRoomId();
      const member = await join(room);
      const otherSite = connect(room, { origin: 'https://evil.example' });
      const noOrigin = connect(room, { origin: null });
      const badRoom = new Client(new Socket(relay.url('short'), { headers: { Origin: relay.origin } }));
      open.push(badRoom);
      for (const refused of [otherSite, noOrigin, badRoom]) {
        await refused.waitClosed();
        expect(refused.opened).toBe(false);
      }
      // None of them took a place in the room or received anything.
      const peer = await join(room);
      await stillForwarding(member, peer);
      expect(otherSite.received).toEqual([]);
    });

    it('carries nothing over once every socket has left a room', { timeout: TEST_MS }, async () => {
      const room = newRoomId();
      const a = await join(room);
      const b = await join(room);
      a.send(frame(1, 1));
      await b.waitBinaries(1);
      a.close();
      b.close();
      await a.waitClosed();
      await b.waitClosed();
      await sleep(QUIET_MS);
      const c = await join(room);
      const d = await join(room);
      c.send(frame(3, 1));
      const atD = await d.waitBinaries(1);
      expect(atD.map(parseFrame)).toEqual([{ sender: 3, seq: 1 }]);
      await sleep(QUIET_MS);
      expect(c.received).toEqual([]);
      expect(d.binaries()).toHaveLength(1);
    });
  });
}
