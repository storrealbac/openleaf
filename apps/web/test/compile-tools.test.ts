// The compile tools' model (app/features/compile-tools/locate.ts): jumps between
// the source and the PDF, and what they do between an edit and the next compile.
// The screens are tested end to end (tests/e2e/80 to 85).
import type { CompileState, DocEntry, PdfBox, ProjectLocate } from '@core/application';
import { describe, expect, it } from 'vitest';
import { LocateModel, mapLine } from '../app/features/compile-tools/locate';

describe('mapLine', () => {
  const before = ['a', 'b', 'c', 'd', 'e'].join('\n');
  it('keeps every line of an unchanged text, clamped to it', () => {
    expect([1, 3, 5, 9, 0].map((l) => mapLine(before, before, l))).toEqual([1, 3, 5, 5, 1]);
  });
  it('shifts the lines after an insertion and keeps those before it', () => {
    const after = ['a', 'b', 'new 1', 'new 2', 'c', 'd', 'e'].join('\n');
    expect([1, 2, 3, 4, 5].map((l) => mapLine(before, after, l))).toEqual([1, 2, 5, 6, 7]);
    expect([1, 2, 3, 4, 5, 6, 7].map((l) => mapLine(after, before, l))).toEqual([1, 2, 3, 3, 3, 4, 5]);
  });
  it('sends a line inside a changed stretch to its start', () => {
    const after = ['a', 'B', 'C', 'd', 'e'].join('\n');
    expect([2, 3].map((l) => mapLine(before, after, l))).toEqual([2, 2]);
    expect(mapLine(before, after, 4)).toBe(4);
  });
  it('handles a text emptied or grown from nothing', () => {
    expect(mapLine(before, '', 4)).toBe(1);
    expect(mapLine('', before, 1)).toBe(1);
  });
});

const BOX: PdfBox = { page: 2, x: 72, y: 500, width: 300, height: 12 };

