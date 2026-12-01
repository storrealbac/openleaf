/*
 * Adapted from Overleaf (AGPL-3.0):
 * services/web/frontend/js/features/source-editor/extensions/visual/atomic-decorations.ts
 * (the `atomicDecorations` state field, `shouldDecorate`) and
 * .../extensions/visual/selection.ts (`selectionIntersects`, the mousedown freeze), at commit
 * e039ad26c5bf5422eb57b89fc7e57c75055e631d. Changed: Overleaf rebuilds every decoration of the
 * document on each tree or selection change; here the tree is walked only when it changes, and
 * a selection change shows or hides only the constructs that the old or the new selection
 * touches (RangeSet.update with a filter over that stretch). Review marks, diagnostics and a
 * revealed line also show the source of what they lie on. A hidden editor builds nothing. The
 * mouseup that ends the freeze is also heard outside the editor. See NOTICE.md.
 *
 * The rules:
 * - The text never changes here: only decorations.
 * - A construct is drawn while no selection range touches it (either end, inclusive). Touching
 *   it shows its source. In a read-only editor the selection shows nothing: all is drawn.
 * - A comment, a tracked insertion or deletion, a diagnostic or the revealed line that lies on
 *   (overlaps) a range the construct would hide shows that construct's source, in every editor
 *   (read-only too), so none of them is ever hidden.
 * - List markers are never shown as source by the selection (the cursor is kept beside them,
 *   lists.ts), only by the marks above.
 * - Replacing decorations are atomic: the cursor steps over them.
 * - While the mouse button is down, nothing is shown or hidden (a drag would make the text jump
 *   under the pointer); on release the selection's rule applies. A release the page never hears is
 *   taken as made at the next key, or at a mouse move with no button down.
 */
