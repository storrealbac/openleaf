// Project sessions in a room: several simulated browsers, each with its own
// ports (store, documents, device key, account), sharing one Drive stand-in and
// one MemoryRelayHub.
import { beforeEdit, type ProjectAccess } from '@core/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotOwnMessageError, ReadOnlyProjectError, ReferenceAuthError, type App, type CollabState, type Ports, type ProjectSession } from '../index';
import type { ChatDocument } from '../features/chat/chat-document-port';
import type { Account } from '../shared/ports/auth';
import { RemoteNetworkError, RemoteNotFoundError, RemoteQuotaError, type RemoteProjectMeta, type RemoteProjectStorePort } from '../shared/ports/remote-store';
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  FakeSharing,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
  MemoryChatDocumentFactory,
  FAKE_REFERENCE_COLLECTIONS,
  FAKE_REFERENCE_KEYS,
  FAKE_REFERENCE_LIBRARIES,
  FakeReferenceService,
  FakeReferenceSource,
  type MemoryCollabTransport,
  type MemoryProjectDocument,
  type MemoryRelayHubOptions,
} from '../testing/index';
import {
  ANNOUNCE_MS,
  ANSWER_WAIT_MS,
  CLOCK_SKEW_MS,
  GAP_MS,
  LINGER_MS,
  PRESENT_MS,
  SEND_WINDOW_MS,
  associatedData,
  decodeBody,
  openFrame,
  parseInner,
  roomKeys,
  sealMessage,
  type Message,
} from '../features/collab/collab';
import { createApp } from './create-app';
import { decodeProjectFile, encodeProjectFile } from '../shared/project-storage/project-file';
import { AUTOSAVE_DEBOUNCE_MS } from './project-session';
import { INDEX_DEBOUNCE_MS, type SessionIndex } from '../features/project-index/project-index';
import { REMOTE_CHECK_MS, TAKEOVER_MS, UPLOAD_DEBOUNCE_MS, contentFingerprint, syncFingerprint } from '../features/drive-sync/sync';
import { inMemoryPorts } from '../testing/in-memory-ports';

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const utf8 = (s: string) => new TextEncoder().encode(s);
const doc = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

/**
 * One account's view of the shared Drive stand-in. MemoryRemoteStore keeps
 * canEdit per file, not per account, so a room with an editor and a viewer of
 * the same file needs this: `canEdit` and `revoked` are this account's own.
 */
class AccountRemote implements RemoteProjectStorePort {
  canEdit = true;
  revoked = false;
  /** Uploads never answer. */
  stall = false;
  /** Uploads answer after this long (fake timers). */
  updateDelayMs = 0;
  readonly ops: string[] = [];

  constructor(private readonly drive: MemoryRemoteStore) {}

  private view(meta: RemoteProjectMeta): RemoteProjectMeta {
    return { ...meta, canEdit: meta.canEdit && this.canEdit };
  }

  private check(op: string, write: boolean): void {
    if (this.revoked) {
      this.ops.push(`${op}:not-found`);
      throw new RemoteNotFoundError(`${op}: access removed`);
    }
    if (write && !this.canEdit) {
      // As Drive answers it: the same as for a file whose access was removed.
      this.ops.push(`${op}:read-only`);
      throw new RemoteNotFoundError(`${op}: this account may only read the file`);
    }
  }

  async list() {
    if (this.revoked) {
      this.ops.push('list:ok');
      return [];
    }
    const metas = await this.drive.list();
    this.ops.push('list:ok');
    return metas.map((m) => this.view(m));
  }

  async download(remoteId: string) {
    this.check('download', false);
    const r = await this.drive.download(remoteId);
    this.ops.push('download:ok');
    return { meta: this.view(r.meta), bytes: r.bytes };
  }

  async create(name: string, bytes: Uint8Array) {
    this.check('create', false);
    const meta = await this.drive.create(name, bytes);
    this.ops.push('create:ok');
    return this.view(meta);
  }

  async update(remoteId: string, bytes: Uint8Array, expectedRevision: string) {
    this.check('update', false);
    const now = this.drive.file(remoteId)?.meta;
    // As Drive: the revision is compared before the write that a viewer is refused.
    if (!now || now.revision === expectedRevision) this.check('update', true);
    if (this.stall) await new Promise<never>(() => {});
    if (this.updateDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.updateDelayMs));
    const r = await this.drive.update(remoteId, bytes, expectedRevision);
    this.ops.push(r.saved ? 'update:ok' : 'update:stale');
    return { saved: r.saved, meta: this.view(r.meta) };
  }

  async rename(remoteId: string, name: string) {
    this.check('rename', true);
    const meta = await this.drive.rename(remoteId, name);
    this.ops.push('rename:ok');
    return this.view(meta);
  }

  async trash(remoteId: string) {
    this.check('trash', true);
    await this.drive.trash(remoteId);
  }

  uploads(): number {
    return this.ops.filter((o) => o === 'update:ok' || o === 'create:ok').length;
  }

  downloads(): number {
    return this.ops.filter((o) => o === 'download:ok').length;
  }
}

interface Browser {
  name: string;
  /** Nothing this browser sends reaches a relay (a throttled background tab); its sockets stay open. */
  muted: boolean;
  account: Account;
  auth: FakeAuth;
  crypto: FakeCrypto;
  remote: AccountRemote;
  sharing: FakeSharing;
  /** This browser's reference manager port, on the world's one service. */
  refs: FakeReferenceSource;
  transport: MemoryCollabTransport;
  store: MemoryProjectStore;
  compiler: FakeCompiler;
  ports: Ports;
  app: App;
  session: ProjectSession;
  states: CollabState[];
}

interface World {
  hub: MemoryRelayHub;
  drive: MemoryRemoteStore;
  /** The one reference manager every browser reaches, each with its own key or none. */
  references: FakeReferenceService;
  remoteId: string;
  browsers: Browser[];
}

function makeWorld(options: MemoryRelayHubOptions = {}): World {
  return { hub: new MemoryRelayHub(options), drive: new MemoryRemoteStore(), references: new FakeReferenceService(), remoteId: '', browsers: [] };
}

function makeBrowser(w: World, name: string): Browser {
  const account: Account = { email: `${name}@example.test`, name: `Person ${name.toUpperCase()}` };
  const auth = new FakeAuth({ signedIn: true, account, tokenPrefix: `${name}-token-` });
  const remote = new AccountRemote(w.drive);
  const crypto = new FakeCrypto();
  const transport = w.hub.transport(name);
  const store = new MemoryProjectStore();
  const compiler = new FakeCompiler({ delayMs: 10 });
  const sharing = new FakeSharing({ account });
  const refs = new FakeReferenceSource({ service: w.references });
  let n = 0;
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler,
    store,
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto,
    auth,
    remote,
    transport,
    sharing,
    references: refs,
    newId: () => `${name}-${++n}`,
    now: () => Date.now(),
  };
  const b = { name, muted: false, account, auth, crypto, remote, sharing, refs, transport, store, compiler, ports, app: createApp(ports), states: [] } as unknown as Browser;
  const join = transport.join.bind(transport);
  transport.join = (roomId, handlers) => {
    const room = join(roomId, handlers);
    return {
      send: (frame) => {
        if (!b.muted) room.send(frame);
      },
      status: () => room.status(),
      leave: () => room.leave(),
    };
  };
  w.browsers.push(b);
  return b;
}

function watch(b: Browser): void {
  b.session.setAutoCompile(false);
  b.session.onCollabState((s) => b.states.push(s));
}

/** The owner: a project in Drive with sharing on. */
async function owner(w: World, name = 'a'): Promise<Browser> {
  const a = makeBrowser(w, name);
  a.session = await a.app.openProject(await a.app.createProject('Paper'));
  watch(a);
  editor(a).setText('main.tex', doc('Start.'));
  await a.session.linkToRemote();
  await a.session.enableSharing();
  w.remoteId = w.drive.files()[0]?.meta.remoteId ?? '';
  return a;
}

/** Someone the file is shared with opens it from Drive. */
async function joiner(w: World, name: string, options: { canEdit?: boolean } = {}): Promise<Browser> {
  const b = makeBrowser(w, name);
  b.remote.canEdit = options.canEdit ?? true;
  b.session = await b.app.openProject(await b.app.openRemoteProject(w.remoteId));
  watch(b);
  return b;
}

/** Lets registrations land and everyone re-read the list, then the announcements go round. */
async function settle(w: World): Promise<void> {
  await tick(ANSWER_WAIT_MS + 1_000);
  for (const b of w.browsers) await b.session.syncNow();
  await tick(ANNOUNCE_MS + 1_000);
}

/** A room of editors (and viewers), settled, logs cleared. */
async function room(names: readonly string[], options: { viewers?: readonly string[]; hub?: MemoryRelayHubOptions } = {}) {
  const w = makeWorld(options.hub);
  const [first, ...rest] = names;
  await owner(w, first);
  for (const n of rest) await joiner(w, n);
  for (const n of options.viewers ?? []) await joiner(w, n, { canEdit: false });
  await settle(w);
  w.hub.clearLog();
  for (const b of w.browsers) b.remote.ops.length = 0;
  return w;
}

const editor = (b: Browser) => b.session.document as MemoryProjectDocument;
const by = (w: World, name: string): Browser => {
  const b = w.browsers.find((x) => x.name === name);
  if (!b) throw new Error(`no browser ${name}`);
  return b;
};
const fp = (b: Browser) => contentFingerprint(b.session.document);
const live = (b: Browser) => {
  const s = b.session.getCollabState();
  return s.status === 'live' ? s : null;
};
const saverOf = (w: World): Browser[] => w.browsers.filter((b) => live(b)?.saver === 'me');

async function accessOf(b: Browser): Promise<ProjectAccess> {
  const a = (await b.store.load(b.session.id))?.access;
  if (!a) throw new Error(`${b.name} has no access list`);
  return a;
}

