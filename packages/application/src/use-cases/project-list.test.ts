// App.projects (M4g): the merged list and its actions, on the fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_ORGANIZATION,
  TAG_COLORS,
  beforeEdit,
  counts,
  visibleProjects,
  withProjectsArchived,
  withProjectsTagged,
  withProjectsTrashed,
  withTag,
  type ListFilter,
  type ListedProject,
  type Organization,
  type ProjectAccess,
} from '@core/domain';
import type { App, Ports, ProjectSession } from '../index';
import { NotInTrashError, ProjectNameError, ReadOnlyProjectError, UnknownProjectError } from '../index';
import type { Account } from '../shared/ports/auth';
import { RemoteAuthError, RemoteNetworkError } from '../shared/ports/remote-store';
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  FakeReferenceSource,
  FakeSharing,
  type MemoryOrganization,
  MemoryOrganizationDevice,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
  sampleLink,
  type MemoryProjectDocument,
} from '../testing/index';
import { createApp } from './create-app';
import { encodeProjectFile } from '../shared/project-storage/project-file';
import { inMemoryPorts } from '../testing/in-memory-ports';

const ADA: Account = { email: 'ada@example.test', name: 'Ada Lovelace' };
const RED = TAG_COLORS[1] ?? '';
const utf8 = (s: string) => new TextEncoder().encode(s);
const tex = (body: string) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

interface Device {
  ports: Ports;
  store: MemoryProjectStore;
  organization: MemoryOrganization;
  auth: FakeAuth;
  app: App;
}

function device(remote: MemoryRemoteStore, options: { account?: Account | null; organization?: MemoryOrganizationDevice; prefix?: string } = {}): Device {
  const store = new MemoryProjectStore();
  const account = options.account === undefined ? ADA : options.account;
  const auth = account ? new FakeAuth({ signedIn: true, account }) : new FakeAuth();
  const organization = (options.organization ?? new MemoryOrganizationDevice()).tab();
  let n = 0;
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler: new FakeCompiler(),
    store,
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth,
    remote,
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: new FakeReferenceSource(),
    organization,
    newId: () => `${options.prefix ?? 'p'}${++n}`,
    now: () => Date.now(),
  };
  return { ports, store, organization, auth, app: createApp(ports) };
}

/** A Drive project file holding `files` (texts), as another device would have written it. */
async function projectFile(name: string, files: Record<string, string>): Promise<Uint8Array> {
  const ports = { archive: new FakeArchive(), documents: new MemoryProjectDocumentPort() };
  const doc = ports.documents.create({ name, mainFile: 'main.tex', engine: 'pdflatex' });
  for (const [path, text] of Object.entries(files)) doc.createText(path, text);
  try {
    return await encodeProjectFile(ports, { state: doc.encode(), blobs: new Map(), access: null, chat: null }, 1);
  } finally {
    doc.destroy();
  }
}

/** A Drive whose listings wait, when the test says so: each entry of `holds` is what the next listing waits for before Drive answers it. */
class HeldListings extends MemoryRemoteStore {
  holds: (Promise<void> | null)[] = [];
  override async list(): ReturnType<MemoryRemoteStore['list']> {
    await (this.holds.shift() ?? null);
    return super.list();
  }
}

function deferred(): { promise: Promise<void>; release: () => void; reject: (error: Error) => void } {
  let release: () => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<void>((resolve, refuse) => {
    release = resolve;
    reject = refuse;
  });
  return { promise, release, reject };
}

/** The device's `n`th listing from now on waits for `release()`; `listed` settles once it has been read. */
function holdListing(d: Device, n: number): { release: () => void; listed: Promise<void> } {
  const answer = deferred();
  const read = deferred();
  const list = d.store.list.bind(d.store);
  let left = n;
  d.store.list = async () => {
    const metas = await list();
    if (--left === 0) {
      read.release();
      await answer.promise;
    }
    return metas;
  };
  return { release: answer.release, listed: read.promise };
}

/** "Save to Google Drive" on a project, in a tab of its own. */
async function saveToDrive(tab: App, id: string): Promise<void> {
  const s = await tab.openProject(id);
  s.setAutoCompile(false);
  await s.linkToRemote();
  await s.close();
}

/** The keys a list shows. */
const keysOf = (projects: readonly ListedProject[], o: Organization, list: 'all' | 'trashed') =>
  visibleProjects(projects, o, { filter: { list }, sort: { by: 'name', descending: false }, query: '' }).map((p) => p.key);

const liveFiles = (remote: MemoryRemoteStore): string[] => remote.files().filter((f) => !f.trashed).map((f) => f.meta.remoteId);

