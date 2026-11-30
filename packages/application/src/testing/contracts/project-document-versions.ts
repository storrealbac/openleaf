// The M2 cases of the ProjectDocumentPort contract: versions and merge.
// Registered by projectDocumentContract; kept apart so the list of names an
// adapter may mark as expected failures sits next to the cases.
//
// The merge cases hold for any merge that converges, including the in-memory
// fake, which keeps the later write of a whole file. That concurrent edits of one
// text both survive is a property of the CRDT, tested on the Yjs adapter
// (libs/collab-yjs), not here.
import { expect } from 'vitest';
import {
  DifferentProjectError,
  type ProjectDocument,
  type ProjectDocumentPort,
  type ProjectSettings,
  type VersionContent,
  type VersionFile,
} from '../../ports/project-document';
import { pseudoRandomBytes, utf8 } from './helpers';

const SETTINGS: ProjectSettings = { name: 'Thesis', mainFile: 'main.tex', engine: 'pdflatex' };
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_C = 'c'.repeat(64);

const C = {
  none: 'versions: a new document has none',
  create: 'versions: createVersion records the current state; listVersions is oldest first',
  unchanged: 'versions: with no label and no change since the last version, createVersion returns that version',
  read: 'versions: readVersion gives the state as it was, after later edits, renames, removals and settings changes',
  label: 'versions: labelVersion sets and clears a label',
  unknown: 'versions: an unknown version id throws',
  restore: 'versions: restoreVersion makes files and settings equal to the version, as new changes',
  persist: 'versions: versions and labels survive encode and decode, also in another port instance',
  hashes: 'versions: referencedHashes holds the current binaries and those of labelled versions only',
  mergeBoth: 'merge: brings in what another copy added, both ways, and fires onChange',
  mergeRemoval: 'merge: carries removals and settings; both copies end up equal',
  mergeSameText: 'merge: concurrent edits of one text converge to the same text on both copies',
  mergeTwice: 'merge: merging the same state again changes nothing',
  mergeVersions: 'merge: versions recorded on either copy are on both, oldest first',
  mergeOther: 'merge: another project throws DifferentProjectError and garbage throws, changing nothing',
} as const;

/** The names of the M2 cases, for `expectedFailures`. */
export const PROJECT_DOCUMENT_VERSION_CASES: readonly string[] = Object.values(C);

type ChangeEvent = { paths: ReadonlySet<string>; settings: boolean };

function record(doc: ProjectDocument): ChangeEvent[] {
  const events: ChangeEvent[] = [];
  doc.onChange((e) => events.push({ paths: new Set(e.paths), settings: e.settings }));
  return events;
}

function touched(events: readonly ChangeEvent[]): { paths: string[]; settings: boolean } {
  const paths = new Set<string>();
  for (const e of events) for (const p of e.paths) paths.add(p);
  return { paths: [...paths].sort(), settings: events.some((e) => e.settings) };
}

/** Settings, file list and texts, comparable with toEqual. */
function snapshot(doc: ProjectDocument) {
  const files = [...doc.listFiles()].sort(([a], [b]) => a.localeCompare(b));
  return {
    settings: doc.getSettings(),
    files,
    texts: files.filter(([, e]) => e.kind === 'text').map(([p]) => [p, doc.readText(p)]),
  };
}

/** A version's settings and files; file ids are left out (the history cases test them). */
function content(v: VersionContent) {
  return {
    settings: v.settings,
    files: [...v.files].sort(([a], [b]) => a.localeCompare(b)).map(([p, f]) => [p, withoutId(f)] as const),
  };
}

function withoutId(f: VersionFile | undefined) {
  if (!f) return f;
  const { id: _id, ...rest } = f;
  return rest;
}

type Factory = () => ProjectDocumentPort | Promise<ProjectDocumentPort>;

