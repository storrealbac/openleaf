// The room's rotation after a removal, when another editor's key registration
// reaches Drive first: the owner's rotation upload is refused, its pull merges
// the new key, and the remaining editors must still be told to leave the old
// room (formal review, collab-room-rotation cx6). Several simulated browsers,
// each with its own ports, sharing one Drive stand-in and one MemoryRelayHub.
import type { ProjectAccess } from '@core/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, CollabState, Ports, ProjectSession } from '../index';
import type { Account } from '../shared/ports/auth';
import { RemoteAuthError, RemoteNotFoundError, type RemoteProjectMeta, type RemoteProjectStorePort } from '../shared/ports/remote-store';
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
import { ANNOUNCE_MS, ANSWER_WAIT_MS, SEND_WINDOW_MS, roomKeys, sealMessage, type Message } from '../features/collab/collab';
import { createApp } from './create-app';
import { decodeProjectFile } from '../shared/project-storage/project-file';
import { REMOTE_CHECK_MS, contentFingerprint } from '../features/drive-sync/sync';

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const doc = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

/** One account's view of the shared Drive stand-in, with its own write delay (fake timers). */
class AccountRemote implements RemoteProjectStorePort {
  canEdit = true;
  revoked = false;
  /** Uploads answer after this long: the write lands in Drive at the end of it. */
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
      this.ops.push(`${op}:read-only`);
      throw new RemoteAuthError(`${op}: this account may only read the file`);
    }
  }

  async list() {
    if (this.revoked) return [];
    const metas = await this.drive.list();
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
    this.check('update', true);
    if (this.updateDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.updateDelayMs));
    const r = await this.drive.update(remoteId, bytes, expectedRevision);
    this.ops.push(r.saved ? 'update:ok' : 'update:stale');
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

/** The main.tex text of the file in Drive. */
async function driveText(w: World, b: Browser): Promise<string | null> {
  const { bytes } = await w.drive.download(w.remoteId);
  const content = await decodeProjectFile(b.ports, bytes);
  const d = b.ports.documents.decode(content.state);
  try {
    return d.readText('main.tex');
  } finally {
    d.destroy();
  }
}

/** Owner a (sharing on), editors b and c, settled: everyone listed and in room 1. */
async function room(): Promise<World> {
  const w: World = { hub: new MemoryRelayHub(), drive: new MemoryRemoteStore(), references: new FakeReferenceService(), remoteId: '', browsers: [] };
  const a = makeBrowser(w, 'a');
  a.session = await a.app.openProject(await a.app.createProject('Paper'));
  watch(a);
  editor(a).setText('main.tex', doc('Start.'));
  await a.session.linkToRemote();
  await a.session.enableSharing();
  w.remoteId = w.drive.files()[0]?.meta.remoteId ?? '';
  for (const name of ['b', 'c']) {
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
    a.sharing.remove = ((remove) => async (remoteId: string, personId: string) => {
      await remove(remoteId, personId);
      c.remote.revoked = true;
    })(a.sharing.remove.bind(a.sharing));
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
    const forged = await sealMessage(c.crypto, roomKeys(old), 'c'.repeat(32), 1, forgedUpdate(c, d, doc('FORGED BY C')), { signerKey: await c.crypto.deviceKey() });
    for (const f of forged) w.hub.inject(old.roomId, f);
    await tick(SEND_WINDOW_MS + 1_000);
    expect(d.session.document.readText('main.tex')).not.toBe(doc('FORGED BY C'));
    expect(fp(d)).toBe(before);
    await d.session.syncNow();
    expect(await driveText(w, a)).not.toBe(doc('FORGED BY C'));
    // All of it within d's first periodic Drive check.
    expect(Date.now() - opened).toBeLessThan(REMOTE_CHECK_MS);

    for (const x of w.browsers) await x.session.close();
    await tick(0);
  });
});
