// Binary files through the room when the link is poor: copies lost on the way,
// and a sender whose chunks come out slowly (a throttled background tab). Each
// simulated browser has its own ports and shares one Drive stand-in and one
// MemoryRelayHub; a browser's link to the relays can lose or hold large frames
// (the chunks of a binary) while the small ones (updates, announcements) pass.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, Ports, ProjectSession } from '../index';
import type { Account } from '../shared/ports/auth';
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  FakeReferenceSource,
  FakeSharing,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
  type MemoryCollabTransport,
  type MemoryProjectDocument,
  type MemoryRelayHubOptions,
} from '../testing/index';
import { ANNOUNCE_MS, ANSWER_WAIT_MS, BLOB_RETRY_MS, CHUNK_BODY_BYTES, SEND_WINDOW_MS, openFrame, parseInner, roomKeys, sealMessage, type RoomKeys } from '../features/collab/collab';
import { createApp } from './create-app';
import { AUTO_VERSION_MS } from './project-session';
import { inMemoryPorts } from '../testing/in-memory-ports';

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const doc = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

/** A frame this large carries a chunk of a binary; updates and announcements are far smaller. */
const LARGE = 10_000;

interface Browser {
  name: string;
  /** What the link does with a large frame: send it, lose it, or hold it until release(). */
  large: 'send' | 'lose' | 'hold';
  held: (() => void)[];
  /** The large frames it gave to its link, whatever the link did with them. */
  largeProduced: number;
  transport: MemoryCollabTransport;
  store: MemoryProjectStore;
  crypto: FakeCrypto;
  app: App;
  session: ProjectSession;
}

interface World {
  hub: MemoryRelayHub;
  drive: MemoryRemoteStore;
  remoteId: string;
  browsers: Browser[];
}

function makeBrowser(w: World, name: string): Browser {
  const account: Account = { email: `${name}@example.test`, name: `Person ${name.toUpperCase()}` };
  const transport = w.hub.transport(name);
  const store = new MemoryProjectStore();
  const crypto = new FakeCrypto();
  let n = 0;
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler: new FakeCompiler({ delayMs: 10 }),
    store,
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto,
    auth: new FakeAuth({ signedIn: true, account, tokenPrefix: `${name}-token-` }),
    remote: w.drive,
    transport,
    sharing: new FakeSharing({ account }),
    references: new FakeReferenceSource(),
    newId: () => `${name}-${++n}`,
    now: () => Date.now(),
  };
  const b = { name, large: 'send', held: [], largeProduced: 0, transport, store, crypto, app: createApp(ports) } as unknown as Browser;
  const join = transport.join.bind(transport);
  transport.join = (roomId, handlers) => {
    const room = join(roomId, handlers);
    return {
      send: (frame) => {
        if (frame.length >= LARGE) b.largeProduced++;
        if (frame.length < LARGE || b.large === 'send') room.send(frame);
        else if (b.large === 'hold') b.held.push(() => room.send(frame));
      },
      status: () => room.status(),
      leave: () => room.leave(),
    };
  };
  w.browsers.push(b);
  return b;
}

/** Sends the `n` oldest large frames this browser's link holds. */
function release(b: Browser, n: number): void {
  for (const send of b.held.splice(0, n)) send();
}

/** A room of two editors, settled: a owns the file in Drive and shares it, b opened it from Drive. */
async function room(options: MemoryRelayHubOptions = {}): Promise<World> {
  const w: World = { hub: new MemoryRelayHub(options), drive: new MemoryRemoteStore(), remoteId: '', browsers: [] };
  const a = makeBrowser(w, 'a');
  a.session = await a.app.openProject(await a.app.createProject('Paper'));
  a.session.setAutoCompile(false);
  (a.session.document as MemoryProjectDocument).setText('main.tex', doc('Start.'));
  await a.session.linkToRemote();
  await a.session.enableSharing();
  w.remoteId = w.drive.files()[0]?.meta.remoteId ?? '';
  const b = makeBrowser(w, 'b');
  b.session = await b.app.openProject(await b.app.openRemoteProject(w.remoteId));
  b.session.setAutoCompile(false);
  await tick(ANSWER_WAIT_MS + 1_000);
  for (const x of w.browsers) await x.session.syncNow();
  await tick(ANNOUNCE_MS + 1_000);
  w.hub.clearLog();
  return w;
}

