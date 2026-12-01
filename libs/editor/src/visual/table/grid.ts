/*
 * The table editor's grid: a `tabular` drawn as a real <table> in a CodeMirror block widget,
 * edited in place. Plain DOM, no framework.
 *
 * Adapted in part from Overleaf (AGPL-3.0):
 * services/web/frontend/js/features/source-editor/components/table-generator/table.tsx (the
 * keys of the grid: arrows move, Shift+arrows extend, Enter starts or commits an edit, Escape
 * cancels an edit or leaves the grid for the editor, typing a character starts an edit with
 * it, Delete and Backspace clear the selected cells, undo and redo reach the editor),
 * .../table-generator/contexts/selection-context.tsx (a selection is a rectangle widened to
 * whole merged cells), .../table-generator/cell.tsx (a drag selects; the cell's editor is a
 * textarea in the cell), .../table-generator/contexts/editing-context.tsx (an edit that did
 * not change the text writes nothing) and .../table-generator/toolbar/toolbar.tsx (the
 * actions, each disabled with its reason when it cannot be made), at commit e039ad26c5bf5422eb57b89fc7e57c75055e631d.
 * Changed: written as plain DOM instead of React; one click edits a cell (Overleaf: a double
 * click); Tab inside the cell editor commits and opens the next cell's editor, and in the last
 * cell adds a row (one transaction); Overleaf escapes `&` and `%` as they are typed, here a
 * text editTabular refuses is not saved and the editor says why; every change goes through
 * editTabular (packages/domain/src/tabular.ts) on the table read again from the current text;
 * no copy and paste of cells, no column widths, no caption or table deletion. See NOTICE.md.
 *
 * The rules:
 * - The editor's selection never moves while the grid is used: the grid has its own (a
 *   rectangle of cells), so the table is not shown as source. Every event inside the widget is
 *   the grid's (ignoreEvent), so CodeMirror never reads the grid's keys as editing input.
 * - Every change is one transaction with the user event `input.table` (the user's edit: a
 *   binding writes it, a suggestion while track changes is on; the read-only filter refuses
 *   it), one undo step (isolateHistory; a binding tells it by the user event), and an announcement through the editor's live region.
 *   Nothing is changed in a read-only editor: the grid is drawn and can be moved through.
 * - Offsets go stale: the table is read again from the current text at the moment of every
 *   change, and refused when it is not the table drawn (the grid is drawn again instead).
 * - A redraw (a collaborator's edit, an undo) keeps the focused cell by row and column. An open
 *   cell editor stays with its own cell, wherever rows and columns put in by others take it, and
 *   closes only when that cell changed, saying so.
 * - What is typed in a cell editor is kept outside the grid (open-cell.ts), which may be drawn
 *   again, scrolled away, taken for another table or removed at any moment: it is then saved in
 *   its cell or, when it cannot be, shown in the panel under the document (kept-cells.ts).
 * - Cell texts are other people's text: set with textContent, never as markup.
 */
import { isolateHistory } from '@codemirror/commands';
import { EditorView, WidgetType, runScopeHandlers } from '@codemirror/view';
import { parseTabular, type SourceChange, type Tabular, type TabularCell, type TabularEdit } from '@core/domain';
import { cellRefusal, editsInOrder, planAction, rectOf, type Place, type Rect } from './actions';
import { textAt } from './cell-place';
import { cellAt, cellView, multicolumnAlign, multicolumnBars, rowWidth, type TableModel } from './model';
import { beingDrawn, closeCell, keepCell, openCell, openCellOf, placeNow, typeInCell, type OpenCell } from './open-cell';
import { TABLE_ACTIONS, type CellRefusal, type KeptReason, type TableAction, type VisualTableTexts } from './texts';

/** What a table widget draws, relative to the hidden range it stands for. */
export interface TableDrawing {
  model: TableModel;
  /** From the start of the table's first line to its `\begin`. */
  beginOffset: number;
  /** From the start of the table's first line to the end of its last line. */
  length: number;
  /** Where the `\begin` was in the text when the widget was made. No part of what is drawn: a change above only moves it. */
  begin: number;
}

/** For tests: how many grids were drawn (a whole table built), and how long the last one took. */
export const tableStats = { draws: 0, lastDrawMs: 0 };

/** The user event of every change the grid makes. */
export const TABLE_USER_EVENT = 'input.table';

const grids = new WeakMap<HTMLElement, Grid>();
const gridsOfView = new WeakMap<EditorView, Set<Grid>>();
/** Open cells, numbered over all the page's editors. */
let ids = 0;

/** The grids drawn now in `view` (near its viewport). */
export function gridsIn(view: EditorView): readonly Grid[] {
  return [...(gridsOfView.get(view) ?? [])];
}

export class TableWidget extends WidgetType {
  readonly key: string;

  constructor(
    readonly drawing: TableDrawing,
    readonly texts: VisualTableTexts,
    readonly readOnly: boolean,
  ) {
    super();
    this.key = `${readOnly ? 'r' : 'w'}:${drawing.beginOffset}:${drawing.length}:${drawing.model.header ? 'h' : ''}:${drawing.model.source}`;
  }

