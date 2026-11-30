import { EditorView } from '@codemirror/view';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { LatexEditor } from './LatexEditor';
import { gridsIn } from './visual/table/grid';

/*
 * The table editor in the visual mode (M4h Part 2, Task 7): a table drawn as a grid (borders,
 * merged cells, alignment, styled text, a cell shown as source), a booktabs table with a header,
 * a focused cell with the toolbar, a cell being edited, a refused text, the tables left as
 * source with their reasons, the cursor in a table (its source), read-only, and a 200-row table.
 * Both themes come from the toolbar's theme global. No animation anywhere. Written without
 * being run: the organizer runs the story layer.
 */

const R = String.raw;
const lines = (...l: string[]): string => l.join('\n');

const RICH = lines(
  R`\begin{table}`,
  R`\centering`,
  R`\begin{tabular}{|l|c||r|}`,
  R`\hline`,
  R`\textbf{Name} & \emph{Kind} & Value \\`,
  R`\hline`,
  R`\multicolumn{2}{|c|}{Both columns} & 3 \\`,
  R`Ada \& Charles & engine & $x^2$ \\`,
  R`Plain & \texttt{mono} & 1--2 \\`,
  R`\hline`,
  R`\end{tabular}`,
  R`\caption{Results}`,
  R`\label{tab:results}`,
  R`\end{table}`,
);

const BOOKTABS = lines(
  R`\begin{tabular}{lrr}`,
  R`\toprule`,
  R`Item & Count & Share \\`,
  R`\midrule`,
  R`Apples & 12 & 40\% \\`,
  R`Pears & 18 & 60\% \\`,
  R`\bottomrule`,
  R`\end{tabular}`,
);

const LEFT_AS_SOURCE = lines(
  'A table with \\multirow:',
  R`\begin{tabular}{ll}`,
  R`\multirow{2}{*}{Both} & a \\`,
  R` & b \\`,
  R`\end{tabular}`,
  '',
  'A column type the editor does not know:',
  R`\begin{tabular}{lS}`,
  R`Mass & 1.25 \\`,
  R`\end{tabular}`,
  '',
  'A table sharing a line: \\begin{tabular}{l}x\\end{tabular} and more.',
);

const text = (table: string) => `Some text before the table.\n${table}\nSome text after the table.`;

const meta = {
  title: 'Editor/Visual mode/Tables',
  component: LatexEditor,
  args: { ariaLabel: 'Source of main.tex', diagnostics: [], theme: 'light', initialText: text(RICH), mode: 'visual' },
  render: (args, context) => (
    <div style={{ height: 520 }} className="overflow-hidden rounded-lg border">
      <LatexEditor {...args} theme={context.globals['theme'] === 'dark' ? 'dark' : 'light'} />
    </div>
  ),
} satisfies Meta<typeof LatexEditor>;
export default meta;
type Story = StoryObj<typeof meta>;

function storyView(canvasElement: HTMLElement): EditorView {
  const dom = canvasElement.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('no editor in the story');
  return view;
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));
async function settled(): Promise<void> {
  await new Promise((r) => setTimeout(r, 50));
  await nextFrame();
  await nextFrame();
}

/** The cursor at the end (away from the table), then `then` on the drawn grid. */
function play(then?: (view: EditorView) => void | Promise<void>) {
  return async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const view = storyView(canvasElement);
    view.dispatch({ selection: { anchor: view.state.doc.length }, userEvent: 'select' });
    await settled();
    await then?.(view);
    await settled();
  };
}

const firstGrid = (view: EditorView) => {
  const grid = gridsIn(view)[0];
  if (!grid) throw new Error('no grid drawn');
  return grid;
};

/** Borders (double too), a merged cell, alignment, bold and italic, a formula shown as source. */
export const Grid: Story = { play: play() };

/** The first row is a header only because the source says so (booktabs rules). */
export const BooktabsHeader: Story = { args: { initialText: text(BOOKTABS) }, play: play() };

/** A cell focused: the toolbar above the grid, the buttons that cannot act now dimmed. */
export const CellFocused: Story = { play: play((view) => firstGrid(view).select({ row: 2, column: 1 })) };

/** A rectangle selected (merge is enabled: one row). */
export const RowSelected: Story = {
  play: play((view) => {
    firstGrid(view).select({ row: 3, column: 0 });
    firstGrid(view).select({ row: 3, column: 1 }, true);
  }),
};

/** A cell being edited: its source in a small editor in the cell. */
export const EditingCell: Story = { play: play((view) => firstGrid(view).openEditor({ row: 2, column: 0 })) };

/** A text the table cannot take: not saved, the reason under the editor. */
export const RefusedText: Story = {
  play: play((view) => {
    firstGrid(view).openEditor({ row: 3, column: 1 }, 'x & y');
    const input = view.contentDOM.querySelector('textarea');
    input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  }),
};

/** Tables left as source, each with one quiet line saying why. */
export const LeftAsSource: Story = { args: { initialText: LEFT_AS_SOURCE }, play: play() };

/** The cursor in the table: its source, as in the code mode. */
export const CursorInside: Story = {
  play: async ({ canvasElement }) => {
    const view = storyView(canvasElement);
    const pos = view.state.doc.toString().indexOf('engine');
    view.dispatch({ selection: { anchor: pos }, userEvent: 'select' });
    await settled();
  },
};

/** Read-only: the grid with no toolbar, a cell focused. */
export const ReadOnly: Story = { args: { readOnly: true }, play: play((view) => firstGrid(view).select({ row: 1, column: 0 })) };

function bigTable(rows: number): string {
  const body = [R`\begin{tabular}{|r|l|c|}`, R`\hline`, R`\textbf{\#} & \textbf{Name} & \textbf{Done} \\`, R`\hline`];
  for (let i = 1; i <= rows; i++) body.push(R`${i} & Row number ${i} & ${i % 3 === 0 ? 'yes' : 'no'} \\`);
  body.push(R`\hline`, R`\end{tabular}`);
  return body.join('\n');
}

/** A 200-row table (its header bold under a rule). */
export const LargeTable: Story = { args: { initialText: text(bigTable(200)) }, play: play() };