export function versionAndMergeCases(test: (name: string, fn: () => Promise<void>) => void, factory: Factory): void {
  test(C.none, async () => {
    const doc = (await factory()).create(SETTINGS);
    expect(doc.listVersions()).toEqual([]);
    const decoded = (await factory()).decode(doc.encode());
    expect(decoded.listVersions()).toEqual([]);
  });

  test(C.create, async () => {
    const doc = (await factory()).create(SETTINGS);
    doc.createText('main.tex', 'one');
    const v1 = doc.createVersion(1000);
    expect(v1).toEqual({ id: expect.any(String), at: 1000, label: null, author: null });
    doc.createText('main.tex', 'two');
    const v2 = doc.createVersion(2000);
    expect(v2.id).not.toBe(v1.id);
    const v3 = doc.createVersion(3000, 'draft 1');
    expect(v3).toEqual({ id: expect.any(String), at: 3000, label: 'draft 1', author: null });
    expect(new Set([v1.id, v2.id, v3.id]).size).toBe(3);
    expect(doc.listVersions()).toEqual([v1, v2, v3]);
  });

  test(C.unchanged, async () => {
    const doc = (await factory()).create(SETTINGS);
    doc.createText('main.tex', 'one');
    const v1 = doc.createVersion(1000);
    expect(doc.createVersion(2000)).toEqual(v1);
    expect(doc.listVersions()).toEqual([v1]);
    doc.createText('main.tex', 'two');
    const v2 = doc.createVersion(3000);
    expect(v2.id).not.toBe(v1.id);
    const labelled = doc.createVersion(4000, 'submitted');
    expect(labelled.id).not.toBe(v2.id);
    expect(doc.createVersion(5000)).toEqual(labelled);
    expect(doc.listVersions()).toHaveLength(3);
  });

  test(C.read, async () => {
    const doc = (await factory()).create(SETTINGS);
    doc.createText('main.tex', 'one');
    doc.createText('latin.tex', 'Grüße', 'windows-1252');
    doc.setBinary('fig.png', HASH_A, 10);
    const v1 = doc.createVersion(1000);

    doc.createText('main.tex', 'two');
    doc.rename('latin.tex', 'chapters/latin.tex');
    doc.remove('fig.png');
    doc.setBinary('new.png', HASH_B, 20);
    doc.setSettings({ engine: 'xelatex', name: 'Renamed' });

    expect(content(doc.readVersion(v1.id))).toEqual({
      settings: SETTINGS,
      files: [
        ['fig.png', { kind: 'binary', hash: HASH_A, size: 10 }],
        ['latin.tex', { kind: 'text', text: 'Grüße', encoding: 'windows-1252' }],
        ['main.tex', { kind: 'text', text: 'one', encoding: 'utf-8' }],
      ],
    });
    // Reading a version changes nothing now.
    expect(doc.readText('main.tex')).toBe('two');
    expect([...doc.listFiles().keys()].sort()).toEqual(['chapters/latin.tex', 'main.tex', 'new.png']);
    expect(doc.getSettings()).toEqual({ ...SETTINGS, engine: 'xelatex', name: 'Renamed' });
  });

  test(C.label, async () => {
    const doc = (await factory()).create(SETTINGS);
    doc.createText('main.tex', 'one');
    const v = doc.createVersion(1000);
    doc.labelVersion(v.id, 'final');
    expect(doc.listVersions()).toEqual([{ ...v, label: 'final' }]);
    doc.labelVersion(v.id, null);
    expect(doc.listVersions()).toEqual([{ ...v, label: null }]);
  });

  test(C.unknown, async () => {
    const doc = (await factory()).create(SETTINGS);
    doc.createText('main.tex', 'one');
    doc.createVersion(1000);
    expect(() => doc.readVersion('no-such-version')).toThrow();
    expect(() => doc.restoreVersion('no-such-version')).toThrow();
    expect(() => doc.labelVersion('no-such-version', 'x')).toThrow();
    expect(doc.readText('main.tex')).toBe('one');
  });

  test(C.restore, async () => {
    const port = await factory();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'one');
    doc.createText('keep.tex', 'same');
    doc.setBinary('fig.png', HASH_A, 10);
    const before = snapshot(doc);
    const v1 = doc.createVersion(1000);

    doc.createText('main.tex', 'two');
    doc.createText('extra.tex', 'new file');
    doc.remove('fig.png');
    doc.setSettings({ engine: 'lualatex', name: 'Other' });
    const edited = port.decode(doc.encode());

    const events = record(doc);
    doc.restoreVersion(v1.id);
    expect(snapshot(doc)).toEqual(before);
    const t = touched(events);
    expect(t.settings).toBe(true);
    expect(t.paths).toEqual(expect.arrayContaining(['extra.tex', 'fig.png', 'main.tex']));
    expect(t.paths).not.toContain('keep.tex');
    expect(doc.listVersions().map((v) => v.id)).toContain(v1.id);

    // New changes: a copy holding the later edits takes the restore when it merges.
    edited.merge(doc.encode());
    expect(snapshot(edited)).toEqual(before);
  });

  test(C.persist, async () => {
    const doc = (await factory()).create(SETTINGS);
    doc.createText('main.tex', 'one');
    doc.setBinary('fig.png', HASH_A, 10);
    const v1 = doc.createVersion(1000, 'draft');
    doc.createText('main.tex', 'two');
    const v2 = doc.createVersion(2000);
    const decoded = (await factory()).decode(doc.encode());
    expect(decoded.listVersions()).toEqual([
      { ...v1, label: 'draft' },
      { ...v2, label: null },
    ]);
    expect(content(decoded.readVersion(v1.id))).toEqual(content(doc.readVersion(v1.id)));
    expect(content(decoded.readVersion(v2.id))).toEqual(content(doc.readVersion(v2.id)));
    expect(withoutId(decoded.readVersion(v1.id).files.get('main.tex'))).toEqual({ kind: 'text', text: 'one', encoding: 'utf-8' });
  });

  test(C.hashes, async () => {
    const doc = (await factory()).create(SETTINGS);
    doc.createText('main.tex', 'x');
    doc.setBinary('fig.png', HASH_A, 1);
    expect([...doc.referencedHashes()]).toEqual([HASH_A]);
    const v1 = doc.createVersion(1000, 'keep');
    doc.setBinary('fig.png', HASH_B, 2);
    const v2 = doc.createVersion(2000);
    doc.setBinary('fig.png', HASH_C, 3);
    expect([...doc.referencedHashes()].sort()).toEqual([HASH_A, HASH_C]);
    doc.labelVersion(v1.id, null);
    expect([...doc.referencedHashes()]).toEqual([HASH_C]);
    doc.labelVersion(v2.id, 'b');
    expect([...doc.referencedHashes()].sort()).toEqual([HASH_B, HASH_C]);
    doc.remove('fig.png');
    expect([...doc.referencedHashes()]).toEqual([HASH_B]);
  });

  test(C.mergeBoth, async () => {
    const port = await factory();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'base');
    const b = (await factory()).decode(a.encode());
    a.createText('a.tex', 'from a');
    b.createText('b.tex', 'from b');
    b.setBinary('fig.png', HASH_A, 7);

    const events = record(a);
    a.merge(b.encode());
    expect(a.readText('b.tex')).toBe('from b');
    expect(a.readText('a.tex')).toBe('from a');
    expect(a.listFiles().get('fig.png')).toEqual({ kind: 'binary', hash: HASH_A, size: 7 });
    expect(touched(events).paths).toEqual(expect.arrayContaining(['b.tex', 'fig.png']));
    expect(touched(events).paths).not.toContain('a.tex');

    b.merge(a.encode());
    expect(snapshot(b)).toEqual(snapshot(a));
    expect([...a.listFiles().keys()].sort()).toEqual(['a.tex', 'b.tex', 'fig.png', 'main.tex']);
  });

  test(C.mergeRemoval, async () => {
    const port = await factory();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'main');
    a.createText('old.tex', 'old');
    a.createText('sec/x.tex', 'x');
    const b = port.decode(a.encode());
    a.remove('old.tex');
    b.setSettings({ engine: 'lualatex' });
    b.createText('sec/x.tex', 'x edited');

    const events = record(a);
    a.merge(b.encode());
    b.merge(a.encode());
    expect(touched(events).settings).toBe(true);
    expect(snapshot(a)).toEqual(snapshot(b));
    expect([...a.listFiles().keys()].sort()).toEqual(['main.tex', 'sec/x.tex']);
    expect(a.readText('sec/x.tex')).toBe('x edited');
    expect(a.getSettings()).toEqual({ ...SETTINGS, engine: 'lualatex' });
  });

  test(C.mergeSameText, async () => {
    const port = await factory();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'The first paragraph.');
    const b = port.decode(a.encode());
    a.createText('main.tex', 'The first paragraph, edited on A.');
    b.createText('main.tex', 'The first paragraph, edited on B.');
    a.merge(b.encode());
    b.merge(a.encode());
    expect(a.readText('main.tex')).toBe(b.readText('main.tex'));
    expect(a.readText('main.tex')).not.toBe('');
    expect(snapshot(a)).toEqual(snapshot(b));
  });

  test(C.mergeTwice, async () => {
    const port = await factory();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'base');
    const b = port.decode(a.encode());
    b.createText('b.tex', 'B');
    b.createVersion(1000, 'b');
    const state = b.encode();
    a.merge(state);
    const after = snapshot(a);
    const versions = a.listVersions();
    const events = record(a);
    a.merge(state);
    expect(snapshot(a)).toEqual(after);
    expect(a.listVersions()).toEqual(versions);
    expect(touched(events)).toEqual({ paths: [], settings: false });
  });

  test(C.mergeVersions, async () => {
    const port = await factory();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'base');
    const b = port.decode(a.encode());
    a.createText('main.tex', 'on a');
    const va = a.createVersion(1000, 'from a');
    b.createText('b.tex', 'on b');
    const vb = b.createVersion(2000, 'from b');
    a.merge(b.encode());
    b.merge(a.encode());
    expect(a.listVersions()).toEqual([va, vb]);
    expect(b.listVersions()).toEqual([va, vb]);
    expect(content(a.readVersion(vb.id))).toEqual(content(b.readVersion(vb.id)));
    expect(withoutId(a.readVersion(vb.id).files.get('b.tex'))).toEqual({ kind: 'text', text: 'on b', encoding: 'utf-8' });
  });

  test(C.mergeOther, async () => {
    const port = await factory();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'mine');
    // Same settings and files, but created separately: another project.
    const other = port.create(SETTINGS);
    other.createText('main.tex', 'mine');
    other.createText('theirs.tex', 'theirs');
    const before = snapshot(a);
    const events = record(a);
    expect(() => a.merge(other.encode())).toThrow(DifferentProjectError);
    expect(() => a.merge(utf8('not a project state'))).toThrow();
    expect(() => a.merge(pseudoRandomBytes(64, 7))).toThrow();
    expect(snapshot(a)).toEqual(before);
    expect(events).toEqual([]);
  });
}