const byKey = (projects: readonly ListedProject[], key: string) => projects.find((p) => p.key === key);
const listOf = (projects: readonly ListedProject[], o = EMPTY_ORGANIZATION, list: 'all' | 'owned' | 'shared' | 'archived' | 'trashed' = 'all') =>
  visibleProjects(projects, o, { filter: { list }, sort: { by: 'name', descending: false }, query: '' }).map((p) => p.name);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('load: the merged list', () => {
  it("one entry for a project both on the device and in Drive; Drive's other files listed with no local id; one listing, no download", async () => {
    const remote = new MemoryRemoteStore({ accountName: 'Ada Lovelace' });
    const d = device(remote);
    const localOnly = await d.app.createProject('Notes');
    const linkedId = await d.app.createProject('Thesis');
    const s = await d.app.openProject(linkedId);
    await s.linkToRemote();
    await s.close();
    const shared = remote.seed('Shared paper.texproj', await projectFile('Shared paper', { 'main.tex': tex('x') }), { owner: 'Bob Example' });
    remote.calls.length = 0;
    const { projects, remote: status, organization } = await d.app.projects.load();
    expect(status).toBe('ok');
    expect(organization).toEqual(EMPTY_ORGANIZATION);
    expect(remote.calls.map((c) => c.op)).toEqual(['list']);
    const linkedRemote = (await d.store.load(linkedId))?.remote?.remoteId ?? '';
    expect(projects).toHaveLength(3);
    expect(byKey(projects, `local:${localOnly}`)).toMatchObject({ localId: localOnly, remoteId: null, name: 'Notes', owner: null, canEdit: true });
    expect(byKey(projects, `remote:${linkedRemote}`)).toMatchObject({ localId: linkedId, remoteId: linkedRemote, name: 'Thesis', owner: { name: 'Ada Lovelace', me: true }, canEdit: true });
    expect(byKey(projects, `remote:${shared.remoteId}`)).toMatchObject({ localId: null, remoteId: shared.remoteId, name: 'Shared paper', owner: { name: 'Bob Example', me: false } });
    expect(listOf(projects, organization, 'owned')).toEqual(['Notes', 'Thesis']);
    expect(listOf(projects, organization, 'shared')).toEqual(['Shared paper']);
  });

  it('signed out: the device alone, with no request to Drive; offline and a failing Drive say so', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote, { account: null });
    await d.app.createProject('Notes');
    remote.seed('Elsewhere.texproj', utf8('x'));
    const out = await d.app.projects.load();
    expect(out.remote).toBe('signed-out');
    expect(out.projects.map((p) => p.name)).toEqual(['Notes']);
    expect(remote.calls).toEqual([]);

    const on = device(remote);
    await on.app.createProject('Mine');
    remote.failWith('network');
    expect((await on.app.projects.load()).remote).toBe('offline');
    remote.failWith('quota');
    expect((await on.app.projects.load()).remote).toBe('error');
    remote.failWith('auth');
    const auth = await on.app.projects.load();
    expect(auth.remote).toBe('signed-out');
    expect(auth.projects.map((p) => p.name)).toEqual(['Mine']);
  });

  it('a stored record that is odd does not fail the list', async () => {
    const d = device(new MemoryRemoteStore());
    await d.app.createProject('Fine');
    const list = d.store.list.bind(d.store);
    d.store.list = async () => [...(await list()), { id: '', name: 'no id' } as never, { id: 'x', name: 42, updatedAt: 'soon', remoteId: 7 } as never, null as never];
    const { projects } = await d.app.projects.load();
    expect(projects.map((p) => [p.key, p.name])).toEqual([['local:p1', 'Fine'], ['local:x', '']]);
  });

  it("a Drive project's owner is kept in the stored link, so offline it stays where it was", async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const theirs = remote.seed('Theirs.texproj', await projectFile('Theirs', { 'main.tex': tex('t') }), { owner: 'Bob' });
    const id = await d.app.openRemoteProject(theirs.remoteId);
    expect((await d.store.load(id))?.remote?.owner).toEqual({ name: 'Bob', me: false });
    const online = await d.app.projects.load();
    remote.failWith('network');
    const offline = await d.app.projects.load();
    expect(offline.remote).toBe('offline');
    for (const { projects } of [online, offline]) {
      expect(byKey(projects, `remote:${theirs.remoteId}`)?.owner).toEqual({ name: 'Bob', me: false });
      expect(listOf(projects, EMPTY_ORGANIZATION, 'shared')).toEqual(['Theirs']);
    }
  });

  it('owner unknown (an old link, offline; or a listing that does not say): yours when this account may edit, else shared, with no name', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const editable = remote.seed('Editable.texproj', await projectFile('Editable', { 'main.tex': tex('e') }));
    const readable = remote.seed('Readable.texproj', await projectFile('Readable', { 'main.tex': tex('r') }), { canEdit: false });
    remote.setOwner(editable.remoteId, null);
    remote.setOwner(readable.remoteId, null);
    const { projects } = await d.app.projects.load();
    expect(byKey(projects, `remote:${editable.remoteId}`)?.owner).toEqual({ name: '', me: true });
    expect(byKey(projects, `remote:${readable.remoteId}`)?.owner).toEqual({ name: '', me: false });
    // An old stored link (no owner), offline: the same answer.
    const id = await d.app.openRemoteProject(editable.remoteId);
    const stored = await d.store.load(id);
    if (stored?.remote) await d.store.save({ ...stored, remote: { ...stored.remote, owner: undefined } });
    remote.failWith('network');
    expect(byKey((await d.app.projects.load()).projects, `remote:${editable.remoteId}`)?.owner).toEqual({ name: '', me: true });
  });

  it('the sync stores the owner the listing names into a link that did not have one', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const theirs = remote.seed('Theirs.texproj', await projectFile('Theirs', { 'main.tex': tex('t') }), { owner: 'Bob' });
    remote.setOwner(theirs.remoteId, null);
    const id = await d.app.openRemoteProject(theirs.remoteId);
    expect((await d.store.load(id))?.remote?.owner).toBeNull();
    remote.setOwner(theirs.remoteId, { name: 'Bob', me: false });
    const s = await d.app.openProject(id);
    s.setAutoCompile(false);
    await vi.advanceTimersByTimeAsync(10);
    await s.close();
    expect((await d.store.load(id))?.remote?.owner).toEqual({ name: 'Bob', me: false });
  });
});

describe('Review Focus 1: a project shared by someone else, on two devices', () => {
  it('is in "Shared with you" on both with its owner\'s name; tagging and archiving on one changes nothing in Drive or on the other', async () => {
    const remote = new MemoryRemoteStore();
    const file = remote.seed('Group report.texproj', await projectFile('Group report', { 'main.tex': tex('g') }), { owner: 'Bob Example' });
    const one = device(remote, { prefix: 'a' });
    const two = device(remote, { prefix: 'b' });
    await two.app.openRemoteProject(file.remoteId);   // on device two, not on device one
    const key = `remote:${file.remoteId}`;
    for (const d of [one, two]) {
      const { projects } = await d.app.projects.load();
      expect(byKey(projects, key)?.owner).toEqual({ name: 'Bob Example', me: false });
      expect(listOf(projects, EMPTY_ORGANIZATION, 'shared')).toEqual(['Group report']);
    }
    const before = remote.file(file.remoteId);
    remote.calls.length = 0;
    await one.app.projects.organize((o) => withProjectsTagged(withTag(o, { name: 'Group', color: RED }, 'g'), [key], 'g', true));
    await one.app.projects.organize((o) => withProjectsArchived(o, [key], true));
    expect(remote.calls).toEqual([]);
    expect(remote.file(file.remoteId)).toEqual(before);
    const there = await two.app.projects.load();
    expect(there.organization).toEqual(EMPTY_ORGANIZATION);
    expect(listOf(there.projects, there.organization, 'shared')).toEqual(['Group report']);
    const here = await one.app.projects.load();
    expect(listOf(here.projects, here.organization, 'archived')).toEqual(['Group report']);
    // The same key on both devices, though neither knows of the other.
    expect(byKey(there.projects, key)?.localId).not.toBeNull();
    expect(byKey(here.projects, key)?.localId).toBeNull();
  });
});