const by = (w: World, name: string): Browser => {
  const b = w.browsers.find((x) => x.name === name);
  if (!b) throw new Error(`no browser ${name}`);
  return b;
};

const holds = (b: Browser, path: string): boolean => {
  try {
    b.session.readBinary(path);
    return true;
  } catch {
    return false;
  }
};

/** Large frames this browser sent that reached a relay, counted once whatever the number of relays. */
const largeSent = (w: World, b: Browser): number => new Set(w.hub.sent(b.transport).filter((f) => f.bytes.length >= LARGE).map((f) => f.seq)).size;

async function keysOf(b: Browser): Promise<RoomKeys> {
  const access = (await b.store.load(b.session.id))?.access;
  if (!access) throw new Error(`${b.name} has no access list`);
  return roomKeys(access);
}

/** A session's id in the room (internal: to ask as that session). */
const sid = (b: Browser): string => (b.session as unknown as { collab: { sessionId: string } }).collab.sessionId;

/** Puts a blob-request in the room, as the session `from`. */
async function ask(w: World, b: Browser, from: string, everyone: boolean, hash: string): Promise<void> {
  const keys = await keysOf(b);
  for (const f of await sealMessage(new FakeCrypto(), keys, from, 9_000, { type: 'blob-request', everyone, hashes: [hash] })) w.hub.inject(keys.roomId, f);
}

/** From now on this browser's SHA-256 of anything this large answers only after release(). */
function holdHash(b: Browser): { release: () => void } {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sha256Hex = b.crypto.sha256Hex.bind(b.crypto);
  b.crypto.sha256Hex = async (bytes: Uint8Array) => {
    if (bytes.length >= LARGE) await held;
    return sha256Hex(bytes);
  };
  return { release };
}

/** The frames of one copy of a binary this size. */
const chunksOf = (bytes: Uint8Array): number => Math.ceil((bytes.length + 32) / CHUNK_BODY_BYTES);

/** The blob-requests a browser sent (each counted once), opened with the room's keys. */
async function blobRequests(w: World, b: Browser): Promise<number> {
  const keys = await keysOf(b);
  const crypto = new FakeCrypto();
  const seen = new Set<number>();
  let count = 0;
  for (const f of w.hub.sent(b.transport)) {
    if (seen.has(f.seq)) continue;
    seen.add(f.seq);
    const plain = await openFrame(crypto, keys, f.bytes).catch(() => null);
    if (plain && parseInner(plain)?.type === 'blob-request') count++;
  }
  return count;
}

