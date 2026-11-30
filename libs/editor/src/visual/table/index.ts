import { EditorView, keymap, type Command } from '@codemirror/view';
import type { Extension } from '@codemirror/state';
import { editorPalettes } from '../../theme';
import { gridsIn } from './grid';

/*
 * The table editor's part of the visual mode's compartment (index.ts): the keys that take the
 * focus from the editor's text into a drawn grid, and the grid's look.
 *
 * ArrowDown on the line just above a drawn table, or ArrowUp on the line just below it, when
 * the cursor would land on the table: the focus goes to the grid's first (or last) row instead
 * of the cursor showing the table's source. Escape in the grid comes back. Read-only editors
 * too (the grid can be read cell by cell). One cursor, no selection; Vim and Emacs come first.
 */
function into(dir: 1 | -1): Command {
  return (view) => {
    const sel = view.state.selection;
    if (sel.ranges.length !== 1 || !sel.main.empty) return false;
    const grids = gridsIn(view);
    if (grids.length === 0) return false;
    const line = view.state.doc.lineAt(sel.main.head);
    // Only from the line's last (or first) visual line: the arrow would leave the line.
    const target = view.moveVertically(sel.main, dir > 0).head;
    const leaves = dir > 0 ? target > line.to : target < line.from;
    if (!leaves) return false;
    for (const grid of grids) {
      const r = grid.range();
      if (!r) continue;
      if (dir > 0 ? r.from === line.to + 1 : r.to === line.from - 1) {
        grid.enter(dir > 0 ? 'top' : 'bottom');
        return true;
      }
    }
    return false;
  };
}

export const tableKeymap: Extension = keymap.of([
  { key: 'ArrowDown', run: into(1) },
  { key: 'ArrowUp', run: into(-1) },
]);

const light = editorPalettes.light;
const dark = editorPalettes.dark;
const mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

