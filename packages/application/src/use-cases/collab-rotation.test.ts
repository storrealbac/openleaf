// The room's rotation after a removal, step by step (formal review,
// collab-room-rotation): the rotation's upload and the others' Drive reads are
// held, refused or failed, relays go down, sessions close half-way. Several
// simulated browsers, each with its own ports, sharing one Drive stand-in and
// one MemoryRelayHub.
import { withProjectsTrashed, type ProjectAccess } from '@core/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, CollabState, Ports, ProjectSession } from '../index';
import type { Account } from '../shared/ports/auth';
import { RemoteNetworkError, RemoteNotFoundError, type RemoteProjectMeta, type RemoteProjectStorePort } from '../shared/ports/remote-store';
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
  inMemoryPorts,
  FakeReferenceService,
  FakeReferenceSource,
  type MemoryCollabTransport,
  type MemoryProjectDocument,
} from '../testing/index';
import { ANNOUNCE_MS, ANSWER_WAIT_MS, HOLD_AFTER_READ_MS, HOLD_BYTES, HOLD_MS, MOVED_CLOSE_MS, MOVED_RETRY_MS, SEND_WINDOW_MS, openFrame, parseInner, roomKeys, sealMessage, type Message } from '../features/collab/collab';
import { createApp } from './create-app';
import { CLOSE_ANSWER_MS } from './project-session';
import { decodeProjectFile } from '../shared/project-storage/project-file';
import { NETWORK_RETRY_MS, REMOTE_CHECK_MS, TAKEOVER_MS, UPLOAD_DEBOUNCE_MS, contentFingerprint } from '../features/drive-sync/sync';

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const deferred = () => {
  let release: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};
const doc = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

/** One account's view of the shared Drive stand-in, with its own write delay (fake timers) and held or failed answers. */
class AccountRemote implements RemoteProjectStorePort {
  canEdit = true;
  revoked = false;
  /** Uploads answer after this long: the write lands in Drive at the end of it. */
  updateDelayMs = 0;
  /** Uploads wait for this before they reach Drive. */
  beforeUpdate: Promise<void> | null = null;
  /** Uploads that reached Drive answer only after this. */
  updateAnswer: Promise<void> | null = null;
  /** The next upload reaches Drive and its answer is lost on the way back. */
  loseAnswer = false;
  /** Uploads end with this error, and nothing reaches Drive. */
  updateError: Error | null = null;
  /** Downloads answer only after this. */
  beforeDownload: Promise<void> | null = null;
  /** Downloads end with this error. */
  downloadError: Error | null = null;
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
    if (this.revoked) return [];
    const metas = await this.drive.list();
    return metas.map((m) => this.view(m));
  }

  async download(remoteId: string) {
    this.check('download', false);
    if (this.beforeDownload) await this.beforeDownload;
    if (this.downloadError) {
      this.ops.push('download:failed');
      throw this.downloadError;
    }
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
    if (this.updateDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.updateDelayMs));
    if (this.beforeUpdate) await this.beforeUpdate;
    if (this.updateError) {
      this.ops.push('update:failed');
      throw this.updateError;
    }
    const r = await this.drive.update(remoteId, bytes, expectedRevision);
    this.ops.push(r.saved ? 'update:ok' : 'update:stale');
    if (this.updateAnswer) await this.updateAnswer;
    if (this.loseAnswer) {
      this.loseAnswer = false;
      throw new RemoteNetworkError('the answer was lost');
    }
    return { saved: r.saved, meta: this.view(r.meta) };
  }

  async rename(remoteId: string, name: string) {
    this.check('rename', true);
    return this.view(await this.drive.rename(remoteId, name));
  }

  async trash(remoteId: string) {
    this.check('trash', true);
    await this.drive.trash(remoteId);
  }
}

interface Browser {
  name: string;
  account: Account;
  crypto: FakeCrypto;
  remote: AccountRemote;
  sharing: FakeSharing;
  transport: MemoryCollabTransport;
  store: MemoryProjectStore;
  ports: Ports;
  app: App;
  session: ProjectSession;
  states: CollabState[];
}

interface World {
  hub: MemoryRelayHub;
  drive: MemoryRemoteStore;
  references: FakeReferenceService;
  remoteId: string;
  browsers: Browser[];
}

function makeBrowser(w: World, name: string): Browser {
  const account: Account = { email: `${name}@example.test`, name: `Person ${name.toUpperCase()}` };
  const crypto = new FakeCrypto();
  const remote = new AccountRemote(w.drive);
  const transport = w.hub.transport(name);
  const store = new MemoryProjectStore();
  const sharing = new FakeSharing({ account });
  let n = 0;
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler: new FakeCompiler({ delayMs: 10 }),
    store,
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto,
    auth: new FakeAuth({ signedIn: true, account, tokenPrefix: `${name}-token-` }),
    remote,
    transport,
    sharing,
    references: new FakeReferenceSource({ service: w.references }),
    newId: () => `${name}-${++n}`,
    now: () => Date.now(),
  };
  const b = { name, account, crypto, remote, sharing, transport, store, ports, app: createApp(ports), states: [] } as unknown as Browser;
  w.browsers.push(b);
  return b;
}

function watch(b: Browser): void {
  b.session.setAutoCompile(false);
  b.session.onCollabState((s) => b.states.push(s));
}

const editor = (b: Browser) => b.session.document as MemoryProjectDocument;
const fp = (b: Browser) => contentFingerprint(b.session.document);
const live = (b: Browser) => b.session.getCollabState().status === 'live';

async function accessOf(b: Browser): Promise<ProjectAccess> {
  const a = (await b.store.load(b.session.id))?.access;
  if (!a) throw new Error(`${b.name} has no access list`);
  return a;
}

/** An update that would set main.tex to `text` on `target` (newer than what it holds), made from a copy of `from`. */
function forgedUpdate(from: Browser, target: Browser, text: string): Message {
  const copy = from.ports.documents.decode(from.session.document.encode()) as MemoryProjectDocument;
  copy.setText('main.tex', text);
  const update = copy.updateSince(target.session.document.stateVector());
  copy.destroy();
  return { type: 'update', seq: 99, replyTo: null, updates: [update] };
}

/** The file in Drive, opened. */
async function driveFile(w: World, b: Browser) {
  const { bytes } = await w.drive.download(w.remoteId);
  return decodeProjectFile(b.ports, bytes);
}

/** The epoch of the access list in Drive. */
const driveEpoch = async (w: World, b: Browser): Promise<number> => (await driveFile(w, b)).access?.epoch ?? 0;