/** True when `needle` appears in `hay` as consecutive bytes. */
function contains(hay: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/** An update that would set main.tex to `text` on `target` (newer than what it holds), made from a copy of `from`. */
function forgedUpdate(from: Browser, target: Browser, text: string): Message {
  const copy = from.ports.documents.decode(from.session.document.encode()) as MemoryProjectDocument;
  copy.setText('main.tex', text);
  const update = copy.updateSince(target.session.document.stateVector());
  copy.destroy();
  return { type: 'update', seq: 99, replyTo: null, updates: [update] };
}

/** A session's id in the room (internal: tests use it to find the answerer and to read targets). */
const sid = (b: Browser): string => (b.session as unknown as { collab: { sessionId: string } }).collab.sessionId;

/** The messages of logged frames, opened with a room's keys (frames of another room are left out); one per send. */
async function opened(keys: ReturnType<typeof roomKeys>, frames: readonly { seq: number; bytes: Uint8Array; from: string }[]) {
  const crypto = new FakeCrypto();
  const out: { from: string; type: string; sender: string; plain: Uint8Array; message: Message | null }[] = [];
  const seen = new Set<number>();
  for (const f of frames) {
    if (seen.has(f.seq)) continue;
    seen.add(f.seq);
    const plain = await openFrame(crypto, keys, f.bytes).catch(() => null);
    const inner = plain ? parseInner(plain) : null;
    if (plain && inner) out.push({ from: f.from, type: inner.type, sender: inner.sender, plain, message: inner.count === 1 ? decodeBody(inner.type, inner.chunk) : null });
  }
  return out;
}

async function closeAll(w: World): Promise<void> {
  for (const b of w.browsers) await b.session.close();
  await tick(0);
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('roles and sharing (step 2)', () => {
  it('turning sharing on joins the room; a lone session is live and knows no peer', async () => {
    const w = makeWorld();
    const a = await owner(w);
    await tick(0);
    expect(a.session.isShared()).toBe(true);
    expect(a.session.getRole()).toBe('editor');
    expect(live(a)).toMatchObject({ relaysOpen: 2, relayCount: 2, peers: [], saver: 'me' });
    expect(a.transport.rooms()).toEqual([(await accessOf(a)).roomId]);
    await closeAll(w);
  });

  it('invite turns sharing on first, and people() lists who the file is shared with', async () => {
    const w = makeWorld();
    const a = makeBrowser(w, 'a');
    a.session = await a.app.openProject(await a.app.createProject('Paper'));
    watch(a);
    await a.session.linkToRemote();
    const bob = await a.session.invite('bob@example.test', 'editor');
    expect(bob).toMatchObject({ email: 'bob@example.test', role: 'editor' });
    expect(a.session.isShared()).toBe(true);
    expect((await a.session.people()).map((p) => [p.email, p.role])).toEqual([
      ['a@example.test', 'owner'],
      ['bob@example.test', 'editor'],
    ]);
    await closeAll(w);
  });

  it('a project open on another device when sharing is turned on joins the room at its next read of Drive (X1)', async () => {
    const w = makeWorld();
    const a = makeBrowser(w, 'a');
    a.session = await a.app.openProject(await a.app.createProject('Paper'));
    watch(a);
    await a.session.linkToRemote();
    w.remoteId = w.drive.files()[0]?.meta.remoteId ?? '';
    const b = await joiner(w, 'b');
    await tick(10_000);
    expect(b.session.isShared()).toBe(false);
    await a.session.enableSharing();
    // No room before that read: nothing has told b.
    await tick(1_000);
    expect(b.transport.rooms()).toEqual([]);
    await tick(REMOTE_CHECK_MS + ANSWER_WAIT_MS + ANNOUNCE_MS);
    expect([live(a)?.saver, live(b)?.saver].sort()).toEqual(['me', 'peer']);
    expect((await accessOf(b)).editors.map((e) => e.email).sort()).toEqual(['a@example.test', 'b@example.test']);
    editor(b).setText('main.tex', doc('From the other device.'));
    await tick(SEND_WINDOW_MS + 100);
    expect(a.session.document.readText('main.tex')).toBe(doc('From the other device.'));
    await closeAll(w);
  });

  it('a project open in another tab when sharing is turned on joins the room too (X1)', async () => {
    const w = makeWorld();
    const a = makeBrowser(w, 'a');
    const id = await a.app.createProject('Paper');
    a.session = await a.app.openProject(id);
    watch(a);
    await a.session.linkToRemote();
    w.remoteId = w.drive.files()[0]?.meta.remoteId ?? '';
    const tab = await a.app.openProject(id);
    tab.setAutoCompile(false);
    await tick(10_000);
    await a.session.enableSharing();
    await tick(REMOTE_CHECK_MS + ANSWER_WAIT_MS + ANNOUNCE_MS);
    expect(tab.isShared()).toBe(true);
    expect(tab.getCollabState()).toMatchObject({ status: 'live' });
    expect(a.transport.rooms()).toHaveLength(2);
    await tab.close();
    await closeAll(w);
  });

  it('a project that was not read from Drive in this session does not join a room it hears of from another tab', async () => {
    const w = makeWorld();
    const a = makeBrowser(w, 'a');
    const id = await a.app.createProject('Paper');
    a.session = await a.app.openProject(id);
    watch(a);
    await a.session.linkToRemote();
    w.remoteId = w.drive.files()[0]?.meta.remoteId ?? '';
    await a.session.flush();
    // The second tab opens with Drive out of reach.
    w.drive.pause();
    const tab = await a.app.openProject(id);
    tab.setAutoCompile(false);
    await tick(100);
    const second = a.transport.rooms().length;
    void a.session.enableSharing().catch(() => {});
    await tick(5_000);
    tab.document.createText('second.tex', 'x');
    await tick(AUTOSAVE_DEBOUNCE_MS + 1_000);
    expect(tab.isShared()).toBe(true);
    expect(a.transport.rooms()).toHaveLength(second);
    w.drive.resume();
    await tick(REMOTE_CHECK_MS + ANSWER_WAIT_MS + ANNOUNCE_MS);
    expect(tab.getCollabState()).toMatchObject({ status: 'live' });
    await tab.close();
    await closeAll(w);
  });

  it('people() rejects, and never throws, while the project has no remote file: before and during its first upload', async () => {
    const w = makeWorld();
    const a = makeBrowser(w, 'a');
    a.session = await a.app.openProject(await a.app.createProject('Paper'));
    watch(a);
    expect(a.session.isLinked()).toBe(false);
    // A throw would escape the caller's .then(): it took the whole page down from the Share dialog (live site, 2026-11-30).
    let asked: Promise<unknown> = Promise.resolve();
    expect(() => {
      asked = a.session.people();
    }).not.toThrow();
    await expect(asked).rejects.toThrow('not saved to Google Drive');
    // The first upload: the sync state already says "syncing", and there is still no file to ask about.
    const linking = a.session.linkToRemote();
    expect(a.session.getSyncState().status).toBe('syncing');
    expect(a.session.isLinked()).toBe(false);
    expect(() => {
      asked = a.session.people();
    }).not.toThrow();
    await expect(asked).rejects.toThrow('not saved to Google Drive');
    await linking;
    expect(a.session.isLinked()).toBe(true);
    expect((await a.session.people()).map((p) => p.email)).toEqual(['a@example.test']);
    await closeAll(w);
  });

  it('a viewer is a viewer, joins the room, never signs and never uploads', async () => {
    const w = await room(['a'], { viewers: ['v'] });
    const [a, v] = [by(w, 'a'), by(w, 'v')];
    expect(v.session.getRole()).toBe('viewer');
    expect(live(v)).not.toBeNull();
    editor(a).setText('main.tex', doc('Seen by the viewer.'));
    await tick(60_000);
    expect(v.session.document.readText('main.tex')).toBe(doc('Seen by the viewer.'));
    // A change made on the viewer's copy (the app keeps its editor read-only) goes nowhere and is never signed.
    editor(v).setText('main.tex', doc('Typed by the viewer.'));
    v.session.document.createText('viewer.tex', 'no\n');
    await tick(60_000);
    expect(a.session.document.readText('main.tex')).toBe(doc('Seen by the viewer.'));
    expect(a.session.document.listFiles().has('viewer.tex')).toBe(false);
    expect(v.crypto.signatures).toBe(0);
    expect(v.remote.ops.filter((o) => o.startsWith('update') || o.startsWith('rename'))).toEqual([]);
    expect((await accessOf(v)).editors.map((e) => e.email)).toEqual(['a@example.test']);
    await closeAll(w);
  });
});

describe('envelope, signatures, chunks, pacing (step 3)', () => {
  it('text typed in one session reaches the two others', async () => {
    const w = await room(['a', 'b', 'c']);
    editor(by(w, 'b')).setText('main.tex', doc('Typed in b.'));
    await tick(SEND_WINDOW_MS + 50);
    for (const n of ['a', 'c']) expect(by(w, n).session.document.readText('main.tex')).toBe(doc('Typed in b.'));
    await closeAll(w);
  });

  it('nothing readable is in any frame: no text, no path, no name, no email', async () => {
    const w = await room(['a', 'b', 'c']);
    const a = by(w, 'a');
    a.session.document.createText('chapters/secret-chapter.tex', 'MARKER-7f3a in the body');
    editor(by(w, 'b')).setText('main.tex', doc('MARKER-7f3a in main'));
    await a.session.addBinary('figures/plot.png', utf8('png bytes MARKER-7f3a'));
    await tick(60_000);
    expect(by(w, 'c').session.document.readText('chapters/secret-chapter.tex')).toBe('MARKER-7f3a in the body');
    const needles = ['MARKER-7f3a', 'secret-chapter', 'chapters/', 'Person A', 'Person B', 'a@example.test', 'b@example.test', 'example.test', 'main.tex'].map(utf8);
    expect(w.hub.log.length).toBeGreaterThan(5);
    for (const frame of w.hub.log) for (const n of needles) expect(contains(frame.bytes, n)).toBe(false);
    await closeAll(w);
  });

  it('frames with a wrong key, with no signature, signed by an unlisted key, or replayed change nothing', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    const access = await accessOf(a);
    const keys = roomKeys(access);
    const before = fp(b);
    // A real update from a, captured, to replay later.
    editor(a).setText('main.tex', doc('From a.'));
    await tick(SEND_WINDOW_MS + 50);
    const captured = w.hub.log.filter((f) => f.from === 'a').map((f) => f.bytes);
    editor(a).setText('main.tex', doc('From a, later.'));
    await tick(SEND_WINDOW_MS + 50);
    const good = fp(b);
    expect(good).not.toBe(before);

    // An update that would change main.tex, as a viewer or an attacker holding the room key could make it.
    const attacker = new FakeCrypto();
    const forgedMessage = forgedUpdate(a, b, 'FORGED');
    const sender = 'f'.repeat(32);
    const wrongKey = await sealMessage(attacker, { ...keys, key: attacker.randomBytes(32) }, sender, 1, forgedMessage, { signerKey: await attacker.deviceKey() });
    const unsigned = await sealMessage(attacker, keys, sender, 2, forgedMessage);
    const unlisted = await sealMessage(attacker, keys, sender, 3, forgedMessage, { signerKey: await attacker.deviceKey() });
    // A listed key, but a signature made by another device.
    const stolenKey = await sealMessage(attacker, keys, sender, 4, forgedMessage, { signerKey: await a.crypto.deviceKey() });
    const failuresBefore = b.crypto.decryptFailures;
    for (const f of [...wrongKey, ...unsigned, ...unlisted, ...stolenKey]) w.hub.inject(access.roomId, f, { relay: 0 });
    await tick(1_000);
    expect(b.crypto.decryptFailures).toBe(failuresBefore + 1);
    expect(fp(b)).toBe(good);
    expect(b.session.document.readText('main.tex')).toBe(doc('From a, later.'));

    // Replayed: dropped before any decryption or verification.
    const decryptions = b.crypto.decryptions;
    const verifications = b.crypto.verifications;
    for (const f of captured) w.hub.inject(access.roomId, f);
    await tick(1_000);
    expect(b.crypto.decryptions).toBe(decryptions);
    expect(b.crypto.verifications).toBe(verifications);
    expect(b.session.document.readText('main.tex')).toBe(doc('From a, later.'));
    await closeAll(w);
  });

  it('a 3 MB update arrives through chunks, each frame within the relay limit', async () => {
    const w = await room(['a', 'b', 'c']);
    const big = doc('x'.repeat(3_000_000));
    editor(by(w, 'a')).setText('main.tex', big);
    await tick(5_000);
    for (const n of ['b', 'c']) expect(by(w, n).session.document.readText('main.tex')).toBe(big);
    const fromA = w.hub.log.filter((f) => f.from === 'a');
    expect(new Set(fromA.map((f) => f.seq)).size).toBeGreaterThanOrEqual(15);
    expect(fromA.every((f) => f.outcome === 'delivered')).toBe(true);
    await closeAll(w);
  });

  it('a session stays under half the relay rate: a 3 MB update at 4 frames per second is never rate-limited', async () => {
    const w = await room(['a', 'b'], { hub: { maxFramesPerSecond: 4 } });
    const big = doc('y'.repeat(3_000_000));
    editor(by(w, 'a')).setText('main.tex', big);
    await tick(20_000);
    expect(by(w, 'b').session.document.readText('main.tex')).toBe(big);
    expect(w.hub.log.filter((f) => f.outcome === 'rate-limited')).toEqual([]);
    const times = [...new Map(w.hub.log.filter((f) => f.from === 'a').map((f) => [f.seq, f.at])).values()];
    for (const t of times) expect(times.filter((x) => x >= t && x < t + 1000).length).toBeLessThanOrEqual(2);
    await closeAll(w);
  });
});

/**
 * A third editor that read Drive before the others typed, and was offline
 * since: it joins the room lacking what was typed. `cutFrom` names editors it
 * cannot hear (and that cannot hear it).
 */
async function lateJoiner(w: World, name: string): Promise<Browser> {
  const c = await joiner(w, name);
  w.hub.disconnect(c.transport);
  await tick(1_000);
  return c;
}

describe('sync rules 1 to 5 (step 4)', () => {
  it('a late joiner on a 1 MB document is answered by one editor and receives at most 1.5 times its size', async () => {
    const w = await room(['a', 'b']);
    const c = await lateJoiner(w, 'c');
    w.drive.pause();
    editor(by(w, 'a')).setText('main.tex', doc('z'.repeat(1_000_000)));
    await tick(2_000);
    expect(by(w, 'b').session.document.readText('main.tex')).toHaveLength(doc('z'.repeat(1_000_000)).length);
    const size = by(w, 'a').session.document.encode().length;
    w.hub.clearLog();
    w.hub.reconnect(c.transport);
    await tick(ANSWER_WAIT_MS + 2_000);
    expect(fp(c)).toBe(fp(by(w, 'a')));
    expect(w.hub.bytesReceived(c.transport, { unique: true })).toBeLessThanOrEqual(1.5 * size);
    w.drive.resume();
    await closeAll(w);
  });

  it('when the answerer is cut off, the joiner asks everyone after the wait and the other editor answers', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    const c = await lateJoiner(w, 'c');
    w.drive.pause();
    editor(a).setText('main.tex', doc('Typed while c was away.'));
    await tick(2_000);
    const answerer = sid(a) < sid(b) ? a : b;
    w.hub.cut(c.transport, answerer.transport);
    w.hub.clearLog();
    w.hub.reconnect(c.transport);
    await tick(ANSWER_WAIT_MS - 100);
    expect(c.session.document.readText('main.tex')).not.toBe(doc('Typed while c was away.'));
    await tick(1_500);
    expect(c.session.document.readText('main.tex')).toBe(doc('Typed while c was away.'));
    const requests = (await opened(roomKeys(await accessOf(a)), w.hub.sent(c.transport))).filter((m) => m.type === 'sync-request');
    expect(requests.map((m) => (m.message?.type === 'sync-request' ? m.message.everyone : null))).toEqual([false, true]);
    w.drive.resume();
    await closeAll(w);
  });

  it('a lost frame that only deletes text is noticed through the sequence gap and repaired', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    a.session.document.createText('extra.tex', 'to be deleted\n');
    await tick(1_000);
    expect(b.session.document.listFiles().has('extra.tex')).toBe(true);
    a.session.document.remove('extra.tex');
    w.hub.dropNext(1, { from: a.transport });
    await tick(SEND_WINDOW_MS + 10);
    expect(w.hub.log.filter((f) => f.outcome === 'dropped')).toHaveLength(2);
    expect(b.session.document.listFiles().has('extra.tex')).toBe(true);
    editor(a).setText('main.tex', doc('Next edit.'));
    await tick(SEND_WINDOW_MS + 10);
    expect(b.session.document.readText('main.tex')).toBe(doc('Next edit.'));
    expect(b.session.document.listFiles().has('extra.tex')).toBe(true);
    await tick(GAP_MS + 500);
    expect(b.session.document.listFiles().has('extra.tex')).toBe(false);
    const targeted = (await opened(roomKeys(await accessOf(a)), w.hub.sent(b.transport))).filter(
      (m) => m.message?.type === 'sync-request' && m.message.target === sid(a),
    );
    expect(targeted.length).toBeGreaterThanOrEqual(1);
    await closeAll(w);
  });

  it('a frame delivered twice (and once per relay) is decrypted and applied once', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    const decryptions = b.crypto.decryptions;
    w.hub.duplicateNext(5, { to: b.transport });
    for (let i = 0; i < 5; i++) {
      editor(a).setText('main.tex', doc(`Edit ${i}.`));
      await tick(SEND_WINDOW_MS + 10);
    }
    const got = w.hub.received(b.transport);
    const unique = new Set(got.map((d) => d.seq)).size;
    expect(got.length).toBeGreaterThan(unique * 2);
    expect(b.crypto.decryptions - decryptions).toBe(unique);
    expect(b.session.document.readText('main.tex')).toBe(doc('Edit 4.'));
    await closeAll(w);
  });

  it('two sessions cut apart both edit; joined again, they end equal with both edits', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    w.hub.cut(a.transport, b.transport);
    editor(a).setText('main.tex', doc('Edited by a while apart.'));
    b.session.document.createText('b.tex', 'written by b while apart\n');
    await tick(5_000);
    expect(a.session.document.listFiles().has('b.tex')).toBe(false);
    w.hub.mend(a.transport, b.transport);
    await tick(ANNOUNCE_MS + GAP_MS + 1_000);
    expect(fp(a)).toBe(fp(b));
    expect(a.session.document.readText('b.tex')).toBe('written by b while apart\n');
    expect(b.session.document.readText('main.tex')).toBe(doc('Edited by a while apart.'));
    w.drive.resume();
    await closeAll(w);
  });

  it('a session that knows of no other peer sends nothing (but its join request)', async () => {
    const w = makeWorld();
    const a = await owner(w);
    await tick(ANSWER_WAIT_MS + 1_000);
    const joinRequests = new Set(w.hub.sent(a.transport).map((f) => f.seq)).size;
    expect(joinRequests).toBe(1);
    w.hub.clearLog();
    for (let i = 0; i < 12; i++) {
      editor(a).setText('main.tex', doc(`Alone ${i}.`));
      (a.session.document.presence as unknown as { setPath(p: string | null): void }).setPath(i % 2 ? 'main.tex' : null);
      await tick(10_000);
    }
    expect(w.hub.log).toEqual([]);
    await closeAll(w);
  });
});

