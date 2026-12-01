// ProjectSession.references (M4c) on one device, and on two devices that meet only
// through Drive. The room cases are in collab-session.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseBibEntries } from '@core/domain';
import type { Ports, ProjectSession } from '../index';
import { NotLinkedError, ReadOnlyProjectError } from '../index';
import type { Account } from '../shared/ports/auth';
import { ReferenceAuthError, ReferenceNetworkError, ReferenceNotFoundError } from '../features/references/reference-source-port';
import {
  FAKE_REFERENCE_COLLECTIONS,
  FAKE_REFERENCE_KEYS,
  FAKE_REFERENCE_LIBRARIES,
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  FakeReferenceService,
  FakeReferenceSource,
  FakeSharing,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
  type MemoryProjectDocument,
} from '../testing/index';
import { createApp } from './create-app';
import { AUTOSAVE_DEBOUNCE_MS, COMPILE_DEBOUNCE_MS } from './project-session';
import { UPLOAD_DEBOUNCE_MS, contentFingerprint } from '../features/drive-sync/sync';
import { inMemoryPorts } from '../testing/in-memory-ports';

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const settle = () => tick(COMPILE_DEBOUNCE_MS + UPLOAD_DEBOUNCE_MS + AUTOSAVE_DEBOUNCE_MS + 1_000);
const decoder = new TextDecoder();

interface Device {
  ports: Ports;
  store: MemoryProjectStore;
  compiler: FakeCompiler;
  source: FakeReferenceSource;
  app: ReturnType<typeof createApp>;
}

function device(remote: MemoryRemoteStore, service: FakeReferenceService, account: Account | null = { email: 'ada@example.test', name: 'Ada Lovelace' }): Device {
  const store = new MemoryProjectStore();
  const compiler = new FakeCompiler({ delayMs: 10 });
  const source = new FakeReferenceSource({ service });
  let n = 0;
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler,
    store,
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth: account ? new FakeAuth({ signedIn: true, account }) : new FakeAuth(),
    remote,
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: source,
    newId: () => `p${++n}`,
    now: () => Date.now(),
  };
  return { ports, store, compiler, source, app: createApp(ports) };
}

const thesis = (format: 'bibtex' | 'biblatex' = 'bibtex') => ({ libraryId: FAKE_REFERENCE_LIBRARIES.user, collectionId: FAKE_REFERENCE_COLLECTIONS.thesis, format });
const NAMES = { library: 'Ada Lovelace', collection: 'Thesis' };

async function setup(options: { connected?: boolean } = {}) {
  const service = new FakeReferenceService();
  const remote = new MemoryRemoteStore();
  const d = device(remote, service);
  if (options.connected ?? true) await d.source.connect(FAKE_REFERENCE_KEYS.good, { remember: false });
  const s = await d.app.openProject(await d.app.createProject('Paper'));
  s.setAutoCompile(false);
  return { service, remote, d, s, doc: s.document as MemoryProjectDocument };
}

