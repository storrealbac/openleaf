// The fake's own old formats, beside the shared contract (fakes.test.ts): a
// state encoded before M4a has no authors and no file ids.
import { describe, expect, it } from 'vitest';
import { MAX_COMMENT_LENGTH, MAX_DELETED_TEXT_LENGTH, MAX_NAME_LENGTH, MAX_QUOTE_LENGTH, beforeEdit } from '@core/domain';
import { MemoryProjectDocumentPort, pathId } from './memory-project-document';

const SETTINGS = { name: 'Old', mainFile: 'main.tex', engine: 'pdflatex' } as const;

/** Encodes `doc` as M2 and M3 did: no `id` in file slots and version files, no `author` in versions. */
function asBeforeM4a(state: Uint8Array): Uint8Array {
  const parsed = JSON.parse(new TextDecoder().decode(state)) as {
    files: [string, { id?: string }][];
    versions: { author?: unknown; files: [string, { id?: string }][] }[];
  };
  for (const [, slot] of parsed.files) delete slot.id;
  for (const v of parsed.versions) {
    delete v.author;
    for (const [, f] of v.files) delete f.id;
  }
  return new TextEncoder().encode(JSON.stringify(parsed));
}

describe('MemoryProjectDocument, states from before M4a', () => {
  it('reads a version without an author as author null, and files without ids by path', () => {
    const port = new MemoryProjectDocumentPort();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'one');
    doc.setBinary('fig.png', 'a'.repeat(64), 1);
    const v1 = doc.createVersion(1000, 'old', 'Ada');
    const old = port.decode(asBeforeM4a(doc.encode()));
    expect(old.listVersions()).toEqual([{ id: v1.id, at: 1000, label: 'old', author: null }]);
    expect(old.readVersion(v1.id).files.get('main.tex')).toEqual({ kind: 'text', id: pathId('main.tex'), text: 'one', encoding: 'utf-8' });
    expect(new Map(old.fileIds())).toEqual(new Map([['main.tex', pathId('main.tex')], ['fig.png', pathId('fig.png')]]));
    // Everything else still works: an unchanged state is the old version, a rename keeps the id, a restore brings the old text back.
    expect(old.createVersion(2000).id).toBe(v1.id);
    old.rename('main.tex', 'thesis.tex');
    old.createText('thesis.tex', 'two');
    expect(old.fileIds().get('thesis.tex')).toBe(pathId('main.tex'));
    old.restoreVersionFile(v1.id, 'main.tex');
    expect([...old.listFiles().keys()].sort()).toEqual(['fig.png', 'main.tex']);
    expect(old.readText('main.tex')).toBe('one');
    const v2 = old.createVersion(3000, 'new', 'Bob');
    expect(old.listVersions().at(-1)).toEqual(v2);
    expect(v2.author).toBe('Bob');
  });

  it('cuts an author read from a state, which another device wrote', () => {
    const port = new MemoryProjectDocumentPort();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'one');
    doc.createVersion(1000, 'v');
    const parsed = JSON.parse(new TextDecoder().decode(doc.encode())) as { versions: { author: unknown }[] };
    const first = parsed.versions[0];
    if (first) first.author = 'x'.repeat(10_000);
    const read = port.decode(new TextEncoder().encode(JSON.stringify(parsed)));
    expect(read.listVersions()[0]?.author).toHaveLength(200);
    if (first) first.author = { name: 'not text' };
    expect(port.decode(new TextEncoder().encode(JSON.stringify(parsed))).listVersions()[0]?.author).toBeNull();
  });
});

// --- M4b: the review section ---

type Json = Record<string, unknown> & { review?: [string, { v: Record<string, unknown> | null; stamp: unknown }][] };
const asJson = (state: Uint8Array): Json => JSON.parse(new TextDecoder().decode(state)) as Json;
const fromJson = (json: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(json));

