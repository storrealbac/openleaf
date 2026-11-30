// The fake's own old formats, beside the shared contract (fakes.test.ts): a
// state encoded before M4a has no authors and no file ids.
import { describe, expect, it } from 'vitest';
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
