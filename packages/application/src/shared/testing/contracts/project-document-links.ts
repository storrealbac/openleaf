// The M4c cases of the ProjectDocumentPort contract: file links (a file that
// comes from a reference manager, and from where). Registered by
// projectDocumentContract.
//
// That a document from before M4c reads as having no links depends on the
// adapter's old format, so the adapter that has stored documents tests that
// with a state of its own (libs/collab-yjs). The memory fake never ships, so no
// state in an old format of its exists.
import { expect } from 'vitest';
import { MAX_LINK_TEXT_LENGTH, type FileLink, type ProjectDocument, type ProjectDocumentPort, type ProjectSettings } from '../../ports/project-document';

const SETTINGS: ProjectSettings = { name: 'Thesis', mainFile: 'main.tex', engine: 'pdflatex' };
const HASH = 'c'.repeat(64);

const L = {
  basics: 'links: a new document has none; setFileLink sets, replaces whole and clears the link of a text file, and fileLinks lists it by path',
  refused: 'links: setFileLink throws for a missing path, a folder or a binary file (with or without text), and for a link that is not one, changing nothing',
  withText: 'links: setFileLink with text creates or replaces the file (UTF-8) and sets the link in one change: one onChange, one local update',
  notContent: 'links: a link is not content: files, texts, versions and file ids are unchanged by it, and onChange reports its path',
  same: 'links: setting the link a file already has, with the text it already has, changes nothing and sends nothing',
  follows: 'links: a link follows a rename of its file or folder, and stays through createText of its file',
  goes: 'links: a link goes with its removed file; neither a new file at that path, a binary there, nor the file brought back from a version has it',
  persist: 'links: links survive encode, decode, merge and applyUpdate, and one arriving from another copy fires onChange with its path',
  concurrent: 'links: two copies setting different links on one file end equal, with one of the two links, whole',
  removedVsSet: 'links: one copy removes the file while the other sets its link: both end without the file and without a link',
  limits: 'links: names and the author are cut to their limit, never inside a surrogate pair',
} as const;

/** The names of the M4c cases, for `expectedFailures`. */
export const PROJECT_DOCUMENT_LINK_CASES: readonly string[] = Object.values(L);

type Factory = () => ProjectDocumentPort | Promise<ProjectDocumentPort>;
type ChangeEvent = { paths: ReadonlySet<string>; settings: boolean };

function events(doc: ProjectDocument): string[][] {
  const out: string[][] = [];
  doc.onChange((e: ChangeEvent) => out.push([...e.paths].sort()));
  return out;
}

function collect(doc: ProjectDocument): Uint8Array[] {
  const updates: Uint8Array[] = [];
  doc.onLocalUpdate((u) => updates.push(u.slice()));
  return updates;
}

/** A link as a refresh writes one. */
export function sampleLink(patch: Partial<FileLink> = {}): FileLink {
  return {
    provider: 'zotero',
    libraryId: 'user:1001',
    libraryName: 'Ada Lovelace',
    collectionId: 'THESIS01',
    collectionName: 'Thesis',
    format: 'bibtex',
    version: '42',
    refreshedAt: 1_800_000_000_000,
    refreshedBy: 'Ada Lovelace',
    ...patch,
  };
}

const links = (doc: ProjectDocument) => new Map(doc.fileLinks());

function contentOf(doc: ProjectDocument) {
  const files = [...doc.listFiles()].sort(([a], [b]) => (a < b ? -1 : 1));
  return { files, texts: files.filter(([, e]) => e.kind === 'text').map(([p]) => [p, doc.readText(p)]), ids: [...doc.fileIds()].sort(), versions: doc.listVersions(), settings: doc.getSettings() };
}