  override eq(other: TableWidget): boolean {
    return other.key === this.key && other.texts === this.texts;
  }

  toDOM(view: EditorView): HTMLElement {
    return new Grid(view, this).dom;
  }

  /** A changed table keeps its DOM: the grid is drawn again in place, keeping its focus and an open editor. Never for another table's widget. */
  override updateDOM(dom: HTMLElement, view: EditorView): boolean {
    const grid = grids.get(dom);
    if (!grid || grid.view !== view || !grid.canDraw(this)) return false;
    grid.update(this);
    return true;
  }

  override destroy(dom: HTMLElement): void {
    grids.get(dom)?.destroy();
  }

  override get estimatedHeight(): number {
    return (this.readOnly ? 8 : 40) + 30 * Math.max(1, this.drawing.model.table.rows.length);
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

/** The selection in a cell editor. */
export interface Caret {
  from: number;
  to: number;
}

interface Editing {
  /** The open cell (open-cell.ts). */
  id: number;
  row: number;
  column: number;
  /** The cell's text when the editor opened. */
  original: string;
  area: HTMLTextAreaElement;
  message: HTMLElement;
}

const isCell = (el: Element | null): el is HTMLTableCellElement => el instanceof HTMLTableCellElement && el.dataset['row'] !== undefined;

export class Grid {
  readonly dom: HTMLElement;
  widget: TableWidget;
  private band: HTMLElement | null = null;
  private toolbar: HTMLElement | null = null;
  private readonly buttons = new Map<TableAction, HTMLButtonElement>();
  private note: HTMLElement | null = null;
  private tableEl: HTMLTableElement | null = null;
  private cells = new Map<string, HTMLTableCellElement>();
  private anchor: Place | null = null;
  private head: Place | null = null;
  private editing: Editing | null = null;
  private drag: { moved: boolean; shift: boolean } | null = null;
  /** Set while the grid moves its own focused elements, so their blur is not the user's. */
  private quiet = false;
  /** Where the focus goes after this user's own change, once the grid is drawn again. */
  private pendingFocus: Place | null = null;
  private toolbarIndex = 0;
  private destroyed = false;
  private readonly onWindowMouseUp = () => this.mouseUp();

  constructor(
    readonly view: EditorView,
    widget: TableWidget,
  ) {
    this.widget = widget;
    this.dom = document.createElement('div');
    this.dom.className = 'cm-ol-table';
    grids.set(this.dom, this);
    let set = gridsOfView.get(view);
    if (!set) {
      set = new Set();
      gridsOfView.set(view, set);
    }
    set.add(this);
    this.buildBand();
    this.render();
    this.dom.addEventListener('mousedown', (e) => this.mouseDown(e));
    this.dom.addEventListener('mousemove', (e) => this.mouseMove(e));
    this.dom.addEventListener('keydown', (e) => this.keyDown(e));
    this.dom.addEventListener('focusout', (e) => this.focusOut(e));
    this.dom.addEventListener('focusin', (e) => this.focusIn(e));
  }

  private get texts(): VisualTableTexts {
    return this.widget.texts;
  }

  private get table(): Tabular {
    return this.widget.drawing.model.table;
  }

  private get readOnly(): boolean {
    return this.widget.readOnly || this.view.state.readOnly;
  }

  // -------------------------------------------------------------------------------------------
  // Drawing

  private buildBand(): void {
    this.band?.remove();
    this.band = null;
    this.toolbar = null;
    this.note = null;
    this.buttons.clear();
    if (this.widget.readOnly) return;
    const band = document.createElement('div');
    band.className = 'cm-ol-tableBand';
    const toolbar = document.createElement('div');
    toolbar.className = 'cm-ol-tableToolbar';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', this.texts.toolbar);
    TABLE_ACTIONS.forEach((action, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'cm-ol-tableButton';
      button.dataset['action'] = action;
      button.textContent = this.texts.action(action);
      button.title = this.texts.actionHint(action);
      button.tabIndex = i === this.toolbarIndex ? 0 : -1;
      if (action === 'deleteRow' || action === 'alignLeft' || action === 'bordersOn' || action === 'merge' || action === 'source') button.classList.add('cm-ol-tableGroupStart');
      // The focus stays where it is (a cell or its editor); the click acts.
      button.addEventListener('mousedown', (e) => e.preventDefault());
      button.addEventListener('click', () => this.act(action));
      this.buttons.set(action, button);
      toolbar.append(button);
    });
    toolbar.addEventListener('keydown', (e) => this.toolbarKey(e));
    const note = document.createElement('div');
    note.className = 'cm-ol-tableNote';
    note.setAttribute('aria-hidden', 'true');
    band.append(toolbar, note);
    this.band = band;
    this.toolbar = toolbar;
    this.note = note;
    this.dom.prepend(band);
  }

  /** The whole table built again from the model (a changed table); the focus and an open editor are kept. */
  private render(): void {
    const start = performance.now();
    const t = this.table;
    const { header } = this.widget.drawing.model;
    const active = document.activeElement;
    const focusInCell = active instanceof Element && this.tableEl?.contains(active) === true && active !== this.editing?.area;
    const areaFocused = this.editing !== null && active === this.editing.area;
    const el = document.createElement('table');
    el.className = 'cm-ol-tableGrid';
    el.setAttribute('role', 'grid');
    el.setAttribute('aria-label', this.texts.table(t.rows.length, t.columns.length));
    el.setAttribute('aria-multiselectable', 'true');
    el.setAttribute('aria-rowcount', String(t.rows.length));
    el.setAttribute('aria-colcount', String(t.columns.length));
    if (this.readOnly) el.setAttribute('aria-readonly', 'true');
    const cells = new Map<string, HTMLTableCellElement>();
    const head = header ? document.createElement('thead') : null;
    const body = document.createElement('tbody');
    t.rows.forEach((row, r) => {
      const tr = document.createElement('tr');
      tr.setAttribute('aria-rowindex', String(r + 1));
      let column = 0;
      const isHeader = header && r === 0;
      const add = (cell: TabularCell | null, c: number, span: number) => {
        const td = document.createElement(isHeader ? 'th' : 'td');
        if (isHeader) td.setAttribute('scope', 'col');
        td.colSpan = span;
        td.dataset['row'] = String(r);
        td.dataset['col'] = String(c);
        td.setAttribute('aria-colindex', String(c + 1));
        td.tabIndex = -1;
        td.className = 'cm-ol-tableCell';
        this.borders(td, r, c, span, cell);
        td.classList.add(`cm-ol-tableAlign-${cell?.multicolumn ? multicolumnAlign(cell.multicolumn.spec) : (t.columns[c]?.align ?? 'l')}`);
        if (cell) fill(td, cell.text);
        else td.classList.add('cm-ol-tableMissing');
        cells.set(`${r}:${c}`, td);
        tr.append(td);
      };
      for (const cell of row.cells) {
        add(cell, column, cell.colSpan);
        column += cell.colSpan;
      }
      // A row shorter than the table: its missing cells are places too (set-cell adds their `&`).
      for (let c = rowWidth(row); c < t.columns.length; c++) add(null, c, 1);
      (isHeader && head ? head : body).append(tr);
    });
    if (head) el.append(head);
    el.append(body);
    const old = this.tableEl;
    this.quiet = true;
    try {
      if (old) old.replaceWith(el);
      else this.dom.append(el);
      this.tableEl = el;
      this.cells = cells;
      const e = this.editing;
      if (e) {
        const td = this.cellEl(e.row, e.column);
        if (td) {
          const [s0, s1] = [e.area.selectionStart, e.area.selectionEnd];
          td.replaceChildren(e.area, e.message);
          td.classList.add('cm-ol-tableEditing');
          if (areaFocused) {
            e.area.focus();
            e.area.setSelectionRange(s0, s1);
          }
        } else this.editing = null;
      }
      this.paint();
      if (focusInCell && !this.editing) this.focusHead();
    } finally {
      this.quiet = false;
    }
    tableStats.draws++;
    tableStats.lastDrawMs = performance.now() - start;
  }

  /** Vertical rules from the column specification (or the `\multicolumn`'s own), horizontal ones from the rows' rules. */
  private borders(td: HTMLTableCellElement, r: number, c: number, span: number, cell: TabularCell | null): void {
    const t = this.table;
    let left = c === 0 ? (t.columns[0]?.borderLeft ?? 0) : 0;
    let right = t.columns[c + span - 1]?.borderRight ?? 0;
    if (cell?.multicolumn) {
      const bars = multicolumnBars(cell.multicolumn.spec);
      left = bars.left;
      right = bars.right;
    }
    if (left > 0) td.dataset['bl'] = left > 1 ? '2' : '1';
    if (right > 0) td.dataset['br'] = right > 1 ? '2' : '1';
    const row = t.rows[r];
    if (row && row.borderTop !== 'none') td.dataset['bt'] = row.borderTop === 'rule' && r === 0 ? 'heavy' : 'line';
    if (row && r === t.rows.length - 1 && row.borderBottom !== 'none') td.dataset['bb'] = row.borderBottom === 'rule' ? 'heavy' : 'line';
  }

  /** The selection, the focusable cell and the toolbar's state, without building the table again. */
  private paint(): void {
    const rect = this.rect();
    const head = this.head;
    let focusable: HTMLTableCellElement | null = head ? this.cellEl(head.row, head.column) : null;
    if (!focusable) focusable = this.cells.values().next().value ?? null;
    for (const td of this.cells.values()) {
      const r = Number(td.dataset['row']);
      const c = Number(td.dataset['col']);
      const selected = rect !== null && r >= rect.r0 && r <= rect.r1 && c >= rect.c0 && c <= rect.c1;
      td.setAttribute('aria-selected', selected ? 'true' : 'false');
      td.classList.toggle('cm-ol-tableSelected', selected);
      td.tabIndex = td === focusable ? 0 : -1;
    }
    this.paintToolbar();
  }

  /** Each button enabled or disabled (with why) for the selection; only while the grid has the focus. */
  private paintToolbar(): void {
    if (!this.toolbar) return;
    const rect = this.rect();
    const head = this.head;
    const source = this.widget.drawing.model.source;
    for (const [action, button] of this.buttons) {
      let refusal: string | null = null;
      if (!rect || !head) refusal = this.texts.refusal('cannot');
      else if (action !== 'source') {
        const planned = planAction(source, this.table, rect, head, action, this.texts);
        if (!planned.ok) refusal = this.texts.refusal(planned.refusal);
      }
      if (refusal === null) {
        button.removeAttribute('aria-disabled');
        button.removeAttribute('aria-description');
        button.title = this.texts.actionHint(action);
      } else {
        button.setAttribute('aria-disabled', 'true');
        button.setAttribute('aria-description', refusal);
        button.title = refusal;
      }
      if (action === 'alignLeft' || action === 'alignCenter' || action === 'alignRight') {
        const letter = action === 'alignLeft' ? 'l' : action === 'alignCenter' ? 'c' : 'r';
        const pressed = rect !== null && this.table.columns.slice(rect.c0, rect.c1 + 1).every((c) => c.align === letter);
        button.setAttribute('aria-pressed', pressed ? 'true' : 'false');
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // The model changed (a new widget for the same DOM)

  /** A widget of the table that this grid's open cell is in, or of any table when none is open. */
  canDraw(next: TableWidget): boolean {
    const place = this.editing ? openCellOf(this.view.state, this.editing.id)?.place : null;
    return !place || place.begin === next.drawing.begin;
  }

  update(next: TableWidget): void {
    const prev = this.widget;
    this.widget = next;
    if (prev.readOnly !== next.readOnly || prev.texts !== next.texts) this.buildBand();
    if (this.editing) this.followEditing(this.editing);
    if (this.pendingFocus) {
      this.anchor = this.clamp(this.pendingFocus);
      this.head = this.anchor;
      this.pendingFocus = null;
    } else {
      this.anchor = this.anchor ? this.clamp(this.anchor) : null;
      this.head = this.head ? this.clamp(this.head) : null;
    }
    this.render();
  }

  /** The editor goes where its cell is now. When the cell is lost (changed, or read-only) it closes, and the focus stays on the cell. */
  private followEditing(e: Editing): void {
    const cell = openCellOf(this.view.state, e.id);
    const place = placeNow(cell);
    if (!place) {
      this.letGo(cell?.why ?? null);
      return;
    }
    if (place.row === e.row && place.column === e.column) return;
    if (this.head?.row === e.row && this.head.column === e.column) {
      this.anchor = { row: place.row, column: place.column };
      this.head = this.anchor;
    }
    e.row = place.row;
    e.column = place.column;
    e.area.setAttribute('aria-label', this.texts.cellEditor(e.row + 1, e.column + 1));
  }

  destroy(): void {
    this.destroyed = true;
    window.removeEventListener('mouseup', this.onWindowMouseUp, true);
    gridsOfView.get(this.view)?.delete(this);
  }

  // -------------------------------------------------------------------------------------------
  // Places

  private cellEl(row: number, column: number): HTMLTableCellElement | null {
    const p = this.placeAt(row, column);
    return p ? (this.cells.get(`${row}:${p.start}`) ?? null) : null;
  }

  /** The cell covering a place: its first column and span (a short row's missing places are cells of one column). */
  private placeAt(row: number, column: number): { start: number; span: number } | null {
    const t = this.table;
    if (row < 0 || row >= t.rows.length || column < 0 || column >= t.columns.length) return null;
    const found = cellAt(t, row, column);
    return found ? { start: found.start, span: found.cell.colSpan } : { start: column, span: 1 };
  }

  /** A place kept by row and column, inside the table (at a cell's start). */
  private clamp(p: Place): Place {
    const t = this.table;
    const row = Math.max(0, Math.min(t.rows.length - 1, p.row));
    const column = Math.max(0, Math.min(t.columns.length - 1, p.column));
    return { row, column: this.placeAt(row, column)?.start ?? 0 };
  }

  private rect(): Rect | null {
    if (!this.anchor || !this.head || this.table.rows.length === 0) return null;
    return rectOf(this.table, this.anchor, this.head);
  }

  /** The next or previous cell in reading order, or null at either end. */
  private step(p: Place, dir: 1 | -1): Place | null {
    const t = this.table;
    const here = this.placeAt(p.row, p.column);
    if (!here) return null;
    let row = p.row;
    let column = dir > 0 ? here.start + here.span : here.start - 1;
    if (column >= t.columns.length) {
      row++;
      column = 0;
    } else if (column < 0) {
      row--;
      column = t.columns.length - 1;
    }
    const there = this.placeAt(row, column);
    return there ? { row, column: there.start } : null;
  }

  /** The place an arrow key goes to from the focused cell. */
  private moved(p: Place, dr: number, dc: number): Place | null {
    const here = this.placeAt(p.row, p.column);
    if (!here) return null;
    const row = p.row + dr;
    const column = dc > 0 ? here.start + here.span : dc < 0 ? here.start - 1 : p.column;
    const there = this.placeAt(row, column);
    return there ? { row, column: there.start } : null;
  }

  private placeOf(td: HTMLTableCellElement): Place {
    return { row: Number(td.dataset['row']), column: Number(td.dataset['col']) };
  }

  private focusHead(): void {
    const head = this.head;
    const td = head ? this.cellEl(head.row, head.column) : null;
    td?.focus();
  }

  /** The grid's selection is set to one place (or extended to it) and that cell takes the focus. */
  select(p: Place, extend = false): void {
    if (!extend || !this.anchor) this.anchor = p;
    this.head = p;
    this.paint();
    this.focusHead();
  }

  /** From the editor's text: the focus enters the first or last row. */
  enter(side: 'top' | 'bottom'): void {
    const rows = this.table.rows.length;
    if (rows === 0) return;
    this.select({ row: side === 'top' ? 0 : rows - 1, column: 0 });
  }

  /** The hidden range this grid stands for, in the current text; null when it is not in the document. */
  range(): { from: number; to: number } | null {
    try {
      const from = this.view.posAtDOM(this.dom);
      return { from, to: from + this.widget.drawing.length };
    } catch {
      return null;
    }
  }

  /** Where the table's `\begin` is, in the current text; null when it is not in the document. */
  begin(): number | null {
    const r = this.range();
    return r ? r.from + this.widget.drawing.beginOffset : null;
  }

  // -------------------------------------------------------------------------------------------
  // Reading the table again, and changing it

  /** The table as the current text holds it, read again; null when it is not the table drawn. */
  private fresh(): { base: number; source: string; table: Tabular } | null {
    const r = this.range();
    if (!r) return null;
    const base = r.from + this.widget.drawing.beginOffset;
    const rest = this.view.state.sliceDoc(base, Math.min(this.view.state.doc.length, r.to));
    const t = parseTabular(rest, 0);
    if ('reason' in t) return null;
    const source = rest.slice(0, t.to);
    if (source !== this.widget.drawing.model.source) return null;
    return { base, source, table: t };
  }

  /** One transaction: the user's edit, one undo step, announced; it closes the open cell it saves. */
  private dispatch(base: number, changes: readonly SourceChange[], announce: string, saved?: number): boolean {
    if (this.readOnly || this.destroyed) return false;
    this.view.dispatch({
      changes: changes.map((c) => ({ from: base + c.from, to: base + c.to, insert: c.insert })),
      userEvent: TABLE_USER_EVENT,
      annotations: isolateHistory.of('full'),
      effects: [...(announce ? [EditorView.announce.of(announce)] : []), ...(saved === undefined ? [] : [closeCell.of(saved)])],
    });
    return true;
  }

  /** Said through the editor's live region (after the current update), and shown beside the toolbar. */
  private say(text: string): void {
    if (this.note) this.note.textContent = text;
    setTimeout(() => {
      if (!this.destroyed && this.view.dom.isConnected) this.view.dispatch({ effects: EditorView.announce.of(text) });
    });
  }

  /** A toolbar action, for the selection. */
  act(action: TableAction): void {
    if (this.readOnly) return;
    if (this.editing && !this.commitEditor()) return;
    const head = this.head;
    const rect = this.rect();
    if (!head || !rect) return;
    const fresh = this.fresh();
    if (!fresh) {
      this.say(this.texts.cellRefusal('stale'));
      return;
    }
    if (action === 'source') {
      this.showSource(fresh, head);
      return;
    }
    const planned = planAction(fresh.source, fresh.table, rect, head, action, this.texts);
    if (!planned.ok) {
      this.say(this.texts.refusal(planned.refusal));
      return;
    }
    if (this.note) this.note.textContent = '';
    if (planned.changes.length === 0) return;
    this.pendingFocus = planned.focus;
    this.dispatch(fresh.base, planned.changes, planned.announce);
    this.pendingFocus = null;
  }

  /** "Edit the source": the editor's cursor at the selected cell's text, which shows the table as source. */
  private showSource(fresh: { base: number; table: Tabular }, head: Place): void {
    const found = cellAt(fresh.table, head.row, head.column);
    const row = fresh.table.rows[head.row];
    const at = fresh.base + (found ? found.cell.from : row ? row.to : 0);
    this.view.dispatch({ selection: { anchor: at }, userEvent: 'select', scrollIntoView: true });
    this.view.focus();
  }

  /** Escape: the grid's selection goes, and the focus returns to the editor's text after the table. */
  private leave(): void {
    this.anchor = null;
    this.head = null;
    this.paint();
    const r = this.range();
    if (!r) {
      this.view.focus();
      return;
    }
    const doc = this.view.state.doc;
    const after = r.to < doc.length ? r.to + 1 : r.to;
    this.view.dispatch({ selection: { anchor: after }, userEvent: 'select', scrollIntoView: true });
    this.view.focus();
  }

  private clearCells(): void {
    const rect = this.rect();
    if (this.readOnly || !rect) return;
    const fresh = this.fresh();
    if (!fresh) return;
    const edits: TabularEdit[] = [];
    for (let row = rect.r0; row <= rect.r1; row++) {
      for (let column = rect.c0; column <= rect.c1; column++) {
        const found = cellAt(fresh.table, row, column);
        if (found && found.start === column && found.cell.text !== '') edits.push({ kind: 'set-cell', row, column, text: '' });
      }
    }
    if (edits.length === 0) return;
    const changes = editsInOrder(fresh.source, edits);
    if (!changes || changes.length === 0) return;
    this.dispatch(fresh.base, changes, this.texts.cellsCleared);
  }

  // -------------------------------------------------------------------------------------------
  // The cell editor

  /** The open cell whose editor this grid shows; null when there is none. */
  get showing(): number | null {
    return this.editing?.id ?? null;
  }

  /** The selection in the open editor, while it has the focus. */
  caret(): Caret | null {
    const area = this.editing?.area;
    return area && document.activeElement === area ? { from: area.selectionStart, to: area.selectionEnd } : null;
  }

  /** The focus goes back to the open editor, when nothing else took it since the editor drew itself. */
  refocus(caret: Caret | null): void {
    const area = this.editing?.area;
    const active = document.activeElement;
    if (!area || !caret || (active && active !== document.body)) return;
    area.focus({ preventScroll: true });
    area.setSelectionRange(caret.from, caret.to);
  }

  /** Shows the editor of a cell of this table, as the grid it was opened in left it. */
  adopt(cell: OpenCell, place: Place, caret: Caret | null): boolean {
    if (this.editing || this.readOnly || textAt(this.table, place.row, place.column) !== cell.original) return false;
    if (!this.showEditor(cell.id, { row: place.row, column: place.column }, cell.original, cell.text)) return false;
    if (cell.why) this.showMessage(this.texts.kept.reason(cell.why));
    this.refocus(caret);
    return true;
  }

  /** The editor closes: what it held is not this grid's any more. */
  letGo(why: KeptReason | null): void {
    if (!this.editing) return;
    this.closeEditor(document.activeElement === this.editing.area);
    if (why && this.note) this.note.textContent = this.texts.kept.reason(why);
  }

  /** Opens the cell's editor holding its source (or `initial`, a character typed on the cell). */
  openEditor(p: Place, initial?: string): void {
    if (this.readOnly) return;
    if (this.editing && !this.commitEditor({ focus: false })) {
      // Reached with the keyboard from another cell: a refused text stays in its editor.
      this.editing?.area.focus();
      return;
    }
    const place = this.placeAt(p.row, p.column);
    const fresh = this.fresh();
    if (!place || !fresh) return;
    const at = { row: p.row, column: place.start };
    const original = textAt(this.table, at.row, at.column) ?? '';
    const text = initial ?? original;
    const id = ++ids;
    const area = this.showEditor(id, at, original, text);
    if (!area) return;
    this.quiet = true;
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
    this.quiet = false;
    this.view.dispatch({ effects: openCell.of({ id, begin: fresh.base, source: fresh.source, ...at, original, text }) });
  }

  /** Puts the editor in its cell, without the focus. */
  private showEditor(id: number, at: Place, original: string, text: string): HTMLTextAreaElement | null {
    const td = this.cellEl(at.row, at.column);
    if (!td) return null;
    const area = document.createElement('textarea');
    area.className = 'cm-ol-tableInput';
    area.value = text;
    area.rows = Math.min(8, area.value.split('\n').length);
    area.spellcheck = false;
    area.setAttribute('aria-label', this.texts.cellEditor(at.row + 1, at.column + 1));
    const message = document.createElement('div');
    message.className = 'cm-ol-tableMessage';
    message.id = `cm-ol-tableMessage-${id}`;
    message.hidden = true;
    area.setAttribute('aria-describedby', message.id);
    area.addEventListener('input', () => {
      area.rows = Math.min(8, area.value.split('\n').length);
      if (!message.hidden) {
        message.hidden = true;
        area.removeAttribute('aria-invalid');
      }
      this.view.dispatch({ effects: typeInCell.of({ id, text: area.value }) });
    });
    area.addEventListener('blur', () => {
      // Leaving the editor commits; a refused text stays in the editor with its reason. While the
      // editor draws itself nobody left: the browser blurs what is taken out of the page, and
      // kept-cells.ts looks after the text.
      if (this.quiet || this.destroyed || beingDrawn.has(this.view) || this.editing?.area !== area) return;
      this.commitEditor({ focus: false });
    });
    this.anchor = at;
    this.head = at;
    this.editing = { id, row: at.row, column: at.column, original, area, message };
    this.quiet = true;
    td.replaceChildren(area, message);
    this.quiet = false;
    td.classList.add('cm-ol-tableEditing');
    this.paint();
    return area;
  }

  /** Closes the editor; its cell shows its text again (the model's: a commit redraws it). */
  private closeEditor(focusCell: boolean): void {
    const e = this.editing;
    if (!e) return;
    this.editing = null;
    this.quiet = true;
    const td = this.cellEl(e.row, e.column);
    if (td) {
      td.classList.remove('cm-ol-tableEditing');
      const text = textAt(this.table, e.row, e.column);
      td.replaceChildren();
      if (text !== null) fill(td, text);
    }
    if (focusCell) this.focusHead();
    this.quiet = false;
  }

  /** Saves the editor's text (set-cell); false, with the reason shown and the editor kept, when it is refused. */
  private commitEditor(opts: { insertRowAtEnd?: boolean; focus?: boolean } = {}): boolean {
    const e = this.editing;
    if (!e) return true;
    const focus = opts.focus ?? true;
    const text = e.area.value.trim();
    if (text === e.original.trim() && !opts.insertRowAtEnd) {
      this.dropEditor(focus);
      return true;
    }
    const fresh = this.fresh();
    if (!fresh || placeNow(openCellOf(this.view.state, e.id))?.begin !== fresh.base) return this.refuse(e, 'stale');
    const edits: TabularEdit[] = text === e.original.trim() ? [] : [{ kind: 'set-cell', row: e.row, column: e.column, text }];
    const set = edits.length > 0 ? editsInOrder(fresh.source, edits) : [];
    if (set === null) return this.refuse(e, cellRefusal(text));
    let changes = set;
    let announce = '';
    if (opts.insertRowAtEnd) {
      const both = editsInOrder(fresh.source, [...edits, { kind: 'insert-row', at: fresh.table.rows.length }]);
      if (both === null) return this.refuse(e, 'shape');
      changes = both;
      announce = this.texts.rowAdded(fresh.table.rows.length + 1);
      this.pendingFocus = { row: fresh.table.rows.length, column: 0 };
    }
    this.closeEditor(focus);
    this.dispatch(fresh.base, changes, announce, e.id);
    this.pendingFocus = null;
    return true;
  }

  /** The editor closes and nothing is kept of it: cancelled, or nothing was typed. */
  private dropEditor(focus: boolean): void {
    const id = this.showing;
    this.closeEditor(focus);
    if (id !== null) this.view.dispatch({ effects: closeCell.of(id) });
  }

  private refuse(e: Editing, why: CellRefusal): false {
    const text = this.texts.cellRefusal(why);
    this.showMessage(text);
    this.view.dispatch({ effects: keepCell.of({ id: e.id, why, kept: false }) });
    this.say(text);
    return false;
  }

  private showMessage(text: string): void {
    if (!this.editing) return;
    const { area, message } = this.editing;
    message.textContent = text;
    message.hidden = false;
    area.setAttribute('aria-invalid', 'true');
  }

  private editorKey(event: KeyboardEvent, e: Editing): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.dropEditor(true);
    } else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!this.commitEditor()) e.area.focus();
    } else if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      const from = { row: e.row, column: e.column };
      const next = this.step(from, event.shiftKey ? -1 : 1);
      if (!next && !event.shiftKey) {
        // Tab in the last cell: saved and a row added, one change; the new row's first cell is edited.
        if (!this.commitEditor({ insertRowAtEnd: true })) {
          e.area.focus();
          return;
        }
        const last = this.table.rows.length - 1;
        this.openEditor({ row: last, column: 0 });
        return;
      }
      if (!this.commitEditor()) {
        e.area.focus();
        return;
      }
      if (next) this.openEditor(next);
    }
  }