describe('organize', () => {
  it('stores through the port and tells listeners, in another tab too; no request to Drive', async () => {
    const remote = new MemoryRemoteStore();
    const shared = new MemoryOrganizationDevice();
    const d = device(remote, { organization: shared });
    const other = createApp({ ...d.ports, organization: shared.tab() });
    let here = 0;
    let there = 0;
    d.app.projects.onChange(() => here++);
    const off = other.projects.onChange(() => there++);
    remote.calls.length = 0;
    await d.app.projects.organize((o) => withTag(o, { name: 'A', color: RED }, 'a'));
    await vi.advanceTimersByTimeAsync(0);
    expect([here, there]).toEqual([1, 1]);
    // An edit that changes nothing: nothing saved, nothing told.
    const writes = shared.writes;
    await d.app.projects.organize((o) => withTag(o, { name: 'a', color: RED }, 'b'));
    await vi.advanceTimersByTimeAsync(0);
    expect([here, there, shared.writes]).toEqual([1, 1, writes]);
    off();
    await d.app.projects.organize((o) => withProjectsTrashed(o, ['local:x'], true));
    await vi.advanceTimersByTimeAsync(0);
    expect([here, there]).toEqual([2, 1]);
    expect(remote.calls).toEqual([]);
    expect((await other.projects.load()).organization.trashed).toEqual(['local:x']);
  });

  it('works with the in-memory organization of the self-test page, for the app’s lifetime', async () => {
    const d = device(new MemoryRemoteStore());
    const app = createApp({ ...d.ports, organization: inMemoryPorts().organization });
    await app.projects.organize((o) => withTag(o, { name: 'A', color: RED }, 'a'));
    expect((await app.projects.load()).organization.tags.map((t) => t.name)).toEqual(['A']);
  });
});

describe('the key moves when a device project is saved to Drive', () => {
  it('its tags and flags follow it to its Drive key, and it stays one entry', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const id = await d.app.createProject('Paper');
    const local = `local:${id}`;
    await d.app.projects.organize((o) => withProjectsArchived(withProjectsTagged(withTag(o, { name: 'Thesis', color: RED }, 't'), [local], 't', true), [local], true));
    const s = await d.app.openProject(id);
    s.setAutoCompile(false);
    await s.linkToRemote();
    const remoteId = (await d.store.load(id))?.remote?.remoteId ?? '';
    // Right after the link: no load() needed for the move.
    const o = await d.organization.load();
    expect(o.tagged).toEqual({ [`remote:${remoteId}`]: ['t'] });
    expect(o.archived).toEqual([`remote:${remoteId}`]);
    await s.close();
    const { projects, organization } = await d.app.projects.load();
    expect(projects.map((p) => p.key)).toEqual([`remote:${remoteId}`]);
    expect(counts(projects, organization)).toMatchObject({ archived: 1, all: 0, byTag: { t: 0 } });
  });

  it('a move cut short (the link stored, the organization not) is finished by the next load', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const id = await d.app.createProject('Paper');
    await d.app.projects.organize((o) => withProjectsTagged(withTag(o, { name: 'Thesis', color: RED }, 't'), [`local:${id}`], 't', true));
    const stored = await d.store.load(id);
    if (!stored) throw new Error('no project');
    await d.store.save({ ...stored, remote: { remoteId: 'F1', revision: 'r', syncedAt: 1, syncedFingerprint: 'x', canEdit: true, owner: { name: 'Ada', me: true } } });
    const { projects, organization } = await d.app.projects.load();
    expect(projects.map((p) => p.key)).toEqual(['remote:F1']);
    expect(organization.tagged).toEqual({ 'remote:F1': ['t'] });
    expect((await d.organization.load()).tagged).toEqual({ 'remote:F1': ['t'] });
  });
});

describe('the key changes when a project lets go of its Drive file, or gets another one (project-list-actions cx9)', () => {
  /** A project in Drive with a tag, archived or trashed, whose file is gone; its editor has found that out. */
  async function fileGone(flag: (o: Organization, keys: readonly string[], on: boolean) => Organization) {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const id = await d.app.createProject('X');
    await saveToDrive(d.app, id);
    const gone = `remote:${liveFiles(remote)[0] ?? ''}`;
    await d.app.projects.organize((o) => flag(withProjectsTagged(withTag(o, { name: 'Thesis', color: RED }, 't'), [gone], 't', true), [gone], true));
    remote.removeBehind(gone.slice('remote:'.length));
    const session = await d.app.openProject(id);
    session.setAutoCompile(false);
    await session.syncNow();
    expect(session.getSyncState()).toMatchObject({ status: 'error', reason: 'remote-gone' });
    return { d, id, remote, gone, session };
  }

  const ways: [string, (session: ProjectSession) => Promise<void>, (id: string, remote: MemoryRemoteStore) => string][] = [
    ['"Keep on this device"', (session) => session.unlinkFromRemote(), (id) => `local:${id}`],
    ['"Save as a new file"', (session) => session.linkToRemote(), (_id, remote) => `remote:${liveFiles(remote)[0] ?? ''}`],
  ];
  it.each(ways)('TagsKept: %s keeps the tags and the place in the archive', async (_name, way, keyNow) => {
    const { d, id, remote, gone, session } = await fileGone(withProjectsArchived);
    await way(session);
    await session.close();
    const key = keyNow(id, remote);
    const { projects, organization } = await d.app.projects.load();
    expect(projects.map((p) => p.key)).toEqual([key]);
    expect(organization.tagged[key]).toEqual(['t']);
    expect(counts(projects, organization)).toMatchObject({ all: 0, archived: 1 });
    // Another computer may still have it under the old key.
    expect(organization.tagged[gone]).toEqual(['t']);
    expect(organization.archived).toContain(gone);
  });

  it.each(ways)('TagsKept: %s takes a project out of the trash, with its tags', async (_name, way, keyNow) => {
    const { d, id, remote, gone, session } = await fileGone(withProjectsTrashed);
    await way(session);
    await session.close();
    const { projects, organization } = await d.app.projects.load();
    expect(organization.trashed).toEqual([gone]);
    expect(counts(projects, organization)).toMatchObject({ all: 1, trashed: 0, byTag: { t: 1 } });
    expect(organization.tagged[keyNow(id, remote)]).toEqual(['t']);
  });
});

