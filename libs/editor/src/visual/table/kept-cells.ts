import { isolateHistory } from '@codemirror/commands';
import type { EditorState, Extension, StateEffect } from '@codemirror/state';
import { EditorView, ViewPlugin, showPanel, type Panel, type ViewUpdate } from '@codemirror/view';
import { editorPalettes } from '../../theme';
import { visualTexts } from '../texts';
import { cellRefusal, editsInOrder } from './actions';
import { TABLE_USER_EVENT, gridsIn, type Caret } from './grid';
import { beingDrawn, closeCell, isTyped, keepCell, openCellOf, openCells, placeNow, type OpenCell } from './open-cell';
import { ENGLISH_TABLE_TEXTS, type KeptReason, type VisualTableTexts } from './texts';

/*
 * What becomes of an open cell (open-cell.ts) once the editor has drawn itself:
 * - its grid is there: its editor stays in it, or opens again in the grid drawn anew;
 * - no grid shows it and its text can be saved: saved in its cell, as leaving the editor saves it;
 * - it cannot be saved (refused, the cell or its table gone, read-only): the text is shown in a panel
 *   under the document, in both modes, with its reason, Copy and Close, and is said. A refused text
 *   goes back to its cell's editor when its grid is drawn again.
 * This runs after the update, never in it: while the editor draws, nothing can be changed.
 */

const textsOf = (state: EditorState): VisualTableTexts => state.facet(visualTexts).table ?? ENGLISH_TABLE_TEXTS;
const keptIn = (state: EditorState): readonly OpenCell[] => state.field(openCells).filter((c) => c.kept);

class Keeper {
  private scheduled = false;
  private gone = false;
  /** The cell editor that had the focus before the editor drew itself, and its caret. */
  private focused: { id: number; caret: Caret } | null = null;
  /** The lost cells already said. */
  private readonly said = new Set<number>();

  constructor(private readonly view: EditorView) {
    if (view.state.field(openCells).length > 0) this.schedule();
  }

  update(u: ViewUpdate): void {
    if (u.state.field(openCells).length === 0) return;
    beingDrawn.add(u.view);
    for (const grid of gridsIn(u.view)) {
      const caret = grid.caret();
      if (caret && grid.showing !== null) this.focused = { id: grid.showing, caret };
    }
    this.schedule();
  }

  destroy(): void {
    this.gone = true;
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      beingDrawn.delete(this.view);
      if (!this.gone) this.settle();
    });
  }

  private settle(): void {
    const { view } = this;
    const focused = this.focused;
    this.focused = null;
    for (const grid of gridsIn(view)) {
      if (grid.showing === null) continue;
      const cell = openCellOf(view.state, grid.showing);
      const place = placeNow(cell);
      if (!place || place.begin !== grid.begin()) grid.letGo(cell?.why ?? null);
    }
    const effects: StateEffect<unknown>[] = [];
    for (const { id } of view.state.field(openCells)) {
      const cell = openCellOf(view.state, id);
      if (!cell) continue;
      if (!cell.place) {
        effects.push(...this.sayLost(cell));
        if (!cell.kept) effects.push(closeCell.of(id));
      } else if (this.shown(cell, focused?.id === id ? focused.caret : null)) {
        if (cell.kept) effects.push(keepCell.of({ id, why: cell.why, kept: false }));
      } else if (!cell.kept) {
        const why = this.save(cell);
        if (why) effects.push(keepCell.of({ id, why, kept: true }), this.announce(why));
      }
    }
    if (effects.length > 0) view.dispatch({ effects });
  }

  /** A grid shows the cell's editor, with the focus it had; opened again in a grid drawn anew. */
  private shown(cell: OpenCell, caret: Caret | null): boolean {
    const grids = gridsIn(this.view);
    const holder = grids.find((g) => g.showing === cell.id);
    if (holder) {
      holder.refocus(caret);
      return true;
    }
    const place = placeNow(cell);
    if (!place) return false;
    return grids.some((g) => g.begin() === place.begin && g.adopt(cell, place, caret));
  }

  /** Saves the text in its cell (or drops it when nothing was typed); the reason when it cannot. */
  private save(cell: OpenCell): KeptReason | null {
    const { view } = this;
    if (!isTyped(cell)) {
      view.dispatch({ effects: closeCell.of(cell.id) });
      return null;
    }
    const place = placeNow(cell);
    if (!place || view.state.sliceDoc(place.begin, place.end) !== place.source) return 'gone';
    const text = cell.text.trim();
    const changes = editsInOrder(place.source, [{ kind: 'set-cell', row: place.row, column: place.column, text }]);
    if (changes === null) return cellRefusal(text);
    view.dispatch({
      changes: changes.map((c) => ({ from: place.begin + c.from, to: place.begin + c.to, insert: c.insert })),
      userEvent: TABLE_USER_EVENT,
      annotations: isolateHistory.of('full'),
      effects: closeCell.of(cell.id),
    });
    // Still open: a filter refused the change (a file that may not be written).
    return openCellOf(view.state, cell.id) ? 'readOnly' : null;
  }

  private sayLost(cell: OpenCell): StateEffect<unknown>[] {
    if (this.said.has(cell.id) || cell.why === null) return [];
    this.said.add(cell.id);
    return cell.kept || cell.why === 'changed' ? [this.announce(cell.why)] : [];
  }

  private announce(why: KeptReason): StateEffect<unknown> {
    const texts = textsOf(this.view.state);
    const reason = texts.kept.reason(why);
    return EditorView.announce.of(why === 'changed' ? reason : texts.kept.said(reason));
  }
}

