import { describe, expect, it } from 'vitest';
import { YjsDocuments } from '../src/document';
import { SETTINGS, ytext } from './helpers';

/** Deterministic numbers in [0, 1) (xorshift32), so the recorded size reproduces. */
function prng(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 0x1_0000_0000;
  };
}

const WORDS = ['the ', 'method ', 'converges ', 'quickly ', 'on ', 'every ', 'test ', 'case', '. ', '\\cite{x} ', '$x^2$ ', '\n'];

/**
 * Typing as a person does: mostly short insertions at a cursor that drifts, some
 * deletions of a few characters, now and then a jump elsewhere in the text.
 */
function edit(text: { length: number; insert(i: number, s: string): void; delete(i: number, n: number): void }, rand: () => number, cursor: number): number {
  let at = Math.min(cursor, text.length);
  if (rand() < 0.1) at = Math.floor(rand() * (text.length + 1));
  if (rand() < 0.2 && text.length > 0) {
    const from = Math.max(0, at - 1 - Math.floor(rand() * 3));
    const n = Math.min(text.length - from, 1 + Math.floor(rand() * 3));
    text.delete(from, n);
    return from;
  }
  const word = WORDS[Math.floor(rand() * WORDS.length)] ?? 'x';
  text.insert(at, word);
  return at + word.length;
}

const EDITS = 2000;
const VERSIONS = 50;

function build(withVersions: boolean) {
  const port = new YjsDocuments();
  const doc = port.create(SETTINGS);
  doc.createText('main.tex', '\\documentclass{article}\n\\begin{document}\n\\end{document}\n');
  doc.createText('refs.bib', '@book{x, title={X}}\n');
  const rand = prng(42);
  let cursor = 40;
  for (let i = 1; i <= EDITS; i++) {
    cursor = edit(ytext(doc, 'main.tex'), rand, cursor);
    if (withVersions && i % (EDITS / VERSIONS) === 0) doc.createVersion(i * 1000, i % 400 === 0 ? `draft ${i / 400}` : undefined);
  }
  return doc;
}

describe('Yjs document size with history', () => {
  it(`records the encoded size after ${EDITS} edits and ${VERSIONS} versions`, () => {
    const doc = build(true);
    const plain = build(false);
    expect(doc.listVersions()).toHaveLength(VERSIONS);
    expect(doc.readText('main.tex')).toBe(plain.readText('main.tex'));

    const textBytes = new TextEncoder().encode(doc.readText('main.tex') + doc.readText('refs.bib')).byteLength;
    const sizes = {
      edits: EDITS,
      versions: VERSIONS,
      textBytes,
      encodedNoVersions: plain.encode().byteLength,
      encodedWithVersions: doc.encode().byteLength,
    };
    // The organizer reads this line from the test output.
    console.log(`[collab-yjs size] ${JSON.stringify(sizes)}`);

    // Every version still reads back after the whole history, on a decoded copy too.
    const copy = new YjsDocuments().decode(doc.encode());
    const first = copy.listVersions()[0];
    expect(first).toBeDefined();
    if (first) expect(copy.readVersion(first.id).files.get('refs.bib')).toEqual({ kind: 'text', id: expect.any(String), text: '@book{x, title={X}}\n', encoding: 'utf-8' });
    // A loose bound so a gross regression fails; the recorded numbers are the result.
    expect(sizes.encodedWithVersions).toBeLessThan(5_000_000);
  });
});