describe('MemoryProjectDocument, review section', () => {
  it('a state from before M4b has none: no threads, no suggestions, tracking off; and works on', () => {
    const port = new MemoryProjectDocumentPort();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'The text.');
    const json = asJson(doc.encode());
    delete json.review;
    const old = port.decode(fromJson(json));
    expect([old.review.threads(), old.review.changes(), old.review.isTracking()]).toEqual([[], [], false]);
    const t = old.review.startThread('main.tex', { from: 4, to: 8 }, 'Ada', 1, 'text?');
    expect(port.decode(old.encode()).review.threads()).toEqual([t]);
    // An update from before M4b has no review list either.
    const update = asJson(old.updateSince(doc.stateVector()));
    delete update.review;
    expect(() => doc.applyUpdate(fromJson(update))).not.toThrow();
  });

  it("cuts names, texts, quotes and kept text read from another copy's state", () => {
    const port = new MemoryProjectDocumentPort();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'The quick brown fox.');
    doc.review.startThread('main.tex', { from: 4, to: 9 }, 'Ada', 1, 'quick?');
    doc.editText('main.tex', 10, 6, '');
    doc.review.record('main.tex', { from: 10, removed: 'brown ', inserted: '' }, 'Bob', 2);
    const json = asJson(doc.encode());
    for (const [, slot] of json.review ?? []) {
      const v = slot.v;
      if (!v) continue;
      if ('author' in v) v.author = 'A'.repeat(MAX_NAME_LENGTH * 2);
      if (v.t === 'message') v.text = 'T'.repeat(MAX_COMMENT_LENGTH * 2);
      if (v.t === 'thread') v.quote = 'Q'.repeat(MAX_QUOTE_LENGTH * 2);
      if (v.t === 'delete') v.text = 'D'.repeat(MAX_DELETED_TEXT_LENGTH + 10);
    }
    const read = port.decode(fromJson(json));
    const [thread] = read.review.threads();
    expect(thread?.quote).toHaveLength(MAX_QUOTE_LENGTH);
    expect(thread?.messages[0]?.author).toHaveLength(MAX_NAME_LENGTH);
    expect(thread?.messages[0]?.text).toHaveLength(MAX_COMMENT_LENGTH);
    const [change] = read.review.changes();
    expect(change?.author).toHaveLength(MAX_NAME_LENGTH);
    expect(change?.kind === 'delete' ? change.text : '').toHaveLength(MAX_DELETED_TEXT_LENGTH);
  });

  it('skips review records it cannot read', () => {
    const port = new MemoryProjectDocumentPort();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'The quick brown fox.');
    const keep = doc.review.startThread('main.tex', { from: 0, to: 3 }, 'Ada', 1, 'The?');
    const json = asJson(doc.encode());
    json.review?.push(['t:bad', { v: { t: 'thread', file: 42 }, stamp: [99, 'x'] }], ['m:bad:1', { v: { t: 'message', thread: 'bad', text: null }, stamp: [99, 'x'] }]);
    json.review?.push(['c:bad', { v: { t: 'delete', file: 'f', els: 'nope' }, stamp: [99, 'x'] }], ['tracking', { v: { t: 'tracking', on: 'yes' }, stamp: [99, 'x'] }]);
    const read = port.decode(fromJson(json));
    expect(read.review.threads()).toEqual([keep]);
    expect(read.review.changes()).toEqual([]);
    expect(read.review.isTracking()).toBe(false);
  });
});

// The property of review.property.test.ts (@core/domain), through the fake's own
// anchors and its port: random tracked edits by two authors; rejecting every
// suggestion gives the original text back, accepting every one keeps the text as edited.
describe('MemoryProjectDocument, tracked edits at random (seed 4242, 400 runs)', () => {
  it('rejecting every suggestion gives the original; accepting every one gives the edited text', () => {
    let seed = 4242;
    const rand = (): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 4294967296;
    };
    const int = (n: number): number => Math.floor(rand() * n);
    const word = (max: number): string => Array.from({ length: 1 + int(max) }, () => 'ab c.'.charAt(int(5))).join('');
    const port = new MemoryProjectDocumentPort();
    for (let run = 0; run < 400; run++) {
      const original = int(4) === 0 ? '' : word(10);
      const doc = port.create(SETTINGS);
      doc.createText('main.tex', original);
      const steps: string[] = [];
      const cursor = new Map<string, number>();
      for (let i = 0, n = 1 + int(14); i < n; i++) {
        const text = doc.readText('main.tex');
        const author = int(2) === 0 ? 'Ada' : 'Bob';
        // Often go on where this author left off, so typing and backspacing runs happen.
        const at = Math.min(text.length, cursor.has(author) && int(3) > 0 ? (cursor.get(author) ?? 0) : int(text.length + 1));
        const kind = int(6);
        let from = at;
        let removed = 0;
        let inserted = '';
        if (kind <= 1 || text.length === 0) inserted = word(kind === 0 ? 1 : 3);
        else if (kind === 2 && at > 0) [from, removed] = [at - 1, 1];
        else if (kind === 3 && at < text.length) removed = 1;
        else {
          from = int(text.length);
          removed = 1 + int(Math.min(4, text.length - from));
          inserted = kind === 5 ? word(2) : '';
        }
        cursor.set(author, from + inserted.length);
        steps.push(`m.edit(${JSON.stringify(author)}, ${from}, ${removed}, ${JSON.stringify(inserted)});`);
        const before = beforeEdit(doc.review.changes('main.tex'), from, removed);
        doc.editText('main.tex', from, removed, inserted);
        doc.review.record('main.tex', { from, removed: text.slice(from, from + removed), inserted, before }, author, i);
      }
      const edited = doc.readText('main.tex');
      const why = `run ${run}; as a ReviewModel case:\nconst m = new ReviewModel(${JSON.stringify(original)});\n${steps.join('\n')}`;
      for (const mode of ['reject', 'accept'] as const) {
        const copy = port.decode(doc.encode());
        for (let guard = 0; guard < 200 && copy.review.changes().length > 0; guard++) {
          const pending = copy.review.changes();
          const pick = pending[int(pending.length)]?.id ?? '';
          if (mode === 'reject') copy.review.reject(pick);
          else copy.review.accept(pick);
        }
        expect(copy.review.changes(), why).toEqual([]);
        expect(copy.readText('main.tex'), `${mode}: ${why}`).toBe(mode === 'reject' ? original : edited);
      }
    }
  });
});