describe('rename', () => {
  it('renames a device project; a linked one also in Drive; refuses a bad name and a viewer', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const local = await d.app.createProject('Old');
    await d.app.projects.rename(`local:${local}`, '  New name  ');
    expect((await d.app.listProjects()).find((m) => m.id === local)?.name).toBe('New name');
    await expect(d.app.projects.rename(`local:${local}`, '   ')).rejects.toBeInstanceOf(ProjectNameError);
    await expect(d.app.projects.rename(`local:${local}`, 'x'.repeat(151))).rejects.toBeInstanceOf(ProjectNameError);
    await expect(d.app.projects.rename(`local:${local}`, 'two\nlines')).rejects.toBeInstanceOf(ProjectNameError);
    await expect(d.app.projects.rename('local:nope', 'X')).rejects.toBeInstanceOf(UnknownProjectError);

    const linkedId = await d.app.createProject('Linked');
    const s = await d.app.openProject(linkedId);
    s.setAutoCompile(false);
    await s.linkToRemote();
    await s.close();
    const remoteId = (await d.store.load(linkedId))?.remote?.remoteId ?? '';
    await d.app.projects.load();
    await d.app.projects.rename(`remote:${remoteId}`, 'Renamed');
    await vi.advanceTimersByTimeAsync(10);
    expect(remote.file(remoteId)?.meta.name).toBe('Renamed.texproj');
    expect((await d.app.projects.load()).projects.find((p) => p.remoteId === remoteId)?.name).toBe('Renamed');

    const viewer = remote.seed('Theirs.texproj', await projectFile('Theirs', { 'main.tex': tex('t') }), { canEdit: false, owner: 'Bob' });
    await d.app.projects.load();
    await expect(d.app.projects.rename(`remote:${viewer.remoteId}`, 'Mine now')).rejects.toBeInstanceOf(ReadOnlyProjectError);
    expect(remote.file(viewer.remoteId)?.meta.name).toBe('Theirs.texproj');
  });
});

describe('Review Focus 2: make a copy', () => {
  const ACCESS: ProjectAccess = { roomId: 'r'.repeat(32), roomKey: `${'k'.repeat(42)}A`, epoch: 1, editors: [], removed: [] };

  /** A linked project with versions, a comment, a pending insertion and deletion, a linked .bib, a binary, an access list, compile choices and a tag. */
  async function richProject(d: Device): Promise<{ id: string; key: string }> {
    const id = await d.app.createProject('Original');
    const s: ProjectSession = await d.app.openProject(id);
    s.setAutoCompile(false);
    const doc = s.document as MemoryProjectDocument;
    doc.setText('main.tex', tex('The quick brown fox.'));
    doc.createText('refs.bib', '@book{k, title={T}}\n');
    doc.setFileLink('refs.bib', sampleLink());
    doc.createText('latin1.tex', 'café', 'windows-1252');
    await s.addBinary('figure.png', Uint8Array.from([137, 80, 78, 71, 0, 255]));
    doc.setSettings({ engine: 'xelatex', mainFile: 'main.tex', spellLanguage: 'de' });
    s.createVersion('first');
    s.review.startThread('main.tex', { from: 4, to: 9 }, 'Is this quick?');
    s.review.setTracking(true);
    const record = (from: number, removedLength: number, inserted: string) => {
      const before = beforeEdit(doc.review.changes('main.tex'), from, removedLength);
      const removed = doc.readText('main.tex').slice(from, from + removedLength);
      doc.editText('main.tex', from, removedLength, inserted);
      doc.review.record('main.tex', { from, removed, inserted, before }, 'Ada Lovelace', Date.now());
    };
    const at = doc.readText('main.tex').indexOf('quick');
    record(at, 6, '');                                  // a pending deletion of "quick "
    const fox = doc.readText('main.tex').indexOf('fox');
    record(fox, 0, 'red ');                             // a pending insertion of "red "
    s.setCompileChoices({ draft: true, stopOnFirstError: true });
    s.chat.post('A chat message XYZZY that no copy or export holds.');
    await s.linkToRemote();
    s.createVersion('second');
    await s.close();
    // The last sync after close settles before the test looks.
    await vi.advanceTimersByTimeAsync(100);
    const stored = await d.store.load(id);
    if (!stored?.remote) throw new Error('not linked');
    await d.store.save({ ...stored, access: ACCESS });
    const key = `remote:${stored.remote.remoteId}`;
    await d.app.projects.organize((o) => withProjectsTagged(withTag(o, { name: 'Keep', color: RED }, 'k'), [key], 'k', true));
    return { id, key };
  }

  it('keeps the files as an export sees them, the settings and the file links; nothing else; the original is untouched', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const { id, key } = await richProject(d);
    const before = await d.store.load(id);
    const original = d.ports.documents.decode(before?.state ?? new Uint8Array());
    const expectedMain = original.readText('main.tex');
    expect(original.review.changes().length).toBe(2);
    expect(original.review.threads().length).toBe(1);
    expect(original.listVersions().length).toBeGreaterThan(0);
    original.destroy();
    const uploads = remote.uploads;
    await d.app.projects.load();

    const copyId = await d.app.projects.copy(key, 'Copy of Original');

    const after = await d.store.load(id);
    expect(after?.state).toEqual(before?.state);
    expect(new Map(after?.blobs)).toEqual(new Map(before?.blobs));
    expect(after?.remote).toEqual(before?.remote);
    expect(after?.access).toEqual(before?.access);
    expect(remote.uploads).toBe(uploads);

    const copy = await d.store.load(copyId);
    if (!copy) throw new Error('no copy');
    expect(copy.remote).toBeNull();
    expect(copy.access).toBeNull();
    expect(copy.compile).toEqual({ stopOnFirstError: false, draft: false });
    // M4i: the original has a chat (stored and in its Drive file); the copy has none.
    expect(before?.chat).toBeTruthy();
    expect(copy.chat ?? null).toBeNull();
    const doc = d.ports.documents.decode(copy.state);
    try {
      expect(doc.getSettings()).toEqual({ name: 'Copy of Original', mainFile: 'main.tex', engine: 'xelatex', spellLanguage: 'de' });
      expect(doc.readText('main.tex')).toBe(expectedMain);
      expect(doc.readText('main.tex')).toContain('red fox');
      expect(doc.readText('main.tex')).not.toContain('quick');
      expect([...doc.listFiles()].map(([p, e]) => [p, e.kind === 'text' ? e.encoding : e.size])).toEqual([['figure.png', 6], ['latin1.tex', 'windows-1252'], ['main.tex', 'utf-8'], ['refs.bib', 'utf-8']]);
      expect(doc.fileLinks().get('refs.bib')).toEqual(sampleLink());
      expect(doc.listVersions()).toEqual([]);
      expect(doc.review.threads()).toEqual([]);
      expect(doc.review.changes()).toEqual([]);
      expect(doc.review.isTracking()).toBe(false);
      const png = doc.listFiles().get('figure.png');
      expect(png?.kind === 'binary' ? copy.blobs.get(png.hash) : null).toEqual(Uint8Array.from([137, 80, 78, 71, 0, 255]));
    } finally {
      doc.destroy();
    }
    const { projects, organization } = await d.app.projects.load();
    const listed = byKey(projects, `local:${copyId}`);
    expect(listed).toMatchObject({ name: 'Copy of Original', owner: null, remoteId: null });
    expect(Object.hasOwn(organization.tagged, `local:${copyId}`)).toBe(false);
    // The export of the copy equals the export of the original, but for nothing.
    const zipOf = async (k: string) => (await d.app.projects.exportZip(k)).bytes;
    const entries = async (k: string) => new Map((await d.ports.archive.unzip(await zipOf(k))).map((e) => [e.path, e.bytes]));
    expect(await entries(`local:${copyId}`)).toEqual(await entries(key));
    // Neither export holds the chat.
    for (const k of [key, `local:${copyId}`]) {
      for (const [path, bytes] of await entries(k)) {
        expect(path.startsWith('.project/')).toBe(false);
        expect(new TextDecoder().decode(bytes)).not.toContain('XYZZY');
      }
    }
  });

  it('a project in Drive only is downloaded, not stored; a viewer may copy', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const theirs = remote.seed('Theirs.texproj', await projectFile('Theirs', { 'main.tex': tex('their text'), 'sec.tex': 'S' }), { canEdit: false, owner: 'Bob' });
    await d.app.projects.load();
    const copyId = await d.app.projects.copy(`remote:${theirs.remoteId}`, 'My copy');
    expect((await d.app.listProjects()).map((m) => m.id)).toEqual([copyId]);
    const copy = await d.store.load(copyId);
    const doc = d.ports.documents.decode(copy?.state ?? new Uint8Array());
    expect(doc.readText('main.tex')).toBe(tex('their text'));
    expect(doc.readText('sec.tex')).toBe('S');
    doc.destroy();
    expect(remote.calls.filter((c) => c.op !== 'list' && c.op !== 'download')).toEqual([]);
  });
});