function updates(s: ProjectSession): Uint8Array[] {
  const out: Uint8Array[] = [];
  s.document.onLocalUpdate((u) => out.push(u));
  return out;
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('references: link', () => {
  it('fetches the source, then writes the file and its link in one change; returns the entries and the key report', async () => {
    const { service, s } = await setup();
    service.slow(100);
    const sent = updates(s);
    const progress: [number, number | null][] = [];
    const linking = s.references.link('refs.bib', thesis(), NAMES, { onProgress: (d, t) => progress.push([d, t]) });
    await tick(50);
    // Nothing is written while the export is on its way.
    expect(s.document.listFiles().has('refs.bib')).toBe(false);
    expect(sent).toEqual([]);
    await tick(100);
    const result = await linking;
    expect(sent).toHaveLength(1);
    const text = s.document.readText('refs.bib');
    expect(parseBibEntries(text)).toHaveLength(4);
    expect(result.entries).toBe(4);
    // The fixture's thesis items: two stored keys, two made up as name_word_year.
    expect(result.keys).toEqual({ duplicates: [], caseDuplicates: [], generatedLooking: 2 });
    expect(s.references.links()).toEqual(
      new Map([
        [
          'refs.bib',
          {
            provider: 'zotero',
            libraryId: FAKE_REFERENCE_LIBRARIES.user,
            libraryName: 'Ada Lovelace',
            collectionId: FAKE_REFERENCE_COLLECTIONS.thesis,
            collectionName: 'Thesis',
            format: 'bibtex',
            version: service.version(),
            // When the export arrived, 100 ms in.
            refreshedAt: 1_800_000_000_100,
            refreshedBy: 'Ada Lovelace',
          },
        ],
      ]),
    );
    expect(progress.at(-1)).toEqual([4, 4]);
    await s.close();
  });

  it('a whole library has no collection name, whatever the caller passed', async () => {
    const { s } = await setup();
    await s.references.link('lib.bib', { libraryId: FAKE_REFERENCE_LIBRARIES.user, collectionId: null, format: 'biblatex' }, { library: 'Mine', collection: 'ignored' });
    expect(s.references.links().get('lib.bib')).toMatchObject({ libraryName: 'Mine', collectionId: null, collectionName: null, format: 'biblatex' });
    expect(s.document.readText('lib.bib')).toContain('date = ');
    await s.close();
  });

  it('a cancelled fetch changes nothing and rejects with the reason', async () => {
    const { service, s } = await setup();
    service.libraryWithItems(900);
    service.slow(100);
    const sent = updates(s);
    const ac = new AbortController();
    const reason = new Error('cancelled by the user');
    const linking = rejection(s.references.link('refs.bib', { libraryId: FAKE_REFERENCE_LIBRARIES.user, collectionId: null, format: 'bibtex' }, NAMES, { signal: ac.signal }));
    await tick(350);
    ac.abort(reason);
    expect(await linking).toBe(reason);
    await tick(2_000);
    expect(s.document.listFiles().has('refs.bib')).toBe(false);
    expect(s.references.links().size).toBe(0);
    expect(sent).toEqual([]);
    await s.close();
  });

  it('an export that arrives after the caller cancelled, or after this person became a viewer, is not written', async () => {
    const { s, d, remote } = await setup();
    await s.linkToRemote();
    const remoteId = remote.files()[0]?.meta.remoteId ?? '';
    const real = d.source.export.bind(d.source);
    let release = (): void => {};
    // A port that does not watch the signal: its answer arrives anyway, when released.
    d.source.export = async (src) => {
      await new Promise<void>((r) => {
        release = r;
      });
      return real(src);
    };
    const sent = updates(s);
    const ac = new AbortController();
    const reason = new Error('cancelled');
    const cancelled = rejection(s.references.link('refs.bib', thesis(), NAMES, { signal: ac.signal }));
    await tick(0);
    ac.abort(reason);
    release();
    expect(await cancelled).toBe(reason);
    const demoted = rejection(s.references.link('refs.bib', thesis(), NAMES));
    await tick(0);
    // Drive takes the right to edit away while the export is on its way.
    remote.setCanEdit(remoteId, false);
    await s.syncNow();
    expect(s.getRole()).toBe('viewer');
    release();
    expect(await demoted).toBeInstanceOf(ReadOnlyProjectError);
    expect(s.document.listFiles().has('refs.bib')).toBe(false);
    expect(sent).toEqual([]);
    await s.close();
  });

  it("a failed fetch changes nothing and rejects with the port's error, unchanged", async () => {
    const { service, s } = await setup();
    const sent = updates(s);
    const failure = new ReferenceNetworkError('export: the connection was lost');
    service.failNext(failure);
    expect(await rejection(s.references.link('refs.bib', thesis(), NAMES))).toBe(failure);
    service.deleteCollection();
    expect(await rejection(s.references.link('refs.bib', thesis(), NAMES))).toBeInstanceOf(ReferenceNotFoundError);
    expect(s.document.listFiles().has('refs.bib')).toBe(false);
    expect(sent).toEqual([]);
    await s.close();
  });

  it('onto an existing text file it replaces the text (the caller confirmed); onto a binary file, or a path that is not .bib, it refuses before fetching', async () => {
    const { service, s } = await setup();
    s.document.createText('refs.bib', '@book{mine, title={Typed by hand}}\n');
    const id = s.document.fileIds().get('refs.bib');
    await s.references.link('refs.bib', thesis(), NAMES);
    expect(s.document.readText('refs.bib')).not.toContain('Typed by hand');
    expect(s.document.fileIds().get('refs.bib')).toBe(id);
    await s.addBinary('fig.bib', new Uint8Array([1, 2, 3]));
    const before = service.requests;
    await expect(s.references.link('fig.bib', thesis(), NAMES)).rejects.toThrow(/binary/);
    await expect(s.references.link('notes.tex', thesis(), NAMES)).rejects.toThrow(/\.bib/);
    await expect(s.references.link('../out.bib', thesis(), NAMES)).rejects.toThrow();
    expect(service.requests).toBe(before);
    expect(s.references.links().has('fig.bib')).toBe(false);
    await s.close();
  });
});

describe('references: refresh and unlink', () => {
  it('with nothing changed, one request and nothing touched, not even the refresh time', async () => {
    const { service, s } = await setup();
    await s.references.link('refs.bib', thesis(), NAMES);
    const link = s.references.links().get('refs.bib');
    await tick(60_000);
    const sent = updates(s);
    const before = service.requests;
    expect(await s.references.refresh('refs.bib')).toEqual({ status: 'unchanged' });
    expect(service.requests).toBe(before + 1);
    expect(service.log.at(-1)?.ifNewerThan).toBe(link?.version);
    expect(s.references.links().get('refs.bib')).toEqual(link);
    expect(sent).toEqual([]);
    await s.close();
  });

  it('after a change, the new text and the new version in one change', async () => {
    const { service, s } = await setup();
    await s.references.link('refs.bib', thesis(), NAMES);
    const link = s.references.links().get('refs.bib');
    service.changeLibrary();
    await tick(60_000);
    const sent = updates(s);
    const result = await s.references.refresh('refs.bib');
    expect(result).toEqual({ status: 'updated', entries: 5, keys: { duplicates: [], caseDuplicates: [], generatedLooking: 2 } });
    expect(sent).toHaveLength(1);
    expect(s.document.readText('refs.bib')).toContain('Added on another device');
    expect(s.references.links().get('refs.bib')).toEqual({ ...link, version: service.version(), refreshedAt: Date.now() });
    await s.close();
  });

  it('the same text at a new version (another collection changed) is unchanged, and nothing is touched', async () => {
    const { service, s } = await setup();
    await s.references.link('refs.bib', thesis(), NAMES);
    const link = s.references.links().get('refs.bib');
    service.addItem({ title: 'Elsewhere', authors: ['Doe, J.'], year: '2000', collections: [FAKE_REFERENCE_COLLECTIONS.reading] });
    const sent = updates(s);
    expect(await s.references.refresh('refs.bib')).toEqual({ status: 'unchanged' });
    expect(s.references.links().get('refs.bib')).toEqual(link);
    expect(sent).toEqual([]);
    await s.close();
  });

  it('a cancelled or failed refresh changes nothing; the file and its link stay', async () => {
    const { service, s } = await setup();
    await s.references.link('refs.bib', thesis(), NAMES);
    const text = s.document.readText('refs.bib');
    const link = s.references.links().get('refs.bib');
    const sent = updates(s);
    service.deleteCollection();
    expect(await rejection(s.references.refresh('refs.bib'))).toBeInstanceOf(ReferenceNotFoundError);
    const lost = new ReferenceAuthError('export: the key cannot read this library');
    service.failNext(lost);
    expect(await rejection(s.references.refresh('refs.bib'))).toBe(lost);
    expect(s.document.readText('refs.bib')).toBe(text);
    expect(s.references.links().get('refs.bib')).toEqual(link);
    expect(sent).toEqual([]);
    await s.close();
  });

  it('a file unlinked, removed or relinked during the fetch: NotLinkedError and nothing written; renamed: written where it is now', async () => {
    const { service, s } = await setup();
    await s.references.link('refs.bib', thesis(), NAMES);
    service.slow(100);
    service.changeLibrary();
    const during = async (change: () => void) => {
      const p = rejection(s.references.refresh('refs.bib'));
      await tick(10);
      change();
      await tick(200);
      return p;
    };
    expect(await during(() => s.references.unlink('refs.bib'))).toBeInstanceOf(NotLinkedError);
    expect(s.document.readText('refs.bib')).not.toContain('Added on another device');
    service.slow(0);
    await s.references.link('refs.bib', thesis(), NAMES);
    service.slow(100);
    service.changeLibrary();
    expect(await during(() => s.document.setFileLink('refs.bib', { ...(s.references.links().get('refs.bib') ?? never()), collectionId: FAKE_REFERENCE_COLLECTIONS.reading }))).toBeInstanceOf(NotLinkedError);
    s.document.setFileLink('refs.bib', { ...(s.references.links().get('refs.bib') ?? never()), collectionId: FAKE_REFERENCE_COLLECTIONS.thesis });
    expect(await during(() => s.document.remove('refs.bib'))).toBeInstanceOf(NotLinkedError);
    expect(s.document.listFiles().has('refs.bib')).toBe(false);
    service.slow(0);
    await s.references.link('refs.bib', thesis(), NAMES);
    service.changeLibrary();
    service.slow(100);
    const p = s.references.refresh('refs.bib');
    await tick(10);
    s.document.rename('refs.bib', 'bib/zotero.bib');
    await tick(200);
    expect((await p).status).toBe('updated');
    expect(s.document.readText('bib/zotero.bib')).toContain('Added on another device');
    expect(s.document.listFiles().has('refs.bib')).toBe(false);
    await expect(s.references.refresh('main.tex')).rejects.toBeInstanceOf(NotLinkedError);
    await s.close();
  });

  it('unlink keeps the file as an ordinary file; a file with no link is left alone', async () => {
    const { s } = await setup();
    await s.references.link('refs.bib', thesis(), NAMES);
    const text = s.document.readText('refs.bib');
    const sent = updates(s);
    s.references.unlink('refs.bib');
    expect(s.references.links().size).toBe(0);
    expect(s.document.readText('refs.bib')).toBe(text);
    expect(sent).toHaveLength(1);
    s.references.unlink('refs.bib');
    s.references.unlink('main.tex');
    s.references.unlink('missing.bib');
    expect(sent).toHaveLength(1);
    await s.close();
  });
});

describe('references: whose key, and who may', () => {
  it('a collaborator on another device without a key gets ReferenceAuthError unchanged, and nothing changes; with their own key it works', async () => {
    const { service, remote, s } = await setup();
    await s.references.link('refs.bib', thesis(), NAMES);
    await s.linkToRemote();
    const remoteId = remote.files()[0]?.meta.remoteId ?? '';
    const bob = device(remote, service, { email: 'bob@example.test', name: 'Bob' });
    const sb = await bob.app.openProject(await bob.app.openRemoteProject(remoteId));
    sb.setAutoCompile(false);
    await tick(0);
    expect(sb.references.links().get('refs.bib')).toMatchObject({ refreshedBy: 'Ada Lovelace' });
    service.changeLibrary();
    const before = service.requests;
    const error = await rejection(sb.references.refresh('refs.bib'));
    expect(error).toBeInstanceOf(ReferenceAuthError);
    expect(service.requests).toBe(before);
    expect(sb.document.readText('refs.bib')).not.toContain('Added on another device');
    // Bob's own key, which cannot read Ada's library: refused by the service, nothing changes.
    await bob.source.connect(FAKE_REFERENCE_KEYS.other, { remember: false });
    expect(await rejection(sb.references.refresh('refs.bib'))).toBeInstanceOf(ReferenceAuthError);
    // A key that can read it: refreshed, under Bob's name.
    await bob.source.connect(FAKE_REFERENCE_KEYS.good, { remember: false });
    expect((await sb.references.refresh('refs.bib')).status).toBe('updated');
    expect(sb.references.links().get('refs.bib')?.refreshedBy).toBe('Bob');
    await s.close();
    await sb.close();
  });

  it('the key is never in the document, the stored project, the upload, or an error', async () => {
    const { service, remote, d, s } = await setup();
    await d.source.connect(FAKE_REFERENCE_KEYS.good, { remember: true });
    await s.references.link('refs.bib', thesis(), NAMES);
    await s.linkToRemote();
    const errors: unknown[] = [];
    service.failNext(new ReferenceNetworkError('x'));
    errors.push(await rejection(s.references.refresh('refs.bib')));
    service.revokeKey(FAKE_REFERENCE_KEYS.good);
    service.changeLibrary();
    errors.push(await rejection(s.references.refresh('refs.bib')));
    errors.push(await rejection(s.references.link('other.bib', { libraryId: FAKE_REFERENCE_LIBRARIES.forbidden, collectionId: null, format: 'bibtex' }, NAMES)));
    await settle();
    await s.flush();
    const key = FAKE_REFERENCE_KEYS.good;
    expect(decoder.decode(s.document.encode())).not.toContain(key);
    const stored = await d.store.load(s.id);
    expect(JSON.stringify(stored, (_k, v: unknown) => (v instanceof Uint8Array ? decoder.decode(v) : v))).not.toContain(key);
    for (const f of remote.files()) expect(decoder.decode((await remote.download(f.meta.remoteId)).bytes)).not.toContain(key);
    for (const e of errors) {
      expect(e).toBeInstanceOf(Error);
      expect(String((e as Error).message) + String((e as Error).stack)).not.toContain(key);
    }
    await s.close();
  });

  it('a viewer gets ReadOnlyProjectError from link, refresh and unlink; nothing is fetched or changed', async () => {
    const { service, remote, s } = await setup();
    await s.references.link('refs.bib', thesis(), NAMES);
    await s.linkToRemote();
    const remoteId = remote.files()[0]?.meta.remoteId ?? '';
    remote.setCanEdit(remoteId, false);
    const v = device(remote, service);
    await v.source.connect(FAKE_REFERENCE_KEYS.good, { remember: false });
    const sv = await v.app.openProject(await v.app.openRemoteProject(remoteId));
    sv.setAutoCompile(false);
    await tick(0);
    expect(sv.getRole()).toBe('viewer');
    const before = service.requests;
    const sent = updates(sv);
    expect(await rejection(sv.references.link('new.bib', thesis(), NAMES))).toBeInstanceOf(ReadOnlyProjectError);
    expect(await rejection(sv.references.refresh('refs.bib'))).toBeInstanceOf(ReadOnlyProjectError);
    expect(() => sv.references.unlink('refs.bib')).toThrow(ReadOnlyProjectError);
    expect(service.requests).toBe(before);
    expect(sent).toEqual([]);
    expect(sv.references.links().size).toBe(1);
    // Reading is open to everyone.
    expect(sv.references.entries()).toHaveLength(4);
    await s.close();
    await sv.close();
  });
});

describe('references: links, entries, onChange, saving and close', () => {
  it('links() follows a rename and loses a removed file; onChange fires for links and .bib files, not for typing elsewhere', async () => {
    const { s, doc } = await setup();
    let calls = 0;
    s.references.onChange(() => calls++);
    await s.references.link('refs.bib', thesis(), NAMES);
    expect(calls).toBe(1);
    doc.setText('main.tex', 'typing in the main file');
    expect(calls).toBe(1);
    doc.createText('hand.bib', '@book{h, title={H}}');
    expect(calls).toBe(2);
    s.document.rename('refs.bib', 'zotero.bib');
    expect(calls).toBe(3);
    expect([...s.references.links().keys()]).toEqual(['zotero.bib']);
    s.references.unlink('zotero.bib');
    expect(calls).toBe(4);
    s.document.remove('zotero.bib');
    expect(calls).toBe(5);
    expect(s.references.links().size).toBe(0);
    await s.close();
  });

  it('entries() reads every .bib file once and keeps the result until one of them changes', async () => {
    const { service, s, doc } = await setup();
    service.libraryWithItems(5000);
    await s.references.link('big.bib', { libraryId: FAKE_REFERENCE_LIBRARIES.user, collectionId: null, format: 'bibtex' }, NAMES);
    doc.createText('hand.bib', '@book{hand, title={By hand}, year=1999}');
    const reads = vi.spyOn(doc, 'readText');
    const bigReads = () => reads.mock.calls.filter(([p]) => p === 'big.bib').length;
    const all = s.references.entries();
    expect(all).toHaveLength(5001);
    expect(all.at(-1)).toMatchObject({ path: 'hand.bib', key: 'hand', title: 'By hand', year: '1999', line: 1 });
    expect(new Set(all.map((e) => e.path))).toEqual(new Set(['big.bib', 'hand.bib']));
    expect(bigReads()).toBe(1);
    // Typing in other files: nothing is read again, and the same list comes back.
    for (let i = 0; i < 50; i++) doc.setText('main.tex', `keystroke ${i}`);
    expect(s.references.entries()).toBe(all);
    expect(bigReads()).toBe(1);
    // A change in hand.bib reads hand.bib again, not big.bib.
    doc.setText('hand.bib', '@book{hand2, title={Again}}');
    const next = s.references.entries();
    expect(next.at(-1)?.key).toBe('hand2');
    expect(bigReads()).toBe(1);
    // Renamed out of .bib: gone from the entries.
    s.document.rename('hand.bib', 'hand.txt');
    expect(s.references.entries()).toHaveLength(5000);
    await s.close();
  });

  it('a link change is saved and uploaded like an edit, and counts in the fingerprint', async () => {
    const { remote, d, s } = await setup();
    await s.linkToRemote();
    await settle();
    const revision = () => remote.files()[0]?.meta.revision;
    let rev = revision();
    await s.references.link('refs.bib', thesis(), NAMES);
    await settle();
    expect(revision()).not.toBe(rev);
    expect(s.getSyncState().status).toBe('synced');
    rev = revision();
    const fp = contentFingerprint(s.document);
    s.references.unlink('refs.bib');
    expect(contentFingerprint(s.document)).not.toBe(fp);
    await settle();
    expect(revision()).not.toBe(rev);
    const stored = await d.store.load(s.id);
    expect(d.ports.documents.decode(stored?.state ?? new Uint8Array()).fileLinks().size).toBe(0);
    await s.close();
  });

  it('close() aborts a fetch in flight: nothing written, nothing heard after', async () => {
    const { service, s, d } = await setup();
    service.libraryWithItems(900);
    service.slow(100);
    let calls = 0;
    s.references.onChange(() => calls++);
    const progress: number[] = [];
    const linking = rejection(s.references.link('refs.bib', { libraryId: FAKE_REFERENCE_LIBRARIES.user, collectionId: null, format: 'bibtex' }, NAMES, { onProgress: (n) => progress.push(n) }));
    await tick(250);
    const heard = progress.length;
    await s.close();
    expect(await linking).toBeInstanceOf(Error);
    const requests = service.requests;
    await tick(5_000);
    expect(service.requests).toBe(requests);
    expect(progress).toHaveLength(heard);
    expect(calls).toBe(0);
    const stored = await d.store.load(s.id);
    expect(d.ports.documents.decode(stored?.state ?? new Uint8Array()).listFiles().has('refs.bib')).toBe(false);
    expect(() => s.references.unlink('refs.bib')).toThrow();
  });

  it('app.references is the device port', async () => {
    const { d } = await setup({ connected: false });
    expect(d.app.references).toBe(d.source);
  });
});

function never(): never {
  throw new Error('expected a link');
}