/** No colour alone says anything: a selected cell also has an inset ring; a rule is solid, a cell edge with none is dotted. */
export const tableTheme: Extension = EditorView.baseTheme({
  '.cm-ol-table': { padding: '0.2em 0 0.4em', whiteSpace: 'normal', cursor: 'default' },
  '.cm-ol-tableBand': { display: 'flex', alignItems: 'center', gap: '0.75em', minHeight: '1.9em', visibility: 'hidden' },
  '.cm-ol-table:focus-within .cm-ol-tableBand': { visibility: 'visible' },
  '.cm-ol-tableToolbar': { display: 'flex', flexWrap: 'wrap', gap: '2px', fontSize: '0.8em' },
  '.cm-ol-tableButton': { font: 'inherit', padding: '0.15em 0.5em', border: '1px solid', borderRadius: '4px', background: 'none', cursor: 'pointer', color: 'inherit' },
  '.cm-ol-tableButton.cm-ol-tableGroupStart': { marginInlineStart: '0.5em' },
  '.cm-ol-tableButton[aria-disabled=true]': { cursor: 'not-allowed', opacity: '0.5' },
  '.cm-ol-tableButton[aria-pressed=true]': { fontWeight: '700' },
  '.cm-ol-tableButton:focus-visible': { outline: '2px solid', outlineOffset: '1px' },
  '&light .cm-ol-tableButton': { borderColor: light.border },
  '&dark .cm-ol-tableButton': { borderColor: dark.border },
  '&light .cm-ol-tableButton[aria-pressed=true]': { backgroundColor: light.muted },
  '&dark .cm-ol-tableButton[aria-pressed=true]': { backgroundColor: dark.muted },
  '.cm-ol-tableNote': { fontSize: '0.8em' },
  '&light .cm-ol-tableNote': { color: light.mutedForeground },
  '&dark .cm-ol-tableNote': { color: dark.mutedForeground },
  '.cm-ol-tableGrid': { borderCollapse: 'collapse', margin: '0 auto', maxWidth: '100%', tableLayout: 'auto' },
  '.cm-ol-tableCell': { padding: '0.2em 0.6em', minWidth: '2.5em', height: '1.5em', verticalAlign: 'top', border: '1px dotted', overflowWrap: 'anywhere', outline: 'none' },
  'th.cm-ol-tableCell': { fontWeight: 'inherit' },
  '&light .cm-ol-tableCell': { borderColor: light.border },
  '&dark .cm-ol-tableCell': { borderColor: dark.border },
  '.cm-ol-tableCell[data-bl="1"]': { borderLeftStyle: 'solid' },
  '.cm-ol-tableCell[data-bl="2"]': { borderLeftStyle: 'double', borderLeftWidth: '3px' },
  '.cm-ol-tableCell[data-br="1"]': { borderRightStyle: 'solid' },
  '.cm-ol-tableCell[data-br="2"]': { borderRightStyle: 'double', borderRightWidth: '3px' },
  '.cm-ol-tableCell[data-bt]': { borderTopStyle: 'solid' },
  '.cm-ol-tableCell[data-bt=heavy]': { borderTopWidth: '2px' },
  '.cm-ol-tableCell[data-bb]': { borderBottomStyle: 'solid' },
  '.cm-ol-tableCell[data-bb=heavy]': { borderBottomWidth: '2px' },
  '&light .cm-ol-tableCell[data-bl], &light .cm-ol-tableCell[data-br], &light .cm-ol-tableCell[data-bt], &light .cm-ol-tableCell[data-bb]': { borderColor: light.foreground },
  '&dark .cm-ol-tableCell[data-bl], &dark .cm-ol-tableCell[data-br], &dark .cm-ol-tableCell[data-bt], &dark .cm-ol-tableCell[data-bb]': { borderColor: dark.foreground },
  '.cm-ol-tableAlign-l, .cm-ol-tableAlign-p': { textAlign: 'left' },
  '.cm-ol-tableAlign-c': { textAlign: 'center' },
  '.cm-ol-tableAlign-r': { textAlign: 'right' },
  '&light .cm-ol-tableSelected': { backgroundColor: light.selection, boxShadow: `inset 0 0 0 1px ${light.ring}` },
  '&dark .cm-ol-tableSelected': { backgroundColor: dark.selection, boxShadow: `inset 0 0 0 1px ${dark.ring}` },
  '.cm-ol-tableCell:focus-visible, .cm-ol-tableCell:focus': { boxShadow: 'inset 0 0 0 2px currentColor' },
  '.cm-ol-tableSource': { fontFamily: mono, fontSize: '0.85em' },
  '.cm-ol-tableEditing': { padding: '0' },
  '.cm-ol-tableInput': { display: 'block', boxSizing: 'border-box', width: '100%', minWidth: '8em', font: 'inherit', fontFamily: mono, fontSize: '0.9em', padding: '0.2em 0.4em', margin: '0', border: '2px solid', borderRadius: '2px', resize: 'none', color: 'inherit', background: 'inherit' },
  '&light .cm-ol-tableInput': { borderColor: light.ring, backgroundColor: light.background },
  '&dark .cm-ol-tableInput': { borderColor: dark.ring, backgroundColor: dark.background },
  '.cm-ol-tableInput[aria-invalid=true]': { borderStyle: 'dashed' },
  '.cm-ol-tableMessage': { fontSize: '0.8em', padding: '0.15em 0.4em', whiteSpace: 'normal' },
  '&light .cm-ol-tableMessage': { color: light.syntax.invalid },
  '&dark .cm-ol-tableMessage': { color: dark.syntax.invalid },
  '.cm-ol-tableReason': { fontSize: '0.8em', padding: '0.1em 0' },
  '&light .cm-ol-tableReason': { color: light.mutedForeground },
  '&dark .cm-ol-tableReason': { color: dark.mutedForeground },
});

export const tableExtension: Extension = [tableKeymap, tableTheme];
export { tableTextsFrom, tableTextsSample, ENGLISH_TABLE_TEXTS, type VisualTableTexts } from './texts';