describe('deleteOrLeave', () => {
  async function linked(d: Device, name: string): Promise<{ id: string; remoteId: string; key: string }> {
    const id = await d.app.createProject(name);
    const s = await d.app.openProject(id);
    s.setAutoCompile(false);
    await s.linkToRemote();
    await s.close();
    const remoteId = (await d.store.load(id))?.remote?.remoteId ?? '';
    return { id, remoteId, key: `remote:${remoteId}` };
  }

  it('refuses a project that is not in the trash list, touching nothing', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const p = await linked(d, 'Keep');
    await d.app.projects.organize((o) => withProjectsArchived(o, [p.key], true));
    await d.app.projects.load();
    remote.calls.length = 0;
    await expect(d.app.projects.deleteOrLeave(p.key)).rejects.toBeInstanceOf(NotInTrashError);
    expect(remote.calls).toEqual([]);
    expect(await d.store.load(p.id)).not.toBeNull();
    expect((await d.organization.load()).archived).toEqual([p.key]);
  });

  it("the owner's delete: one move to Drive's trash, the device's copy goes, the project is in no list and its key stays in the trash", async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const p = await linked(d, 'Mine');
    await d.app.projects.organize((o) => withProjectsTrashed(withProjectsTagged(withTag(o, { name: 'T', color: RED }, 't'), [p.key], 't', true), [p.key], true));
    const before = await d.organization.load();
    await d.app.projects.load();
    remote.calls.length = 0;
    expect(await d.app.projects.deleteOrLeave(p.key)).toBe('deleted');
    expect(remote.calls.map((c) => [c.op, c.remoteId, c.outcome])).toEqual([['trash', p.remoteId, 'ok']]);
    expect(remote.file(p.remoteId)?.trashed).toBe(true);
    expect(await d.store.load(p.id)).toBeNull();
    // Another computer of this person that has a copy keeps it in its trash (the personal sync shares this).
    expect(await d.organization.load()).toEqual(before);
    const after = await d.app.projects.load();
    expect(after.projects).toEqual([]);
    expect(counts(after.projects, after.organization)).toMatchObject({ all: 0, trashed: 0, byTag: { t: 0 } });
  });

  it('Drive unreachable: nothing at all is removed, and the error is passed on', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const p = await linked(d, 'Mine');
    await d.app.projects.organize((o) => withProjectsTrashed(o, [p.key], true));
    await d.app.projects.load();
    remote.failWith('network');
    await expect(d.app.projects.deleteOrLeave(p.key)).rejects.toBeInstanceOf(RemoteNetworkError);
    expect(await d.store.load(p.id)).not.toBeNull();
    expect((await d.organization.load()).trashed).toEqual([p.key]);
    remote.failWith('auth');
    await expect(d.app.projects.deleteOrLeave(p.key)).rejects.toBeInstanceOf(RemoteAuthError);
    expect(await d.store.load(p.id)).not.toBeNull();
    expect(remote.file(p.remoteId)?.trashed).toBe(false);
  });

  it("a collaborator's leave: the device's copy goes, and no request at all is made to Drive", async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const theirs = remote.seed('Theirs.texproj', await projectFile('Theirs', { 'main.tex': tex('t') }), { owner: 'Bob' });
    const id = await d.app.openRemoteProject(theirs.remoteId);
    const key = `remote:${theirs.remoteId}`;
    await d.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
    await d.app.projects.load();
    remote.calls.length = 0;
    expect(await d.app.projects.deleteOrLeave(key)).toBe('left');
    expect(remote.calls).toEqual([]);
    expect(await d.store.load(id)).toBeNull();
    expect(remote.file(theirs.remoteId)?.trashed).toBe(false);
    expect((await d.organization.load()).trashed).toEqual([]);
  });

  it('a left project stays out of every list after a new Drive listing that still holds it, and comes back when opened again', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const theirs = remote.seed('Theirs.texproj', await projectFile('Theirs', { 'main.tex': tex('t') }), { owner: 'Bob' });
    await d.app.openRemoteProject(theirs.remoteId);
    const key = `remote:${theirs.remoteId}`;
    await d.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
    await d.app.projects.load();
    expect(await d.app.projects.deleteOrLeave(key)).toBe('left');
    expect((await d.organization.load()).left).toEqual([key]);
    // Drive still lists it (it is still shared with this account).
    const after = await d.app.projects.load();
    expect(after.projects.some((p) => p.key === key)).toBe(true);
    for (const filter of [{ list: 'all' }, { list: 'shared' }, { list: 'trashed' }, { list: 'archived' }, { tag: null }] as ListFilter[]) {
      expect(visibleProjects(after.projects, after.organization, { filter, sort: { by: 'name', descending: false }, query: '' }).map((p) => p.key)).not.toContain(key);
    }
    expect(counts(after.projects, after.organization).shared).toBe(0);
    // Opened again on purpose (share link, "Open with", the picker): listed again.
    await d.app.openRemoteProject(theirs.remoteId);
    expect((await d.organization.load()).left).toEqual([]);
    const back = await d.app.projects.load();
    expect(visibleProjects(back.projects, back.organization, { filter: { list: 'shared' }, sort: { by: 'name', descending: false }, query: '' }).map((p) => p.key)).toEqual([key]);
  });

  it('works without a load first, from what the device knows: the stored owner decides, offline too', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const theirs = remote.seed('Theirs.texproj', await projectFile('Theirs', { 'main.tex': tex('t') }), { owner: 'Bob' });
    const id = await d.app.openRemoteProject(theirs.remoteId);
    const fresh = createApp(d.ports);
    await fresh.projects.organize((o) => withProjectsTrashed(o, [`remote:${theirs.remoteId}`], true));
    remote.failWith('network');
    remote.calls.length = 0;
    expect(await fresh.projects.deleteOrLeave(`remote:${theirs.remoteId}`)).toBe('left');
    expect(remote.calls).toEqual([]);
    expect(await d.store.load(id)).toBeNull();
  });

  it('a device-only project: deleted with no request to Drive; a Drive-only project of mine: trashed in Drive', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const id = await d.app.createProject('Local');
    const mine = remote.seed('Elsewhere.texproj', await projectFile('Elsewhere', { 'main.tex': tex('e') }));
    await d.app.projects.organize((o) => withProjectsTrashed(o, [`local:${id}`, `remote:${mine.remoteId}`], true));
    await d.app.projects.load();
    remote.calls.length = 0;
    expect(await d.app.projects.deleteOrLeave(`local:${id}`)).toBe('deleted');
    expect(remote.calls).toEqual([]);
    expect(await d.store.load(id)).toBeNull();
    expect(await d.app.projects.deleteOrLeave(`remote:${mine.remoteId}`)).toBe('deleted');
    expect(remote.calls.map((c) => c.op)).toEqual(['trash']);
    expect(remote.file(mine.remoteId)?.trashed).toBe(true);
    expect((await d.organization.load()).trashed).toEqual([`remote:${mine.remoteId}`]);
    expect((await d.app.projects.load()).projects).toEqual([]);
  });

  it("a file already gone from Drive: the owner's delete still takes the device's copy", async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const p = await linked(d, 'Mine');
    await d.app.projects.organize((o) => withProjectsTrashed(o, [p.key], true));
    await d.app.projects.load();
    remote.removeBehind(p.remoteId);
    expect(await d.app.projects.deleteOrLeave(p.key)).toBe('deleted');
    expect(await d.store.load(p.id)).toBeNull();
  });

  it("a project wrongly shown as mine (owner unknown) that Drive will not trash: nothing removed, Drive's refusal passed on", async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const theirs = remote.seed('Theirs.texproj', await projectFile('Theirs', { 'main.tex': tex('t') }), { owner: 'Bob' });
    remote.setOwner(theirs.remoteId, null);
    const id = await d.app.openRemoteProject(theirs.remoteId);
    remote.setOwner(theirs.remoteId, { name: 'Bob', me: false });
    const key = `remote:${theirs.remoteId}`;
    await d.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
    remote.failWith('network');
    await d.app.projects.load();   // offline: shown as mine (may edit, owner unknown)
    remote.failWith(null);
    await expect(d.app.projects.deleteOrLeave(key)).rejects.toBeInstanceOf(RemoteAuthError);
    expect(await d.store.load(id)).not.toBeNull();
    expect(remote.file(theirs.remoteId)?.trashed).toBe(false);
  });
});

