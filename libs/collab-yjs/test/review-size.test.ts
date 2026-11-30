import { afterEach, describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { beforeEdit } from '@core/domain';
import type { ProjectDocument } from '@core/application';
import type { YjsProjectDocument } from '../src/document';
import { createYjsDocuments, editorBinding, reviewMarksSource } from '../src/index';
import { SETTINGS, ytext } from './helpers';

// A large review: one file with 2,000 pending suggestions and 200 threads. Reads
// are measured right after a keystroke (nothing cached for the file), and one
// tracked keystroke in a bound editor is measured from dispatch to its record;
// so are an accept and a reject of a list of 1,000.

const views: EditorView[] = [];
afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
});

const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

function tracked(doc: YjsProjectDocument, author: string, at: number, from: number, removedLength: number, inserted: string): void {
  const before = beforeEdit(doc.review.changes('main.tex'), from, removedLength);
  const removed = doc.readText('main.tex').slice(from, from + removedLength);
  const t = ytext(doc, 'main.tex');
  doc.ydoc.transact(() => {
    if (removedLength > 0) t.delete(from, removedLength);
    if (inserted.length > 0) t.insert(from, inserted);
  });
  doc.review.record('main.tex', { from, removed, inserted, before }, author, at);
}

function large(): { doc: YjsProjectDocument; words: number } {
  const words = 6_000;
  const doc = createYjsDocuments().create(SETTINGS) as YjsProjectDocument;
  doc.createText('main.tex', Array.from({ length: words }, (_, i) => `w${i.toString(36)}`).join(' '));
  doc.review.setTracking(true);
  // From the end backwards, so earlier offsets stay where they were: every third
  // word gets an insertion before it, the word after it is deleted.
  const starts: number[] = [];
  let at = 0;
  for (const w of doc.readText('main.tex').split(' ')) {
    starts.push(at);
    at += w.length + 1;
  }
  let made = 0;
  for (let i = starts.length - 3; i > 0 && made < 2_000; i -= 3) {
    const s = starts[i] ?? 0;
    const next = starts[i + 1] ?? 0;
    const end = starts[i + 2] ?? 0;
    tracked(doc, i % 2 ? 'Ada' : 'Bob', i, next, end - next, '');
    tracked(doc, i % 2 ? 'Bob' : 'Ada', i, s, 0, 'new ');
    made += 2;
  }
  const length = doc.readText('main.tex').length;
  for (let i = 0; i < 200; i++) {
    const from = Math.floor((i * length) / 200);
    doc.review.startThread('main.tex', { from, to: from + 3 }, 'Cy', i, `thread ${i}`);
  }
  return { doc, words };
}

describe('review section at size', () => {
  it('reads 2,000 suggestions and 200 threads quickly after a keystroke, and a tracked keystroke is quick', () => {
    const { doc } = large();
    expect(doc.review.changes()).toHaveLength(2_000);
    expect(doc.review.threads()).toHaveLength(200);
    const parent = document.createElement('div');
    document.body.append(parent);
    let t = 0;
    const view = new EditorView({
      parent,
      state: EditorState.create({ doc: doc.readText('main.tex'), extensions: [editorBinding(doc as ProjectDocument, 'main.tex', { author: () => 'Dee', now: () => t++ })] }),
    });
    views.push(view);
    const source = reviewMarksSource(doc, 'main.tex');
    const middle = Math.floor(view.state.doc.length / 2);
    expect(source.marks().length).toBe(2_000 + 200);

    const keystroke: number[] = [];
    const marks: number[] = [];
    const changes: number[] = [];
    const threads: number[] = [];
    const cached: number[] = [];
    for (let i = 0; i < 30; i++) {
      let start = performance.now();
      view.dispatch({ changes: { from: middle + i, insert: 'x' }, userEvent: 'input.type' });
      keystroke.push(performance.now() - start);
      start = performance.now();
      source.marks();
      marks.push(performance.now() - start);
      start = performance.now();
      source.marks();
      cached.push(performance.now() - start);
      view.dispatch({ changes: { from: middle, insert: 'x' }, userEvent: 'input.type' });
      start = performance.now();
      doc.review.changes('main.tex');
      changes.push(performance.now() - start);
      view.dispatch({ changes: { from: middle, insert: 'x' }, userEvent: 'input.type' });
      start = performance.now();
      doc.review.threads('main.tex');
      threads.push(performance.now() - start);
    }
    // Untracked typing elsewhere: the reads after it.
    const plain: number[] = [];
    doc.review.setTracking(false);
    for (let i = 0; i < 30; i++) {
      view.dispatch({ changes: { from: 10 + i, insert: 'y' }, userEvent: 'input.type' });
      const start = performance.now();
      source.marks();
      plain.push(performance.now() - start);
    }
    const ids = doc.review.changes().map((c) => c.id);
    let start = performance.now();
    doc.review.accept(ids.slice(0, 1_000));
    const accept1000 = performance.now() - start;
    start = performance.now();
    doc.review.reject(ids.slice(1_000));
    const reject1000 = performance.now() - start;
    const report = {
      items: [...doc.ydoc.store.clients.values()].reduce((n, s) => n + s.length, 0),
      trackedKeystrokeMs: median(keystroke),
      marksAfterKeystrokeMs: median(marks),
      marksCachedMs: median(cached),
      changesMs: median(changes),
      threadsMs: median(threads),
      marksAfterPlainKeystrokeMs: median(plain),
      acceptListOf1000Ms: accept1000,
      rejectListOf1000Ms: reject1000,
    };
    console.log('review at size (medians of 30):', JSON.stringify(report));
    // Generous bounds: they catch a regression to one walk per anchor, not a slow machine.
    expect(report.trackedKeystrokeMs).toBeLessThan(30);
    expect(report.marksAfterKeystrokeMs).toBeLessThan(30);
    expect(report.marksCachedMs).toBeLessThan(1);
  });
});