export function linkCases(test: (name: string, fn: () => Promise<void>) => void, factory: Factory): void {
  const fresh = async (): Promise<{ port: ProjectDocumentPort; doc: ProjectDocument }> => {
    const port = await factory();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', '\\cite{lovelace}');
    doc.createText('refs.bib', '@book{lovelace, title={Notes}}\n');
    return { port, doc };
  };

  test(L.basics, async () => {
    const { doc } = await fresh();
    expect(links(doc)).toEqual(new Map());
    const link = sampleLink();
    doc.setFileLink('refs.bib', link);
    expect(links(doc)).toEqual(new Map([['refs.bib', link]]));
    // The map is a copy: changing it changes nothing.
    (doc.fileLinks() as Map<string, FileLink>).clear();
    expect(doc.fileLinks().size).toBe(1);
    const other = sampleLink({ libraryId: 'group:12', libraryName: 'Engine group', collectionId: null, collectionName: null, format: 'biblatex', version: '7' });
    doc.setFileLink('refs.bib', other);
    expect(links(doc)).toEqual(new Map([['refs.bib', other]]));
    doc.setFileLink('refs.bib', null);
    expect(links(doc)).toEqual(new Map());
    // Clearing a file that has none does nothing.
    expect(() => doc.setFileLink('main.tex', null)).not.toThrow();
  });

  test(L.refused, async () => {
    const { doc } = await fresh();
    doc.setBinary('fig.png', HASH, 3);
    doc.createText('sec/a.bib', '');
    const before = contentOf(doc);
    const updates = collect(doc);
    expect(() => doc.setFileLink('missing.bib', sampleLink())).toThrow();
    expect(() => doc.setFileLink('sec', sampleLink())).toThrow();
    expect(() => doc.setFileLink('fig.png', sampleLink())).toThrow();
    expect(() => doc.setFileLink('fig.png', sampleLink(), '@book{x,}')).toThrow();
    expect(() => doc.setFileLink('refs.bib', { ...sampleLink(), provider: 'mendeley' } as unknown as FileLink)).toThrow();
    expect(() => doc.setFileLink('refs.bib', { ...sampleLink(), format: 'ris' } as unknown as FileLink)).toThrow();
    expect(() => doc.setFileLink('refs.bib', { ...sampleLink(), refreshedAt: Number.NaN })).toThrow();
    expect(() => doc.setFileLink('refs.bib', { ...sampleLink(), version: 5 } as unknown as FileLink)).toThrow();
    expect(contentOf(doc)).toEqual(before);
    expect(links(doc)).toEqual(new Map());
    expect(updates).toEqual([]);
  });

  test(L.withText, async () => {
    const { port, doc } = await fresh();
    doc.createText('old.bib', 'Old text', 'windows-1252');
    const seen = events(doc);
    const updates = collect(doc);
    const link = sampleLink();
    doc.setFileLink('new.bib', link, '@book{a, title={A}}\n');
    expect(doc.readText('new.bib')).toBe('@book{a, title={A}}\n');
    expect(doc.listFiles().get('new.bib')).toEqual({ kind: 'text', encoding: 'utf-8' });
    expect(doc.fileLinks().get('new.bib')).toEqual(link);
    expect(seen).toEqual([['new.bib']]);
    expect(updates).toHaveLength(1);
    // Replacing a file's text, and its link, in one change too; the file keeps its id.
    const id = doc.fileIds().get('old.bib');
    doc.setFileLink('old.bib', link, 'Old text, Ünïcode');
    expect(doc.readText('old.bib')).toBe('Old text, Ünïcode');
    expect(doc.listFiles().get('old.bib')).toEqual({ kind: 'text', encoding: 'utf-8' });
    expect(doc.fileIds().get('old.bib')).toBe(id);
    expect(seen).toEqual([['new.bib'], ['old.bib']]);
    expect(updates).toHaveLength(2);
    expect(port.decode(doc.encode()).fileLinks().get('old.bib')).toEqual(link);
  });

  test(L.notContent, async () => {
    const { doc } = await fresh();
    const v = doc.createVersion(1000);
    const before = contentOf(doc);
    const seen = events(doc);
    doc.setFileLink('refs.bib', sampleLink());
    expect(seen).toEqual([['refs.bib']]);
    expect(contentOf(doc)).toEqual(before);
    // No change of content: a version recorded now is the one before.
    expect(doc.createVersion(2000).id).toBe(v.id);
    expect(doc.readVersion(v.id).files.get('refs.bib')).toMatchObject({ kind: 'text', text: '@book{lovelace, title={Notes}}\n' });
    doc.setFileLink('refs.bib', null);
    expect(seen).toEqual([['refs.bib'], ['refs.bib']]);
    expect(contentOf(doc)).toEqual(before);
  });

  test(L.same, async () => {
    const { doc } = await fresh();
    const link = sampleLink();
    doc.setFileLink('refs.bib', link, 'Text');
    const seen = events(doc);
    const updates = collect(doc);
    doc.setFileLink('refs.bib', { ...link });
    doc.setFileLink('refs.bib', { ...link }, 'Text');
    doc.setFileLink('main.tex', null);
    expect(seen).toEqual([]);
    expect(updates).toEqual([]);
  });

  test(L.follows, async () => {
    const { doc } = await fresh();
    doc.createText('refs/zotero.bib', 'Z');
    const a = sampleLink();
    const b = sampleLink({ collectionId: null, collectionName: null });
    doc.setFileLink('refs.bib', a);
    doc.setFileLink('refs/zotero.bib', b);
    doc.rename('refs.bib', 'library.bib');
    doc.rename('refs', 'bib');
    expect(links(doc)).toEqual(new Map([['library.bib', a], ['bib/zotero.bib', b]]));
    doc.createText('library.bib', 'Replaced text');
    expect(doc.fileLinks().get('library.bib')).toEqual(a);
  });

  test(L.goes, async () => {
    const { doc } = await fresh();
    doc.createText('other.bib', 'O');
    doc.setFileLink('refs.bib', sampleLink());
    doc.setFileLink('other.bib', sampleLink());
    const v = doc.createVersion(1000, 'linked');
    const seen = events(doc);
    doc.remove('refs.bib');
    expect(seen).toEqual([['refs.bib']]);
    expect(links(doc).has('refs.bib')).toBe(false);
    doc.createText('refs.bib', 'A new file');
    expect(links(doc).has('refs.bib')).toBe(false);
    doc.setBinary('other.bib', HASH, 1);
    expect(links(doc).size).toBe(0);
    doc.remove('refs.bib');
    doc.restoreVersionFile(v.id, 'refs.bib');
    expect(doc.readText('refs.bib')).toBe('@book{lovelace, title={Notes}}\n');
    expect(links(doc).size).toBe(0);
    doc.restoreVersion(v.id);
    expect(links(doc).size).toBe(0);
  });

  test(L.persist, async () => {
    const { port, doc } = await fresh();
    const base = port.decode(doc.encode());
    const link = sampleLink();
    const updates = collect(doc);
    doc.setFileLink('refs.bib', link, 'Fetched text');
    expect(links((await factory()).decode(doc.encode()))).toEqual(new Map([['refs.bib', link]]));
    const merged = (await factory()).decode(base.encode());
    const mergedEvents = events(merged);
    merged.merge(doc.encode());
    expect(links(merged)).toEqual(new Map([['refs.bib', link]]));
    expect(merged.readText('refs.bib')).toBe('Fetched text');
    expect(mergedEvents.flat()).toContain('refs.bib');
    const live = port.decode(base.encode());
    const liveEvents = events(live);
    for (const u of updates) live.applyUpdate(u);
    expect(links(live)).toEqual(new Map([['refs.bib', link]]));
    expect(liveEvents).toEqual([['refs.bib']]);
    // An unlink travels the same way.
    const more = collect(doc);
    doc.setFileLink('refs.bib', null);
    for (const u of more) live.applyUpdate(u);
    expect(links(live)).toEqual(new Map());
    expect(liveEvents).toEqual([['refs.bib'], ['refs.bib']]);
    // updateSince carries it to a copy that has neither.
    const late = port.decode(base.encode());
    late.applyUpdate(doc.updateSince(late.stateVector()));
    expect(links(late)).toEqual(links(doc));
    expect(late.readText('refs.bib')).toBe('Fetched text');
  });

  test(L.concurrent, async () => {
    const { port, doc } = await fresh();
    const a = port.decode(doc.encode());
    const b = (await factory()).decode(doc.encode());
    const la = sampleLink({ libraryId: 'user:1', libraryName: 'A', version: '1', refreshedBy: 'A' });
    const lb = sampleLink({ libraryId: 'group:2', libraryName: 'B', collectionId: null, collectionName: null, format: 'biblatex', version: '2', refreshedBy: 'B' });
    a.setFileLink('refs.bib', la);
    b.setFileLink('refs.bib', lb);
    const sa = a.encode();
    a.merge(b.encode());
    b.merge(sa);
    expect(links(a)).toEqual(links(b));
    const winner = a.fileLinks().get('refs.bib');
    expect([la, lb]).toContainEqual(winner);
    // The later write wins: setting again on one copy, after it has seen the other's, decides.
    b.setFileLink('refs.bib', la);
    a.merge(b.encode());
    expect(a.fileLinks().get('refs.bib')).toEqual(la);
  });

  test(L.removedVsSet, async () => {
    const { port, doc } = await fresh();
    const a = port.decode(doc.encode());
    const b = (await factory()).decode(doc.encode());
    a.remove('refs.bib');
    b.setFileLink('refs.bib', sampleLink());
    const sa = a.encode();
    a.merge(b.encode());
    b.merge(sa);
    for (const d of [a, b]) {
      expect(d.listFiles().has('refs.bib')).toBe(false);
      expect(links(d)).toEqual(new Map());
    }
  });

  test(L.limits, async () => {
    const { doc } = await fresh();
    const long = `${'x'.repeat(MAX_LINK_TEXT_LENGTH - 1)}😀tail`;
    doc.setFileLink('refs.bib', sampleLink({ libraryName: long, collectionName: long, refreshedBy: long }));
    const got = doc.fileLinks().get('refs.bib');
    const cut = 'x'.repeat(MAX_LINK_TEXT_LENGTH - 1);
    expect(got).toMatchObject({ libraryName: cut, collectionName: cut, refreshedBy: cut });
    expect(MAX_LINK_TEXT_LENGTH).toBe(200);
    // Ids and the version are not cut: one that long is not a link.
    expect(() => doc.setFileLink('refs.bib', sampleLink({ libraryId: 'x'.repeat(MAX_LINK_TEXT_LENGTH + 1) }))).toThrow();
  });
}