describe('joining while relays open at different moments (J1, J2, J3)', () => {
  async function reopen(b: Browser): Promise<void> {
    b.session = await b.app.openProject(b.session.id);
    watch(b);
  }

  /** Two editors closed long ago: nobody lingers, nothing is out. */
  async function bothAway(hub: MemoryRelayHubOptions = {}) {
    const w = await room(['a', 'b'], { hub });
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    await a.session.close();
    await b.session.close();
    await tick(LINGER_MS);
    w.hub.clearLog();
    return { w, a, b };
  }

  /** The two know each other: one saver, and what one types is at the other at once. */
  async function expectTogether(w: World, a: Browser, b: Browser): Promise<void> {
    await tick(2 * ANSWER_WAIT_MS + 1_000);
    expect([live(a)?.saver, live(b)?.saver].sort()).toEqual(['me', 'peer']);
    a.session.document.createText('together.tex', 'typed in a\n');
    await tick(SEND_WINDOW_MS + 100);
    expect(b.session.document.listFiles().has('together.tex')).toBe(true);
    await closeAll(w);
  }

  it('a newcomer finds someone who reaches only the relay that opened second for it (J2)', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    await b.session.close();
    await tick(LINGER_MS + PRESENT_MS);
    // a reaches relay 1 only: relay 0 refuses it.
    w.hub.closeRelay(0, 4001);
    await tick(100);
    expect(live(a)?.relaysOpen).toBe(1);
    w.hub.holdRelay(1);
    await reopen(b);
    await tick(200);
    expect(live(b)?.relaysOpen).toBe(1);
    w.hub.relayUp(1);
    await expectTogether(w, a, b);
  });

  it('two who open at the same moment, each on another relay first, find each other (J1)', async () => {
    const { w, a, b } = await bothAway();
    w.hub.holdRelay(1);
    await reopen(a);
    await tick(50);
    // Relay 1 answers b and not yet a (the hub's relayUp would let both in), relay 0 is slow for b.
    const relay1 = (w.hub as unknown as { relays: { mode: string }[] }).relays[1];
    if (!relay1) throw new Error('no relay 1');
    relay1.mode = 'up';
    w.hub.holdRelay(0);
    await reopen(b);
    await tick(50);
    expect([live(a)?.relaysOpen, live(b)?.relaysOpen]).toEqual([1, 1]);
    w.hub.relayUp(0);
    w.hub.relayUp(1);
    await expectTogether(w, a, b);
  });

  it('someone whose connection was lost and is back within the wait finds who asked meanwhile (J3)', async () => {
    const { w, a, b } = await bothAway({ relays: 1 });
    await reopen(a);
    await tick(50);
    w.hub.disconnect(a.transport);
    await reopen(b);
    await tick(50);
    w.hub.reconnect(a.transport);
    await expectTogether(w, a, b);
  });

  it('someone alone asks each relay that opened once, and then nothing more', async () => {
    const { w, a } = await bothAway();
    const keys = roomKeys(await accessOf(a));
    w.hub.holdRelay(1);
    await reopen(a);
    await tick(1_000);
    w.hub.relayUp(1);
    await tick(10 * 60_000);
    const asked = w.hub.sent(a.transport);
    expect((await opened(keys, asked)).map((m) => m.type)).toEqual(['sync-request', 'sync-request']);
    expect(new Set(asked.map((f) => f.relay))).toEqual(new Set([0, 1]));
    await closeAll(w);
  });
});

/** The tab goes: what it stores at page hide is stored, nothing is said in the room, and nothing of it runs any more. */
async function tabGoes(w: World, b: Browser): Promise<void> {
  await b.session.flush();
  w.hub.disconnect(b.transport);
  const gone = b.session as unknown as { sync: { close(): void }; collab: { closed: boolean }; closed: boolean; saveTimer: ReturnType<typeof setTimeout> | null; versionTimer: ReturnType<typeof setTimeout> | null };
  gone.sync.close();
  gone.collab.closed = true;
  gone.closed = true;
  for (const timer of [gone.saveTimer, gone.versionTimer]) if (timer !== null) clearTimeout(timer);
}

describe('opening a shared project with something to upload that cannot be written (J9, J10)', () => {
  async function reopen(b: Browser): Promise<void> {
    b.session = await b.app.openProject(b.session.id);
    watch(b);
  }

  const reads = (b: Browser, path: string): string | null => (b.session.document.listFiles().has(path) ? b.session.document.readText(path) : null);
  const refused = () => Promise.reject(new RemoteQuotaError('update: Google Drive answered 403 storageQuotaExceeded'));

  it('Joins (J10): a page reloaded before an image of the room had arrived joins again, gets the image, and its edits reach the others and Drive', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    const image = utf8('image bytes');
    await a.session.addBinary('img.png', image);
    await tick(10);
    expect(b.session.document.listFiles().has('img.png')).toBe(true);
    await tabGoes(w, b);
    // The bytes were still on their way: b's record names the image and does not hold it.
    const stored = await b.store.load(b.session.id);
    if (stored) await b.store.save({ ...stored, blobs: new Map() });
    w.hub.reconnect(b.transport);
    await reopen(b);
    await tick(ANSWER_WAIT_MS + 5_000);
    expect(live(b)?.peers).toHaveLength(1);
    expect(b.session.readBinary('img.png')).toEqual(image);
    b.session.document.createText('b2.tex', 'b2');
    a.session.document.createText('a2.tex', 'a2');
    await tick(SEND_WINDOW_MS + 100);
    expect([reads(b, 'a2.tex'), reads(a, 'b2.tex')]).toEqual(['a2', 'b2']);
    await tick(TAKEOVER_MS + UPLOAD_DEBOUNCE_MS);
    const content = await decodeProjectFile(a.ports, w.drive.file(w.remoteId)?.bytes ?? new Uint8Array());
    const saved = a.ports.documents.decode(content.state);
    expect(saved.readText('b2.tex')).toBe('b2');
    saved.destroy();
    await closeAll(w);
  });

  it('Joins (J9): with the Drive full, people see each other and what they type', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    for (const x of [a, b]) x.remote.update = refused;
    b.session.document.createText('b.tex', 'b');
    await tick(AUTOSAVE_DEBOUNCE_MS + 100);
    await b.session.close();
    await tick(1_000);
    await reopen(b);
    await tick(ANSWER_WAIT_MS + 1_000);
    expect(b.session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-full' });
    expect(live(b)?.peers).toHaveLength(1);
    a.session.document.createText('a2.tex', 'a2');
    b.session.document.createText('b2.tex', 'b2');
    await tick(SEND_WINDOW_MS + 100);
    expect([reads(b, 'a2.tex'), reads(a, 'b2.tex')]).toEqual(['a2', 'b2']);
    await closeAll(w);
  });

  it('Joins (J9): also when Drive has moved meanwhile: it is read, though nothing can be written', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    b.session.document.createText('b.tex', 'b');
    b.remote.update = refused;
    await tick(AUTOSAVE_DEBOUNCE_MS + 100);
    await b.session.close();
    a.session.document.createText('moved.tex', 'moved');
    await tick(TAKEOVER_MS + UPLOAD_DEBOUNCE_MS);
    for (const x of [a, b]) x.remote.update = refused;
    await reopen(b);
    await tick(ANSWER_WAIT_MS + 1_000);
    expect(b.remote.downloads()).toBeGreaterThan(0);
    expect(reads(b, 'moved.tex')).toBe('moved');
    expect(live(b)?.peers).toHaveLength(1);
    await closeAll(w);
  });

  it('a project opened with Drive out of reach does not join until Drive answers', async () => {
    const w = await room(['a', 'b']);
    const b = by(w, 'b');
    b.session.document.createText('b.tex', 'b');
    await b.session.close();
    await tick(1_000);
    const list = b.remote.list.bind(b.remote);
    b.remote.list = () => Promise.reject(new RemoteNetworkError('no network'));
    const before = b.transport.joins.length;
    await reopen(b);
    await tick(10_000);
    expect(b.transport.joins).toHaveLength(before);
    b.remote.list = list;
    await b.session.syncNow();
    await tick(ANSWER_WAIT_MS);
    expect(live(b)?.peers).toHaveLength(1);
    await closeAll(w);
  });
});