/** A session as far as the model reads it: files, compile states, locate. */
function fakeSession(initial: Record<string, string>) {
  const files = new Map(Object.entries(initial));
  const listeners = new Set<(s: CompileState) => void>();
  const calls: { toPdf: unknown[][]; toSource: unknown[][] } = { toPdf: [], toSource: [] };
  let available = false;
  let answerToPdf: (path: string, line: number) => PdfBox | null = () => BOX;
  let answerToSource: { path: string; line: number; column: number | null } | null = null;
  const locate: ProjectLocate = {
    available: () => available,
    onChange: () => () => undefined,
    toPdf: (...args) => {
      calls.toPdf.push(args);
      return answerToPdf(args[0], args[1]);
    },
    toSource: (...args) => {
      calls.toSource.push(args);
      return answerToSource;
    },
  };
  const session = {
    locate,
    document: {
      listFiles: () => new Map<string, DocEntry>([...files.keys()].map((p) => [p, { kind: 'text', encoding: 'utf-8' } as DocEntry])),
      readText: (path: string) => {
        const text = files.get(path);
        if (text === undefined) throw new Error(`no ${path}`);
        return text;
      },
    },
    getCompileState: (): CompileState => ({ status: 'idle' }),
    onCompileState: (l: (s: CompileState) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  } as unknown as ConstructorParameters<typeof LocateModel>[0];
  const emit = (s: CompileState) => {
    for (const l of [...listeners]) l(s);
  };
  /** The PDF the pane shows: a kept one stays the same object, as the session's does. */
  let pdf: Uint8Array | null = null;
  const done = (pdfFresh: boolean): CompileState => ({ status: 'done', outcome: pdfFresh ? 'ok' : 'latex-error', pdf, pdfFresh, synctex: null, diagnostics: [], log: '', passes: 1, ms: 1 });
  return {
    session,
    files,
    calls,
    compile(pdfFresh = true) {
      emit({ status: 'compiling', pass: 1, pdf });
      emit({ status: 'compiling', pass: 2, pdf });
      if (pdfFresh) pdf = new Uint8Array(1);
      emit(done(pdfFresh));
      available = true;
    },
    /** A compile that is stopped, after it showed a PDF of its own or before. */
    stop(pdfFresh: boolean) {
      emit({ status: 'compiling', pass: 1, pdf });
      if (pdfFresh) pdf = new Uint8Array(1);
      emit({ status: 'stopped', pdf, pdfFresh });
    },
    /** A compile that waits for the engine first (the first one, or the one after a stop), with this typed meanwhile. */
    compileAfterLoad(typed: () => void) {
      emit({ status: 'loading-engine', loadedBytes: 0, totalBytes: null, pdf });
      typed();
      emit({ status: 'loading-engine', loadedBytes: 1, totalBytes: 1, pdf });
      emit({ status: 'compiling', pass: 1, pdf });
      pdf = new Uint8Array(1);
      emit(done(true));
      available = true;
    },
    /** A compile whose second pass fails: it ends on its first pass's PDF, shown while the second ran. */
    failLate() {
      emit({ status: 'compiling', pass: 1, pdf });
      pdf = new Uint8Array(1);
      emit({ status: 'compiling', pass: 2, pdf });
      emit(done(false));
    },
    setAvailable(on: boolean) {
      available = on;
    },
    answerToPdf(fn: (path: string, line: number) => PdfBox | null) {
      answerToPdf = fn;
    },
    answerToSource(place: { path: string; line: number; column: number | null } | null) {
      answerToSource = place;
    },
  };
}

const MAIN = ['\\documentclass{article}', '\\begin{document}', 'First.', '', 'Second.', '\\end{document}'].join('\n');

describe('LocateModel', () => {
  it('says not ready before the data is read, and never asks the session then', () => {
    const f = fakeSession({ 'main.tex': MAIN });
    const model = new LocateModel(f.session);
    model.start();
    expect(model.toPdf('main.tex', 3)).toEqual({ kind: 'not-ready' });
    expect(model.toSource(1, 10, 10)).toEqual({ kind: 'not-ready' });
    expect(f.calls.toPdf).toEqual([]);
  });

  it('finds a box and a place with the text unchanged', () => {
    const f = fakeSession({ 'main.tex': MAIN });
    const model = new LocateModel(f.session);
    model.start();
    f.compile();
    f.answerToSource({ path: 'main.tex', line: 5, column: 2 });
    expect(model.toPdf('main.tex', 5, 3)).toEqual({ kind: 'found', box: BOX });
    expect(f.calls.toPdf).toEqual([['main.tex', 5, 3]]);
    expect(model.toSource(1, 72, 600)).toEqual({ kind: 'found', path: 'main.tex', line: 5, column: 2 });
  });

  it('says nothing when the session finds nothing, or throws', () => {
    const f = fakeSession({ 'main.tex': MAIN });
    const model = new LocateModel(f.session);
    model.start();
    f.compile();
    f.answerToPdf(() => null);
    expect(model.toPdf('main.tex', 1)).toEqual({ kind: 'nothing' });
    f.answerToPdf(() => {
      throw new Error('broken index');
    });
    expect(model.toPdf('main.tex', 1)).toEqual({ kind: 'nothing' });
    expect(model.toSource(1, 1, 1)).toEqual({ kind: 'nothing' });
  });

  it('after a stopped compile, maps lines through the text of the compile whose PDF stayed', () => {
    const f = fakeSession({ 'main.tex': MAIN });
    const model = new LocateModel(f.session);
    model.start();
    f.compile();
    f.files.set('main.tex', MAIN.replace('First.', 'First.\nAdded one.\nAdded two.'));
    // Stopped before it showed anything: the PDF is the first compile's, where "Second." was line 5.
    f.stop(false);
    expect(model.toPdf('main.tex', 7)).toEqual({ kind: 'found', box: BOX });
    expect(f.calls.toPdf.at(-1)).toEqual(['main.tex', 5]);
    // Stopped after a pass was shown: that PDF was made from the text as it is now.
    f.stop(true);
    expect(model.toPdf('main.tex', 7)).toEqual({ kind: 'found', box: BOX });
    expect(f.calls.toPdf.at(-1)).toEqual(['main.tex', 7]);
  });

  it('what is typed while a compile waits for the engine is not in the text that compile read', () => {
    const f = fakeSession({ 'main.tex': MAIN });
    const model = new LocateModel(f.session);
    model.start();
    for (const added of ['Added one.', 'Added two.']) {
      f.files.set('main.tex', MAIN);
      f.compileAfterLoad(() => f.files.set('main.tex', MAIN.replace('First.', `First.\n${added}`)));
      // "Second." is on line 6 now; the PDF was made from the text where it was on line 5.
      expect(model.toPdf('main.tex', 6)).toEqual({ kind: 'found', box: BOX });
      expect(f.calls.toPdf.at(-1)).toEqual(['main.tex', 5]);
    }
  });

  it('after a compile whose later pass failed, maps lines through the text its own shown pass was made from', () => {
    const f = fakeSession({ 'main.tex': MAIN });
    const model = new LocateModel(f.session);
    model.start();
    f.compile();
    // "Second." moves from line 5 to line 7; the compile of that shows its first pass and fails in its second.
    f.files.set('main.tex', MAIN.replace('First.', 'First.\nAdded one.\nAdded two.'));
    f.failLate();
    expect(model.toPdf('main.tex', 7)).toEqual({ kind: 'found', box: BOX });
    expect(f.calls.toPdf.at(-1)).toEqual(['main.tex', 7]);
    f.answerToSource({ path: 'main.tex', line: 7, column: 1 });
    expect(model.toSource(1, 1, 1)).toEqual({ kind: 'found', path: 'main.tex', line: 7, column: 1 });
  });

  it('after an edit above, maps the line both ways through the text the shown compile read', () => {
    const f = fakeSession({ 'main.tex': MAIN });
    const model = new LocateModel(f.session);
    model.start();
    f.compile();
    // Two lines added above "Second." (line 5 then, line 7 now); not compiled yet.
    f.files.set('main.tex', MAIN.replace('First.', 'First.\nAdded one.\nAdded two.'));
    expect(model.toPdf('main.tex', 7, 4)).toEqual({ kind: 'found', box: BOX });
    expect(f.calls.toPdf.at(-1)).toEqual(['main.tex', 5, 4]);
    f.answerToSource({ path: 'main.tex', line: 5, column: 1 });
    expect(model.toSource(1, 1, 1)).toEqual({ kind: 'found', path: 'main.tex', line: 7, column: 1 });
  });

  it('drops the column of a line that was itself changed', () => {
    const f = fakeSession({ 'main.tex': MAIN });
    const model = new LocateModel(f.session);
    model.start();
    f.compile();
    f.files.set('main.tex', MAIN.replace('Second.', 'Second, edited.'));
    model.toPdf('main.tex', 5, 9);
    expect(f.calls.toPdf.at(-1)).toEqual(['main.tex', 5]);
    f.answerToSource({ path: 'main.tex', line: 5, column: 3 });
    expect(model.toSource(1, 1, 1)).toEqual({ kind: 'found', path: 'main.tex', line: 5, column: null });
  });

  it('keeps the text of the compile whose PDF is shown when a later compile keeps the old PDF', () => {
    const f = fakeSession({ 'main.tex': MAIN });
    const model = new LocateModel(f.session);
    model.start();
    f.compile();
    f.files.set('main.tex', `% a line on top\n${MAIN}`);
    // This compile gave up: the PDF and the data shown are still the first compile's.
    f.compile(false);
    model.toPdf('main.tex', 6);
    expect(f.calls.toPdf.at(-1)).toEqual(['main.tex', 5]);
    // The next good compile read the text as it is.
    f.compile(true);
    model.toPdf('main.tex', 6);
    expect(f.calls.toPdf.at(-1)).toEqual(['main.tex', 6]);
  });

  it('finds nothing in a file added since the compile, and never lands in a file removed since', () => {
    const f = fakeSession({ 'main.tex': MAIN, 'old.tex': 'Old text.\n' });
    const model = new LocateModel(f.session);
    model.start();
    f.compile();
    f.files.set('new.tex', 'New text.\n');
    expect(model.toPdf('new.tex', 1)).toEqual({ kind: 'nothing' });
    expect(f.calls.toPdf).toEqual([]);
    f.files.delete('old.tex');
    f.answerToSource({ path: 'old.tex', line: 1, column: 0 });
    expect(model.toSource(1, 1, 1)).toEqual({ kind: 'nothing' });
  });

  it('clamps a place past the end of a file that shrank', () => {
    const f = fakeSession({ 'main.tex': MAIN });
    const model = new LocateModel(f.session);
    model.start();
    f.compile();
    f.files.set('main.tex', 'Short.');
    f.answerToSource({ path: 'main.tex', line: 6, column: 0 });
    expect(model.toSource(1, 1, 1)).toMatchObject({ kind: 'found', path: 'main.tex', line: 1 });
  });

  it('stops following compiles when stopped', () => {
    const f = fakeSession({ 'main.tex': MAIN });
    const model = new LocateModel(f.session);
    const stop = model.start();
    stop();
    f.compile();
    f.files.set('main.tex', `% top\n${MAIN}`);
    model.toPdf('main.tex', 6);
    // No text was kept, so nothing is mapped.
    expect(f.calls.toPdf.at(-1)).toEqual(['main.tex', 6]);
  });
});
