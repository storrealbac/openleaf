// ProjectSession.references when two fetches, or a fetch and a collaborator's change, cross: the export is
// held open by the test and answered late, in the order the formal review found (references-refresh cx1 to
// cx6). A change made on the session's document while an export is held stands for a collaborator's update
// arriving over the relay: the relay applies exactly that change to this document.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ports, ProjectSession } from '../index';
import type { ReferenceExport, ReferenceSourceRef } from '../features/references/reference-source-port';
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
} from '../testing/index';
import { LinkTargetChangedError } from '../features/references/references';
import { ReadOnlyProjectError } from '../shared/errors';
import { createApp } from './create-app';
import { inMemoryPorts } from '../testing/in-memory-ports';

type ExportOptions = Parameters<FakeReferenceSource['export']>[1];
interface Held {
  source: ReferenceSourceRef;
  opts: ExportOptions;
  /** What the service answers now: the export as the library is at this moment. */
  answer(): Promise<ReferenceExport | null>;
  resolve(value: ReferenceExport | null): void;
}

async function setup() {
  const service = new FakeReferenceService();
  const source = new FakeReferenceSource({ service });
  const remote = new MemoryRemoteStore();
  let n = 0;
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler: new FakeCompiler({ delayMs: 10 }),
    store: new MemoryProjectStore(),
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth: new FakeAuth({ signedIn: true, account: { email: 'ada@example.test', name: 'Ada Lovelace' } }),
    remote,
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: source,
    newId: () => `p${++n}`,
    now: () => Date.now(),
  };
  const app = createApp(ports);
  await source.connect(FAKE_REFERENCE_KEYS.good, { remember: false });
  const s = await app.openProject(await app.createProject('Paper'));
  s.setAutoCompile(false);
  const real = source.export.bind(source);
  const held: Held[] = [];
  /** From now on every export waits until the test answers it. */
  const hold = (): void => {
    source.export = (src, opts) =>
      new Promise((resolve) => {
        held.push({ source: src, opts, answer: () => real(src, opts), resolve });
      });
  };
  return { service, remote, s, held, hold };
}

const thesis = { libraryId: FAKE_REFERENCE_LIBRARIES.user, collectionId: FAKE_REFERENCE_COLLECTIONS.thesis, format: 'bibtex' as const };
const reading = { libraryId: FAKE_REFERENCE_LIBRARIES.user, collectionId: FAKE_REFERENCE_COLLECTIONS.reading, format: 'bibtex' as const };
const NAMES = { library: 'Ada Lovelace', collection: 'Thesis' };

function updates(s: ProjectSession): Uint8Array[] {
  const out: Uint8Array[] = [];
  s.document.onLocalUpdate((u) => out.push(u));
  return out;
}

/** The call's outcome, resolved or rejected, without throwing. */
const outcome = <T,>(p: Promise<T>): Promise<{ value: T } | { error: unknown }> => p.then((value) => ({ value }), (error: unknown) => ({ error }));

const never = (): never => {
  throw new Error('not linked');
};