describe("a session that follows another tab's new file of a shared project (J11)", () => {
  /** The record names another file, chosen later, with a room of its own; the session meets it at its next save. */
  async function followed(epoch: number) {
    const w = await room(['a']);
    const a = by(w, 'a');
    const old = await accessOf(a);
    const stored = await a.store.load(a.session.id);
    if (!stored?.remote) throw new Error('not linked');
    const other = w.drive.seed('Other.texproj', w.drive.file(w.remoteId)?.bytes ?? new Uint8Array());
    const access: ProjectAccess = { ...old, roomId: 'f'.repeat(32), epoch };
    const content = await decodeProjectFile(a.ports, other ? (w.drive.file(other.remoteId)?.bytes ?? new Uint8Array()) : new Uint8Array());
    const bytes = await encodeProjectFile(a.ports, { state: content.state, blobs: content.blobs, access, chat: null }, 1);
    const meta = w.drive.writeBehind(other.remoteId, bytes);
    const d = a.ports.documents.decode(content.state);
    const syncedFingerprint = syncFingerprint(d, access);
    d.destroy();
    await a.store.save({ ...stored, access, remote: { ...stored.remote, remoteId: other.remoteId, revision: meta.revision, syncedFingerprint }, linkChosenAt: Date.now() + 5_000 });
    return { w, a, old, access };
  }

  it('JoinsAfterRead: it leaves the old room at once, and joins the new one once Drive has answered, not before', async () => {
    const { w, a, access } = await followed(1);
    w.drive.pause();
    a.session.setCompileChoices({ draft: true });
    await tick(5_000);
    expect(a.transport.rooms()).toEqual([]);
    expect(a.session.getCollabState().status).not.toBe('live');
    w.drive.resume();
    await tick(ANSWER_WAIT_MS);
    expect(a.transport.rooms()).toEqual([access.roomId]);
    await closeAll(w);
  });

  it("what Drive held of the old file's list moves nobody out of the new room, however high its epoch", async () => {
    const { w, a, access, old } = await followed(1);
    const sync = (a.session as unknown as { sync: { inDrive: ProjectAccess | null } }).sync;
    sync.inDrive = { ...old, epoch: 5 };
    a.session.setCompileChoices({ draft: true });
    await tick(ANSWER_WAIT_MS + 1_000);
    expect(a.transport.rooms()).toEqual([access.roomId]);
    await tick(3 * REMOTE_CHECK_MS);
    expect(a.transport.rooms()).toEqual([access.roomId]);
    await closeAll(w);
  });
});

describe('an editor that leaves with something not in Drive, whoever the saver is (J5, J6)', () => {
  /** The saver and the one who stands by. */
  async function two(hub?: MemoryRelayHubOptions) {
    const w = await room(['a', 'b'], hub ? { hub } : {});
    const [saver] = saverOf(w);
    const standby = w.browsers.find((x) => x !== saver);
    if (!saver || !standby) throw new Error('no saver');
    return { w, saver, standby };
  }

  /** The text of a file in Drive, or null. */
  async function inDrive(w: World, b: Browser, path: string): Promise<string | null> {
    const content = await decodeProjectFile(b.ports, w.drive.file(w.remoteId)?.bytes ?? new Uint8Array());
    const d = b.ports.documents.decode(content.state);
    try {
      return d.listFiles().has(path) ? d.readText(path) : null;
    } finally {
      d.destroy();
    }
  }

  it("LastEditKept (J6a): the saver's tab was closed without a word; the other types a last sentence and leaves within 25 s", async () => {
    const { w, saver, standby } = await two();
    await tabGoes(w, saver);
    await tick(5_000);
    standby.session.document.createText('last.tex', 'last');
    await tick(10_000);
    expect(live(standby)?.saver).toBe('peer');
    await standby.session.close();
    await tick(1_000);
    expect(await inDrive(w, standby, 'last.tex')).toBe('last');
    expect(standby.app.lastRunsInFlight()).toBe(0);
    await closeAll(w);
  });

  it('LastEditKept (J6b): it lost its own connection to the relays', async () => {
    const { w, saver, standby } = await two();
    w.hub.disconnect(standby.transport);
    await tick(2_000);
    standby.session.document.createText('last.tex', 'last');
    await tick(2_000);
    await standby.session.close();
    await tick(1_000);
    expect(await inDrive(w, standby, 'last.tex')).toBe('last');
    await saver.session.syncNow();
    expect(saver.session.document.readText('last.tex')).toBe('last');
    await closeAll(w);
  });

  it("LastEditKept (J5): both leave at about the same moment, and the saver's goodbye is still on its way", async () => {
    const { w, saver, standby } = await two();
    w.hub.setDelay(100);
    const first = saver.session.close();
    await tick(10);
    standby.session.document.createText('last.tex', 'last');
    const second = standby.session.close();
    await tick(2_000);
    await first;
    await second;
    expect(await inDrive(w, standby, 'last.tex')).toBe('last');
    await closeAll(w);
  });

  it('one that was told of the save has nothing to write: it leaves without an upload', async () => {
    const { w, saver, standby } = await two();
    standby.session.document.createText('told.tex', 'told');
    await tick(SEND_WINDOW_MS + AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + 2_000);
    expect(standby.session.getSyncState().status).toBe('synced');
    expect(await inDrive(w, saver, 'told.tex')).toBe('told');
    await standby.session.close();
    await tick(1_000);
    expect(standby.remote.uploads()).toBe(0);
    await closeAll(w);
  });

  it('one that leaves before the save uploads once; the saver merges it, and no edit is lost', async () => {
    const { w, saver, standby } = await two();
    saver.session.document.createText('mine.tex', 'mine');
    standby.session.document.createText('last.tex', 'last');
    await tick(SEND_WINDOW_MS + 100);
    await standby.session.close();
    await tick(1_000);
    expect(standby.remote.uploads()).toBe(1);
    await tick(AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + 2_000);
    expect(saver.session.getSyncState().status).toBe('synced');
    expect([await inDrive(w, saver, 'mine.tex'), await inDrive(w, saver, 'last.tex')]).toEqual(['mine', 'last']);
    await closeAll(w);
  });
});

describe('saving, rules 7 to 9 (step 5)', () => {
  it('in a room of three one editor uploads; the others become synced from `saved`, with no download', async () => {
    const w = await room(['a', 'b', 'c']);
    const savers = saverOf(w);
    expect(savers).toHaveLength(1);
    for (const [i, b] of w.browsers.entries()) b.session.document.createText(`part-${i}.tex`, `part ${i}\n`);
    await tick(SEND_WINDOW_MS + AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + 2_000);
    const uploaders = w.browsers.filter((b) => b.remote.uploads() > 0);
    expect(uploaders.map((b) => b.name)).toEqual(savers.map((b) => b.name));
    for (const b of w.browsers) {
      expect(b.session.getSyncState().status).toBe('synced');
      expect(fp(b)).toBe(fp(by(w, 'a')));
    }
    for (const b of w.browsers.filter((x) => !savers.includes(x))) expect(b.remote.downloads()).toBe(0);
    // A long while later, still only that one, and the periodic checks download nothing.
    await tick(5 * 60_000);
    expect(w.browsers.filter((b) => b.remote.uploads() > 0).map((b) => b.name)).toEqual(savers.map((b) => b.name));
    for (const b of w.browsers) expect(b.remote.downloads()).toBe(0);
    await closeAll(w);
  });

  it('`saved` only shortcuts a download: a standby records it only when the fingerprint is its own content now', async () => {
    const w = await room(['a', 'b']);
    const [saver] = saverOf(w);
    const standby = w.browsers.find((b) => b !== saver);
    if (!saver || !standby) throw new Error('no saver');
    const keys = roomKeys(await accessOf(saver));
    const revision = w.drive.file(w.remoteId)?.meta.revision ?? '';
    standby.session.document.createText('mine.tex', 'not saved anywhere\n');
    await tick(AUTOSAVE_DEBOUNCE_MS + 10);
    expect(standby.session.getSyncState().status).toBe('pending');
    // A `saved` signed by the saver's device, naming other content.
    const frames = await sealMessage(saver.crypto, keys, sid(saver), 9_999, { type: 'saved', revision, fingerprint: 'not-this-content' }, { signerKey: await saver.crypto.deviceKey() });
    for (const f of frames) w.hub.inject(keys.roomId, f);
    await tick(10);
    expect(standby.session.getSyncState().status).toBe('pending');
    // The real one, after the saver uploaded what both hold.
    await tick(SEND_WINDOW_MS + UPLOAD_DEBOUNCE_MS + 2_000);
    expect(standby.session.getSyncState().status).toBe('synced');
    expect(standby.remote.uploads()).toBe(0);
    expect(standby.remote.downloads()).toBe(0);
    await closeAll(w);
  });

  it('the saver leaves and the next editor takes over', async () => {
    const w = await room(['a', 'b', 'c']);
    const [saver] = saverOf(w);
    if (!saver) throw new Error('no saver');
    await saver.session.close();
    await tick(1_000);
    const rest = w.browsers.filter((b) => b !== saver);
    expect(rest.map((b) => live(b)?.saver).sort()).toEqual(['me', 'peer']);
    const [other] = rest;
    if (!other) throw new Error('no one left');
    editor(other).setText('main.tex', doc('After the saver left.'));
    await tick(SEND_WINDOW_MS + AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + 2_000);
    const next = rest.find((b) => live(b)?.saver === 'me');
    expect(next?.remote.uploads()).toBeGreaterThan(0);
    const f = w.drive.file(w.remoteId);
    expect(f).not.toBeNull();
    for (const b of rest) await b.session.close();
  });

  it("the saver's token expires and another editor takes over", async () => {
    const w = await room(['a', 'b', 'c']);
    const [saver] = saverOf(w);
    if (!saver) throw new Error('no saver');
    saver.auth.expire();
    await tick(1_000);
    expect(live(saver)?.saver).toBe('peer');
    const rest = w.browsers.filter((b) => b !== saver);
    expect(rest.filter((b) => live(b)?.saver === 'me')).toHaveLength(1);
    editor(saver).setText('main.tex', doc('Typed by the old saver.'));
    await tick(SEND_WINDOW_MS + AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + 2_000);
    const next = rest.find((b) => live(b)?.saver === 'me');
    expect(next?.remote.uploads()).toBeGreaterThan(0);
    expect(saver.remote.uploads()).toBe(0);
    await closeAll(w);
  });

  it('a standby editor with content unsaved for the takeover time runs one sync of its own', async () => {
    const w = await room(['a', 'b']);
    const [saver] = saverOf(w);
    const standby = w.browsers.find((b) => b !== saver);
    if (!saver || !standby) throw new Error('no saver');
    // The saver's uploads never answer (but it still says it can save): the standby must not wait forever.
    saver.remote.stall = true;
    editor(standby).setText('main.tex', doc('Must reach Drive.'));
    await tick(AUTOSAVE_DEBOUNCE_MS + TAKEOVER_MS - 2_000);
    expect(standby.remote.uploads()).toBe(0);
    await tick(4_000);
    expect(standby.remote.uploads()).toBe(1);
    await closeAll(w);
  });

  it('two sessions that each think they are the saver both upload, and end equal with nothing lost', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    // b goes offline from the relays (Drive still answers): after PRESENT_MS each counts itself the saver.
    w.hub.disconnect(b.transport);
    await tick(PRESENT_MS + 1_000);
    expect([live(a)?.saver, b.session.getCollabState()]).toEqual(['me', { status: 'unreachable', reason: 'no-relay' }]);
    editor(a).setText('main.tex', doc('From a.'));
    b.session.document.createText('b.tex', 'from b\n');
    await tick(AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + 2_000);
    expect(a.remote.uploads()).toBeGreaterThan(0);
    expect(b.remote.uploads()).toBeGreaterThan(0);
    w.hub.reconnect(b.transport);
    await tick(ANNOUNCE_MS + GAP_MS + AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + 2_000);
    expect(fp(a)).toBe(fp(b));
    await a.session.syncNow();
    await b.session.syncNow();
    const f = w.drive.file(w.remoteId);
    if (!f) throw new Error('no file');
    const inDrive = a.ports.documents.decode((await decodeProjectFile(a.ports, f.bytes)).state);
    expect(inDrive.readText('b.tex')).toBe('from b\n');
    expect(inDrive.readText('main.tex')).toBe(doc('From a.'));
    expect(a.session.document.readText('b.tex')).toBe('from b\n');
    expect(b.session.document.readText('main.tex')).toBe(doc('From a.'));
    await closeAll(w);
  });
});