  // -------------------------------------------------------------------------------------------
  // Keys and the mouse

  private keyDown(event: KeyboardEvent): void {
    const e = this.editing;
    if (e && event.target === e.area) {
      this.editorKey(event, e);
      return;
    }
    if (!(event.target instanceof Element) || !isCell(event.target)) return;
    this.gridKey(event, this.placeOf(event.target));
  }

  private gridKey(event: KeyboardEvent, at: Place): void {
    const head = this.head ?? at;
    const mod = event.ctrlKey || event.metaKey;
    const go = (p: Place | null) => {
      event.preventDefault();
      if (p) this.select(p, event.shiftKey);
    };
    switch (event.key) {
      case 'ArrowRight':
        return go(this.moved(head, 0, 1));
      case 'ArrowLeft':
        return go(this.moved(head, 0, -1));
      case 'ArrowDown':
        return go(this.moved(head, 1, 0));
      case 'ArrowUp':
        return go(this.moved(head, -1, 0));
      case 'Home':
        return go(mod ? { row: 0, column: 0 } : { row: head.row, column: 0 });
      case 'End': {
        const row = mod ? this.table.rows.length - 1 : head.row;
        const last = this.placeAt(row, this.table.columns.length - 1);
        return go(last ? { row, column: last.start } : null);
      }
      case 'Enter':
      case 'F2':
        if (this.readOnly || event.shiftKey) return;
        event.preventDefault();
        this.openEditor(head);
        return;
      case 'Escape':
        event.preventDefault();
        this.leave();
        return;
      case 'Delete':
      case 'Backspace':
        if (this.readOnly) return;
        event.preventDefault();
        this.clearCells();
        return;
      default:
        break;
    }
    if (mod && !event.altKey && /^[zyZY]$/.test(event.key)) {
      // Undo and redo are the editor's (its history or the binding's).
      if (runScopeHandlers(this.view, event, 'editor')) event.preventDefault();
      return;
    }
    if (!this.readOnly && event.key.length === 1 && !mod && !event.altKey && !event.isComposing) {
      // A character typed on a cell starts its editor with that character (as in a spreadsheet).
      event.preventDefault();
      this.openEditor(head, event.key);
    }
  }