describe('a row acted on after the project or the list changed (project-list-actions)', () => {
  it('DeletedIsGone (cx3): a project saved to Drive in another tab, deleted from its old row, is gone from this device and from Drive', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const id = await d.app.createProject('X');
    const key = (await d.app.projects.load()).projects[0]?.key ?? '';
    expect(key).toBe(`local:${id}`);
    await saveToDrive(createApp(d.ports), id);
    const [file] = liveFiles(remote);
    await d.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
    expect(await d.app.projects.deleteOrLeave(key)).toBe('deleted');
    expect(await d.store.load(id)).toBeNull();
    expect(liveFiles(remote)).toEqual([]);
    const after = await d.app.projects.load();
    expect([keysOf(after.projects, after.organization, 'all'), keysOf(after.projects, after.organization, 'trashed')]).toEqual([[], []]);
    // As any project deleted in Drive: its place in the trash list is kept for another computer, under its Drive key.
    expect(after.organization.trashed).toEqual([`remote:${file ?? ''}`]);
  });

  it('DeletedIsGone (cx3): also when it was in the trash list already, and its place there moved to its Drive key', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const id = await d.app.createProject('X');
    const key = (await d.app.projects.load()).projects[0]?.key ?? '';
    await d.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
    await saveToDrive(createApp(d.ports), id);
    const [file] = liveFiles(remote);
    expect((await d.organization.load()).trashed).toEqual([`remote:${file ?? ''}`]);
    expect(await d.app.projects.deleteOrLeave(key)).toBe('deleted');
    expect(await d.store.load(id)).toBeNull();
    expect(liveFiles(remote)).toEqual([]);
    expect((await d.organization.load()).trashed).toEqual([`remote:${file ?? ''}`]);
  });

  for (const owner of [undefined, 'Bob']) {
    it(`LastIsWhatIsShown (cx7), ${owner ? 'LeaveIsLeft (cx6)' : 'DeletedIsGone (cx4)'}: a load that fails after a newer one was shown does not take the row away from ${owner ? 'Leave' : 'Delete'}`, async () => {
      const remote = new HeldListings();
      const d = device(remote);
      await d.app.createProject('On this device');
      const file = remote.seed('X.texproj', await projectFile('X', { 'main.tex': tex('x') }), owner ? { owner } : {});
      const key = `remote:${file.remoteId}`;
      const first = deferred();
      remote.holds = [first.promise];
      const load1 = d.app.projects.load();
      expect(byKey((await d.app.projects.load()).projects, key)).toBeDefined();
      first.reject(new RemoteNetworkError('late'));
      expect((await load1).remote).toBe('offline');
      await d.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
      expect(await d.app.projects.deleteOrLeave(key)).toBe(owner ? 'left' : 'deleted');
      expect(liveFiles(remote)).toEqual(owner ? [file.remoteId] : []);
      expect((await d.organization.load()).left).toEqual(owner ? [key] : []);
      const after = await d.app.projects.load();
      expect(keysOf(after.projects, after.organization, 'trashed')).toEqual([]);
    });
  }

  it('DeletedStaysDeleted (cx2): a link stored between the last listing of a delete and its removal takes its file to the trash too', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const id = await d.app.createProject('X');
    const key = `local:${id}`;
    await d.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
    const held = holdListing(d, 2);
    const deleting = d.app.projects.deleteOrLeave(key);
    await held.listed;
    await saveToDrive(createApp(d.ports), id);
    const [file] = liveFiles(remote);
    held.release();
    expect(await deleting).toBe('deleted');
    expect(await d.store.load(id)).toBeNull();
    expect(liveFiles(remote)).toEqual([]);
    expect((await d.organization.load()).trashed).toEqual([`remote:${file ?? ''}`]);
  });

  it('(cx2) the same with Drive out of reach by then is an error, not "deleted": the file is in the trash list at the next load', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const id = await d.app.createProject('X');
    const key = `local:${id}`;
    await d.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
    const held = holdListing(d, 2);
    const deleting = d.app.projects.deleteOrLeave(key);
    await held.listed;
    await saveToDrive(createApp(d.ports), id);
    const [file] = liveFiles(remote);
    remote.failNext('network');
    held.release();
    const error = await deleting.catch((e: unknown) => e);
    // Not the error the screen answers with "Nothing was removed".
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RemoteNetworkError);
    const after = await d.app.projects.load();
    expect(keysOf(after.projects, after.organization, 'trashed')).toEqual([`remote:${file ?? ''}`]);
  });

  it('a key that names no project any more is an UnknownProjectError, never "deleted", and touches nothing', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const id = await d.app.createProject('X');
    await d.app.projects.load();
    await createApp(d.ports).removeProject(id);
    const keys = [`local:${id}`, 'remote:nowhere'];
    await d.app.projects.organize((o) => withProjectsTrashed(o, keys, true));
    const before = await d.organization.load();
    remote.calls.length = 0;
    for (const key of keys) await expect(d.app.projects.deleteOrLeave(key)).rejects.toBeInstanceOf(UnknownProjectError);
    expect(remote.calls).toEqual([]);
    expect(await d.organization.load()).toEqual(before);
  });
});