describe('registering and rotating, rules 10 and 11 (step 6)', () => {
  it("a new editor's first edits are dropped by the others, and arrive once they re-read the access list", async () => {
    const w = await room(['a']);
    const a = by(w, 'a');
    const c = makeBrowser(w, 'c');
    // Its registration takes a second to reach Drive.
    c.remote.updateDelayMs = 1_000;
    c.session = await c.app.openProject(await c.app.openRemoteProject(w.remoteId));
    watch(c);
    for (let i = 0; i < 100 && live(c) === null; i++) await tick(100);
    expect(live(c)).not.toBeNull();
    // c is not in a's list yet: it registers (an upload that takes a second) while it types.
    expect((await accessOf(a)).editors.map((e) => e.email)).toEqual(['a@example.test']);
    editor(c).setText('main.tex', doc('Typed by the newcomer.'));
    await tick(SEND_WINDOW_MS + 100);
    expect(a.session.document.readText('main.tex')).toBe(doc('Start.'));
    await tick(30_000);
    expect((await accessOf(a)).editors.map((e) => e.email).sort()).toEqual(['a@example.test', 'c@example.test']);
    expect(a.session.document.readText('main.tex')).toBe(doc('Typed by the newcomer.'));
    await closeAll(w);
  });

  it('a removed person ends in access-lost, the others move to a new room, and nothing it sends is applied', async () => {
    const w = await room(['a', 'b', 'c']);
    const [a, b, c] = [by(w, 'a'), by(w, 'b'), by(w, 'c')];
    await a.session.invite('b@example.test', 'editor');
    const carol = await a.session.invite('c@example.test', 'editor');
    const old = await accessOf(a);
    w.hub.clearLog();
    // Drive removes c's access as the provider call succeeds.
    a.sharing.remove = ((remove) => async (remoteId: string, personId: string) => {
      await remove(remoteId, personId);
      c.remote.revoked = true;
    })(a.sharing.remove.bind(a.sharing));
    await a.session.removePerson(carol.id);
    await tick(5_000);
    const next = await accessOf(a);
    expect(next.epoch).toBe(2);
    expect(next.roomId).not.toBe(old.roomId);
    expect(next.editors.map((e) => e.email).sort()).toEqual(['a@example.test', 'b@example.test']);
    expect(a.sharing.peopleOf(w.remoteId)?.map((p) => p.email)).toEqual(['a@example.test', 'b@example.test']);
    expect((await accessOf(b)).roomId).toBe(next.roomId);
    expect(a.transport.rooms()).toEqual([next.roomId]);
    expect(b.transport.rooms()).toEqual([next.roomId]);
    expect(c.session.getCollabState()).toEqual({ status: 'access-lost' });
    expect(c.transport.rooms()).toEqual([]);

    // What c sends now changes nothing for a and b, wherever it goes.
    const before = [fp(a), fp(b)];
    editor(c).setText('main.tex', doc('From the removed person.'));
    const forged = await sealMessage(c.crypto, roomKeys(old), 'c'.repeat(32), 1, forgedUpdate(c, a, 'FORGED BY C'), { signerKey: await c.crypto.deviceKey() });
    for (const f of forged) w.hub.inject(old.roomId, f);
    await tick(30_000);
    expect([fp(a), fp(b)]).toEqual(before);
    // The two who stay still work together in the new room.
    editor(a).setText('main.tex', doc('In the new room.'));
    await tick(SEND_WINDOW_MS + 100);
    expect(b.session.document.readText('main.tex')).toBe(doc('In the new room.'));

    // The old room never held the new room's id or key: only `moved`, with the epoch, from the rotator.
    const oldFrames = w.hub.log.filter((f) => f.roomId === old.roomId);
    const messages = await opened(roomKeys(old), oldFrames);
    expect(messages.filter((m) => m.from === 'a').map((m) => m.message)).toEqual([{ type: 'moved', epoch: 2 }]);
    expect(messages.filter((m) => m.from === 'b')).toEqual([]);
    const secrets = [utf8(next.roomKey), utf8(next.roomId), roomKeys(next).key];
    for (const m of messages) for (const s of secrets) expect(contains(m.plain, s)).toBe(false);
    for (const f of oldFrames) for (const s of secrets) expect(contains(f.bytes, s)).toBe(false);
    await closeAll(w);
  });

  it('making an editor a viewer removes their keys and rotates the room', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    const bob = await a.session.invite('b@example.test', 'editor');
    a.sharing.setRole = ((setRole) => async (remoteId: string, personId: string, role: 'editor' | 'viewer') => {
      const p = await setRole(remoteId, personId, role);
      b.remote.canEdit = role === 'editor';
      return p;
    })(a.sharing.setRole.bind(a.sharing));
    await a.session.setPersonRole(bob.id, 'viewer');
    await tick(5_000);
    const next = await accessOf(a);
    expect(next.epoch).toBe(2);
    expect(next.editors.map((e) => e.email)).toEqual(['a@example.test']);
    expect(b.session.getRole()).toBe('viewer');
    expect(b.transport.rooms()).toEqual([next.roomId]);
    // b now watches: what a types reaches it, what b types reaches no one.
    editor(a).setText('main.tex', doc('Watched.'));
    await tick(SEND_WINDOW_MS + 100);
    expect(b.session.document.readText('main.tex')).toBe(doc('Watched.'));
    editor(b).setText('main.tex', doc('Ignored.'));
    await tick(SEND_WINDOW_MS + 100);
    expect(a.session.document.readText('main.tex')).toBe(doc('Watched.'));
    await closeAll(w);
  });
});

describe("a role changed in Google Drive's own page (cx5)", () => {
  it('an editor made a viewer while it types stays in the room and sees what the others type', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    const [saver] = saverOf(w);
    if (!saver) throw new Error('no saver');
    const other = saver === a ? b : a;
    saver.remote.canEdit = false;
    editor(saver).createText('refused.tex', 'x');
    await tick(AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + 1_000);
    expect(saver.session.getRole()).toBe('viewer');
    expect(saver.session.getSyncState().status).toBe('synced');
    expect(live(saver)?.peers).toHaveLength(1);
    editor(other).createText('seen.tex', 'seen');
    await tick(SEND_WINDOW_MS + 100);
    expect(saver.session.document.readText('seen.tex')).toBe('seen');
    await closeAll(w);
  });
});

describe('binary files, presence and close (step 7)', () => {
  it('an image added in one session reaches the other through the room, with no Drive download, and compiles there', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    const image = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 7) & 0xff);
    await a.session.addBinary('figures/plot.png', image);
    await tick(3_000);
    expect(b.session.readBinary('figures/plot.png')).toEqual(image);
    expect(b.remote.downloads()).toBe(0);
    b.session.compileNow();
    await tick(1_000);
    expect(b.compiler.runs.at(-1)?.files.get('figures/plot.png')).toEqual(image);
    w.drive.resume();
    await closeAll(w);
  });

  it('a session that lacks a binary its files use asks for it, and keeps only bytes that hash to it', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    const image = utf8('image bytes');
    // b learns of the file but misses the binary itself.
    w.hub.dropNext(1, { from: a.transport });
    w.hub.dropNext(1, { from: a.transport });
    await a.session.addBinary('img.png', image);
    a.session.document.createText('later.tex', 'later\n');
    await tick(SEND_WINDOW_MS + 100);
    expect(() => b.session.readBinary('img.png')).toThrow();
    await tick(ANNOUNCE_MS + GAP_MS + ANSWER_WAIT_MS);
    expect(b.session.document.listFiles().get('img.png')).toMatchObject({ kind: 'binary' });
    expect(b.session.readBinary('img.png')).toEqual(image);
    // A blob whose bytes do not hash to its name is not kept.
    const entry = b.session.document.listFiles().get('img.png');
    const keys = roomKeys(await accessOf(a));
    const fake = utf8('not the image');
    b.session.document.setBinary('other.png', 'ab'.repeat(32), fake.length);
    for (const f of await sealMessage(a.crypto, keys, 'e'.repeat(32), 1, { type: 'blob', hash: 'ab'.repeat(32), bytes: fake })) w.hub.inject(keys.roomId, f);
    await tick(1_000);
    expect(() => b.session.readBinary('other.png')).toThrow();
    // The forged blob left the real image as it was.
    expect(b.session.document.listFiles().get('img.png')).toEqual(entry);
    expect(b.session.readBinary('img.png')).toEqual(image);
    await closeAll(w);
  });

  it('presence goes through, with the role taken from signed announcements', async () => {
    const w = await room(['a'], { viewers: ['v'] });
    const [a, v] = [by(w, 'a'), by(w, 'v')];
    (a.session.document.presence as unknown as { setPath(p: string | null): void }).setPath('main.tex');
    await tick(20_000);
    expect(live(a)?.peers.map((p) => [p.name, p.role])).toEqual([['Person V', 'viewer']]);
    expect(live(v)?.peers.map((p) => [p.name, p.role, p.path])).toEqual([['Person A', 'editor', 'main.tex']]);
    expect(live(v)?.peers[0]?.color).toMatch(/^#[0-9a-f]{6}$/);
    await closeAll(w);
  });

  it('close() sends what waits in the window and `leaving`, and leaves no timer and no listener', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    editor(a).setText('main.tex', doc('Just before leaving.'));
    await a.session.close();
    await tick(10);
    expect(b.session.document.readText('main.tex')).toBe(doc('Just before leaving.'));
    // b knows at once that a left: it saves now, without waiting PRESENT_MS.
    expect(live(b)?.saver).toBe('me');
    expect(a.transport.rooms()).toEqual([]);
    expect(a.auth.listenerCount).toBe(0);
    await b.session.close();
    await tick(0);
    expect(b.transport.rooms()).toEqual([]);
    expect(b.auth.listenerCount).toBe(0);
    // Only the two accounts' token-expiry timers (FakeAuth's own) are left.
    expect(vi.getTimerCount()).toBe(2);
    await tick(10 * 60_000);
    expect(w.hub.log.filter((f) => f.at > Date.now() - 9 * 60_000)).toEqual([]);
  });
});

describe('relays', () => {
  it('both relays down means working alone; back up, the two end equal', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.hub.relayDown(0);
    await tick(10);
    expect(live(a)).toMatchObject({ relaysOpen: 1, relayCount: 2 });
    w.hub.relayDown(1);
    await tick(10);
    expect(a.session.getCollabState()).toEqual({ status: 'unreachable', reason: 'no-relay' });
    editor(a).setText('main.tex', doc('Alone in a.'));
    b.session.document.createText('b.tex', 'alone in b\n');
    await tick(5_000);
    expect(a.session.getSaveState().status).toBe('saved');
    w.hub.relayUp(0);
    w.hub.relayUp(1);
    await tick(ANSWER_WAIT_MS + ANNOUNCE_MS + GAP_MS);
    expect(fp(a)).toBe(fp(b));
    expect(live(a)?.relaysOpen).toBe(2);
    await closeAll(w);
  });

  it('a full room is reported as room-full, and editing goes on', async () => {
    const w = makeWorld();
    const a = makeBrowser(w, 'a');
    a.session = await a.app.openProject(await a.app.createProject('Paper'));
    watch(a);
    await a.session.linkToRemote();
    const realJoin = a.transport.join.bind(a.transport);
    a.transport.join = (roomId, handlers) => {
      w.hub.roomFull(roomId);
      return realJoin(roomId, handlers);
    };
    await a.session.enableSharing();
    await tick(10);
    expect(a.session.getCollabState()).toEqual({ status: 'unreachable', reason: 'room-full' });
    editor(a).setText('main.tex', doc('Still editing.'));
    await tick(AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + 100);
    expect(a.session.getSyncState().status).toBe('synced');
    await closeAll(w);
  });

  it('with no relay configured, sharing still works in Drive and no socket is opened', async () => {
    const w = makeWorld({ relays: 0 });
    const a = await owner(w);
    await tick(10);
    expect(a.session.isShared()).toBe(true);
    expect(a.session.getCollabState()).toEqual({ status: 'off' });
    expect(a.transport.joins).toEqual([]);
    await closeAll(w);
  });
});