  private toolbarKey(event: KeyboardEvent): void {
    const list = [...this.buttons.values()];
    const i = list.findIndex((b) => b === event.target);
    if (i < 0) return;
    let next = -1;
    if (event.key === 'ArrowRight') next = (i + 1) % list.length;
    else if (event.key === 'ArrowLeft') next = (i - 1 + list.length) % list.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = list.length - 1;
    else if (event.key === 'Escape') {
      event.preventDefault();
      if (this.editing) this.editing.area.focus();
      else if (this.head) this.focusHead();
      else this.leave();
      return;
    } else if (event.key === 'Enter' || event.key === ' ') {
      // A disabled control (aria-disabled, still focusable for its reason) does nothing.
      if ((event.target as HTMLElement).getAttribute('aria-disabled') === 'true') event.preventDefault();
      return;
    }
    if (next < 0) return;
    event.preventDefault();
    list.forEach((b, k) => {
      b.tabIndex = k === next ? 0 : -1;
    });
    this.toolbarIndex = next;
    list[next]?.focus();
  }

  private mouseDown(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    if (event.button !== 0 || !target) return;
    if (this.editing && this.editing.area.contains(target)) return;
    if (this.toolbar?.contains(target)) return;
    event.preventDefault();
    const td = target.closest('td, th');
    if (!isCell(td) || !this.tableEl?.contains(td)) return;
    if (this.editing && !this.commitEditor()) {
      this.editing?.area.focus();
      return;
    }
    const place = this.placeOf(td);
    this.select(place, event.shiftKey);
    this.drag = { moved: false, shift: event.shiftKey };
    window.addEventListener('mouseup', this.onWindowMouseUp, true);
  }