function heldAt(held: Held[], i: number): Held {
  const h = held[i];
  if (!h) throw new Error(`no export number ${i} was started`);
  return h;
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('references: two refreshes of one file cross (cx1)', () => {
  it('the refresh that ends last with an older library version does not put that version back', async () => {
    const { service, s, held, hold } = await setup();
    await s.references.link('refs.bib', thesis, NAMES);
    hold();
    service.changeLibrary();
    // Ada's refresh: the service answers at the library's version 2; its body is still on its way.
    const ada = outcome(s.references.refresh('refs.bib'));
    await vi.advanceTimersByTimeAsync(0);
    const older = await heldAt(held, 0).answer();
    // Someone adds an item in Zotero; Bob's refresh (a second bar, another device) gets version 3 and writes it.
    service.changeLibrary();
    const bob = s.references.refresh('refs.bib');
    await vi.advanceTimersByTimeAsync(0);
    const newer = await heldAt(held, 1).answer();
    expect(older?.version).toBe('2');
    expect(newer?.version).toBe('3');
    heldAt(held, 1).resolve(newer);
    expect((await bob).status).toBe('updated');
    const sent = updates(s);
    // Ada's body arrives last.
    heldAt(held, 0).resolve(older);
    const result = await ada;
    expect(s.document.readText('refs.bib')).toBe(newer?.text);
    expect(s.references.links().get('refs.bib')?.version).toBe('3');
    expect(result).toEqual({ value: { status: 'unchanged' } });
    expect(sent).toEqual([]);
    await s.close();
  });

  it('in the other order the newer export is written, whichever refresh started first', async () => {
    const { service, s, held, hold } = await setup();
    await s.references.link('refs.bib', thesis, NAMES);
    hold();
    service.changeLibrary();
    const first = s.references.refresh('refs.bib');
    await vi.advanceTimersByTimeAsync(0);
    const older = await heldAt(held, 0).answer();
    service.changeLibrary();
    const second = s.references.refresh('refs.bib');
    await vi.advanceTimersByTimeAsync(0);
    const newer = await heldAt(held, 1).answer();
    // The earlier refresh answers with the newer version, and its write lands first: the later one, older, is not written.
    heldAt(held, 0).resolve(newer);
    expect((await first).status).toBe('updated');
    heldAt(held, 1).resolve(older);
    expect(await second).toEqual({ status: 'unchanged' });
    expect(s.document.readText('refs.bib')).toBe(newer?.text);
    expect(s.references.links().get('refs.bib')?.version).toBe('3');
    // And the older first, the newer last: both written, the file ends at the newer.
    service.changeLibrary();
    const third = s.references.refresh('refs.bib');
    await vi.advanceTimersByTimeAsync(0);
    const v4 = await heldAt(held, 2).answer();
    service.changeLibrary();
    const fourth = s.references.refresh('refs.bib');
    await vi.advanceTimersByTimeAsync(0);
    const v5 = await heldAt(held, 3).answer();
    heldAt(held, 2).resolve(v4);
    expect((await third).status).toBe('updated');
    heldAt(held, 3).resolve(v5);
    expect((await fourth).status).toBe('updated');
    expect(s.document.readText('refs.bib')).toBe(v5?.text);
    expect(s.references.links().get('refs.bib')?.version).toBe('5');
    await s.close();
  });
});

describe('references: a link onto a free path that a collaborator takes during the fetch (cx4, cx5)', () => {
  it('a file a collaborator creates at that path meanwhile is kept, with no link; the link writes nothing', async () => {
    const { s, held, hold } = await setup();
    hold();
    // Ada: New file from Zotero, the default name, free when she clicked Create.
    expect(s.document.listFiles().has('references.bib')).toBe(false);
    const ada = outcome(s.references.link('references.bib', thesis, NAMES));
    await vi.advanceTimersByTimeAsync(0);
    const answer = await heldAt(held, 0).answer();
    // Bob uploads his own references.bib while Ada's export is on its way.
    const bobs = '@book{bob, title={Bob typed this}}\n';
    s.document.createText('references.bib', bobs);
    const sent = updates(s);
    heldAt(held, 0).resolve(answer);
    const result = await ada;
    expect(s.document.readText('references.bib')).toBe(bobs);
    expect(s.references.links().has('references.bib')).toBe(false);
    expect(sent).toEqual([]);
    expect(result).toEqual({ error: expect.any(LinkTargetChangedError) });
    await s.close();
  });

  it("a collaborator's linked file renamed onto that path meanwhile keeps its text and its link", async () => {
    const { s, held, hold } = await setup();
    // Bob's file, linked to another collection.
    await s.references.link('pa.bib', reading, { library: 'Ada Lovelace', collection: 'Reading list' });
    const bobsText = s.document.readText('pa.bib');
    const bobsLink = s.references.links().get('pa.bib');
    hold();
    const ada = outcome(s.references.link('pb.bib', thesis, NAMES));
    await vi.advanceTimersByTimeAsync(0);
    const answer = await heldAt(held, 0).answer();
    s.document.rename('pa.bib', 'pb.bib');
    const sent = updates(s);
    heldAt(held, 0).resolve(answer);
    const result = await ada;
    expect(s.document.readText('pb.bib')).toBe(bobsText);
    expect(s.references.links().get('pb.bib')).toEqual(bobsLink);
    expect(sent).toEqual([]);
    expect(result).toEqual({ error: expect.any(LinkTargetChangedError) });
    await s.close();
  });
});

const READING = { library: 'Ada Lovelace', collection: 'Reading list' };

describe('references: a replace of a linked file that a collaborator refreshes during the fetch (cx2)', () => {
  it('an export older than what a collaborator brought from the same source is not written; the replace ends as done', async () => {
    const { service, s, held, hold } = await setup();
    await s.references.link('refs.bib', thesis, NAMES);
    hold();
    // Bob confirmed the replace of refs.bib from the same collection: answered at version 1, its body slow.
    const bob = outcome(s.references.link('refs.bib', thesis, NAMES));
    await vi.advanceTimersByTimeAsync(0);
    const older = await heldAt(held, 0).answer();
    // Zotero moves on, and Ada's refresh writes version 2.
    service.changeLibrary();
    const ada = s.references.refresh('refs.bib');
    await vi.advanceTimersByTimeAsync(0);
    const newer = await heldAt(held, 1).answer();
    expect(older?.version).toBe('1');
    expect(newer?.version).toBe('2');
    heldAt(held, 1).resolve(newer);
    expect((await ada).status).toBe('updated');
    const link = s.references.links().get('refs.bib');
    const sent = updates(s);
    heldAt(held, 0).resolve(older);
    const result = await bob;
    expect(s.document.readText('refs.bib')).toBe(newer?.text);
    expect(s.references.links().get('refs.bib')).toEqual(link);
    expect(sent).toEqual([]);
    // Done, and what it reports is the file: the five entries of version 2.
    expect(result).toMatchObject({ value: { entries: 5 } });
    await s.close();
  });

  it('the same when the collaborator linked the file to that source meanwhile, at a newer version', async () => {
    const { service, s, held, hold } = await setup();
    await s.references.link('refs.bib', thesis, NAMES);
    hold();
    const ada = outcome(s.references.link('refs.bib', reading, READING));
    await vi.advanceTimersByTimeAsync(0);
    const older = await heldAt(held, 0).answer();
    service.addItem({ title: 'Read this', authors: ['Doe, J.'], year: '2000', collections: [FAKE_REFERENCE_COLLECTIONS.reading] });
    const bob = s.references.link('refs.bib', reading, READING);
    await vi.advanceTimersByTimeAsync(0);
    const newer = await heldAt(held, 1).answer();
    heldAt(held, 1).resolve(newer);
    await bob;
    const sent = updates(s);
    heldAt(held, 0).resolve(older);
    const result = await ada;
    expect(s.document.readText('refs.bib')).toBe(newer?.text);
    expect(sent).toEqual([]);
    expect(result).toMatchObject({ value: { entries: 3 } });
    await s.close();
  });

  it('a newer export of the same source is written, and so is another source onto a file that was only refreshed', async () => {
    const { service, s, held, hold } = await setup();
    await s.references.link('refs.bib', thesis, NAMES);
    hold();
    const newer = s.references.link('refs.bib', thesis, NAMES);
    await vi.advanceTimersByTimeAsync(0);
    service.changeLibrary();
    const refreshed = s.references.refresh('refs.bib');
    await vi.advanceTimersByTimeAsync(0);
    heldAt(held, 1).resolve(await heldAt(held, 1).answer());
    expect((await refreshed).status).toBe('updated');
    service.changeLibrary();
    heldAt(held, 0).resolve(await heldAt(held, 0).answer());
    expect((await newer).entries).toBe(6);
    expect(s.references.links().get('refs.bib')?.version).toBe('3');
    // The reading list, onto the file that a refresh wrote meanwhile: still the file, and the source, that was confirmed.
    const other = s.references.link('refs.bib', reading, READING);
    await vi.advanceTimersByTimeAsync(0);
    service.changeLibrary();
    const again = s.references.refresh('refs.bib');
    await vi.advanceTimersByTimeAsync(0);
    heldAt(held, 3).resolve(await heldAt(held, 3).answer());
    expect((await again).status).toBe('updated');
    const answer = await heldAt(held, 2).answer();
    heldAt(held, 2).resolve(answer);
    await other;
    expect(s.document.readText('refs.bib')).toBe(answer?.text);
    expect(s.references.links().get('refs.bib')?.collectionId).toBe(reading.collectionId);
    await s.close();
  });
});

describe('references: a replace of a file that stops being the one that was confirmed during the fetch (cx6)', () => {
  it('a file that got another source meanwhile keeps it: the replace writes nothing and says so', async () => {
    const { s, held, hold } = await setup();
    await s.references.link('refs.bib', thesis, NAMES);
    hold();
    // Ada confirmed the replace of refs.bib with the whole library; Bob, with the reading list. Bob's lands first.
    const ada = outcome(s.references.link('refs.bib', { ...thesis, collectionId: null }, { library: 'Ada Lovelace', collection: null }));
    const bob = s.references.link('refs.bib', reading, READING);
    await vi.advanceTimersByTimeAsync(0);
    heldAt(held, 1).resolve(await heldAt(held, 1).answer());
    await bob;
    const text = s.document.readText('refs.bib');
    const link = s.references.links().get('refs.bib');
    const sent = updates(s);
    heldAt(held, 0).resolve(await heldAt(held, 0).answer());
    const result = await ada;
    expect(s.document.readText('refs.bib')).toBe(text);
    expect(s.references.links().get('refs.bib')).toEqual(link);
    expect(sent).toEqual([]);
    expect(result).toEqual({ error: expect.any(LinkTargetChangedError) });
    await s.close();
  });

  it('a file that was unlinked, linked for the first time, removed or renamed away meanwhile is not the confirmed one: nothing is written', async () => {
    const { s, held, hold } = await setup();
    await s.references.link('refs.bib', thesis, NAMES);
    s.document.createText('plain.bib', '@book{mine, title={Typed by hand}}\n');
    await s.references.link('gone.bib', thesis, NAMES);
    await s.references.link('moved.bib', thesis, NAMES);
    const other = s.references.links().get('refs.bib');
    if (!other) throw new Error('refs.bib is not linked');
    hold();
    const during = async (path: string, change: () => void) => {
      const at = held.length;
      const replace = outcome(s.references.link(path, reading, READING));
      await vi.advanceTimersByTimeAsync(0);
      change();
      const sent = updates(s);
      heldAt(held, at).resolve(await heldAt(held, at).answer());
      expect(await replace).toEqual({ error: expect.any(LinkTargetChangedError) });
      expect(sent).toEqual([]);
    };
    await during('refs.bib', () => s.document.setFileLink('refs.bib', null));
    await during('plain.bib', () => s.document.setFileLink('plain.bib', other));
    await during('gone.bib', () => s.document.remove('gone.bib'));
    await during('moved.bib', () => s.document.rename('moved.bib', 'bib/moved.bib'));
    expect(s.document.readText('plain.bib')).toContain('Typed by hand');
    expect(s.document.listFiles().has('gone.bib')).toBe(false);
    expect(s.document.listFiles().has('moved.bib')).toBe(false);
    await s.close();
  });
});

describe('references: a target that changes while the question is open, before the fetch starts', () => {
  const there = (s: ProjectSession, path: string) => ({ id: s.document.fileIds().get(path) ?? '', link: s.references.links().get(path) ?? null });

  it('a file that is not the one the question was about is not replaced, and nothing is fetched', async () => {
    const { service, s } = await setup();
    const changes: [string, (path: string) => void][] = [
      ['linked to another source', (path) => s.document.setFileLink(path, { ...(s.references.links().get(path) ?? never()), collectionId: FAKE_REFERENCE_COLLECTIONS.reading })],
      ['unlinked', (path) => s.document.setFileLink(path, null)],
      ['removed', (path) => s.document.remove(path)],
      ['renamed away', (path) => s.document.rename(path, `moved-${path}`)],
      [
        'another file',
        (path) => {
          s.document.remove(path);
          s.document.createText(path, '@book{bob, title={Bob typed this}}\n');
        },
      ],
    ];
    for (const [i, [name, change]] of changes.entries()) {
      const path = `refs${i}.bib`;
      await s.references.link(path, thesis, NAMES);
      // "Replace?": the question is open, and a collaborator changes the file before the answer.
      const confirmed = there(s, path);
      change(path);
      const before = { files: [...s.document.listFiles().keys()], text: s.document.listFiles().has(path) ? s.document.readText(path) : null, links: s.references.links() };
      const requests = service.requests;
      const result = await outcome(s.references.link(path, { ...thesis, collectionId: null }, { library: 'Ada Lovelace', collection: null }, { confirmed }));
      expect([[...s.document.listFiles().keys()], s.document.listFiles().has(path) ? s.document.readText(path) : null, s.references.links()], name).toEqual([before.files, before.text, before.links]);
      expect(result, name).toEqual({ error: expect.any(LinkTargetChangedError) });
      expect(service.requests, name).toBe(requests);
    }
    await s.close();
  });

  it('a path that was free is not written over when a file took it', async () => {
    const { service, s } = await setup();
    const bobs = '@book{bob, title={Bob typed this}}\n';
    s.document.createText('references.bib', bobs);
    const requests = service.requests;
    const result = await outcome(s.references.link('references.bib', thesis, NAMES, { confirmed: null }));
    expect(s.document.readText('references.bib')).toBe(bobs);
    expect(result).toEqual({ error: expect.any(LinkTargetChangedError) });
    expect(service.requests).toBe(requests);
    await s.close();
  });

  it('the file the question was about is replaced, also when it was only refreshed, or brought to the very source, meanwhile', async () => {
    const { service, s } = await setup();
    await s.references.link('refs.bib', thesis, NAMES);
    const confirmed = there(s, 'refs.bib');
    service.changeLibrary();
    await s.references.refresh('refs.bib');
    await s.references.link('refs.bib', reading, READING, { confirmed });
    expect(s.references.links().get('refs.bib')?.collectionId).toBe(reading.collectionId);
    // Someone else linked it to the reading list since the first question: the same source as is wanted.
    expect(await outcome(s.references.link('refs.bib', reading, READING, { confirmed }))).toMatchObject({ value: { entries: 2 } });
    // And a free path that still is free is written.
    await s.references.link('new.bib', reading, READING, { confirmed: null });
    expect(s.references.links().has('new.bib')).toBe(true);
    await s.close();
  });
});

describe('references: edit rights lost during a fetch (cx3)', () => {
  it('cancel a link and a refresh in flight: nothing is written even when the rights come back before the export ends', async () => {
    const { service, remote, s, held, hold } = await setup();
    await s.references.link('refs.bib', thesis, NAMES);
    await s.linkToRemote();
    const remoteId = remote.files()[0]?.meta.remoteId ?? '';
    const text = s.document.readText('refs.bib');
    service.changeLibrary();
    hold();
    const link = outcome(s.references.link('new.bib', thesis, NAMES));
    const refresh = outcome(s.references.refresh('refs.bib'));
    await vi.advanceTimersByTimeAsync(0);
    const newFile = await heldAt(held, 0).answer();
    const newer = await heldAt(held, 1).answer();
    expect(newer?.version).toBe('2');
    // Drive takes the right to edit away, and a sync learns it; then it gives the right back.
    remote.setCanEdit(remoteId, false);
    await s.syncNow();
    expect(s.getRole()).toBe('viewer');
    const aborted = held.map((h) => h.opts?.signal?.aborted);
    remote.setCanEdit(remoteId, true);
    await s.syncNow();
    expect(s.getRole()).toBe('editor');
    const sent = updates(s);
    // Their bodies arrive last.
    heldAt(held, 0).resolve(newFile);
    heldAt(held, 1).resolve(newer);
    const results = [await link, await refresh];
    expect(s.document.listFiles().has('new.bib')).toBe(false);
    expect(s.document.readText('refs.bib')).toBe(text);
    expect(sent).toEqual([]);
    expect(results).toEqual([{ error: expect.any(ReadOnlyProjectError) }, { error: expect.any(ReadOnlyProjectError) }]);
    // Stopped at once, not when the bodies came.
    expect(aborted).toEqual([true, true]);
    // What is started after the right came back is fetched and written.
    const later = s.references.refresh('refs.bib');
    await vi.advanceTimersByTimeAsync(0);
    expect(heldAt(held, 2).opts?.signal?.aborted).toBe(false);
    heldAt(held, 2).resolve(await heldAt(held, 2).answer());
    expect((await later).status).toBe('updated');
    await s.close();
  });
});
