// The memory document's own property test, beside the shared contract (fakes.test.ts).
import { describe, expect, it } from 'vitest';
import { beforeEdit } from '@core/domain';
import { MemoryProjectDocumentPort } from './memory-project-document';

const SETTINGS = { name: 'Old', mainFile: 'main.tex', engine: 'pdflatex' } as const;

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