describe('MemoryProjectDocument, file links (M4c)', () => {
  const link = { provider: 'zotero', libraryId: 'user:1', libraryName: 'Ada', collectionId: null, collectionName: null, format: 'bibtex', version: '3', refreshedAt: 5, refreshedBy: 'Ada' } as const;

  it('a state encoded before M4c (no links) reads as no links, and links work on it', () => {
    const port = new MemoryProjectDocumentPort();
    const doc = port.create(SETTINGS);
    doc.createText('refs.bib', '@book{a,}');
    const parsed = JSON.parse(new TextDecoder().decode(doc.encode())) as { links?: unknown };
    delete parsed.links;
    const old = port.decode(new TextEncoder().encode(JSON.stringify(parsed)));
    expect(old.fileLinks().size).toBe(0);
    old.setFileLink('refs.bib', link);
    expect(old.fileLinks().get('refs.bib')).toEqual(link);
  });

  it('a link another device wrote that is not one reads as none, and malformed link lists are ignored', () => {
    const port = new MemoryProjectDocumentPort();
    const doc = port.create(SETTINGS);
    doc.createText('refs.bib', '@book{a,}');
    doc.setFileLink('refs.bib', link);
    const parsed = JSON.parse(new TextDecoder().decode(doc.encode())) as { links: [string, { v: unknown }][] };
    const first = parsed.links[0];
    if (first) first[1].v = { ...link, provider: 'evil', libraryName: '<img>' };
    expect(port.decode(new TextEncoder().encode(JSON.stringify(parsed))).fileLinks().size).toBe(0);
    expect(port.decode(new TextEncoder().encode(JSON.stringify({ ...parsed, links: 'nonsense' }))).fileLinks().size).toBe(0);
  });
});

describe('MemoryProjectDocument, the spell check language (M4f)', () => {
  it('a state from before M4f (no spellLanguage, no stamp for it) reads as none, and the language works on it', () => {
    const port = new MemoryProjectDocumentPort();
    const doc = port.create(SETTINGS);
    doc.createText('main.tex', 'x');
    const parsed = JSON.parse(new TextDecoder().decode(doc.encode())) as { settingsStamps: Record<string, unknown> };
    delete parsed.settingsStamps.spellLanguage;
    const old = port.decode(new TextEncoder().encode(JSON.stringify(parsed)));
    expect(old.getSettings().spellLanguage ?? null).toBeNull();
    const peer = port.decode(old.encode());
    const updates: Uint8Array[] = [];
    old.onLocalUpdate((u) => updates.push(u));
    old.setSettings({ spellLanguage: 'de' });
    for (const u of updates) peer.applyUpdate(u);
    expect(peer.getSettings().spellLanguage).toBe('de');
    peer.merge(doc.encode());
    expect(peer.getSettings().spellLanguage).toBe('de');
  });

  it('a spellLanguage from another copy that is no language reads as null', () => {
    const port = new MemoryProjectDocumentPort();
    const a = port.create(SETTINGS);
    const b = port.decode(a.encode());
    const updates: Uint8Array[] = [];
    a.onLocalUpdate((u) => updates.push(u));
    a.setSettings({ spellLanguage: 'fr' });
    const forged = JSON.parse(new TextDecoder().decode(updates[0])) as { settings: [string, unknown, unknown][] };
    for (const s of forged.settings) if (s[0] === 'spellLanguage') s[1] = '<script>';
    b.applyUpdate(new TextEncoder().encode(JSON.stringify(forged)));
    expect(b.getSettings().spellLanguage).toBeNull();
  });
});