  private mouseMove(event: MouseEvent): void {
    if (!this.drag || (event.buttons & 1) === 0) return;
    const td = event.target instanceof Element ? event.target.closest('td, th') : null;
    if (!isCell(td) || !this.tableEl?.contains(td)) return;
    const place = this.placeOf(td);
    if (this.head && place.row === this.head.row && place.column === this.head.column) return;
    this.drag.moved = true;
    this.select(place, true);
  }

  /** A click (no drag, no Shift) edits the cell. */
  private mouseUp(): void {
    window.removeEventListener('mouseup', this.onWindowMouseUp, true);
    const drag = this.drag;
    this.drag = null;
    if (!drag || drag.moved || drag.shift || this.destroyed || this.readOnly || !this.head) return;
    this.openEditor(this.head);
  }

  /** The focus came in by the keyboard (Tab onto the grid): the focused cell is selected. */
  private focusIn(event: FocusEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    if (this.quiet || this.head || !isCell(target) || !this.tableEl?.contains(target)) return;
    this.anchor = this.placeOf(target);
    this.head = this.anchor;
    this.paint();
  }

  /**
   * The focus left the widget: its selection goes (the toolbar hides with it). A move inside the
   * widget keeps it: the event names where the focus goes (Shift-Tab from a cell to the toolbar,
   * a click on a button), and at that moment the document's active element is not yet the new one.
   */
  private focusOut(event: FocusEvent): void {
    const to = event.relatedTarget;
    if (to instanceof Node && this.dom.contains(to)) return;
    queueMicrotask(() => {
      if (this.quiet || this.destroyed) return;
      const active = document.activeElement;
      if (active && this.dom.contains(active)) return;
      if (this.editing) return;
      if (this.anchor || this.head) {
        this.anchor = null;
        this.head = null;
        this.paint();
      }
    });
  }
}