class KeptPanel implements Panel {
  readonly dom: HTMLElement;
  readonly top = false;
  private drawn = '';

  constructor(private readonly view: EditorView) {
    this.dom = document.createElement('div');
    this.dom.className = 'cm-ol-tableKept';
    this.dom.setAttribute('role', 'region');
    this.draw(view.state);
  }

  update(u: ViewUpdate): void {
    this.draw(u.state);
  }

  private draw(state: EditorState): void {
    const texts = textsOf(state);
    const cells = keptIn(state);
    const key = JSON.stringify([texts.kept.label, texts.kept.copy, cells.map((c) => [c.id, c.text, c.why])]);
    if (key === this.drawn) return;
    this.drawn = key;
    this.dom.setAttribute('aria-label', texts.kept.label);
    this.dom.replaceChildren(...cells.map((c) => this.item(c, texts)));
  }

  private item(cell: OpenCell, texts: VisualTableTexts): HTMLElement {
    const item = document.createElement('div');
    item.className = 'cm-ol-tableKeptItem';
    const reason = document.createElement('div');
    reason.textContent = cell.why ? texts.kept.reason(cell.why) : texts.kept.label;
    const area = document.createElement('textarea');
    area.className = 'cm-textfield';
    area.readOnly = true;
    area.value = cell.text;
    area.rows = Math.min(4, cell.text.split('\n').length);
    area.spellcheck = false;
    area.setAttribute('aria-label', texts.kept.text);
    const button = (label: string, run: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cm-button';
      b.textContent = label;
      b.addEventListener('click', run);
      return b;
    };
    item.append(
      reason,
      area,
      button(texts.kept.copy, () => this.copy(cell.text, area)),
      button(texts.kept.close, () => this.close(cell.id)),
    );
    return item;
  }

  private copy(text: string, area: HTMLTextAreaElement): void {
    const say = (said: string) => {
      if (this.view.dom.isConnected) this.view.dispatch({ effects: EditorView.announce.of(said) });
    };
    const texts = textsOf(this.view.state);
    const refused = () => {
      area.focus();
      area.select();
      say(texts.kept.copyFailed);
    };
    const clipboard = navigator.clipboard as Clipboard | undefined;
    if (!clipboard) return refused();
    clipboard.writeText(text).then(() => say(texts.kept.copied), refused);
  }

  /** The focus goes to the next text kept, or back to the document. */
  private close(id: number): void {
    this.view.dispatch({ effects: closeCell.of(id) });
    const next = this.dom.isConnected ? this.dom.querySelector('button') : null;
    if (next) next.focus();
    else this.view.focus();
  }
}

const keptPanel = (view: EditorView): Panel => new KeptPanel(view);
const light = editorPalettes.light;
const dark = editorPalettes.dark;

/** In both modes: a text kept in the panel outlives the switch to code. */
export const keptCells: Extension = [
  openCells,
  ViewPlugin.define((view) => new Keeper(view)),
  EditorView.updateListener.of((u) => beingDrawn.delete(u.view)),
  showPanel.compute([openCells], (state) => (keptIn(state).length > 0 ? keptPanel : null)),
  EditorView.baseTheme({
    '.cm-ol-tableKept': { padding: '0.4em 0.75em', fontSize: '13px', maxHeight: '40%', overflowY: 'auto' },
    '.cm-ol-tableKeptItem': { display: 'grid', gridTemplateColumns: '1fr auto auto', alignItems: 'start', gap: '0.25em 0.5em', padding: '0.2em 0' },
    '.cm-ol-tableKeptItem > div': { gridColumn: '1 / -1' },
    '.cm-ol-tableKeptItem textarea': { font: 'inherit', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace', color: 'inherit', resize: 'vertical', padding: '0.2em 0.4em' },
    '&light .cm-ol-tableKeptItem > div': { color: light.syntax.invalid },
    '&dark .cm-ol-tableKeptItem > div': { color: dark.syntax.invalid },
  }),
];