async function closeAll(w: World): Promise<void> {
  w.drive.resume();
  for (const b of w.browsers) await b.session.close();
  await tick(0);
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('binary files when copies are lost or slow', () => {
  it('in a quiet room, a binary whose every copy was lost asks again and arrives, and the asking stops once it is there', async () => {
    const w = await room();
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    // Drive brings no bytes here: only the room can.
    w.drive.pause();
    const image = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 7) & 0xff);
    // a's network loses the offer, the answer to b's request and the answer to its `everyone`.
    a.large = 'lose';
    await a.session.addBinary('figures/plot.png', image);
    await tick(ANSWER_WAIT_MS + 2_000);
    expect(b.session.document.listFiles().get('figures/plot.png')).toMatchObject({ kind: 'binary' });
    expect(holds(b, 'figures/plot.png')).toBe(false);
    expect(await blobRequests(w, b)).toBe(2);
    // The losses go on past a's automatic version (the one update a quiet room still sends, AUTO_VERSION_MS after the
    // change): b asks again on that update, and that round is lost too.
    await tick(AUTO_VERSION_MS + 60_000);
    expect(holds(b, 'figures/plot.png')).toBe(false);
    expect(await blobRequests(w, b)).toBeGreaterThanOrEqual(4);
    // The link is good again. Nobody types, nothing else is sent: only the clock moves.
    a.large = 'send';
    await tick(20 * 60_000);
    expect(holds(b, 'figures/plot.png')).toBe(true);
    expect(b.session.readBinary('figures/plot.png')).toEqual(image);
    // Once the bytes are there, b asks no more and a sends no more copies.
    const requests = await blobRequests(w, b);
    const copies = largeSent(w, a);
    await tick(30 * 60_000);
    expect(await blobRequests(w, b)).toBe(requests);
    expect(largeSent(w, a)).toBe(copies);
    await closeAll(w);
  });

  it('a session that never gets a lost binary asks less and less often, and not at all once it left the room', async () => {
    const w = await room();
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    a.large = 'lose';
    await a.session.addBinary('figures/plot.png', Uint8Array.from({ length: 300_000 }, (_, i) => i & 0xff));
    await tick(30 * 60_000);
    expect(holds(b, 'figures/plot.png')).toBe(false);
    // It keeps asking (more than the first round and the round set off by a's automatic version), backing off:
    // fewer than one round (a request, then `everyone`) a minute over half an hour.
    const asked = await blobRequests(w, b);
    expect(asked).toBeGreaterThan(4);
    expect(asked).toBeLessThanOrEqual(2 * 30);
    await b.session.close();
    await tick(0);
    const after = w.hub.sent(b.transport).length;
    await tick(30 * 60_000);
    expect(w.hub.sent(b.transport).length).toBe(after);
    await closeAll(w);
  });

  it('a binary sent slowly, a few chunks a minute (a throttled background tab), is assembled from the chunks already received', async () => {
    const w = await room();
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    // 1 MB: five chunks of 200 kB.
    const image = Uint8Array.from({ length: 1_000_000 }, (_, i) => (i * 13) & 0xff);
    a.large = 'hold';
    await a.session.addBinary('figures/big.png', image);
    await tick(1_000);
    // The first windows leave at once; then the tab's timers fire once a minute, one chunk each time.
    release(a, 2);
    await tick(1_000);
    for (let i = 0; i < 3; i++) {
      await tick(61_000);
      release(a, 1);
    }
    await tick(1_000);
    // Every chunk of the first copy reached b.
    const chunks = new Set(w.hub.received(b.transport).filter((d) => d.from === 'a' && d.bytes.length >= LARGE).map((d) => d.seq));
    expect(chunks.size).toBe(5);
    expect(holds(b, 'figures/big.png')).toBe(true);
    expect(b.session.readBinary('figures/big.png')).toEqual(image);
    await closeAll(w);
  });
});

describe('live text while a binary is on its way (cx8)', () => {
  it('what is typed while a large image is being sent arrives ahead of the rest of the image, and the image still arrives', async () => {
    // Two frames a second: the five chunks of the image take over two seconds.
    const w = await room({ maxFramesPerSecond: 4 });
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    const image = Uint8Array.from({ length: 1_000_000 }, (_, i) => (i * 11) & 0xff);
    await a.session.addBinary('figures/big.png', image);
    await tick(100);
    (a.session.document as MemoryProjectDocument).setText('main.tex', doc('Typed meanwhile.'));
    await tick(SEND_WINDOW_MS + 1_000);
    expect(b.session.document.readText('main.tex')).toBe(doc('Typed meanwhile.'));
    expect(holds(b, 'figures/big.png')).toBe(false);
    await tick(20_000);
    expect(b.session.readBinary('figures/big.png')).toEqual(image);
    await closeAll(w);
  });

  it('someone who closes the project while an image is being sent is gone at once, and the image still arrives', async () => {
    const w = await room({ maxFramesPerSecond: 4, enforceLimits: false });
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    const image = Uint8Array.from({ length: 1_000_000 }, (_, i) => (i * 17) & 0xff);
    await a.session.addBinary('figures/big.png', image);
    await tick(100);
    await a.session.close();
    await tick(100);
    expect(b.session.readBinary('figures/big.png')).toEqual(image);
    expect(b.session.getCollabState()).toMatchObject({ status: 'live', saver: 'me' });
    // b knows that it is alone: what it types goes nowhere.
    w.hub.clearLog();
    (b.session.document as MemoryProjectDocument).setText('main.tex', doc('Alone.'));
    await tick(2 * ANNOUNCE_MS);
    expect(w.hub.sent(b.transport)).toEqual([]);
    await closeAll(w);
  });
});