/** The main.tex text of the file in Drive. */
async function driveText(w: World, b: Browser): Promise<string | null> {
  const content = await driveFile(w, b);
  const d = b.ports.documents.decode(content.state);
  try {
    return d.readText('main.tex');
  } finally {
    d.destroy();
  }
}

/** The main.tex text of the browser's stored record. */
async function storedText(b: Browser): Promise<string | null> {
  const stored = await b.store.load(b.session.id);
  if (!stored) return null;
  const d = b.ports.documents.decode(stored.state);
  try {
    return d.readText('main.tex');
  } finally {
    d.destroy();
  }
}

/** Seals a message as `from`'s device and puts its frames in a room, as from a socket no transport owns. */
async function inject(w: World, from: Browser, access: ProjectAccess, message: Message): Promise<void> {
  const frames = await sealMessage(from.crypto, roomKeys(access), 'c'.repeat(32), 1, message, { signerKey: await from.crypto.deviceKey() });
  for (const f of frames) w.hub.inject(access.roomId, f);
}

async function closeAll(w: World): Promise<void> {
  for (const x of w.browsers) await x.session.close();
  await tick(0);
}

/** Every frame of b is being sealed for as long as the test says: until the returned function is called. */
function holdSealing(b: Browser): () => void {
  const sealing = deferred();
  const encrypt = b.crypto.encrypt.bind(b.crypto);
  b.crypto.encrypt = async (...args: Parameters<FakeCrypto['encrypt']>) => {
    await sealing.promise;
    return encrypt(...args);
  };
  return sealing.release;
}

/** Once the owner removes someone, that person's account is refused by Drive (as Drive does). */
function refuseOnRemove(owner: Browser, removed: Browser): void {
  owner.sharing.remove = ((remove) => async (remoteId: string, personId: string) => {
    await remove(remoteId, personId);
    removed.remote.revoked = true;
  })(owner.sharing.remove.bind(owner.sharing));
}

/** Two editors, the saver and the one who stands by, and c, whom one of the two removes. */
async function twoAndCarol() {
  const w = await room(['b', 'c']);
  const [a, b, c] = w.browsers as [Browser, Browser, Browser];
  // c cannot save: one of a and b is the saver.
  (c.ports.auth as FakeAuth).expire();
  await tick(1_000);
  const s = a.session.getCollabState();
  const [saver, standby] = s.status === 'live' && s.saver === 'me' ? [a, b] : [b, a];
  return { w, c, saver, standby };
}

