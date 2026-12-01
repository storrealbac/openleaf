import { Decoration } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import type { BuildKit } from '../build';
import { TableReasonWidget, TableWidget } from './grid';
import { GRID_ENVIRONMENTS, readTable } from './model';
import { ENGLISH_TABLE_TEXTS } from './texts';

/*
 * The walk's part for tables (build.ts calls `enter` for a `tabular`, `tabular*` or `tabularx`
 * environment node). The rules:
 * - A table parseTabular reads, whose `\begin` starts its line and whose `\end{..}` ends its
 *   line (white space aside), is drawn as a grid in place of those lines: one block widget, one
 *   atomic range, one construct. The selection touching it, a review mark, a comment or a
 *   diagnostic inside it shows it as source (field.ts). Nothing inside it is walked: shown as
 *   source, it is all source.
 * - Any other table stays source as it is walked today, with one quiet line above it saying
 *   why (parseTabular's reason, or a table sharing its first or last line with other text).
 * - `array` (mathematics), `longtable` and the other table packages are left alone.
 * - The surrounding `table` environment, `\caption` and `\label` are drawn as before.
 */
export function tableWalker(kit: BuildKit): { enter(node: SyntaxNode): boolean } {
  const { state } = kit;
  const texts = kit.texts.table ?? ENGLISH_TABLE_TEXTS;
  return {
    /** True when the table is drawn (its inside is not walked). */
    enter(node) {
      const name = /^\\begin[ \t]*\{([^{}\n]*)\}/.exec(state.sliceDoc(node.from, Math.min(node.to, node.from + 40)))?.[1];
      if (name === undefined || !GRID_ENVIRONMENTS.has(name)) return false;
      const read = readTable(state.sliceDoc(node.from, node.to));
      if (!read) return false;
      const doc = state.doc;
      const first = doc.lineAt(node.from);
      const last = doc.lineAt(node.to);
      const alone = state.sliceDoc(first.from, node.from).trim() === '' && state.sliceDoc(node.to, last.to).trim() === '';
      if (read.kind === 'unsupported' || !alone) {
        const c = kit.construct(node.from, node.to);
        const why = read.kind === 'unsupported' ? read.reason : 'inline';
        // Drawn whatever the selection: the line does not come and go as the cursor moves.
        c.styles.push(Decoration.widget({ widget: new TableReasonWidget(texts.reason(why)), block: true, side: -1 }).range(first.from));
        return false;
      }
      const c = kit.construct(first.from, last.to);
      const widget = new TableWidget({ model: read.model, beginOffset: node.from - first.from, length: last.to - first.from, begin: node.from }, texts, state.readOnly);
      kit.hide(c, first.from, last.to, widget, true);
      return true;
    },
  };
}