describe('editor-state replays: the counter and the time rules', () => {
  /**
   * The answerer and saver of a room of two leaves. Someone holding the room key
   * seals its last editor-state again with a fresh nonce (the signature covers
   * the plaintext only) and puts it in the room `waitMs` later.
   */
  async function replayAfterLeaving(waitMs: number) {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    const [gone, stays] = sid(a) < sid(b) ? [a, b] : [b, a];
    expect(live(stays)?.saver).toBe('peer');
    const keys = roomKeys(await accessOf(gone));
    w.hub.clearLog();
    await tick(ANNOUNCE_MS + 100);
    const states = (await opened(keys, w.hub.sent(gone.transport))).filter((m) => m.type === 'editor-state');
    const captured = states.at(-1)?.plain;
    if (!captured) throw new Error('no editor-state captured');
    await gone.session.close();
    await tick(100);
    expect(live(stays)?.saver).toBe('me');
    await tick(waitMs);
    const attacker = new FakeCrypto();
    const nonce = attacker.randomBytes(12);
    const sealed = await attacker.encrypt(keys.key, nonce, captured, associatedData(keys));
    w.hub.inject(keys.roomId, Uint8Array.from([1, ...nonce, ...sealed]));
    await tick(100);
    return { w, stays };
  }

  async function expectStillAlone(w: World, stays: Browser): Promise<void> {
    // Not the saver again, and not a present peer: the one who stayed is alone and sends nothing.
    expect(live(stays)?.saver).toBe('me');
    w.hub.clearLog();
    editor(stays).setText('main.tex', doc('Alone after the replay.'));
    await tick(2 * ANNOUNCE_MS);
    expect(w.hub.sent(stays.transport)).toEqual([]);
    expect(live(stays)?.saver).toBe('me');
    await closeAll(w);
  }

  it("a departed editor's state sealed again soon after does not bring it back (the counter rule)", async () => {
    const { w, stays } = await replayAfterLeaving(5_000);
    await expectStillAlone(w, stays);
  });

  it('one sealed again more than 60 s later, when its counter is no longer remembered, does not either (the time rule)', async () => {
    const { w, stays } = await replayAfterLeaving(CLOCK_SKEW_MS + 1_000);
    await expectStillAlone(w, stays);
  });
});

describe('a peer forgotten and heard again (throttled background tabs)', () => {
  it('editor B and viewer C silent for 40 s while A types: once heard again, all three end equal, nothing lost', async () => {
    const w = await room(['a', 'b'], { viewers: ['c'] });
    const [a, b, c] = [by(w, 'a'), by(w, 'b'), by(w, 'c')];
    // Drive answers nothing meanwhile: only the room can carry the edits.
    w.drive.pause();
    b.muted = true;
    c.muted = true;
    await tick(40_000);
    // A forgot both: it counts itself alone.
    expect(live(a)?.saver).toBe('me');
    expect(live(a)?.peers).toEqual([]);
    editor(a).setText('main.tex', doc('Typed by A while the others were silent.'));
    b.session.document.createText('b-silent.tex', 'typed by B while muted\n');
    await tick(1_000);
    b.muted = false;
    c.muted = false;
    await tick(ANNOUNCE_MS + 1_000);
    expect(fp(b)).toBe(fp(a));
    expect(fp(c)).toBe(fp(a));
    expect(c.session.document.readText('main.tex')).toBe(doc('Typed by A while the others were silent.'));
    expect(a.session.document.readText('b-silent.tex')).toBe('typed by B while muted\n');
    expect([live(a)?.saver, live(b)?.saver].sort()).toEqual(['me', 'peer']);
    expect(live(c)?.saver).toBe('peer');
    // Their cursors come back with the next presence renewal.
    await tick(16_000);
    expect(live(a)?.peers.map((p) => [p.name, p.role]).sort()).toEqual([
      ['Person B', 'editor'],
      ['Person C', 'viewer'],
    ]);
    await closeAll(w);
  });

  it('the only editor silent for 40 s while the viewer stays: once heard again, the viewer has what it typed', async () => {
    const w = await room(['e'], { viewers: ['v'] });
    const [e, v] = [by(w, 'e'), by(w, 'v')];
    w.drive.pause();
    e.muted = true;
    await tick(40_000);
    expect(live(v)?.peers).toEqual([]);
    editor(e).setText('main.tex', doc('Typed by the editor while muted.'));
    await tick(1_000);
    e.muted = false;
    await tick(ANNOUNCE_MS + 1_000);
    expect(fp(v)).toBe(fp(e));
    expect(live(v)?.saver).toBe('peer');
    await tick(16_000);
    expect(live(v)?.peers.map((p) => [p.name, p.role])).toEqual([['Person E', 'editor']]);
    await closeAll(w);
  });

  it('a session heard again is greeted at once: the viewer shows itself to the editor without waiting for a renewal', async () => {
    const w = await room(['e'], { viewers: ['v'] });
    const [e, v] = [by(w, 'e'), by(w, 'v')];
    w.drive.pause();
    e.muted = true;
    // Long enough for the editor to forget the viewer's cursor as well.
    await tick(60_000);
    expect(live(e)?.peers.length ?? 0).toBe(0);
    w.hub.clearLog();
    e.muted = false;
    // Until the viewer hears the editor again.
    for (let i = 0; i < 150 && !w.hub.received(v.transport).some((d) => d.from === 'e'); i++) await tick(100);
    expect(w.hub.received(v.transport).some((d) => d.from === 'e')).toBe(true);
    await tick(500);
    expect(live(e)?.peers.map((p) => [p.name, p.role])).toEqual([['Person V', 'viewer']]);
    await closeAll(w);
  });

  it('a session that lost its peers by timeout falls silent again after LINGER_MS', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    b.muted = true;
    await b.session.close();
    await tick(PRESENT_MS + LINGER_MS + ANNOUNCE_MS);
    w.hub.clearLog();
    editor(a).setText('main.tex', doc('Alone for good.'));
    await tick(5 * 60_000);
    expect(w.hub.sent(a.transport)).toEqual([]);
    await closeAll(w);
  });
});

describe('history in a room (M4a)', () => {
  it('a restore reaches the others as an ordinary signed update, and text typed meanwhile in another file survives', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    editor(a).createText('notes.tex', 'Notes.');
    await tick(SEND_WINDOW_MS + 500);
    const v1 = a.session.history.create('one');
    editor(a).setText('main.tex', doc('Rewritten.'));
    await tick(SEND_WINDOW_MS + 500);
    expect(b.session.document.readText('main.tex')).toBe(doc('Rewritten.'));
    w.hub.clearLog();

    // Both at once, before either hears the other.
    editor(b).setText('notes.tex', 'Notes, typed by B during the restore.');
    expect(a.session.history.restore(v1.id)).toEqual({ skipped: [] });
    await tick(SEND_WINDOW_MS + 500);

    for (const s of [a, b]) {
      expect(s.session.document.readText('main.tex')).toBe(doc('Start.'));
      expect(s.session.document.readText('notes.tex')).toBe('Notes, typed by B during the restore.');
    }
    expect(fp(a)).toBe(fp(b));
    const fromA = (await opened(roomKeys(await accessOf(a)), w.hub.sent(a.transport))).map((m) => m.type);
    expect(fromA).toContain('update');
    // The version recorded first is on both, with its author.
    expect(b.session.history.list()[0]).toMatchObject({ label: 'Before restore', author: 'Person A' });
    expect(b.session.history.list()).toEqual(a.session.history.list());
    await closeAll(w);
  });

  it('restoreFile on one session reaches the others and leaves their other files alone', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    editor(a).createText('intro.tex', 'Intro.');
    await tick(SEND_WINDOW_MS + 500);
    const v1 = a.session.history.create('one');
    editor(a).setText('intro.tex', 'Intro, edited.');
    editor(b).setText('main.tex', doc('B typed this.'));
    await tick(SEND_WINDOW_MS + 500);
    expect(a.session.history.restoreFile(v1.id, 'intro.tex')).toEqual({ restored: true });
    await tick(SEND_WINDOW_MS + 500);
    expect(b.session.document.readText('intro.tex')).toBe('Intro.');
    expect(b.session.document.readText('main.tex')).toBe(doc('B typed this.'));
    expect(fp(a)).toBe(fp(b));
    await closeAll(w);
  });

  it("history.onChange fires for a collaborator's version and label, which show the collaborator's name", async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    let calls = 0;
    b.session.history.onChange(() => calls++);
    const v = a.session.history.create('by A');
    await tick(SEND_WINDOW_MS + 500);
    expect(calls).toBe(1);
    expect(b.session.history.list()[0]).toEqual({ ...v, author: 'Person A' });
    a.session.history.label(v.id, 'renamed by A');
    await tick(SEND_WINDOW_MS + 500);
    expect(calls).toBe(2);
    expect(b.session.history.list()[0]?.label).toBe('renamed by A');
    // Typing does not fire it.
    editor(a).setText('main.tex', doc('Typing.'));
    await tick(SEND_WINDOW_MS + 500);
    expect(calls).toBe(2);
    await closeAll(w);
  });

  it('a viewer in the room cannot name or restore, and sends no update', async () => {
    const w = await room(['a'], { viewers: ['v'] });
    const [a, v] = [by(w, 'a'), by(w, 'v')];
    const v1 = a.session.history.create('one');
    editor(a).setText('main.tex', doc('Later.'));
    await tick(SEND_WINDOW_MS + 500);
    w.hub.clearLog();
    const before = a.session.history.list();
    expect(() => v.session.history.create('nope')).toThrow(ReadOnlyProjectError);
    expect(() => v.session.history.label(v1.id, 'nope')).toThrow(ReadOnlyProjectError);
    expect(() => v.session.history.restore(v1.id)).toThrow(ReadOnlyProjectError);
    expect(() => v.session.history.restoreFile(v1.id, 'main.tex')).toThrow(ReadOnlyProjectError);
    await tick(SEND_WINDOW_MS + 500);
    const fromV = (await opened(roomKeys(await accessOf(a)), w.hub.sent(v.transport))).map((m) => m.type);
    expect(fromV).not.toContain('update');
    expect(v.crypto.signatures).toBe(0);
    expect(v.session.history.list()).toEqual(before);
    expect(v.session.document.readText('main.tex')).toBe(doc('Later.'));
    await closeAll(w);
  });
});

describe('review in a room (M4b)', () => {
  /** A tracked edit on `b`, made and recorded as its editor binding would. */
  const typed = (b: Browser, from: number, removedLength: number, inserted: string): void => {
    const d = editor(b);
    const before = beforeEdit(d.review.changes('main.tex'), from, removedLength);
    const removed = d.readText('main.tex').slice(from, from + removedLength);
    d.editText('main.tex', from, removedLength, inserted);
    d.review.record('main.tex', { from, removed, inserted, before }, b.account.name ?? b.account.email, Date.now());
  };
  const at = doc('Start.').indexOf('Start');

  it('a thread, a reply and an accepted suggestion reach the other sessions, as signed updates, with their authors', async () => {
    const w = await room(['a', 'b', 'c']);
    const [a, b, c] = [by(w, 'a'), by(w, 'b'), by(w, 'c')];
    let heard = 0;
    b.session.review.onChange(() => heard++);
    const t = a.session.review.startThread('main.tex', { from: at, to: at + 5 }, 'Start here?');
    await tick(SEND_WINDOW_MS + 500);
    expect(heard).toBeGreaterThan(0);
    expect(b.session.review.threads()).toEqual([t]);
    const r = b.session.review.reply(t.id, 'Yes.');
    expect(r.author).toBe('Person B');
    a.session.review.setTracking(true);
    await tick(SEND_WINDOW_MS + 500);
    expect(c.session.review.isTracking()).toBe(true);
    typed(c, at, 0, 'A good ');
    await tick(SEND_WINDOW_MS + 500);
    expect(a.session.review.changes()).toEqual([expect.objectContaining({ kind: 'insert', author: 'Person C', range: { from: at, to: at + 7 } })]);
    expect(a.session.review.acceptAll()).toBe(1);
    await tick(SEND_WINDOW_MS + 500);
    for (const s of [a, b, c]) {
      expect(s.session.document.readText('main.tex')).toBe(doc('A good Start.'));
      expect(s.session.review.changes()).toEqual([]);
      expect(s.session.review.threads()[0]?.messages.map((m) => [m.author, m.text])).toEqual([
        ['Person A', 'Start here?'],
        ['Person B', 'Yes.'],
      ]);
    }
    expect(fp(a)).toBe(fp(b));
    expect(fp(b)).toBe(fp(c));
    const fromA = (await opened(roomKeys(await accessOf(a)), w.hub.sent(a.transport))).map((m) => m.type);
    expect(fromA).toContain('update');
    await closeAll(w);
  });

  it("a rejection on one session changes the others' text; the saver uploads the review data", async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    a.session.review.setTracking(true);
    typed(a, at, 5, '');
    await tick(SEND_WINDOW_MS + 500);
    expect(b.session.document.readText('main.tex')).toBe(doc('.'));
    expect(b.session.review.rejectAll()).toBe(1);
    await tick(SEND_WINDOW_MS + 500);
    expect(a.session.document.readText('main.tex')).toBe(doc('Start.'));
    await tick(UPLOAD_DEBOUNCE_MS + AUTOSAVE_DEBOUNCE_MS + TAKEOVER_MS);
    // A comment alone, from either session, is uploaded too.
    const t = b.session.review.startThread('main.tex', { from: at, to: at + 5 }, 'Comment only.');
    await tick(SEND_WINDOW_MS + UPLOAD_DEBOUNCE_MS + AUTOSAVE_DEBOUNCE_MS + TAKEOVER_MS);
    const remote = await decodeProjectFile(a.ports, (await w.drive.download(w.remoteId)).bytes);
    const saved = a.ports.documents.decode(remote.state);
    expect(saved.review.isTracking()).toBe(true);
    expect(saved.readText('main.tex')).toBe(doc('Start.'));
    expect(saved.review.threads()).toEqual([t]);
    expect(fp(a)).toBe(fp(b));
    await closeAll(w);
  });

  it("a viewer in the room sees threads and suggestions, cannot change them, and sends no update", async () => {
    const w = await room(['a'], { viewers: ['v'] });
    const [a, v] = [by(w, 'a'), by(w, 'v')];
    a.session.review.setTracking(true);
    const t = a.session.review.startThread('main.tex', { from: at, to: at + 5 }, 'Owner.');
    typed(a, at, 0, 'A ');
    await tick(SEND_WINDOW_MS + 500);
    expect(v.session.review.threads()).toEqual(a.session.review.threads());
    expect(v.session.review.changes()).toEqual(a.session.review.changes());
    w.hub.clearLog();
    const id = v.session.review.changes()[0]?.id ?? '';
    expect(() => v.session.review.reply(t.id, 'nope')).toThrow(ReadOnlyProjectError);
    expect(() => v.session.review.startThread('main.tex', { from: 0, to: 1 }, 'nope')).toThrow(ReadOnlyProjectError);
    expect(() => v.session.review.setResolved(t.id, true)).toThrow(ReadOnlyProjectError);
    expect(() => v.session.review.setTracking(false)).toThrow(ReadOnlyProjectError);
    expect(() => v.session.review.accept(id)).toThrow(ReadOnlyProjectError);
    expect(() => v.session.review.rejectAll()).toThrow(ReadOnlyProjectError);
    await tick(SEND_WINDOW_MS + 500);
    const fromV = (await opened(roomKeys(await accessOf(a)), w.hub.sent(v.transport))).map((m) => m.type);
    expect(fromV).not.toContain('update');
    expect(v.crypto.signatures).toBe(0);
    expect(a.session.review.threads()[0]?.messages).toHaveLength(1);
    expect(a.session.review.changes()).toHaveLength(1);
    await closeAll(w);
  });
});