/** Owner a (sharing on) and the editors named, settled: everyone listed and in room 1. */
async function room(names: readonly string[] = ['b', 'c']): Promise<World> {
  const w: World = { hub: new MemoryRelayHub(), drive: new MemoryRemoteStore(), references: new FakeReferenceService(), remoteId: '', browsers: [] };
  const a = makeBrowser(w, 'a');
  a.session = await a.app.openProject(await a.app.createProject('Paper'));
  watch(a);
  editor(a).setText('main.tex', doc('Start.'));
  await a.session.linkToRemote();
  await a.session.enableSharing();
  w.remoteId = w.drive.files()[0]?.meta.remoteId ?? '';
  for (const name of names) {
    const b = makeBrowser(w, name);
    b.session = await b.app.openProject(await b.app.openRemoteProject(w.remoteId));
    watch(b);
  }
  await tick(ANSWER_WAIT_MS + 1_000);
  for (const b of w.browsers) await b.session.syncNow();
  await tick(ANNOUNCE_MS + 1_000);
  w.hub.clearLog();
  return w;
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('rotation after a removal while another editor registers its key (cx6)', () => {
  it("the owner's rotation is refused by d's registration, which landed first; d still leaves the old room long before its 60 s check, and nothing the removed person sends is applied by d or saved", async () => {
    const w = await room();
    const [a, , c] = w.browsers as [Browser, Browser, Browser];
    await a.session.invite('b@example.test', 'editor');
    const carol = await a.session.invite('c@example.test', 'editor');
    await a.session.invite('d@example.test', 'editor');
    const old = await accessOf(a);

    // d opens the project on a device whose key is not listed: it joins room 1, and its registration takes a second to reach Drive.
    const d = makeBrowser(w, 'd');
    d.remote.updateDelayMs = 1_000;
    d.session = await d.app.openProject(await d.app.openRemoteProject(w.remoteId));
    watch(d);
    const opened = Date.now();
    for (let i = 0; i < 5 && !live(d); i++) await tick(100);
    expect(d.transport.rooms()).toEqual([old.roomId]);
    expect((await accessOf(a)).editors.map((e) => e.email)).not.toContain('d@example.test');

    // The owner removes c while d's registration is on its way. The owner's write takes two seconds, so d's lands
    // first: the rotation's upload is refused, its pull merges d's key, and the merged list is written again.
    a.remote.updateDelayMs = 2_000;
    refuseOnRemove(a, c);
    const removal = a.session.removePerson(carol.id);
    await tick(5_000);
    await removal;
    expect(a.remote.ops).toContain('update:stale');
    // d's registration was written as it was, not refused.
    expect(d.remote.ops.slice(0, 2)).toEqual(['download:ok', 'update:ok']);
    const next = await accessOf(a);
    expect(next.epoch).toBe(2);
    expect(next.roomId).not.toBe(old.roomId);
    expect(next.editors.map((e) => e.email).sort()).toEqual(['a@example.test', 'b@example.test', 'd@example.test']);
    expect(a.transport.rooms()).toEqual([next.roomId]);

    // Three seconds later d has left room 1 for the new room.
    await tick(3_000);
    expect(d.transport.rooms()).toEqual([next.roomId]);

    // What c sends into room 1 now is applied by no one who stays, and never reaches Drive.
    const before = fp(d);
    await inject(w, c, old, forgedUpdate(c, d, doc('FORGED BY C')));
    await tick(SEND_WINDOW_MS + 1_000);
    expect(d.session.document.readText('main.tex')).not.toBe(doc('FORGED BY C'));
    expect(fp(d)).toBe(before);
    await d.session.syncNow();
    expect(await driveText(w, a)).not.toBe(doc('FORGED BY C'));
    // All of it within d's first periodic Drive check.
    expect(Date.now() - opened).toBeLessThan(REMOTE_CHECK_MS);

    await closeAll(w);
  });
});

describe('the rotating editor and the removed key (cx1, cx2, cx3)', () => {
  it('while the rotation is in Drive and its answer still on the way, what the removed person signs is not applied by the owner, not carried to the new room and not saved', async () => {
    const w = await room(['c']);
    const [a, c] = w.browsers as [Browser, Browser];
    const carol = await a.session.invite('c@example.test', 'editor');
    await a.session.invite('d@example.test', 'editor');
    const old = await accessOf(a);
    refuseOnRemove(a, c);
    const answer = deferred();
    a.remote.updateAnswer = answer.promise;
    const removal = a.session.removePerson(carol.id);
    await tick(100);
    // The rotation is in Drive; the owner does not know it yet and is still in the old room.
    expect(await driveEpoch(w, a)).toBe(2);
    expect(a.transport.rooms()).toEqual([old.roomId]);
    const before = fp(a);
    await inject(w, c, old, forgedUpdate(c, a, doc('FORGED BY C')));
    await tick(100);
    expect(a.session.document.readText('main.tex')).toBe(doc('Start.'));
    expect(fp(a)).toBe(before);

    a.remote.updateAnswer = null;
    answer.release();
    await removal;
    await tick(1_000);
    const next = await accessOf(a);
    expect(a.transport.rooms()).toEqual([next.roomId]);
    // Someone who joins the new room, and the file in Drive after the owner's next save, hold nothing of it.
    const d = makeBrowser(w, 'd');
    d.session = await d.app.openProject(await d.app.openRemoteProject(w.remoteId));
    watch(d);
    await tick(ANSWER_WAIT_MS + ANNOUNCE_MS);
    editor(a).setText('main.tex', doc('After the removal.'));
    await tick(SEND_WINDOW_MS + 100);
    expect(d.session.document.readText('main.tex')).toBe(doc('After the removal.'));
    await d.session.close();
    await tick(1_000);
    await a.session.syncNow();
    expect(await driveText(w, a)).toBe(doc('After the removal.'));
    await closeAll(w);
  });

  it('a rotation that Drive refuses leaves the key trusted again, with what it signed meanwhile; the next try withdraws the trust again', async () => {
    const w = await room(['c']);
    const [a, c] = w.browsers as [Browser, Browser];
    const carol = await a.session.invite('c@example.test', 'editor');
    const old = await accessOf(a);
    // c cannot save, so the owner is the one who does and its next try uploads.
    (c.ports.auth as FakeAuth).expire();
    await tick(1_000);
    refuseOnRemove(a, c);
    let gate = deferred();
    a.remote.beforeUpdate = gate.promise;
    a.remote.updateError = new Error('Drive is not answering');
    const removal = a.session.removePerson(carol.id).then(
      () => 'removed',
      (e: unknown) => String(e),
    );
    await tick(100);
    // The upload is on its way: nothing c writes now is applied.
    editor(c).setText('main.tex', doc('Typed by c during the first try.'));
    await tick(SEND_WINDOW_MS + 100);
    expect(a.session.document.readText('main.tex')).toBe(doc('Start.'));
    // It failed: c is an editor of the room again, and nothing it wrote is missing.
    gate.release();
    expect(await removal).toContain('Drive is not answering');
    await tick(1_000);
    expect(a.transport.rooms()).toEqual([old.roomId]);
    expect(a.session.document.readText('main.tex')).toBe(doc('Typed by c during the first try.'));

    // The sync tries again: from then on nothing c writes is applied, also once Drive has taken it.
    gate = deferred();
    a.remote.beforeUpdate = gate.promise;
    a.remote.updateError = null;
    const again = a.session.syncNow();
    await tick(100);
    editor(c).setText('main.tex', doc('Typed by c during the second try.'));
    await tick(SEND_WINDOW_MS + 100);
    expect(a.session.document.readText('main.tex')).toBe(doc('Typed by c during the first try.'));
    a.remote.beforeUpdate = null;
    gate.release();
    await again;
    await tick(1_000);
    expect(await driveEpoch(w, a)).toBe(2);
    expect(a.transport.rooms()).toEqual([(await accessOf(a)).roomId]);
    expect(a.session.document.readText('main.tex')).toBe(doc('Typed by c during the first try.'));
    expect(await driveText(w, a)).toBe(doc('Typed by c during the first try.'));
    await closeAll(w);
  });
});

describe('a remaining editor between `moved` and its read of Drive (cx11)', () => {
  /** The text of a file in a browser's document, or null without the file. */
  const textOf = (b: Browser, path: string): string | null => (b.session.document.listFiles().has(path) ? b.session.document.readText(path) : null);

  /**
   * Owner a removes c; `moved` reached b and d, whose reads of Drive are set up by `reads`. Then d, who stays, writes
   * d.tex in the old room, and c forges main.tex there.
   */
  async function afterMoved(reads: (b: Browser, d: Browser) => void) {
    const w = await room(['b', 'c', 'd']);
    const [a, b, c, d] = w.browsers as [Browser, Browser, Browser, Browser];
    const carol = await a.session.invite('c@example.test', 'editor');
    const old = await accessOf(a);
    refuseOnRemove(a, c);
    reads(b, d);
    await a.session.removePerson(carol.id);
    await tick(100);
    const next = await accessOf(a);
    expect(a.transport.rooms()).toEqual([next.roomId]);
    expect(b.transport.rooms()).toEqual([old.roomId]);
    expect(d.transport.rooms()).toEqual([old.roomId]);
    d.session.document.createText('d.tex', 'from d\n');
    await tick(SEND_WINDOW_MS + 100);
    // d is cut off: what it sent into the old room is all that b can have of it.
    w.hub.disconnect(d.transport);
    await inject(w, c, old, forgedUpdate(c, b, doc('FORGED BY C')));
    await tick(100);
    expect(b.transport.rooms()).toEqual([old.roomId]);
    return { w, a, b, c, d, old, next };
  }

  it('what the removed person signs meanwhile is neither applied nor saved; what an editor who stays wrote is', async () => {
    const gate = deferred();
    const { w, a, b, next } = await afterMoved((x, y) => {
      x.remote.beforeDownload = gate.promise;
      y.remote.beforeDownload = new Promise(() => {});
    });
    expect(textOf(b, 'main.tex')).toBe(doc('Start.'));
    gate.release();
    await tick(1_000);
    expect(b.transport.rooms()).toEqual([next.roomId]);
    expect(textOf(b, 'main.tex')).toBe(doc('Start.'));
    expect(textOf(b, 'd.tex')).toBe('from d\n');
    // Everyone left, and the file in Drive, end with d's text and without c's.
    await tick(UPLOAD_DEBOUNCE_MS + TAKEOVER_MS + ANNOUNCE_MS);
    expect(textOf(a, 'd.tex')).toBe('from d\n');
    expect(textOf(a, 'main.tex')).toBe(doc('Start.'));
    expect(await driveText(w, a)).toBe(doc('Start.'));
    const file = b.ports.documents.decode((await driveFile(w, b)).state);
    expect(file.readText('d.tex')).toBe('from d\n');
    file.destroy();
    await closeAll(w);
  });

  it('a read of Drive that fails ends the wait shortly after: the updates are applied as before', async () => {
    const { w, b, old } = await afterMoved((x, y) => {
      x.remote.downloadError = new RemoteNetworkError('no network');
      y.remote.beforeDownload = new Promise(() => {});
    });
    expect([textOf(b, 'main.tex'), textOf(b, 'd.tex')]).toEqual([doc('Start.'), null]);
    expect(b.remote.ops).toContain('download:failed');
    await tick(HOLD_AFTER_READ_MS);
    expect(b.transport.rooms()).toEqual([old.roomId]);
    expect([textOf(b, 'main.tex'), textOf(b, 'd.tex')]).toEqual([doc('FORGED BY C'), 'from d\n']);
    await closeAll(w);
  });

  it('a read of Drive that never answers ends the wait too, and `moved` sent again does not start it again at once', async () => {
    const { w, b, c, old } = await afterMoved((x, y) => {
      x.remote.beforeDownload = new Promise(() => {});
      y.remote.beforeDownload = new Promise(() => {});
    });
    expect([textOf(b, 'main.tex'), textOf(b, 'd.tex')]).toEqual([doc('Start.'), null]);
    await tick(HOLD_MS);
    expect([textOf(b, 'main.tex'), textOf(b, 'd.tex')]).toEqual([doc('FORGED BY C'), 'from d\n']);
    // A `moved` every half minute would otherwise stop the room for good.
    await inject(w, c, old, { type: 'moved', epoch: 9 });
    await inject(w, c, old, forgedUpdate(c, b, doc('SECOND')));
    await tick(100);
    expect(textOf(b, 'main.tex')).toBe(doc('SECOND'));
    await closeAll(w);
  });

  it('a wait that grows too large ends there: the updates are applied as before', async () => {
    const { w, b, c, old } = await afterMoved((x, y) => {
      x.remote.beforeDownload = new Promise(() => {});
      y.remote.beforeDownload = new Promise(() => {});
    });
    expect([textOf(b, 'main.tex'), textOf(b, 'd.tex')]).toEqual([doc('Start.'), null]);
    const large: Message = { type: 'update', seq: 100, replyTo: null, updates: [new Uint8Array(HOLD_BYTES)] };
    await inject(w, c, old, large);
    await tick(100);
    expect([textOf(b, 'main.tex'), textOf(b, 'd.tex')]).toEqual([doc('FORGED BY C'), 'from d\n']);
    await closeAll(w);
  });

  it('a session closed while it waits keeps what an editor who stays wrote', async () => {
    const { w, b, d } = await afterMoved((x, y) => {
      x.remote.beforeDownload = new Promise(() => {});
      y.remote.beforeDownload = new Promise(() => {});
    });
    expect([textOf(b, 'main.tex'), textOf(b, 'd.tex')]).toEqual([doc('Start.'), null]);
    await b.session.close();
    const stored = await b.store.load(b.session.id);
    if (!stored) throw new Error('b has no record');
    const kept = b.ports.documents.decode(stored.state);
    expect(kept.readText('d.tex')).toBe('from d\n');
    kept.destroy();
    await d.session.close();
    await closeAll(w);
  });
});

describe('the owner closes the project before the answer of its rotation (cx5)', () => {
  /** Owner a removes c; the rotation is in Drive and its answer held when `close` runs. */
  async function closedDuringRotation(before: (w: World, a: Browser) => void, during: (w: World, a: Browser) => Promise<unknown>) {
    const w = await room(['b', 'c']);
    const [a, b, c] = w.browsers as [Browser, Browser, Browser];
    const carol = await a.session.invite('c@example.test', 'editor');
    const old = await accessOf(a);
    refuseOnRemove(a, c);
    const answer = deferred();
    a.remote.updateAnswer = answer.promise;
    a.session.removePerson(carol.id).catch(() => {});
    await tick(100);
    expect(await driveEpoch(w, a)).toBe(2);
    expect(b.transport.rooms()).toEqual([old.roomId]);
    before(w, a);
    const closing = a.session.close();
    await during(w, a);
    await closing;
    expect(a.transport.rooms()).toEqual([]);
    answer.release();
    return { w, b, old, next: (await driveFile(w, b)).access };
  }

  it('the editors who stay are told in the old room, and leave it long before their 60 s check', async () => {
    const { w, b, old, next } = await closedDuringRotation(
      () => {},
      () => tick(0),
    );
    await tick(5_000);
    expect(next?.roomId).not.toBe(old.roomId);
    expect(b.transport.rooms()).toEqual([next?.roomId]);
    await closeAll(w);
  });

  it('the connection that is back between two frames of the goodbye still carries `moved` (cx14)', async () => {
    const sealing = [deferred(), deferred()] as const;
    let sealed = 0;
    const { w, b, next } = await closedDuringRotation(
      (world, a) => {
        world.hub.disconnect(a.transport);
        const encrypt = a.crypto.encrypt.bind(a.crypto);
        a.crypto.encrypt = async (...args: Parameters<FakeCrypto['encrypt']>) => {
          await sealing[sealed++]?.promise;
          return encrypt(...args);
        };
      },
      async (world, a) => {
        await tick(0);
        // `moved` is sealed and goes nowhere; then the connection is back; then `leaving` is sealed.
        sealing[0].release();
        await tick(0);
        expect(sealed).toBe(2);
        world.hub.reconnect(a.transport);
        await tick(0);
        sealing[1].release();
        await tick(0);
      },
    );
    await tick(5_000);
    expect(b.transport.rooms()).toEqual([next?.roomId]);
    await closeAll(w);
  });

  it("with the owner's connection gone for a moment, they are told when it is back; close() waits that long and no longer", async () => {
    const back = await closedDuringRotation(
      (w, a) => w.hub.disconnect(a.transport),
      async (w, a) => {
        await tick(MOVED_CLOSE_MS / 2);
        expect(a.transport.rooms()).toHaveLength(1);
        w.hub.reconnect(a.transport);
        await tick(10);
        expect(a.transport.rooms()).toEqual([]);
      },
    );
    await tick(5_000);
    expect(back.b.transport.rooms()).toEqual([back.next?.roomId]);
    await closeAll(back.w);

    const gone = await closedDuringRotation(
      (w, a) => w.hub.disconnect(a.transport),
      () => tick(MOVED_CLOSE_MS + 10),
    );
    await closeAll(gone.w);
  });
});

describe('a rotation made with no relay reachable (cx7)', () => {
  /** Owner a removes c while every relay is down; Drive takes the rotation. */
  async function rotatedOffline() {
    const w = await room(['b', 'c']);
    const [a, b, c] = w.browsers as [Browser, Browser, Browser];
    const carol = await a.session.invite('c@example.test', 'editor');
    const old = await accessOf(a);
    refuseOnRemove(a, c);
    w.hub.relayDown(0);
    w.hub.relayDown(1);
    await tick(100);
    await a.session.removePerson(carol.id);
    await tick(100);
    const next = await accessOf(a);
    expect(next.epoch).toBe(2);
    // The new room is not held back.
    expect(a.transport.joins).toContain(next.roomId);
    expect(b.transport.rooms()).toEqual([old.roomId]);
    return { w, a, b, old, next };
  }

  it('the editors who stay are told when the relays are back, and leave the old room long before their 60 s check', async () => {
    const { w, a, b, old, next } = await rotatedOffline();
    await tick(10_000);
    w.hub.relayUp(0);
    w.hub.relayUp(1);
    await tick(5_000);
    expect(b.transport.rooms()).toEqual([next.roomId]);
    editor(a).setText('main.tex', doc('In the new room.'));
    await tick(SEND_WINDOW_MS + 100);
    expect(b.session.document.readText('main.tex')).toBe(doc('In the new room.'));
    // All the owner said in the old room is `moved`.
    const said = new Set<string>();
    for (const f of w.hub.sent(a.transport).filter((x) => x.roomId === old.roomId)) {
      said.add(parseInner(await openFrame(new FakeCrypto(), roomKeys(old), f.bytes))?.type ?? 'unreadable');
    }
    expect([...said]).toEqual(['moved']);
    // It waits in the old room no longer than the others' own check takes.
    await tick(MOVED_RETRY_MS);
    expect(a.transport.rooms()).toEqual([next.roomId]);
    await closeAll(w);
  });

  it('an owner that leaves the project right when the relays are back still tells the others first (cx13)', async () => {
    const { w, a, b, next } = await rotatedOffline();
    await tick(10_000);
    w.hub.relayUp(0);
    w.hub.relayUp(1);
    // Less than the send window: `moved` still waits for whoever joins.
    await tick(SEND_WINDOW_MS / 2);
    await a.session.close();
    expect(a.transport.rooms()).toEqual([]);
    await tick(5_000);
    expect(b.transport.rooms()).toEqual([next.roomId]);
    await closeAll(w);
  });

  it('the old room is left after the time of the periodic check, and at once on close', async () => {
    const later = await rotatedOffline();
    expect(later.a.transport.rooms()).toEqual([later.old.roomId, later.next.roomId]);
    await tick(MOVED_RETRY_MS);
    expect(later.a.transport.rooms()).toEqual([later.next.roomId]);
    await closeAll(later.w);
    const closed = await rotatedOffline();
    expect(closed.a.transport.rooms()).toEqual([closed.old.roomId, closed.next.roomId]);
    await closed.a.session.close();
    expect(closed.a.transport.rooms()).toEqual([]);
    await closeAll(closed.w);
    // Only the accounts' token-expiry timers (FakeAuth's own) are left: three per world.
    expect(vi.getTimerCount()).toBe(6);
  });
});

describe('closing while a leave is in progress (cx8)', () => {
  it('close() resolves only once the room that access-lost was leaving has closed its sockets', async () => {
    const w = await room(['b']);
    const [, b] = w.browsers as [Browser, Browser];
    const releaseSealing = holdSealing(b);
    editor(b).setText('main.tex', doc('Being sent.'));
    await tick(SEND_WINDOW_MS + 100);
    // Drive refuses the file to b: it leaves the room for good, after that frame.
    b.remote.revoked = true;
    await b.session.syncNow();
    expect(b.session.getCollabState()).toEqual({ status: 'access-lost' });
    expect(b.transport.rooms()).toHaveLength(1);
    const roomsAtClose = b.session.close().then(() => b.transport.rooms());
    await tick(1_000);
    releaseSealing();
    expect(await roomsAtClose).toEqual([]);
    await closeAll(w);
  });
});

describe('a rotation that Drive took and whose answer was lost', () => {
  /** Owner a removes c; Drive takes the rotation, a is told that it failed and tries again by itself. */
  async function answerLost() {
    const w = await room(['b', 'c']);
    const [a, b, c] = w.browsers as [Browser, Browser, Browser];
    const carol = await a.session.invite('c@example.test', 'editor');
    await a.session.invite('d@example.test', 'editor');
    // Nobody else saves, so nothing but the owner's own tries moves the file.
    for (const x of [b, c]) (x.ports.auth as FakeAuth).expire();
    await tick(1_000);
    const old = await accessOf(a);
    refuseOnRemove(a, c);
    a.remote.loseAnswer = true;
    await expect(a.session.removePerson(carol.id)).rejects.toThrow();
    expect(await driveEpoch(w, a)).toBe(2);
    expect(a.transport.rooms()).toEqual([old.roomId]);
    return { w, a, b, old };
  }

  it('the owner moves to the room that Drive names at its next try, and tells the others', async () => {
    const { w, a, b } = await answerLost();
    await tick((NETWORK_RETRY_MS[0] ?? 0) + 2_000);
    expect(a.session.getSyncState().status).toBe('synced');
    const next = (await driveFile(w, a)).access;
    expect(a.transport.rooms()).toEqual([next?.roomId]);
    expect(b.transport.rooms()).toEqual([next?.roomId]);
    editor(a).setText('main.tex', doc('In the new room.'));
    await tick(ANSWER_WAIT_MS + SEND_WINDOW_MS + 100);
    expect(b.session.document.readText('main.tex')).toBe(doc('In the new room.'));
    await closeAll(w);
  });

  it('also when someone else wrote the file in between: the others are told, not left to their own check', async () => {
    const { w, a, b } = await answerLost();
    // d opens the project from Drive, in the new room, and registers its key before the owner's next try.
    const d = makeBrowser(w, 'd');
    d.session = await d.app.openProject(await d.app.openRemoteProject(w.remoteId));
    watch(d);
    await tick(1_000);
    expect((await driveFile(w, a)).access?.editors.map((e) => e.email)).toContain('d@example.test');
    await tick((NETWORK_RETRY_MS[0] ?? 0) + 2_000);
    const next = (await driveFile(w, a)).access;
    for (const x of [a, b, d]) expect(x.transport.rooms()).toEqual([next?.roomId]);
    await closeAll(w);
  });
});

describe('a rotation decided while an earlier upload is on its way', () => {
  it("that upload's answer moves nobody; once Drive holds the new list everyone who stays moves, long before the 60 s check", async () => {
    const w = await room(['b', 'c']);
    const [a, b, c] = w.browsers as [Browser, Browser, Browser];
    const carol = await a.session.invite('c@example.test', 'editor');
    for (const x of [b, c]) (x.ports.auth as FakeAuth).expire();
    await tick(1_000);
    const old = await accessOf(a);
    refuseOnRemove(a, c);
    // The owner's text is on its way to Drive when it removes c; the rotation is written after it.
    const first = deferred();
    a.remote.beforeUpdate = first.promise;
    editor(a).setText('main.tex', doc('On its way.'));
    await tick(SEND_WINDOW_MS + 100);
    void a.session.syncNow();
    await tick(100);
    const removal = a.session.removePerson(carol.id);
    await tick(100);
    const second = deferred();
    a.remote.beforeUpdate = second.promise;
    first.release();
    await tick(1_000);
    // Drive has the text and still the old list: nobody was told to go anywhere.
    expect(await driveText(w, a)).toBe(doc('On its way.'));
    expect(await driveEpoch(w, a)).toBe(1);
    expect(a.transport.rooms()).toEqual([old.roomId]);
    expect(b.transport.rooms()).toEqual([old.roomId]);
    second.release();
    await removal;
    await tick(5_000);
    const next = (await driveFile(w, a)).access;
    expect(next?.epoch).toBe(2);
    expect(a.transport.rooms()).toEqual([next?.roomId]);
    expect(b.transport.rooms()).toEqual([next?.roomId]);
    await closeAll(w);
  });
});

describe('a rotation by an editor who is not the saver', () => {
  it('whose first write fails is written at the next try, without waiting for the turn to save', async () => {
    const w = await room(['b', 'c']);
    const [a, b, c] = w.browsers as [Browser, Browser, Browser];
    // c cannot save: one of a and b is the saver, and the other one removes c.
    (c.ports.auth as FakeAuth).expire();
    await tick(1_000);
    const saver = (x: Browser): string | null => {
      const s = x.session.getCollabState();
      return s.status === 'live' ? s.saver : null;
    };
    const [standby, other] = saver(a) === 'peer' ? [a, b] : [b, a];
    expect([saver(standby), saver(other)]).toEqual(['peer', 'me']);
    const carol = await standby.session.invite('c@example.test', 'editor');
    refuseOnRemove(standby, c);
    standby.remote.updateError = new RemoteNetworkError('no network');
    await expect(standby.session.removePerson(carol.id)).rejects.toThrow();
    standby.remote.updateError = null;
    expect(await driveEpoch(w, a)).toBe(1);
    await tick((NETWORK_RETRY_MS[0] ?? 0) + 2_000);
    const next = (await driveFile(w, a)).access;
    expect(next?.epoch).toBe(2);
    for (const x of [a, b]) expect(x.transport.rooms()).toEqual([next?.roomId]);
    // Its own turn to save has not changed: text typed by the one who stands by is not uploaded by it.
    await tick(ANSWER_WAIT_MS + ANNOUNCE_MS);
    const [standbyNow] = [a, b].filter((x) => saver(x) === 'peer');
    if (!standbyNow) throw new Error('no one stands by');
    standbyNow.remote.ops.length = 0;
    editor(standbyNow).setText('main.tex', doc('Typed by the one who stands by.'));
    await tick(UPLOAD_DEBOUNCE_MS + 5_000);
    await standbyNow.session.syncNow();
    expect(standbyNow.remote.ops.filter((o) => o.startsWith('update'))).toEqual([]);
    expect(await driveText(w, a)).toBe(doc('Typed by the one who stands by.'));
    await closeAll(w);
  });
});

describe('leaving a project in a room, and the tab closes while the goodbye is on its way (unsaved-guard cx3)', () => {
  it('StoredAtClose: the last edit is on the device though the goodbye is still being sealed', async () => {
    const w = await room(['b']);
    const [a] = w.browsers as [Browser];
    await a.session.flush();
    const releaseSealing = holdSealing(a);
    editor(a).setText('main.tex', doc('Typed just before leaving.'));
    const closing = a.session.close();
    // The tab goes here: no timer runs, and what is sealed never ends.
    expect(await storedText(a)).toBe(doc('Typed just before leaving.'));
    releaseSealing();
    await closing;
    expect(await storedText(a)).toBe(doc('Typed just before leaving.'));
    await closeAll(w);
  });

  it('StoredAtClose: also while close() waits for a relay, to tell the room of a rotation', async () => {
    const w = await room(['b', 'c']);
    const [a, , c] = w.browsers as [Browser, Browser, Browser];
    const carol = await a.session.invite('c@example.test', 'editor');
    refuseOnRemove(a, c);
    const answer = deferred();
    a.remote.updateAnswer = answer.promise;
    a.session.removePerson(carol.id).catch(() => {});
    await tick(100);
    w.hub.disconnect(a.transport);
    await a.session.flush();
    editor(a).setText('main.tex', doc('Typed just before leaving.'));
    const closing = a.session.close();
    expect(await storedText(a)).toBe(doc('Typed just before leaving.'));
    expect(a.transport.rooms()).toHaveLength(1);
    await tick(MOVED_CLOSE_MS + 10);
    await closing;
    answer.release();
    await closeAll(w);
  });
});

describe("leaving the project while Drive is taking someone's rights away", () => {
  /** From now on Drive takes a removal, or a role, and its answer comes after release(). */
  function heldAnswers(by: Browser, c: Browser): { release: () => void } {
    const gate = deferred();
    const remove = by.sharing.remove.bind(by.sharing);
    by.sharing.remove = async (remoteId, personId) => {
      await remove(remoteId, personId);
      c.remote.revoked = true;
      await gate.promise;
    };
    const setRole = by.sharing.setRole.bind(by.sharing);
    by.sharing.setRole = async (remoteId, personId, role) => {
      const person = await setRole(remoteId, personId, role);
      c.remote.canEdit = role === 'editor';
      await gate.promise;
      return person;
    };
    return gate;
  }

  it.each([
    ['the saver', 'removes c', 'saver', 'remove'],
    ['an editor who stands by', 'removes c', 'standby', 'remove'],
    ['the saver', 'makes c a viewer', 'saver', 'viewer'],
    ['an editor who stands by', 'makes c a viewer', 'standby', 'viewer'],
  ] as const)('%s %s and leaves: the new list reaches Drive, and the others leave the old room at their next check', async (_, __, who, what) => {
    const x = await twoAndCarol();
    const { w, c } = x;
    const [by, other] = who === 'saver' ? [x.saver, x.standby] : [x.standby, x.saver];
    const carol = await by.session.invite('c@example.test', 'editor');
    const old = await accessOf(by);
    const gate = heldAnswers(by, c);
    const done = (what === 'remove' ? by.session.removePerson(carol.id) : by.session.setPersonRole(carol.id, 'viewer')).then(() => 'done');
    await tick(10);
    const closing = by.session.close();
    await tick(10);
    // The room is left at once, whatever Drive does.
    expect(by.transport.rooms()).toEqual([]);
    gate.release();
    expect(await done).toBe('done');
    await closing;
    expect((await accessOf(by)).epoch).toBe(2);
    await tick(1_000);
    const next = (await driveFile(w, other)).access;
    expect(next?.epoch).toBe(2);
    expect(next?.editors.map((e) => e.email).sort()).toEqual(['a@example.test', 'b@example.test']);
    await tick(REMOTE_CHECK_MS + 1_000);
    expect(other.transport.rooms()).toEqual([next?.roomId]);
    expect(next?.roomId).not.toBe(old.roomId);
    await closeAll(w);
  });

  it('with Drive out of reach after that, the new list waits on the device, and the next time the project is opened there it is written', async () => {
    const { w, c, standby, saver } = await twoAndCarol();
    const carol = await standby.session.invite('c@example.test', 'editor');
    const gate = heldAnswers(standby, c);
    const done = standby.session.removePerson(carol.id).catch(() => {});
    await tick(10);
    const closing = standby.session.close();
    await tick(10);
    standby.remote.updateError = new RemoteNetworkError('no network');
    gate.release();
    await done;
    await closing;
    await tick(5_000);
    expect(await driveEpoch(w, saver)).toBe(1);
    expect((await accessOf(standby)).epoch).toBe(2);
    standby.remote.updateError = null;
    standby.session = await standby.app.openProject(standby.session.id);
    watch(standby);
    await tick(5_000);
    expect(await driveEpoch(w, saver)).toBe(2);
    await closeAll(w);
  });

  describe('a removal that Drive does not answer', () => {
    it('holds nothing back: what was typed before leaving is stored and in Drive, and the project closes', async () => {
      const { w, c, saver } = await twoAndCarol();
      const carol = await saver.session.invite('c@example.test', 'editor');
      const gate = heldAnswers(saver, c);
      const removal = saver.session.removePerson(carol.id).then(() => 'done');
      await tick(10);
      editor(saver).setText('main.tex', doc('Typed just before leaving.'));
      let closed = false;
      const closing = saver.session.close().then(() => {
        closed = true;
      });
      await tick(100);
      expect(await storedText(saver)).toBe(doc('Typed just before leaving.'));
      expect(await driveText(w, saver)).toBe(doc('Typed just before leaving.'));
      await tick(CLOSE_ANSWER_MS);
      expect(closed).toBe(true);
      await closing;
      // Nothing is on its way any more: the tab does not ask.
      expect(saver.app.lastRunsInFlight()).toBe(0);
      gate.release();
      expect(await removal).toBe('done');
      await closeAll(w);
    });

    it('does not keep a first save that failed from being tried again', async () => {
      const { w, c, saver } = await twoAndCarol();
      const carol = await saver.session.invite('c@example.test', 'editor');
      const gate = heldAnswers(saver, c);
      saver.session.removePerson(carol.id).catch(() => {});
      await tick(10);
      editor(saver).setText('main.tex', doc('Typed just before leaving.'));
      vi.spyOn(saver.store, 'save').mockRejectedValueOnce(new Error('storage failed'));
      const closing = saver.session.close();
      await tick(100);
      expect(await storedText(saver)).toBe(doc('Typed just before leaving.'));
      gate.release();
      await closing;
      await closeAll(w);
    });

    it('until the project was closed: the new list is stored when the answer comes all the same, and written at the next open', async () => {
      const { w, c, saver, standby } = await twoAndCarol();
      const carol = await standby.session.invite('c@example.test', 'editor');
      const gate = heldAnswers(standby, c);
      const removal = standby.session.removePerson(carol.id).then(() => 'done');
      await tick(10);
      const closing = standby.session.close();
      await tick(CLOSE_ANSWER_MS + 100);
      await closing;
      gate.release();
      expect(await removal).toBe('done');
      await tick(100);
      expect((await accessOf(standby)).epoch).toBe(2);
      standby.session = await standby.app.openProject(standby.session.id);
      watch(standby);
      await tick(5_000);
      expect(await driveEpoch(w, saver)).toBe(2);
      await closeAll(w);
    });

    it('but does after the text went: the new list follows it into the same file, and the record names its last revision', async () => {
      const { w, c, saver, standby } = await twoAndCarol();
      const carol = await saver.session.invite('c@example.test', 'editor');
      await standby.session.close();
      const gate = heldAnswers(saver, c);
      const removal = saver.session.removePerson(carol.id);
      await tick(10);
      editor(saver).setText('main.tex', doc('Typed just before leaving.'));
      const upload = deferred();
      saver.remote.beforeUpdate = upload.promise;
      const closing = saver.session.close();
      await tick(100);
      // The text's upload is still on its way as Drive answers the removal.
      gate.release();
      await removal;
      await closing;
      await tick(100);
      upload.release();
      await tick(1_000);
      expect(await driveText(w, saver)).toBe(doc('Typed just before leaving.'));
      expect(await driveEpoch(w, saver)).toBe(2);
      const stored = await saver.store.load(saver.session.id);
      expect(stored?.remote?.revision).toBe((await w.drive.list())[0]?.revision);
      expect(saver.remote.ops.filter((op) => op === 'update:stale')).toEqual([]);
      expect(saver.app.lastRunsInFlight()).toBe(0);
      await closeAll(w);
    });
  });

  it.each([
    ['while the project is being closed', 0],
    ['after it was closed', CLOSE_ANSWER_MS + 100],
  ] as const)('DeletedStaysDeleted: a project deleted forever before Drive answers a removal, %s, stays deleted, and its file is written no more', async (_, wait) => {
    const { w, c, saver } = await twoAndCarol();
    const carol = await saver.session.invite('c@example.test', 'editor');
    const gate = heldAnswers(saver, c);
    const removal = saver.session.removePerson(carol.id).then(() => 'done');
    await tick(10);
    const closing = saver.session.close();
    await tick(10 + wait);
    const key = `remote:${w.remoteId}`;
    await saver.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
    expect(await saver.app.projects.deleteOrLeave(key)).toBe('deleted');
    const writes = saver.remote.ops.length;
    gate.release();
    expect(await removal).toBe('done');
    await closing;
    await tick(5_000);
    expect(await saver.store.load(saver.session.id)).toBeNull();
    expect(await saver.app.listProjects()).toEqual([]);
    expect(saver.remote.ops.slice(writes)).toEqual([]);
    await closeAll(w);
  });

  it('DeletedStaysDeleted: an open editor whose removal is answered after the project was deleted elsewhere does not put it back by that; typing still does', async () => {
    const { w, c, saver } = await twoAndCarol();
    const carol = await saver.session.invite('c@example.test', 'editor');
    const gate = heldAnswers(saver, c);
    const removal = saver.session.removePerson(carol.id).catch(() => 'failed');
    await tick(10);
    const key = `remote:${w.remoteId}`;
    await saver.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
    await saver.app.projects.deleteOrLeave(key);
    gate.release();
    await removal;
    await tick(5_000);
    expect(await saver.store.load(saver.session.id)).toBeNull();
    // What was typed after the delete is kept (cx4).
    editor(saver).setText('main.tex', doc('Typed after the delete.'));
    await tick(5_000);
    expect(await storedText(saver)).toBe(doc('Typed after the delete.'));
    await closeAll(w);
  });

  it('a removal that Drive refuses changes nothing, and the project still closes', async () => {
    const { w, saver, standby } = await twoAndCarol();
    const carol = await standby.session.invite('c@example.test', 'editor');
    const gate = deferred();
    standby.sharing.remove = async () => {
      await gate.promise;
      throw new RemoteNetworkError('no network');
    };
    const removal = standby.session.removePerson(carol.id).then(
      () => 'removed',
      (e: unknown) => String(e),
    );
    await tick(10);
    const closing = standby.session.close();
    await tick(10);
    gate.release();
    expect(await removal).toContain('no network');
    await closing;
    await tick(5_000);
    expect([await driveEpoch(w, saver), (await accessOf(standby)).epoch]).toEqual([1, 1]);
    expect(standby.app.lastRunsInFlight()).toBe(0);
    await closeAll(w);
  });

  it('the browser asks before the tab goes while the answer is on its way, with the project open and after it was left', async () => {
    const { w, c, standby } = await twoAndCarol();
    const carol = await standby.session.invite('c@example.test', 'editor');
    expect(standby.session.hasUnsynced()).toBe(false);
    const gate = heldAnswers(standby, c);
    const removal = standby.session.removePerson(carol.id);
    await tick(10);
    expect(standby.session.hasUnsynced()).toBe(true);
    const closing = standby.session.close();
    await tick(10);
    expect(standby.app.lastRunsInFlight()).toBe(1);
    gate.release();
    await removal;
    await closing;
    await tick(1_000);
    expect(standby.app.lastRunsInFlight()).toBe(0);
    await closeAll(w);
  });

  it('the new list is stored on the device as soon as Drive has answered, not after the pause of the automatic save', async () => {
    const { w, c, standby } = await twoAndCarol();
    const carol = await standby.session.invite('c@example.test', 'editor');
    const gate = heldAnswers(standby, c);
    const upload = deferred();
    standby.remote.beforeUpdate = upload.promise;
    const removal = standby.session.removePerson(carol.id);
    await tick(10);
    gate.release();
    await tick(10);
    expect((await accessOf(standby)).epoch).toBe(2);
    upload.release();
    await removal;
    await closeAll(w);
  });
});

describe('an editor who is not the saver leaves before its rotation is in Drive (cx15)', () => {
  /** What c, removed, writes in the old room after that: the other editor does not apply it, and Drive does not hold it. */
  async function expectHarmless(w: World, c: Browser, other: Browser, old: ProjectAccess): Promise<void> {
    const next = (await driveFile(w, other)).access;
    expect(next?.epoch).toBe(2);
    await tick(REMOTE_CHECK_MS + 1_000);
    expect(other.transport.rooms()).toEqual([next?.roomId]);
    await inject(w, c, old, forgedUpdate(c, other, doc('FORGED BY C')));
    await tick(UPLOAD_DEBOUNCE_MS + 5_000);
    expect(other.session.document.readText('main.tex')).toBe(doc('Start.'));
    expect(await driveText(w, other)).toBe(doc('Start.'));
    await closeAll(w);
  }

  it('while its file is being made: the last run writes it', async () => {
    const { w, c, saver, standby } = await twoAndCarol();
    const carol = await standby.session.invite('c@example.test', 'editor');
    const old = await accessOf(standby);
    refuseOnRemove(standby, c);
    const encoding = deferred();
    const zip = standby.ports.archive.zip.bind(standby.ports.archive);
    standby.ports.archive.zip = async (...args: Parameters<typeof zip>) => {
      await encoding.promise;
      return zip(...args);
    };
    standby.session.removePerson(carol.id).catch(() => {});
    await tick(10);
    const closing = standby.session.close();
    await tick(10);
    encoding.release();
    await closing;
    await tick(5_000);
    expect(standby.remote.ops.at(-1)).toBe('update:ok');
    await expectHarmless(w, c, saver, old);
  });

  it('after the write failed and before the next try: the last run writes it', async () => {
    const { w, c, saver, standby } = await twoAndCarol();
    const carol = await standby.session.invite('c@example.test', 'editor');
    const old = await accessOf(standby);
    refuseOnRemove(standby, c);
    standby.remote.updateError = new RemoteNetworkError('no network');
    await expect(standby.session.removePerson(carol.id)).rejects.toThrow();
    standby.remote.updateError = null;
    await standby.session.close();
    await tick(5_000);
    await expectHarmless(w, c, saver, old);
  });

  it('with Drive out of reach for the last run too: the next time the project is opened there', async () => {
    const { w, c, saver, standby } = await twoAndCarol();
    const carol = await standby.session.invite('c@example.test', 'editor');
    const old = await accessOf(standby);
    refuseOnRemove(standby, c);
    standby.remote.updateError = new RemoteNetworkError('no network');
    await expect(standby.session.removePerson(carol.id)).rejects.toThrow();
    const failed = standby.remote.ops.length;
    await standby.session.close();
    await tick(5_000);
    expect(standby.remote.ops.slice(failed)).toContain('update:failed');
    standby.remote.updateError = null;
    standby.session = await standby.app.openProject(standby.session.id);
    watch(standby);
    await tick(5_000);
    await expectHarmless(w, c, saver, old);
  });
});