describe('a project restored in another tab while it is being deleted or left (project-list-actions cx1)', () => {
  const restore = (d: Device, key: string) => createApp(d.ports).projects.organize((o) => withProjectsTrashed(o, [key], false));

  it('RestoreWins: restored while its file goes to the Drive trash, its copy on this device stays', async () => {
    const answer = deferred();
    const asked = deferred();
    const remote = new (class extends MemoryRemoteStore {
      override async trash(remoteId: string): Promise<void> {
        await super.trash(remoteId);
        asked.release();
        await answer.promise;
      }
    })();
    const d = device(remote);
    const id = await d.app.createProject('X');
    await saveToDrive(d.app, id);
    const key = (await d.app.projects.load()).projects[0]?.key ?? '';
    await d.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
    const deleting = d.app.projects.deleteOrLeave(key);
    await asked.promise;
    await restore(d, key);
    answer.release();
    await expect(deleting).rejects.toBeInstanceOf(NotInTrashError);
    expect(await d.store.load(id)).not.toBeNull();
    expect((await d.organization.load()).trashed).toEqual([]);
  });

  it('RestoreWins: restored before its file goes to the Drive trash, nothing is sent to Drive and its copy stays', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const id = await d.app.createProject('X');
    await saveToDrive(d.app, id);
    const key = (await d.app.projects.load()).projects[0]?.key ?? '';
    await d.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
    const held = holdListing(d, 1);
    remote.calls.length = 0;
    const deleting = d.app.projects.deleteOrLeave(key);
    await held.listed;
    await restore(d, key);
    held.release();
    await expect(deleting).rejects.toBeInstanceOf(NotInTrashError);
    expect(remote.calls).toEqual([]);
    expect(await d.store.load(id)).not.toBeNull();
  });

  it('RestoreWins: a project only on this device, restored up to its last listing, stays', async () => {
    for (const listing of [1, 2]) {
      const d = device(new MemoryRemoteStore());
      const id = await d.app.createProject('X');
      const key = `local:${id}`;
      await d.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
      const held = holdListing(d, listing);
      const deleting = d.app.projects.deleteOrLeave(key);
      await held.listed;
      await restore(d, key);
      held.release();
      await expect(deleting).rejects.toBeInstanceOf(NotInTrashError);
      expect(await d.store.load(id)).not.toBeNull();
    }
  });

  it('RestoreWins: saved to Drive and then restored under its Drive key, it stays, here and in Drive', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const id = await d.app.createProject('X');
    const key = `local:${id}`;
    await d.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
    const held = holdListing(d, 1);
    const deleting = d.app.projects.deleteOrLeave(key);
    await held.listed;
    await saveToDrive(createApp(d.ports), id);
    await restore(d, `remote:${liveFiles(remote)[0] ?? ''}`);
    held.release();
    await expect(deleting).rejects.toBeInstanceOf(NotInTrashError);
    expect(await d.store.load(id)).not.toBeNull();
    expect(liveFiles(remote)).toHaveLength(1);
  });

  it("RestoreWins: someone else's project, restored while it is being left, stays and is not left", async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const theirs = remote.seed('Theirs.texproj', await projectFile('Theirs', { 'main.tex': tex('t') }), { owner: 'Bob' });
    const id = await d.app.openRemoteProject(theirs.remoteId);
    const key = `remote:${theirs.remoteId}`;
    await d.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
    await d.app.projects.load();
    const held = holdListing(d, 1);
    const leaving = d.app.projects.deleteOrLeave(key);
    await held.listed;
    await restore(d, key);
    held.release();
    await expect(leaving).rejects.toBeInstanceOf(NotInTrashError);
    expect(await d.store.load(id)).not.toBeNull();
    expect((await d.organization.load()).left).toEqual([]);
  });
});

