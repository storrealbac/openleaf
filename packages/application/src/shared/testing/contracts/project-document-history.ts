// The M4a cases of the ProjectDocumentPort contract: what project history is
// built on. Who recorded a version, file ids that survive a rename, the
// restore of one file, and a restore that leaves some files as they are.
// Registered by projectDocumentContract.
//
// That a version recorded before authors existed reads `author: null` depends
// on how each adapter stored versions then, so each adapter tests that with a
// state of its own old format (memory-project-document.test.ts,
// libs/collab-yjs/test/history.test.ts). Here: a version recorded with no
// author reads null.
import { expect } from 'vitest';
import { MAX_AUTHOR_LENGTH, type ProjectDocument, type ProjectDocumentPort, type ProjectSettings, type VersionFile } from '../../ports/project-document';

const SETTINGS: ProjectSettings = { name: 'Thesis', mainFile: 'main.tex', engine: 'pdflatex' };
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

const H = {
  author: 'history: createVersion keeps the author as given; listVersions shows it; none reads null',
  authorPersists: 'history: the author survives encode, decode, merge and updates',
  authorCut: 'history: a long author is cut to MAX_AUTHOR_LENGTH, never inside a surrogate pair',
  ids: 'history: VersionFile.id and fileIds stay the same for a file across edits and renames, and differ between files',
  idsPersist: 'history: file ids are the same after encode, decode, merge and updates',
  idsNew: 'history: a file removed and created again at its path, or replaced by a binary, has a new id',
  fileEdited: 'history: restoreVersionFile brings back an edited file and touches nothing else',
  fileRenamed: 'history: restoreVersionFile moves a renamed file back, keeping its id, and onChange names both paths',
  fileRemoved: 'history: restoreVersionFile recreates a removed text or binary file',
  fileTaken: 'history: restoreVersionFile onto a path another file holds now removes that file',
  fileUnknown: 'history: restoreVersionFile throws for an unknown version or path, changing nothing',
  fileUpdate: 'history: restoreVersionFile is one local update, which another copy applies',
  keep: 'history: restoreVersion with keep leaves those files exactly as they are and restores the rest',
} as const;

/** The names of the M4a cases, for `expectedFailures`. */
export const PROJECT_DOCUMENT_HISTORY_CASES: readonly string[] = Object.values(H);

type ChangeEvent = { paths: ReadonlySet<string>; settings: boolean };
type Factory = () => ProjectDocumentPort | Promise<ProjectDocumentPort>;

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

/** Settings, file list, texts and versions, comparable with toEqual. */
function snapshot(doc: ProjectDocument) {
  const files = [...doc.listFiles()].sort(([a], [b]) => a.localeCompare(b));
  return {
    settings: doc.getSettings(),
    files,
    texts: files.filter(([, e]) => e.kind === 'text').map(([p]) => [p, doc.readText(p)]),
    versions: doc.listVersions(),
  };
}

function idOf(file: VersionFile | undefined): string {
  if (!file) throw new Error('no such file in the version');
  return file.id;
}

function idAt(doc: ProjectDocument, path: string): string {
  const id = doc.fileIds().get(path);
  if (id === undefined) throw new Error(`no file id at ${path}`);
  return id;
}

function collect(doc: ProjectDocument): Uint8Array[] {
  const updates: Uint8Array[] = [];
  doc.onLocalUpdate((u) => updates.push(u.slice()));
  return updates;
}