describe('compile choices in a room (M4d)', () => {
  it("one editor's compile choices stay on that device: the room, Drive and the other's compiles never see them", async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    const fingerprint = fp(a);
    a.session.setCompileChoices({ stopOnFirstError: true, draft: true });
    await tick(UPLOAD_DEBOUNCE_MS + SEND_WINDOW_MS + 1_000);
    // A's compile uses them, B's does not.
    const engine = (x: Browser) => x.compiler.runs.filter((r) => r.tool === 'pdflatex').at(-1)?.options;
    expect(engine(a)).toEqual({ haltOnError: true, draft: true });
    b.session.compileNow();
    await tick(2_000);
    expect(engine(b)).toEqual({ haltOnError: false, draft: false });
    expect(b.session.getCompileChoices()).toEqual({ stopOnFirstError: false, draft: false });
    expect((await b.store.load(b.session.id))?.compile).toEqual({ stopOnFirstError: false, draft: false });
    // Nothing went through the room or to Drive: the document is unchanged, and no update or upload carried them.
    expect(fp(a)).toBe(fingerprint);
    expect(fp(b)).toBe(fingerprint);
    expect(a.remote.uploads()).toBe(0);
    const fromA = (await opened(roomKeys(await accessOf(a)), w.hub.sent(a.transport))).map((m) => m.type);
    expect(fromA).not.toContain('update');
    expect((await a.store.load(a.session.id))?.compile).toEqual({ stopOnFirstError: true, draft: true });
    await closeAll(w);
  });
});

describe('references in a room (M4c)', () => {
  const thesis = { libraryId: FAKE_REFERENCE_LIBRARIES.user, collectionId: FAKE_REFERENCE_COLLECTIONS.thesis, format: 'bibtex' } as const;

  it('a link and a refresh reach the others as one update each; a collaborator without a key gets ReferenceAuthError and sends nothing', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    await a.refs.connect(FAKE_REFERENCE_KEYS.good, { remember: false });
    let heard = 0;
    b.session.references.onChange(() => heard++);
    w.hub.clearLog();
    await a.session.references.link('refs.bib', thesis, { library: 'Ada', collection: 'Thesis' });
    await tick(SEND_WINDOW_MS + 500);
    expect(heard).toBeGreaterThan(0);
    expect(b.session.references.links()).toEqual(a.session.references.links());
    expect(b.session.document.readText('refs.bib')).toBe(a.session.document.readText('refs.bib'));
    const updatesFromA = (await opened(roomKeys(await accessOf(a)), w.hub.sent(a.transport))).filter((m) => m.type === 'update');
    expect(updatesFromA).toHaveLength(1);
    expect(b.session.references.entries()).toHaveLength(4);

    // B has no key of its own: the port's error, as it is, and nothing goes out.
    w.references.changeLibrary();
    w.hub.clearLog();
    const before = w.references.requests;
    await expect(b.session.references.refresh('refs.bib')).rejects.toBeInstanceOf(ReferenceAuthError);
    expect(w.references.requests).toBe(before);
    await tick(SEND_WINDOW_MS + 500);
    expect((await opened(roomKeys(await accessOf(a)), w.hub.sent(b.transport))).map((m) => m.type)).not.toContain('update');

    // A refreshes: B sees the new text, as one update, while B goes on typing in another file.
    editor(b).createText('notes.tex', 'B types here.');
    await tick(SEND_WINDOW_MS + 500);
    w.hub.clearLog();
    expect((await a.session.references.refresh('refs.bib')).status).toBe('updated');
    await tick(SEND_WINDOW_MS + 500);
    expect(b.session.document.readText('refs.bib')).toContain('Added on another device');
    expect(b.session.document.readText('notes.tex')).toBe('B types here.');
    expect((await opened(roomKeys(await accessOf(a)), w.hub.sent(a.transport))).filter((m) => m.type === 'update')).toHaveLength(1);
    expect(b.session.references.entries()).toHaveLength(5);
    expect(fp(a)).toBe(fp(b));
    await closeAll(w);
  });

  it('a viewer in the room sees the link and the entries, and cannot link, refresh or unlink', async () => {
    const w = await room(['a'], { viewers: ['v'] });
    const [a, v] = [by(w, 'a'), by(w, 'v')];
    await a.refs.connect(FAKE_REFERENCE_KEYS.good, { remember: false });
    await v.refs.connect(FAKE_REFERENCE_KEYS.good, { remember: false });
    await a.session.references.link('refs.bib', thesis, { library: 'Ada', collection: 'Thesis' });
    await tick(SEND_WINDOW_MS + 500);
    expect(v.session.references.links().size).toBe(1);
    const before = w.references.requests;
    await expect(v.session.references.refresh('refs.bib')).rejects.toBeInstanceOf(ReadOnlyProjectError);
    await expect(v.session.references.link('x.bib', thesis, { library: 'Ada', collection: null })).rejects.toBeInstanceOf(ReadOnlyProjectError);
    expect(() => v.session.references.unlink('refs.bib')).toThrow(ReadOnlyProjectError);
    expect(w.references.requests).toBe(before);
    await closeAll(w);
  });
});

describe('project index (M4e)', () => {
  const scans = (b: Browser) => Object.fromEntries((b.session.index as SessionIndex).scanCounts());

  it('a label a collaborator types is offered here after the pause, without a compile; only that file is scanned, once', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    editor(a).createText('chapters/one.tex', '\\section{Habitat}\n');
    editor(a).createText('chapters/two.tex', 'two\n');
    await tick(SEND_WINDOW_MS + INDEX_DEBOUNCE_MS + 500);
    const before = scans(a);
    const runs = a.compiler.runs.length;
    let heard = 0;
    a.session.index.onChange(() => heard++);
    // B types, a keystroke at a time.
    const text = '\\label{sec:habitat}';
    for (const ch of text) {
      editor(b).editText('chapters/one.tex', b.session.document.readText('chapters/one.tex').length, 0, ch);
      await tick(50);
    }
    await tick(SEND_WINDOW_MS + INDEX_DEBOUNCE_MS + 100);
    expect(a.session.index.labels()).toEqual([{ path: 'chapters/one.tex', key: 'sec:habitat', line: 2, context: 'Habitat' }]);
    expect(heard).toBe(1);
    expect(scans(a)).toEqual({ ...before, 'chapters/one.tex': (before['chapters/one.tex'] ?? 0) + 1 });
    expect(a.compiler.runs.length).toBe(runs);
    await closeAll(w);
  });
});

// --- the chat in a room (M4i) ---

/** A session's chat document (internal): what a client made to send writes into. */
const chatOf = (b: Browser): ChatDocument => (b.session as unknown as { chatPart: { doc: ChatDocument } }).chatPart.doc;
/** A session's room counters (internal). */
const statsOf = (b: Browser) => (b.session as unknown as { collab: { stats: { unknownSigner: number; chatRefused: number; chatApplied: number } } }).collab.stats;
const chatTexts = (b: Browser) => b.session.chat.messages().map((m) => m.text);

/** A copy of a session's chat (the same history), whose next changes come out as updates. */
function chatCopy(b: Browser): { copy: ChatDocument; updates: Uint8Array[] } {
  const copy = new MemoryChatDocumentFactory().create();
  copy.applyUpdate(chatOf(b).encodeUpdateSince(copy.encodeStateVector()));
  const updates: Uint8Array[] = [];
  copy.onUpdate((u) => updates.push(u.slice()));
  return { copy, updates };
}

/** The chat messages of the project file in Drive now. */
async function savedChat(w: World, b: Browser): Promise<string[]> {
  const bytes = w.drive.file(w.remoteId)?.bytes ?? new Uint8Array();
  const content = await decodeProjectFile(b.ports, bytes);
  if (!content.chat) return [];
  const saved = new MemoryChatDocumentFactory().decode(content.chat);
  const texts = saved.messages().map((m) => m.text);
  saved.destroy();
  return texts;
}

