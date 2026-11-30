import { forceParsing, syntaxTree } from '@codemirror/language';
import { Transaction, type ChangeSpec } from '@codemirror/state';
import { ViewPlugin, type EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { mathStats } from '../src/visual/math';
import { visualField, visualStats } from '../src/visual/field';
import { frames, mount } from './mount';
import { standInMath } from './visual-docs';

// Review Focus 2: a 5,000-line chapter with 300 formulas, in this editor with a binding-like
// extension installed (it fills the text after mount and brings a peer's edit, as y-codemirror does).

export function chapter(): string {
  const lines: string[] = ['\\documentclass{book}', '\\newcommand{\\R}{\\mathbb{R}}', '\\begin{document}'];
  let formulas = 0;
  for (let i = 0; lines.length < 4_996; i++) {
    if (i % 60 === 0) lines.push(`\\section{Section ${i / 60 + 1}}`);
    else if (i % 17 === 0 && formulas < 300) {
      lines.push(`The value $x_{${i}} \\in \\R$ follows from \\cite{key${i}} and \\ref{sec:${i}}.`);
      formulas++;
    } else if (i % 23 === 0) lines.push(`\\begin{itemize}\n  \\item An item with \\textbf{bold} text\n  \\item Another one\n\\end{itemize}`);
    else lines.push(`A line of prose with \\emph{some} emphasis and a~tie, number ${i}, long enough to look like a thesis.`);
  }
  while (formulas < 300) {
    lines.push(`$y_${formulas}$`);
    formulas++;
  }
  lines.push('\\end{document}');
  return lines.join('\n');
}

function binding(text: string) {
  let target: EditorView | null = null;
  const extension = ViewPlugin.define((view) => {
    target = view;
    queueMicrotask(() => view.dispatch({ changes: { from: 0, insert: text }, annotations: Transaction.addToHistory.of(false) }));
    return {};
  });
  return {
    extension,
    peer: (changes: ChangeSpec) => target?.dispatch({ changes, annotations: Transaction.addToHistory.of(false) }),
  };
}

/** Sixty cursor moves spread over the file, each timed (the dispatch: state update and drawing). */
function movesIn(view: EditorView, after?: () => void): number[] {
  const out: number[] = [];
  const doc = view.state.doc;
  for (let i = 0; i < 60; i++) {
    const line = doc.line(1 + ((i * 83) % doc.lines));
    const t = performance.now();
    view.dispatch({ selection: { anchor: line.from + Math.min(5, line.length) }, userEvent: 'select' });
    out.push(performance.now() - t);
    after?.();
  }
  return out;
}

/** Twenty keystrokes at `at`, each timed. */
function keysIn(view: EditorView, at: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t = performance.now();
    view.dispatch({ changes: { from: at + i, insert: 'a' }, userEvent: 'input.type', selection: { anchor: at + i + 1 } });
    out.push(performance.now() - t);
  }
  return out;
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
const max = (xs: number[]) => Math.max(...xs);

describe('the visual mode: cost on 5,000 lines with 300 formulas', () => {
  it('moves the cursor in under 16 ms, switches modes in well under a second, and typesets without blocking', async () => {
    const text = chapter();
    expect(text.split('\n').length).toBeGreaterThanOrEqual(5_000);
    expect(text.match(/\$/g)?.length ?? 0).toBeGreaterThanOrEqual(600);
    const m = standInMath();
    const b = binding(text);
    const { view, rerender } = await mount({ binding: b.extension, math: m.loader }, { height: 600 });
    await expect.poll(() => view.state.doc.length).toBe(text.length);
    await frames();
    // The same moves and keystrokes in source mode, on a tree parsed to the end, for comparison.
    forceParsing(view, view.state.doc.length, 5_000);
    const sourceMoves = movesIn(view);
    const sourceKeys = keysIn(view, view.state.doc.line(1_200).from);

    // Switching to visual: the whole build, on a fully parsed tree (parsed while in source mode).
    const switches: number[] = [];
    for (let i = 0; i < 3; i++) {
      let t = performance.now();
      await rerender({ binding: b.extension, math: m.loader, mode: 'visual' });
      switches.push(performance.now() - t);
      await frames();
      t = performance.now();
      await rerender({ binding: b.extension, math: m.loader, mode: 'source' });
      switches.push(performance.now() - t);
      await frames();
    }
    await rerender({ binding: b.extension, math: m.loader, mode: 'visual' });
    await expect.poll(() => view.contentDOM.querySelector('.typeset') !== null, { timeout: 3000 }).toBe(true);
    const firstBuild = visualStats.lastBuildMs;

    // Formulas ahead of scrolling: typeset in slices while idle, the parse moved on to the end of the file.
    const idleStart = performance.now();
    while (m.calls.length < 300 && performance.now() - idleStart < 15_000) await new Promise((r) => setTimeout(r, 50));
    const idleMs = performance.now() - idleStart;
    const parsedToEnd = syntaxTree(view.state).length === view.state.doc.length;
    const build = visualStats.lastBuildMs;

    // Cursor moves, line by line and across the file, as the arrow keys and a click would.
    const selectionCosts: number[] = [];
    const moves = movesIn(view, () => selectionCosts.push(visualStats.lastSelectionMs));
    // Typing (a full rebuild per keystroke, since the tree changes).
    const keys = keysIn(view, view.state.doc.line(2_500).from);
    const buildOnKey = visualStats.lastBuildMs;

    // A peer's edit inside one formula, once every formula is typeset.
    await new Promise((r) => setTimeout(r, 300));
    const typesetBefore = mathStats.typeset;
    const formulaAt = view.state.doc.toString().indexOf('x_{17}');
    b.peer({ from: formulaAt + 2, insert: '9' });
    await new Promise((r) => setTimeout(r, 300));
    // Only the edited formula, and none other, typeset again (the rest come from the cache or are equal widgets).
    const typesetForPeer = mathStats.typeset - typesetBefore;

    const report = {
      switchMs: switches.map((x) => +x.toFixed(1)),
      firstBuildMs: +firstBuild.toFixed(1),
      fullTreeBuildMs: +build.toFixed(1),
      moveMedianMs: +median(moves).toFixed(2),
      moveMaxMs: +max(moves).toFixed(2),
      sourceModeMoveMedianMs: +median(sourceMoves).toFixed(2),
      sourceModeMoveMaxMs: +max(sourceMoves).toFixed(2),
      visualSelectionUpdateMedianMs: +median(selectionCosts).toFixed(3),
      visualSelectionUpdateMaxMs: +max(selectionCosts).toFixed(3),
      keystrokeMedianMs: +median(keys).toFixed(1),
      keystrokeMaxMs: +max(keys).toFixed(1),
      sourceModeKeystrokeMedianMs: +median(sourceKeys).toFixed(1),
      buildOnKeystrokeMs: +buildOnKey.toFixed(1),
      typesetForPeer,
      rendererCalls: m.calls.length,
      formulasInField: view.state.field(visualField).built?.formulas.length,
      allTypesetAfterMs: +idleMs.toFixed(0),
      parsedToEnd,
      idleRuns: mathStats.idleRuns,
      parseSlices: mathStats.parses,
      longestSliceMs: +mathStats.longestSliceMs.toFixed(1),
    };
    // The figures, for the report (the organizer reads them from the test's output).
    console.info(`visual cost: ${JSON.stringify(report)}`);
    const says = JSON.stringify(report);
    expect(parsedToEnd, says).toBe(true);
    // A cursor move: the median well under a frame. The longest includes CodeMirror's own work
    // (drawing the far line), which source mode pays too (sourceModeMoveMaxMs).
    expect(median(moves), says).toBeLessThan(16);
    expect(max(selectionCosts), says).toBeLessThan(16);
    expect(max(switches), says).toBeLessThan(1000);
    expect(typesetForPeer, says).toBeLessThanOrEqual(1);
    expect(m.calls.length, says).toBeGreaterThanOrEqual(300);
    expect(mathStats.longestSliceMs, says).toBeLessThan(50);
  }, 60_000);
});