export function historyCases(test: (name: string, fn: () => Promise<void>) => void, factory: Factory): void {
  test(H.author, async () => {
    const doc = (await factory()).create(SETTINGS);
    doc.createText('main.tex', 'one');
    // Untrusted text, kept as given: markup, line breaks and right-to-left text are not interpreted.
    const name = '<b>Ada</b> "Lovelace"\n‮إيدا';
    const v1 = doc.createVersion(1000, undefined, name);
    expect(v1).toEqual({ id: expect.any(String), at: 1000, label: null, author: name });
    doc.createText('main.tex', 'two');
    const v2 = doc.createVersion(2000, 'draft');
    expect(v2).toEqual({ id: expect.any(String), at: 2000, label: 'draft', author: null });
    doc.createText('main.tex', 'three');
    const v3 = doc.createVersion(3000, 'named', 'Bob');
    expect(doc.listVersions()).toEqual([v1, v2, { id: v3.id, at: 3000, label: 'named', author: 'Bob' }]);
    // With no change, the last version comes back with its own author.
    expect(doc.createVersion(4000, undefined, 'Someone else')).toEqual(doc.listVersions().at(-1));
    // A label change keeps the author.
    doc.labelVersion(v1.id, 'first');
    expect(doc.listVersions()[0]).toEqual({ ...v1, label: 'first' });
  });

  test(H.authorPersists, async () => {
    const port = await factory();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'base');
    const b = (await factory()).decode(a.encode());
    const c = (await factory()).decode(a.encode());
    a.createText('main.tex', 'on a');
    const va = a.createVersion(1000, 'from a', 'Ada');
    b.createText('b.tex', 'on b');
    const vb = b.createVersion(2000, undefined, 'Bob');

    const decoded = (await factory()).decode(a.encode());
    expect(decoded.listVersions()).toEqual([va]);
    a.merge(b.encode());
    expect(a.listVersions()).toEqual([va, vb]);
    c.applyUpdate(a.updateSince(c.stateVector()));
    expect(c.listVersions()).toEqual([
      { id: va.id, at: 1000, label: 'from a', author: 'Ada' },
      { id: vb.id, at: 2000, label: null, author: 'Bob' },
    ]);
  });

  test(H.authorCut, async () => {
    const port = await factory();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'x');
    const long = 'A'.repeat(MAX_AUTHOR_LENGTH * 50);
    const v1 = doc.createVersion(1000, 'long', long);
    expect(v1.author).toBe('A'.repeat(MAX_AUTHOR_LENGTH));
    // An emoji (two code units) across the limit is dropped whole, never split.
    const split = `${'B'.repeat(MAX_AUTHOR_LENGTH - 1)}🎉tail`;
    const v2 = doc.createVersion(2000, 'split', split);
    expect(v2.author).toBe('B'.repeat(MAX_AUTHOR_LENGTH - 1));
    const fits = `${'C'.repeat(MAX_AUTHOR_LENGTH - 2)}🎉`;
    const v3 = doc.createVersion(3000, 'fits', fits);
    expect(v3.author).toBe(fits);
    expect(port.decode(doc.encode()).listVersions().map((v) => v.author)).toEqual([v1.author, v2.author, fits]);
  });

  test(H.ids, async () => {
    const doc = (await factory()).create(SETTINGS);
    doc.createText('main.tex', 'one');
    doc.createText('sec/a.tex', 'A');
    doc.setBinary('fig.png', HASH_A, 1);
    expect([...doc.fileIds().keys()].sort()).toEqual([...doc.listFiles().keys()].sort());
    const ids = [...doc.fileIds().values()];
    expect(new Set(ids).size).toBe(3);
    const v1 = doc.createVersion(1000);
    const first = doc.readVersion(v1.id).files;
    expect(idOf(first.get('main.tex'))).toBe(idAt(doc, 'main.tex'));
    expect(idOf(first.get('fig.png'))).toBe(idAt(doc, 'fig.png'));

    doc.createText('main.tex', 'edited');
    doc.setBinary('fig.png', HASH_B, 2);
    doc.rename('main.tex', 'thesis.tex');
    doc.rename('sec', 'chapters');
    doc.rename('fig.png', 'figures/fig.png');
    const v2 = doc.createVersion(2000);
    const second = doc.readVersion(v2.id).files;
    expect(idOf(second.get('thesis.tex'))).toBe(idOf(first.get('main.tex')));
    expect(idOf(second.get('chapters/a.tex'))).toBe(idOf(first.get('sec/a.tex')));
    expect(idOf(second.get('figures/fig.png'))).toBe(idOf(first.get('fig.png')));
    expect(idAt(doc, 'thesis.tex')).toBe(idOf(first.get('main.tex')));
    expect(second.get('figures/fig.png')).toEqual({ kind: 'binary', id: idOf(first.get('fig.png')), hash: HASH_B, size: 2 });
    expect(second.get('thesis.tex')).toEqual({ kind: 'text', id: idOf(first.get('main.tex')), text: 'edited', encoding: 'utf-8' });
  });

  test(H.idsPersist, async () => {
    const port = await factory();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'one');
    a.setBinary('fig.png', HASH_A, 1);
    const v1 = a.createVersion(1000);
    const b = (await factory()).decode(a.encode());
    expect(new Map(b.fileIds())).toEqual(new Map(a.fileIds()));
    expect(b.readVersion(v1.id).files).toEqual(a.readVersion(v1.id).files);
    a.createText('new.tex', 'n');
    a.rename('main.tex', 'renamed.tex');
    b.merge(a.encode());
    expect(new Map(b.fileIds())).toEqual(new Map(a.fileIds()));
    const c = (await factory()).decode(b.encode());
    a.rename('new.tex', 'newer.tex');
    c.applyUpdate(a.updateSince(c.stateVector()));
    expect(new Map(c.fileIds())).toEqual(new Map(a.fileIds()));
  });

  test(H.idsNew, async () => {
    const doc = (await factory()).create(SETTINGS);
    doc.createText('main.tex', 'one');
    doc.createText('fig.png', 'not an image');
    const main = idAt(doc, 'main.tex');
    const fig = idAt(doc, 'fig.png');
    doc.remove('main.tex');
    doc.createText('main.tex', 'one');
    expect(idAt(doc, 'main.tex')).not.toBe(main);
    doc.setBinary('fig.png', HASH_A, 1);
    expect(idAt(doc, 'fig.png')).not.toBe(fig);
  });

  test(H.fileEdited, async () => {
    const port = await factory();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'The first line.\nThe second line.\n');
    doc.createText('other.tex', 'other');
    doc.setBinary('fig.png', HASH_A, 1);
    const v1 = doc.createVersion(1000, 'one', 'Ada');
    doc.createText('main.tex', 'The first line, edited.\nThe second line.\n');
    doc.createText('other.tex', 'other, edited');
    doc.setBinary('fig.png', HASH_B, 2);
    doc.setSettings({ engine: 'xelatex' });
    const v2 = doc.createVersion(2000);
    const before = snapshot(doc);
    const id = idAt(doc, 'main.tex');

    const events = record(doc);
    doc.restoreVersionFile(v1.id, 'main.tex');
    expect(touched(events)).toEqual({ paths: ['main.tex'], settings: false });
    expect(doc.readText('main.tex')).toBe('The first line.\nThe second line.\n');
    expect(idAt(doc, 'main.tex')).toBe(id);
    const after = snapshot(doc);
    expect(after.settings).toEqual(before.settings);
    expect(after.versions).toEqual(before.versions);
    expect(after.texts.filter(([p]) => p !== 'main.tex')).toEqual(before.texts.filter(([p]) => p !== 'main.tex'));
    expect(after.files).toEqual(before.files);

    events.length = 0;
    doc.restoreVersionFile(v1.id, 'fig.png');
    expect(touched(events)).toEqual({ paths: ['fig.png'], settings: false });
    expect(doc.listFiles().get('fig.png')).toEqual({ kind: 'binary', hash: HASH_A, size: 1 });
    expect(doc.readText('other.tex')).toBe('other, edited');
    expect(doc.readVersion(v2.id).files.get('main.tex')).toMatchObject({ text: 'The first line, edited.\nThe second line.\n' });
  });

  test(H.fileRenamed, async () => {
    const doc = (await factory()).create(SETTINGS);
    doc.createText('main.tex', 'main');
    doc.createText('intro.tex', 'Intro.');
    const v1 = doc.createVersion(1000);
    const id = idOf(doc.readVersion(v1.id).files.get('intro.tex'));
    doc.rename('intro.tex', 'chapters/introduction.tex');
    doc.createText('chapters/introduction.tex', 'Intro, longer.');
    const events = record(doc);
    doc.restoreVersionFile(v1.id, 'intro.tex');
    expect(touched(events)).toEqual({ paths: ['chapters/introduction.tex', 'intro.tex'], settings: false });
    expect([...doc.listFiles().keys()].sort()).toEqual(['intro.tex', 'main.tex']);
    expect(doc.readText('intro.tex')).toBe('Intro.');
    expect(idAt(doc, 'intro.tex')).toBe(id);
    expect(doc.readText('main.tex')).toBe('main');
  });

  test(H.fileRemoved, async () => {
    const doc = (await factory()).create(SETTINGS);
    doc.createText('main.tex', 'main');
    doc.createText('gone.tex', 'Gone, back.', 'windows-1252');
    doc.setBinary('fig.png', HASH_A, 7);
    const v1 = doc.createVersion(1000, 'keep');
    doc.remove('gone.tex');
    doc.remove('fig.png');
    const events = record(doc);
    doc.restoreVersionFile(v1.id, 'gone.tex');
    expect(touched(events)).toEqual({ paths: ['gone.tex'], settings: false });
    expect(doc.readText('gone.tex')).toBe('Gone, back.');
    expect(doc.listFiles().get('gone.tex')).toEqual({ kind: 'text', encoding: 'windows-1252' });
    events.length = 0;
    doc.restoreVersionFile(v1.id, 'fig.png');
    expect(touched(events)).toEqual({ paths: ['fig.png'], settings: false });
    expect(doc.listFiles().get('fig.png')).toEqual({ kind: 'binary', hash: HASH_A, size: 7 });
    expect([...doc.listFiles().keys()].sort()).toEqual(['fig.png', 'gone.tex', 'main.tex']);
  });

  test(H.fileTaken, async () => {
    const doc = (await factory()).create(SETTINGS);
    doc.createText('a.tex', 'old a');
    const v1 = doc.createVersion(1000);
    const id = idAt(doc, 'a.tex');
    doc.rename('a.tex', 'b.tex');
    doc.createText('a.tex', 'a new file at the old path');
    const newcomer = idAt(doc, 'a.tex');
    const events = record(doc);
    doc.restoreVersionFile(v1.id, 'a.tex');
    expect(touched(events)).toEqual({ paths: ['a.tex', 'b.tex'], settings: false });
    expect([...doc.listFiles().keys()]).toEqual(['a.tex']);
    expect(doc.readText('a.tex')).toBe('old a');
    expect(idAt(doc, 'a.tex')).toBe(id);
    expect([...doc.fileIds().values()]).not.toContain(newcomer);
  });

  test(H.fileUnknown, async () => {
    const doc = (await factory()).create(SETTINGS);
    doc.createText('main.tex', 'one');
    const v1 = doc.createVersion(1000);
    doc.createText('main.tex', 'two');
    doc.createText('later.tex', 'later');
    const before = snapshot(doc);
    const events = record(doc);
    const updates = collect(doc);
    expect(() => doc.restoreVersionFile('no-such-version', 'main.tex')).toThrow();
    expect(() => doc.restoreVersionFile(v1.id, 'later.tex')).toThrow();
    expect(() => doc.restoreVersionFile(v1.id, 'missing.tex')).toThrow();
    expect(snapshot(doc)).toEqual(before);
    expect(events).toEqual([]);
    expect(updates).toEqual([]);
  });

  test(H.fileUpdate, async () => {
    const port = await factory();
    const a = port.create(SETTINGS);
    a.createText('main.tex', 'one');
    a.createText('b.tex', 'b');
    const v1 = a.createVersion(1000);
    a.rename('main.tex', 'moved.tex');
    a.createText('moved.tex', 'two');
    const b = (await factory()).decode(a.encode());
    const updates = collect(a);
    a.restoreVersionFile(v1.id, 'main.tex');
    expect(updates).toHaveLength(1);
    for (const u of updates) b.applyUpdate(u);
    expect(snapshot(b)).toEqual(snapshot(a));
    expect(b.readText('main.tex')).toBe('one');
  });

  test(H.keep, async () => {
    const port = await factory();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'one');
    doc.setBinary('fig.png', HASH_A, 1);
    doc.setBinary('logo.png', HASH_A, 1);
    doc.createText('gone.tex', 'gone');
    const v1 = doc.createVersion(1000);
    const files = doc.readVersion(v1.id).files;
    doc.createText('main.tex', 'two');
    doc.setBinary('fig.png', HASH_B, 2);
    doc.rename('logo.png', 'img/logo.png');
    doc.setBinary('img/logo.png', HASH_B, 2);
    doc.remove('gone.tex');
    doc.createText('extra.tex', 'extra');
    doc.setSettings({ engine: 'lualatex' });

    const keep = new Set([idOf(files.get('fig.png')), idOf(files.get('logo.png')), idOf(files.get('gone.tex'))]);
    const updates = collect(doc);
    doc.restoreVersion(v1.id, keep);
    expect(updates).toHaveLength(1);
    expect(doc.readText('main.tex')).toBe('one');
    expect(doc.getSettings()).toEqual(SETTINGS);
    expect([...doc.listFiles()].sort(([x], [y]) => x.localeCompare(y))).toEqual([
      ['fig.png', { kind: 'binary', hash: HASH_B, size: 2 }],
      ['img/logo.png', { kind: 'binary', hash: HASH_B, size: 2 }],
      ['main.tex', { kind: 'text', encoding: 'utf-8' }],
    ]);
    // With no keep, every file comes back.
    doc.restoreVersion(v1.id);
    expect([...doc.listFiles().keys()].sort()).toEqual(['fig.png', 'gone.tex', 'logo.png', 'main.tex']);
    expect(doc.listFiles().get('logo.png')).toEqual({ kind: 'binary', hash: HASH_A, size: 1 });
  });
}