/** A cell's text: plain text with its styles, or its source in a monospace style. Text only, never markup. */
function fill(td: HTMLElement, text: string): void {
  const view = cellView(text);
  if ('source' in view) {
    const span = document.createElement('span');
    span.className = 'cm-ol-tableSource';
    span.textContent = view.source;
    td.append(span);
    return;
  }
  for (const run of view.runs) {
    const span = document.createElement('span');
    const cls: string[] = [];
    if (run.bold) cls.push('cm-ol-visual-bold');
    if (run.italic) cls.push('cm-ol-visual-italic');
    if (run.underline) cls.push('cm-ol-visual-underline');
    if (run.mono) cls.push('cm-ol-visual-tt');
    if (run.smallCaps) cls.push('cm-ol-visual-sc');
    if (cls.length === 0) {
      td.append(document.createTextNode(run.text));
      continue;
    }
    span.className = cls.join(' ');
    span.textContent = run.text;
    td.append(span);
  }
}

/** The quiet line above a table left as source, saying why. */
export class TableReasonWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }

  override eq(other: TableReasonWidget): boolean {
    return other.text === this.text;
  }

  toDOM(): HTMLElement {
    const dom = document.createElement('div');
    dom.className = 'cm-ol-tableReason';
    dom.textContent = this.text;
    return dom;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}