describe('the chat in a room (M4i)', () => {
  it('a message posted in one session reaches the others at once, with its author; a viewer reads it', async () => {
    const w = await room(['a', 'b'], { viewers: ['v'] });
    const [a, b, v] = [by(w, 'a'), by(w, 'b'), by(w, 'v')];
    a.session.chat.post('Hello from A');
    await tick(SEND_WINDOW_MS + 50);
    for (const x of [b, v]) {
      expect(x.session.chat.messages()).toEqual(a.session.chat.messages());
      expect(x.session.chat.messages()[0]?.author).toEqual({ id: 'a@example.test', name: 'Person A' });
    }
    expect(b.session.chat.unread()).toBe(1);
    expect(a.session.chat.unread()).toBe(0);
    // Chat is not content: nobody's files changed.
    expect(fp(b)).toBe(fp(a));
    await closeAll(w);
  });

  it('Review Focus 1: two editors post at the same moment while a third is offline; back, all three end with the same messages in the same order', async () => {
    const w = await room(['a', 'b', 'c']);
    const [a, b, c] = [by(w, 'a'), by(w, 'b'), by(w, 'c')];
    // Only the room carries the chat here.
    w.drive.pause();
    w.hub.disconnect(c.transport);
    await tick(1_000);
    c.session.chat.post('C, offline');
    a.session.chat.post('A, at the same moment');
    b.session.chat.post('B, at the same moment');
    await tick(30_000);
    expect(chatTexts(a)).toHaveLength(2);
    expect(b.session.chat.messages()).toEqual(a.session.chat.messages());
    expect(chatTexts(c)).toEqual(['C, offline']);
    w.hub.reconnect(c.transport);
    await tick(ANSWER_WAIT_MS + ANNOUNCE_MS + GAP_MS + 5_000);
    const list = a.session.chat.messages();
    expect(list).toHaveLength(3);
    expect(new Set(list.map((m) => m.id)).size).toBe(3);
    expect(b.session.chat.messages()).toEqual(list);
    expect(c.session.chat.messages()).toEqual(list);
    // Equal times are ordered by id, the same everywhere.
    const same = list.filter((m) => m.text.endsWith('same moment'));
    expect(same[0]?.at).toBe(same[1]?.at);
    expect((same[0]?.id ?? '') < (same[1]?.id ?? '')).toBe(true);
    w.drive.resume();
    await closeAll(w);
  });

  it('what someone wrote offline, before the last message read, counts as unread when it arrives with the pane closed (chat cx5)', async () => {
    const w = await room(['a', 'b', 'c']);
    const [a, b, c] = [by(w, 'a'), by(w, 'b'), by(w, 'c')];
    w.drive.pause();
    w.hub.disconnect(c.transport);
    await tick(1_000);
    c.session.chat.post('C, offline');
    await tick(1_000);
    a.session.chat.post('A, after it');
    await tick(SEND_WINDOW_MS + 50);
    b.session.chat.markRead();
    expect(b.session.chat.unread()).toBe(0);
    w.hub.reconnect(c.transport);
    await tick(ANSWER_WAIT_MS + ANNOUNCE_MS + GAP_MS + 5_000);
    expect(chatTexts(b)).toEqual(['C, offline', 'A, after it']);
    expect(b.session.chat.unread()).toBe(1);
    b.session.chat.markRead();
    expect(b.session.chat.unread()).toBe(0);
    w.drive.resume();
    await closeAll(w);
  });

  it('Review Focus 2: a viewer whose client is made to send a chat message changes nothing on any other client, nor the saved file', async () => {
    const w = await room(['a', 'b'], { viewers: ['v'] });
    const [a, b, v] = [by(w, 'a'), by(w, 'b'), by(w, 'v')];
    a.session.chat.post('Before');
    await tick(SEND_WINDOW_MS + 50);
    // Through the session: refused before anything is written.
    expect(() => v.session.chat.post('typed by the viewer')).toThrow(ReadOnlyProjectError);
    // Through its chat document: the room does not send a viewer's change.
    w.hub.clearLog();
    chatOf(v).post({ id: 'v-doc', author: { id: 'v@example.test', name: 'Person V' }, at: Date.now(), text: 'FORCED through the document', editedAt: null });
    await tick(SEND_WINDOW_MS + 50);
    expect(w.hub.sent(v.transport).length).toBe(0);
    // Sealed and signed by the viewer's device key, as a modified client would.
    const { copy, updates } = chatCopy(v);
    copy.post({ id: 'v-frame', author: { id: 'v@example.test', name: 'Person V' }, at: Date.now(), text: 'FORCED through a frame', editedAt: null });
    const keys = roomKeys(await accessOf(a));
    const before = [statsOf(a).unknownSigner, statsOf(b).unknownSigner];
    const frames = await sealMessage(v.crypto, keys, sid(v), 9_999, { type: 'chat-update', seq: 1, replyTo: null, updates }, { signerKey: await v.crypto.deviceKey() });
    for (const f of frames) w.hub.inject(keys.roomId, f);
    await tick(1_000);
    for (const x of [a, b]) expect(chatTexts(x)).toEqual(['Before']);
    expect([statsOf(a).unknownSigner, statsOf(b).unknownSigner]).toEqual([(before[0] ?? 0) + 1, (before[1] ?? 0) + 1]);
    // The saver writes the file (a change to make it upload): the forced messages are not in it.
    editor(a).setText('main.tex', doc('After the attempt.'));
    await tick(SEND_WINDOW_MS + AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + 2_000);
    for (const x of [a, b]) await x.session.syncNow();
    expect(await savedChat(w, a)).toEqual(['Before']);
    copy.destroy();
    await closeAll(w);
  });

  it("only the author edits a message, any editor removes one; an editor's update that edits another's message is ignored by every client", async () => {
    const w = await room(['a', 'b', 'c']);
    const [a, b, c] = [by(w, 'a'), by(w, 'b'), by(w, 'c')];
    a.session.chat.post('By A');
    await tick(SEND_WINDOW_MS + 50);
    const id = a.session.chat.messages()[0]?.id ?? '';
    expect(() => b.session.chat.edit(id, 'B edits A')).toThrow(NotOwnMessageError);
    // B's client made to edit A's message anyway: a version authored "A", signed by B's listed key.
    const { copy, updates } = chatCopy(b);
    copy.edit(id, 'FORGED by B', Date.now());
    expect(updates).toHaveLength(1);
    const keys = roomKeys(await accessOf(a));
    const frames = await sealMessage(b.crypto, keys, 'e'.repeat(32), 1, { type: 'chat-update', seq: 5, replyTo: null, updates }, { signerKey: await b.crypto.deviceKey() });
    for (const f of frames) w.hub.inject(keys.roomId, f);
    await tick(1_000);
    for (const x of [a, c]) {
      expect(chatTexts(x)).toEqual(['By A']);
      expect(statsOf(x).chatRefused).toBe(1);
    }
    // The author's own edit goes through; B removes the message (any editor may), and it is gone everywhere.
    a.session.chat.edit(id, 'By A, edited');
    await tick(SEND_WINDOW_MS + 50);
    for (const x of [b, c]) expect(chatTexts(x)).toEqual(['By A, edited']);
    b.session.chat.remove(id);
    await tick(SEND_WINDOW_MS + 50);
    for (const x of [a, b, c]) expect(x.session.chat.messages()).toEqual([]);
    copy.destroy();
    await closeAll(w);
  });

  it('limits on receipt: what a client made to break them sends is hidden by every client alike', async () => {
    const w = await room(['a', 'b', 'c']);
    const [a, b, c] = [by(w, 'a'), by(w, 'b'), by(w, 'c')];
    const me = { id: 'b@example.test', name: 'Person B' };
    const now = Date.now();
    // Straight into B's chat document, past the session's checks: 35 in a minute, one too long, one empty.
    for (let i = 0; i < 35; i++) chatOf(b).post({ id: `b-${String(i).padStart(2, '0')}`, author: me, at: now + i, text: `burst ${i}`, editedAt: null });
    chatOf(b).post({ id: 'b-long', author: me, at: now - 10, text: 'x'.repeat(10_001), editedAt: null });
    chatOf(b).post({ id: 'b-empty', author: me, at: now - 5, text: '  ', editedAt: null });
    await tick(SEND_WINDOW_MS + 1_000);
    const list = b.session.chat.messages();
    expect(list.map((m) => m.id)).toEqual(Array.from({ length: 30 }, (_, i) => `b-${String(i).padStart(2, '0')}`));
    expect(a.session.chat.messages()).toEqual(list);
    expect(c.session.chat.messages()).toEqual(list);
    await closeAll(w);
  });

  it('offline: a message posted while the room is unreachable is kept, and sent when the room is back', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    w.hub.relayDown(0);
    w.hub.relayDown(1);
    await tick(10);
    expect(a.session.getCollabState()).toEqual({ status: 'unreachable', reason: 'no-relay' });
    a.session.chat.post('Written while unreachable');
    await tick(5_000);
    expect(chatTexts(a)).toEqual(['Written while unreachable']);
    expect(chatTexts(b)).toEqual([]);
    w.hub.relayUp(0);
    w.hub.relayUp(1);
    await tick(ANSWER_WAIT_MS + ANNOUNCE_MS + GAP_MS + 2_000);
    expect(chatTexts(b)).toEqual(['Written while unreachable']);
    w.drive.resume();
    await closeAll(w);
  });

  it('a message written while the sign-in window is open reaches the others, and so do the later ones (chat cx1, cx2, cx4)', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    // Only the room carries the chat here.
    w.drive.pause();
    a.auth.expire();
    a.auth.holdNextSignIn();
    const signingIn = a.auth.signIn();
    expect(a.auth.getState()).toEqual({ status: 'signing-in' });
    a.session.chat.post('during');
    await tick(SEND_WINDOW_MS + 50);
    expect(statsOf(b).chatRefused).toBe(0);
    expect(chatTexts(b)).toEqual(['during']);
    expect(b.session.chat.messages()[0]?.author.id).toBe('a@example.test');
    a.auth.pendingSignIn?.grant();
    await signingIn;
    a.session.chat.post('after');
    await tick(SEND_WINDOW_MS + 50);
    expect(chatTexts(b)).toEqual(['during', 'after']);
    expect(b.session.chat.messages()[1]?.author).toEqual({ id: 'a@example.test', name: 'Person A' });
    // Its own to its writer: never unread, and still editable.
    expect(a.session.chat.unread()).toBe(0);
    a.session.chat.edit(a.session.chat.messages()[0]?.id ?? '', 'during, edited');
    await tick(SEND_WINDOW_MS + 50);
    expect(chatTexts(b)).toEqual(['during, edited', 'after']);
    expect(statsOf(b).chatRefused).toBe(0);
    w.drive.resume();
    await closeAll(w);
  });

  it('a message written after a sign-out in another tab reaches the others (chat cx1)', async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    await a.auth.signOut();
    a.session.chat.post('signed out');
    await tick(SEND_WINDOW_MS + 50);
    expect(chatTexts(b)).toEqual(['signed out']);
    expect(b.session.chat.messages()[0]?.author).toEqual({ id: 'a@example.test', name: 'a@example.test' });
    expect(statsOf(b).chatRefused).toBe(0);
    w.drive.resume();
    await closeAll(w);
  });

  it("another account on a device whose key is listed writes under the key's email, with its own name, and is not refused (chat cx3)", async () => {
    const w = await room(['a', 'b']);
    const [a, b] = [by(w, 'a'), by(w, 'b')];
    w.drive.pause();
    a.auth.grant({ email: 'x@example.test', name: 'Person X' });
    a.session.chat.post('from X');
    await tick(SEND_WINDOW_MS + 50);
    expect(statsOf(b).chatRefused).toBe(0);
    expect(b.session.chat.messages().map((m) => [m.text, m.author])).toEqual([['from X', { id: 'a@example.test', name: 'Person X' }]]);
    w.drive.resume();
    await closeAll(w);
  });

  it('with no account and a key the list does not have, a post is refused and nothing is written; signed in, it is written under the account (chat cx1)', async () => {
    const w = await room(['a']);
    const b = makeBrowser(w, 'b');
    await b.auth.signOut();
    b.session = await b.app.openProject(await b.app.openRemoteProject(w.remoteId));
    watch(b);
    await settle(w);
    expect(b.session.getRole()).toBe('editor');
    expect((await accessOf(b)).editors.map((e) => e.email)).toEqual(['a@example.test']);
    let refused: unknown = null;
    try {
      b.session.chat.post('who?');
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({ reason: 'no-author' });
    expect(chatTexts(b)).toEqual([]);
    expect(b.session.chat.canPost()).toBe(true);
    b.auth.grant();
    b.session.chat.post('me');
    expect(b.session.chat.messages().map((m) => [m.text, m.author.id])).toEqual([['me', 'b@example.test']]);
    await closeAll(w);
  });

  it("authorId is what a post writes: the listed key's email whatever the account, the account's, '' in a project of one's own, null when none can be given", async () => {
    const w = await room(['a', 'b']);
    const a = by(w, 'a');
    expect(a.session.chat.authorId()).toBe('a@example.test');
    a.auth.grant({ email: 'x@example.test', name: 'Person X' });
    expect(a.session.chat.authorId()).toBe('a@example.test');
    await a.auth.signOut();
    expect(a.session.chat.authorId()).toBe('a@example.test');
    const c = makeBrowser(w, 'c');
    await c.auth.signOut();
    c.session = await c.app.openProject(await c.app.openRemoteProject(w.remoteId));
    watch(c);
    await settle(w);
    expect(c.session.chat.authorId()).toBeNull();
    const own = await c.app.openProject(await c.app.createProject('Not shared'));
    expect(own.chat.authorId()).toBe('');
    c.auth.grant({ email: 'C@Example.test', name: null });
    expect(own.chat.authorId()).toBe('c@example.test');
    await own.close();
    await closeAll(w);
  });

  it('a chat-only change is saved by the elected saver alone; the others become synced from `saved`', async () => {
    const w = await room(['a', 'b', 'c']);
    const savers = saverOf(w);
    expect(savers).toHaveLength(1);
    const writer = w.browsers.find((x) => !savers.includes(x)) ?? by(w, 'b');
    writer.session.chat.post('Only chat changed');
    await tick(SEND_WINDOW_MS + AUTOSAVE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + 2_000);
    expect(w.browsers.filter((x) => x.remote.uploads() > 0).map((x) => x.name)).toEqual(savers.map((x) => x.name));
    for (const x of w.browsers) {
      expect(x.session.getSyncState().status).toBe('synced');
      expect(x.remote.downloads()).toBe(0);
    }
    expect(await savedChat(w, writer)).toEqual(['Only chat changed']);
    await closeAll(w);
  });
});