import { syntaxTree } from '@codemirror/language';
import { forEachDiagnostic, setDiagnosticsEffect } from '@codemirror/lint';
import { StateEffect, StateField, type EditorSelection, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import type { Tree } from '@lezer/common';
import { editorShown } from '../keep-place';
import { visibleCaretPlace } from '../remote-cursors';
import { revealedLineStart } from '../reveal';
import { reviewRangesOf } from '../review-marks';
import { buildConstructs, type Built, type Construct } from './build';
import { connectMath, loadedRenderer, mathLoaderFacet, mathReady, mathRejected, type MathRenderer } from './math';
import { visualTexts } from './texts';

/** For tests: the cost of the last full build and of the last selection update, in milliseconds. */
export const visualStats = { builds: 0, lastBuildMs: 0, selectionUpdates: 0, lastSelectionMs: 0 };

interface Extras { review: unknown; diagnostics: number; revealedLine: number | null }

interface VisualValue {
  /** null: not built (the editor is hidden); the decorations are mapped until it is shown. */
  built: Built | null;
  tree: Tree | null;
  renderer: MathRenderer | null;
  readOnly: boolean;
  mousedown: boolean;
  /** Ids shown as source because of the selection, and because of marks. */
  bySelection: ReadonlySet<number>;
  byMarks: ReadonlySet<number>;
  extras: Extras;
  /** The replacing decorations drawn now (atomic). */
  replaced: DecorationSet;
  /** Styles, drawn whatever is revealed. */
  styles: DecorationSet;
}

export const mouseDownEffect = StateEffect.define<boolean>();

function touches(selection: EditorSelection, zone: { from: number; to: number }): boolean {
  return selection.ranges.some((r) => (zone.from <= r.from && zone.to >= r.from) || (zone.from <= r.to && zone.to >= r.to));
}

/** The constructs the selection shows as source (none in a read-only editor). */
function revealedBySelection(state: EditorState, built: Built): Set<number> {
  const out = new Set<number>();
  // Constructs with their own rule (the folded preamble, title.ts), in every editor.
  for (const c of built.custom) if (c.revealed?.(state)) out.add(c.id);
  if (state.readOnly) return out;
  const selection = state.selection;
  let last = 0;
  for (const r of selection.ranges) last = Math.max(last, r.to);
  for (const c of built.constructs) {
    if (c.from > last) break;
    if (!c.reveal || c.revealed) continue;
    if (c.zones ? c.zones.some((z) => touches(selection, z)) : touches(selection, c)) out.add(c.id);
  }
  return out;
}

interface Spot { from: number; to: number; point: boolean }

function extrasOf(state: EditorState, diagnostics: number): Extras {
  return { review: reviewRangesOf(state), diagnostics, revealedLine: revealedLineStart(state) };
}

function sameExtras(a: Extras, b: Extras): boolean {
  return a.review === b.review && a.diagnostics === b.diagnostics && a.revealedLine === b.revealedLine;
}

/** The constructs that a review mark, a diagnostic or the revealed line lies on. */
function revealedByMarks(state: EditorState, built: Built): Set<number> {
  const spots: Spot[] = [];
  for (const m of reviewRangesOf(state)) spots.push({ from: m.from, to: m.to, point: m.kind === 'delete' || m.from === m.to });
  forEachDiagnostic(state, (_d, from, to) => spots.push({ from, to, point: from === to }));
  const line = revealedLineStart(state);
  if (line !== null && line <= state.doc.length) {
    const l = state.doc.lineAt(line);
    spots.push({ from: l.from, to: l.to, point: l.from === l.to });
  }
  const out = new Set<number>();
  if (spots.length === 0) return out;
  const last = Math.max(...spots.map((s) => s.to));
  for (const c of built.constructs) {
    if (c.from > last) break;
    for (const h of c.hidden) {
      if (spots.some((s) => (s.point ? h.from <= s.from && s.from <= h.to : s.from < h.to && s.to > h.from))) {
        out.add(c.id);
        break;
      }
    }
  }
  return out;
}

function union(a: ReadonlySet<number>, b: ReadonlySet<number>): Set<number> {
  const out = new Set(a);
  for (const x of b) out.add(x);
  return out;
}

function assemble(built: Built, revealed: ReadonlySet<number>): { replaced: DecorationSet; styles: DecorationSet } {
  const hidden: Range<Decoration>[] = [];
  const styles: Range<Decoration>[] = [];
  for (const c of built.constructs) {
    if (!revealed.has(c.id)) for (const h of c.hidden) hidden.push(h);
    for (const s of c.styles) styles.push(s);
  }
  return { replaced: Decoration.set(hidden, true), styles: Decoration.set(styles, true) };
}

function build(state: EditorState, renderer: MathRenderer | null, mousedown: boolean, diagnostics: number, previous: VisualValue | null): VisualValue {
  const start = performance.now();
  const tree = syntaxTree(state);
  const built = buildConstructs(state, tree, renderer, state.facet(visualTexts));
  // While the mouse is down the selection's part stays as it was (mapped constructs are gone: none).
  const bySelection = mousedown && previous ? new Set<number>() : revealedBySelection(state, built);
  const byMarks = revealedByMarks(state, built);
  const { replaced, styles } = assemble(built, union(bySelection, byMarks));
  visualStats.builds++;
  visualStats.lastBuildMs = performance.now() - start;
  return { built, tree, renderer, readOnly: state.readOnly, mousedown, bySelection, byMarks, extras: extrasOf(state, diagnostics), replaced, styles };
}

/** Shows and hides only the constructs whose state changed. */
function reveal(value: VisualValue, bySelection: ReadonlySet<number>, byMarks: ReadonlySet<number>): VisualValue {
  const built = value.built;
  if (!built) return value;
  const before = union(value.bySelection, value.byMarks);
  const after = union(bySelection, byMarks);
  const changed: Construct[] = [];
  for (const id of before) if (!after.has(id)) changed.push(built.byId[id] as Construct);
  for (const id of after) if (!before.has(id)) changed.push(built.byId[id] as Construct);
  if (changed.length === 0) return { ...value, bySelection, byMarks };
  let from = Infinity;
  let to = -Infinity;
  const add: Range<Decoration>[] = [];
  for (const c of changed) {
    for (const h of c.hidden) {
      from = Math.min(from, h.from);
      to = Math.max(to, h.to);
    }
    if (!after.has(c.id)) add.push(...c.hidden);
  }
  const replaced = value.replaced.update({
    add,
    sort: true,
    filterFrom: from,
    filterTo: to,
    filter: (_f, _t, d) => !after.has((d.spec as { c: number }).c),
  });
  return { ...value, bySelection, byMarks, replaced };
}

const hiddenValue = (state: EditorState, renderer: MathRenderer | null): VisualValue => ({
  built: null,
  tree: null,
  renderer,
  readOnly: state.readOnly,
  mousedown: false,
  bySelection: new Set(),
  byMarks: new Set(),
  extras: { review: null, diagnostics: 0, revealedLine: null },
  replaced: Decoration.none,
  styles: Decoration.none,
});

export const visualField = StateField.define<VisualValue>({
  create(state) {
    const renderer = loadedRenderer(state.facet(mathLoaderFacet));
    if (!(state.field(editorShown, false) ?? true)) return hiddenValue(state, renderer);
    return build(state, renderer, false, 0, null);
  },
  update(value, tr) {
    let { renderer, mousedown } = value;
    // New texts (another language) or a new renderer source: everything is built again.
    let rebuild = tr.startState.facet(visualTexts) !== tr.state.facet(visualTexts);
    const loader = tr.state.facet(mathLoaderFacet);
    if (loader !== tr.startState.facet(mathLoaderFacet)) {
      renderer = loadedRenderer(loader);
      rebuild = true;
    }
    let released = false;
    let diagnostics = value.extras.diagnostics;
    for (const e of tr.effects) {
      if (e.is(mathReady) && e.value !== renderer) {
        renderer = e.value;
        rebuild = true;
      } else if (e.is(mathRejected)) rebuild = true;
      else if (e.is(mouseDownEffect) && e.value !== mousedown) {
        mousedown = e.value;
        if (!mousedown) released = true;
      } else if (e.is(setDiagnosticsEffect)) diagnostics++;
    }
    const shown = tr.state.field(editorShown, false) ?? true;
    if (!shown) {
      // Hidden: nothing is built; what was drawn moves with the text, and is built again when shown.
      if (!tr.docChanged && value.built === null && renderer === value.renderer && mousedown === value.mousedown) return value;
      return { ...hiddenValue(tr.state, renderer), replaced: value.replaced.map(tr.changes), styles: value.styles.map(tr.changes) };
    }
    const tree = syntaxTree(tr.state);
    if (rebuild || value.built === null || tree !== value.tree || tr.state.readOnly !== value.readOnly) {
      return build(tr.state, renderer, mousedown, diagnostics, value);
    }
    let next: VisualValue = mousedown === value.mousedown ? value : { ...value, mousedown };
    if (tr.docChanged) {
      // The tree did not change with the text (no parser): keep what is drawn in place.
      next = { ...next, replaced: next.replaced.map(tr.changes), styles: next.styles.map(tr.changes) };
    }
    const extras = extrasOf(tr.state, diagnostics);
    const marksChanged = !sameExtras(extras, value.extras);
    const selectionChanged = (tr.selection !== undefined || released) && !mousedown;
    if (!marksChanged && !selectionChanged) return next;
    const start = performance.now();
    const built = next.built as Built;
    const byMarks = marksChanged ? revealedByMarks(tr.state, built) : next.byMarks;
    const bySelection = selectionChanged ? revealedBySelection(tr.state, built) : next.bySelection;
    next = reveal({ ...next, extras }, bySelection, byMarks);
    if (selectionChanged) {
      visualStats.selectionUpdates++;
      visualStats.lastSelectionMs = performance.now() - start;
    }
    return next;
  },
  provide: (field) => [
    EditorView.decorations.from(field, (v) => v.replaced),
    // After the replacing decorations, so that marks wrap inline widgets (as Overleaf orders them).
    EditorView.decorations.from(field, (v) => v.styles),
    EditorView.atomicRanges.of((view) => view.state.field(field).replaced),
    visibleCaretPlace.compute([field], (state) => {
      const replaced = state.field(field).replaced;
      return (pos: number) => nearestVisible(replaced, pos);
    }),
  ],
});

/** Where a caret at `pos` can be seen: `pos` itself, or the nearer edge of the hidden range it is in. */
export function nearestVisible(replaced: DecorationSet, pos: number): { pos: number; side: -1 | 1 } {
  let outer: { from: number; to: number } | null = null;
  let atStart = false;
  replaced.between(pos, pos, (from, to) => {
    if (from < pos && pos < to) {
      if (!outer || to - from > outer.to - outer.from) outer = { from, to };
    } else if (from === pos && to > pos) atStart = true;
  });
  const inside = outer as { from: number; to: number } | null;
  if (inside) return pos - inside.from <= inside.to - pos ? { pos: inside.from, side: -1 } : { pos: inside.to, side: 1 };
  return { pos, side: atStart ? -1 : 1 };
}

/** Keys that move no cursor by themselves, and are held during a drag. */
const MODIFIERS: ReadonlySet<string> = new Set(['Control', 'Shift', 'Alt', 'AltGraph', 'Meta']);

/** The mouse button: decorations are frozen while it is down; released anywhere (also outside the editor), heard or not. */
export const mouseFreeze: Extension = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0) return false;
    view.dispatch({ effects: mouseDownEffect.of(true) });
    const release = () => {
      window.removeEventListener('mouseup', release, true);
      window.removeEventListener('dragend', release, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousemove', onMove, true);
      // After the selection the release makes has been handled.
      setTimeout(() => {
        if (view.dom.isConnected && view.state.field(visualField, false)?.mousedown) view.dispatch({ effects: mouseDownEffect.of(false) });
      });
    };
    const onKey = (e: KeyboardEvent) => {
      if (!MODIFIERS.has(e.key)) release();
    };
    const onMove = (e: MouseEvent) => {
      if (e.buttons === 0) release();
    };
    window.addEventListener('mouseup', release, true);
    window.addEventListener('dragend', release, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousemove', onMove, true);
    return false;
  },
});

connectMath({
  formulas: (view) => {
    const v = view.state.field(visualField, false);
    if (!v?.built || !v.renderer) return null;
    return { renderer: v.renderer, macros: v.built.macros, formulas: v.built.formulas };
  },
  visible: (view) => (view.state.field(editorShown, false) ?? true) && view.scrollDOM.clientHeight > 0,
  wantsRenderer: ({ state }) => {
    const v = state.field(visualField, false);
    if (!v || v.renderer || !v.built) return false;
    return v.built.hasFormulas;
  },
});