describe('how many copies of a binary are sent (cx4, cx6, r2-cx12, r2-cx13, cx14)', () => {
  const image = (bytes: number): Uint8Array => Uint8Array.from({ length: bytes }, (_, i) => (i * 19) & 0xff);

  it('an image that arrives right behind the update that names it is not asked for, and is sent once', async () => {
    const w = await room();
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    const bytes = image(300_000);
    await a.session.addBinary('figures/plot.png', bytes);
    await tick(60_000);
    expect(b.session.readBinary('figures/plot.png')).toEqual(bytes);
    expect(await blobRequests(w, b)).toBe(0);
    expect(largeSent(w, a)).toBe(chunksOf(bytes));
    await closeAll(w);
  });

  it('an image that takes longer than the wait for an answer is sent once, also while its sender types and while the receiver hashes it', async () => {
    // Two frames a second: the image takes over five seconds.
    const w = await room({ maxFramesPerSecond: 4 });
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    const bytes = image(2_100_000);
    const hash = holdHash(b);
    await a.session.addBinary('figures/big.png', bytes);
    for (let i = 0; i < 10; i++) {
      (a.session.document as MemoryProjectDocument).setText('main.tex', doc(`Typed meanwhile ${i}.`));
      await tick(1_500);
    }
    // All of it arrived and is being hashed; more typing comes in, and the time of a retry passes.
    expect(holds(b, 'figures/big.png')).toBe(false);
    await tick(BLOB_RETRY_MS + 5_000);
    (a.session.document as MemoryProjectDocument).setText('main.tex', doc('Typed while b hashes.'));
    await tick(SEND_WINDOW_MS + 1_000);
    expect(b.session.document.readText('main.tex')).toBe(doc('Typed while b hashes.'));
    hash.release();
    await tick(60_000);
    expect(b.session.readBinary('figures/big.png')).toEqual(bytes);
    expect(await blobRequests(w, b)).toBe(0);
    expect(largeSent(w, a)).toBe(chunksOf(bytes));
    await closeAll(w);
  });

  it('a binary asked for is not asked for again while its bytes are being hashed, in a quiet room either', async () => {
    const w = await room();
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    const hash = holdHash(b);
    a.large = 'hold';
    await a.session.addBinary('figures/plot.png', image(300_000));
    await tick(ANSWER_WAIT_MS + 2_000);
    const asked = await blobRequests(w, b);
    expect(asked).toBeGreaterThan(0);
    // The first copy arrives whole, and its hash takes until past the first retry.
    release(a, 2);
    await tick(2 * BLOB_RETRY_MS);
    expect(await blobRequests(w, b)).toBe(asked);
    hash.release();
    await tick(1_000);
    expect(holds(b, 'figures/plot.png')).toBe(true);
    await closeAll(w);
  });

  it('a sender asked again by a session whose copy still waits in its queue sends no second one; a session that comes half-way gets its own', async () => {
    const w = await room({ maxFramesPerSecond: 4 });
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    const bytes = image(2_100_000);
    await a.session.addBinary('figures/big.png', bytes);
    const entry = a.session.document.listFiles().get('figures/big.png');
    if (entry?.kind !== 'binary') throw new Error('no binary');
    await tick(1_000);
    // What a client of an earlier release asks: on the update, and three seconds later.
    await ask(w, b, sid(b), true, entry.hash);
    await tick(1_000);
    await ask(w, b, sid(b), true, entry.hash);
    await tick(30_000);
    expect(b.session.readBinary('figures/big.png')).toEqual(bytes);
    expect(largeSent(w, a)).toBe(chunksOf(bytes));

    // Asked by someone new while that copy is half-way: the rest of it is of no use to them.
    const second = image(1_100_000);
    await a.session.addBinary('figures/second.png', second);
    const other = a.session.document.listFiles().get('figures/second.png');
    if (other?.kind !== 'binary') throw new Error('no binary');
    await tick(1_500);
    const before = largeSent(w, a);
    expect(before).toBeLessThan(chunksOf(bytes) + chunksOf(second));
    await ask(w, b, 'e'.repeat(32), true, other.hash);
    await ask(w, b, 'e'.repeat(32), true, other.hash);
    await tick(30_000);
    expect(largeSent(w, a)).toBe(chunksOf(bytes) + 2 * chunksOf(second));
    await closeAll(w);
  });

  it('a request already on its way when the copy for it has just been sent gets no second one; one made later, because the copy was lost, does', async () => {
    const w = await room();
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    a.large = 'lose';
    const bytes = image(300_000);
    const copies: number[] = [];
    const sent = (): number => a.largeProduced / chunksOf(bytes);
    await a.session.addBinary('figures/plot.png', bytes);
    const entry = a.session.document.listFiles().get('figures/plot.png');
    if (entry?.kind !== 'binary') throw new Error('no binary');
    await tick(50);
    // What a client of an earlier release does on the update.
    await ask(w, b, sid(b), true, entry.hash);
    await tick(50);
    copies.push(sent());
    await tick(ANSWER_WAIT_MS - 100);
    const before = sent();
    await ask(w, b, sid(b), true, entry.hash);
    await tick(50);
    copies.push(sent() - before);
    expect(copies).toEqual([1, 1]);
    await closeAll(w);
  });

  it.each([
    ['half-way, and the rest of it follows', 1_500],
    ['before its end, and nothing follows', 8_000],
  ])("a copy cut by the sender's connection %s is asked for again soon, in a quiet room", async (_, offline) => {
    const w = await room({ maxFramesPerSecond: 4 });
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    const bytes = image(2_100_000);
    await a.session.addBinary('figures/big.png', bytes);
    await tick(1_100);
    w.hub.disconnect(a.transport);
    await tick(offline);
    w.hub.reconnect(a.transport);
    // The whole copy again takes six seconds (and another six behind the rest of the first one).
    await tick(25_000);
    expect(b.session.readBinary('figures/big.png')).toEqual(bytes);
    await closeAll(w);
  });

  it("a copy whose beginning was lost with the receiver's connection is asked for again soon, also when the rest of it arrives (cx15)", async () => {
    // Five frames a second: the eleven chunks take over two seconds.
    const w = await room({ maxFramesPerSecond: 10 });
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    const bytes = image(2_100_000);
    a.large = 'lose';
    await a.session.addBinary('figures/big.png', bytes);
    await tick(100);
    expect(b.session.document.listFiles().get('figures/big.png')).toMatchObject({ kind: 'binary' });
    expect(a.largeProduced).toBeGreaterThan(0);
    w.hub.disconnect(b.transport);
    await tick(300);
    w.hub.reconnect(b.transport);
    a.large = 'send';
    // The rest of the copy reaches b before b would have asked (OFFER_WAIT_MS after the update).
    await tick(1_000);
    expect(new Set(w.hub.received(b.transport).filter((d) => d.bytes.length >= LARGE).map((d) => d.seq)).size).toBeGreaterThan(0);
    await tick(15_000);
    expect(holds(b, 'figures/big.png')).toBe(true);
    expect(b.session.readBinary('figures/big.png')).toEqual(bytes);
    await closeAll(w);
  });
});