describe('a load on its way while a project changes (project-list-actions)', () => {
  it('ListedOnce (cx11): a project saved to Drive after the load read this device, and before Drive listed its files, is one row', async () => {
    const remote = new HeldListings();
    const d = device(remote);
    const id = await d.app.createProject('X');
    const listing = deferred();
    remote.holds = [listing.promise];
    const load = d.app.projects.load();
    await Promise.resolve();
    await saveToDrive(createApp(d.ports), id);
    listing.release();
    const [file] = liveFiles(remote);
    expect((await load).projects.map((p) => [p.key, p.localId])).toEqual([[`remote:${file ?? ''}`, id]]);
  });

  it('GoneNotShown (cx8): a project only on this device, deleted while a load waits for Drive, does not come back with its answer', async () => {
    const remote = new HeldListings();
    const d = device(remote);
    const id = await d.app.createProject('X');
    const key = `local:${id}`;
    await d.app.projects.load();
    const listing = deferred();
    remote.holds = [listing.promise];
    const load = d.app.projects.load();
    await d.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
    expect(await d.app.projects.deleteOrLeave(key)).toBe('deleted');
    listing.release();
    expect((await load).projects).toEqual([]);
  });

  it('GoneNotShown (cx8): nor one in Drive, when Drive made its answer before the delete', async () => {
    // The answer is made at once and reaches the browser when the test says.
    const answer = deferred();
    let hold = false;
    const remote = new (class extends MemoryRemoteStore {
      override async list(): ReturnType<MemoryRemoteStore['list']> {
        const made = await super.list();
        if (hold) await answer.promise;
        return made;
      }
    })();
    const d = device(remote);
    const id = await d.app.createProject('X');
    await saveToDrive(d.app, id);
    const key = (await d.app.projects.load()).projects[0]?.key ?? '';
    await d.app.projects.organize((o) => withProjectsTrashed(o, [key], true));
    hold = true;
    const load = d.app.projects.load();
    await vi.advanceTimersByTimeAsync(0);
    expect(await d.app.projects.deleteOrLeave(key)).toBe('deleted');
    answer.release();
    expect((await load).projects).toEqual([]);
    // Nor do the actions know it: they act on what is shown.
    await expect(d.app.projects.deleteOrLeave(key)).rejects.toBeInstanceOf(UnknownProjectError);
  });

  for (const fresh of [false, true]) {
    it(`ListedOnce (cx11): a ${fresh ? '"Save as a new file"' : '"Save to Google Drive"'} that ends after its editor closed tells the list, with no tag or flag to move`, async () => {
      const remote = new MemoryRemoteStore();
      const d = device(remote);
      const id = await d.app.createProject('X');
      if (fresh) {
        await saveToDrive(d.app, id);
        remote.removeBehind(liveFiles(remote)[0] ?? '');
      }
      const s = await d.app.openProject(id);
      s.setAutoCompile(false);
      if (fresh) await s.syncNow();
      const before = (await d.store.load(id))?.remote?.remoteId;
      remote.pause();
      const linking = s.linkToRemote();
      await vi.advanceTimersByTimeAsync(0);
      expect(remote.inFlight).toBe(1);
      await s.close();
      // What the list finds on the device each time it is told.
      const told: (string | null | undefined)[] = [];
      d.app.projects.onChange(() => void d.store.load(id).then((stored) => told.push(stored?.remote?.remoteId)));
      remote.resume();
      await linking;
      await vi.advanceTimersByTimeAsync(0);
      expect(liveFiles(remote)).not.toContain(before);
      expect(told).toContain(liveFiles(remote)[0]);
    });
  }

  it('a store that cannot be read fails the load at once, without waiting for Drive', async () => {
    const remote = new HeldListings();
    const d = device(remote);
    d.store.list = () => Promise.reject(new Error('the database is gone'));
    remote.holds = [deferred().promise];
    await expect(d.app.projects.load()).rejects.toThrow('the database is gone');
  });
});

describe('exportZip and templates', () => {
  it('exports a device project and a Drive-only one (not stored)', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    const id = await d.app.createProject('Paper');
    const local = await d.app.projects.exportZip(`local:${id}`);
    expect(local.name).toBe('Paper');
    expect((await d.ports.archive.unzip(local.bytes)).map((e) => e.path)).toEqual(['main.tex']);
    const theirs = remote.seed('Theirs.texproj', await projectFile('Theirs', { 'main.tex': tex('t') }));
    await d.app.projects.load();
    const drive = await d.app.projects.exportZip(`remote:${theirs.remoteId}`);
    expect(drive.name).toBe('Theirs');
    expect(new TextDecoder().decode((await d.ports.archive.unzip(drive.bytes))[0]?.bytes)).toBe(tex('t'));
    expect((await d.app.listProjects()).map((m) => m.id)).toEqual([id]);
    await expect(d.app.projects.exportZip('remote:nope')).rejects.toBeInstanceOf(UnknownProjectError);
  });

  it('createFromTemplate imports the zip as a new device project and tells listeners', async () => {
    const d = device(new MemoryRemoteStore());
    let told = 0;
    d.app.projects.onChange(() => told++);
    const zip = await d.ports.archive.zip([{ path: 'main.tex', bytes: utf8(tex('Template')) }, { path: 'figure.png', bytes: Uint8Array.from([1, 2]) }]);
    const id = await d.app.createFromTemplate('From template', zip);
    expect(told).toBe(1);
    const { projects } = await d.app.projects.load();
    expect(byKey(projects, `local:${id}`)?.name).toBe('From template');
    const stored = await d.store.load(id);
    const doc = d.ports.documents.decode(stored?.state ?? new Uint8Array());
    expect(doc.getSettings().mainFile).toBe('main.tex');
    expect([...doc.listFiles().keys()].sort()).toEqual(['figure.png', 'main.tex']);
    doc.destroy();
    await expect(d.app.createFromTemplate('', zip)).rejects.toBeInstanceOf(ProjectNameError);
  });

  it('decodes nothing it does not need: load reads no project', async () => {
    const remote = new MemoryRemoteStore();
    const d = device(remote);
    for (let i = 0; i < 5; i++) await d.app.createProject(`P${i}`);
    const load = vi.spyOn(d.store, 'load');
    await d.app.projects.load();
    expect(load).not.toHaveBeenCalled();
    expect(remote.calls.filter((c) => c.op === 'download')).toEqual([]);
  });
});
