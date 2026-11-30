import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { withApp } from '../story-support';
import { InsertTableDialogView, type InsertTableDialogViewProps } from './InsertTableDialog';
import { tableLatex, type Insertion } from './insert-latex';

// "Insert table" (M4h, Task 8), in each state: the defaults, a size picked in the grid (the number
// fields follow), the arrow keys in the grid, booktabs rules without the package, errors said next
// to their fields. The play functions find controls by their data attributes, so that they work
// in every language.

type Args = Omit<InsertTableDialogViewProps, 'open'>;

function Harness(args: Args) {
  const [open, setOpen] = useState(true);
  return (
    <InsertTableDialogView
      {...args}
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        args.onOpenChange(o);
      }}
    />
  );
}

const meta = {
  title: 'App/Visual editing/Insert table',
  tags: ['feature'],
  decorators: [withApp({ router: false })],
  args: {
    labels: new Map([['tab:results', 'chapters/results.tex']]),
    booktabsLoaded: false,
    onInsert: fn(),
    onOpenChange: fn(),
  },
  render: (args: Args) => <Harness {...args} />,
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;

const dialogOf = async (canvasElement: HTMLElement) => within(canvasElement.ownerDocument.body).findByRole('dialog');
const q = <T extends HTMLElement = HTMLElement>(root: HTMLElement, selector: string): T => {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(`nothing matches ${selector}`);
  return found;
};
const cell = (root: HTMLElement, rows: number, columns: number) => q(root, `[data-slot="insert-table-grid"] [data-rows="${rows}"][data-columns="${columns}"]`);
const insertedText = (fnArg: unknown): string => (fnArg as { mock: { calls: [Insertion][] } }).mock.calls.at(-1)?.[0].text ?? '';
const expected = (options: Parameters<typeof tableLatex>[0]): string => {
  const built = tableLatex(options);
  return 'refused' in built ? '' : built.text;
};

/** The defaults: 3 by 3, a header, no lines; Insert inserts them. */
export const Defaults: Story = {
  play: async ({ canvasElement, args }) => {
    const dialog = await dialogOf(canvasElement);
    await expect(dialog).toHaveAccessibleName();
    await expect(cell(dialog, 3, 3)).toHaveAttribute('aria-pressed', 'true');
    await expect(cell(dialog, 3, 3)).toHaveAttribute('tabindex', '0');
    await expect(q(dialog, '[data-slot="insert-header"]')).toHaveAttribute('aria-checked', 'true');
    await expect(q<HTMLInputElement>(dialog, 'input[data-borders="none"]').checked).toBe(true);
    await expect(dialog.querySelector('[data-slot="insert-needs"]')).toBeNull();
    await userEvent.click(q(dialog, '[data-slot="insert-submit"]'));
    await expect(insertedText(args.onInsert)).toBe(expected({ rows: 3, columns: 3, header: true, borders: 'none', caption: '', label: '' }));
  },
};

/** A size picked in the grid: the number fields follow; a number typed beyond the grid: no cell is pressed. */
export const GridAndFields: Story = {
  play: async ({ canvasElement, args }) => {
    const dialog = await dialogOf(canvasElement);
    await userEvent.click(cell(dialog, 4, 5));
    await expect(q<HTMLInputElement>(dialog, '[data-slot="insert-rows"]').value).toBe('4');
    await expect(q<HTMLInputElement>(dialog, '[data-slot="insert-columns"]').value).toBe('5');
    await expect(cell(dialog, 4, 5)).toHaveAttribute('aria-pressed', 'true');
    const rows = q<HTMLInputElement>(dialog, '[data-slot="insert-rows"]');
    await userEvent.clear(rows);
    await userEvent.type(rows, '12');
    await expect(dialog.querySelectorAll('[data-slot="insert-table-grid"] [aria-pressed="true"]')).toHaveLength(0);
    await userEvent.click(q(dialog, '[data-slot="insert-submit"]'));
    await expect(insertedText(args.onInsert)).toBe(expected({ rows: 12, columns: 5, header: true, borders: 'none', caption: '', label: '' }));
  },
};

/** The grid is one tab stop; the arrow keys move in it and choose the size. */
export const GridKeyboard: Story = {
  play: async ({ canvasElement }) => {
    const dialog = await dialogOf(canvasElement);
    cell(dialog, 3, 3).focus();
    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => expect(cell(dialog, 3, 4)).toHaveFocus());
    await expect(q<HTMLInputElement>(dialog, '[data-slot="insert-columns"]').value).toBe('4');
    await userEvent.keyboard('{ArrowUp}');
    await waitFor(() => expect(cell(dialog, 2, 4)).toHaveFocus());
    await expect(q<HTMLInputElement>(dialog, '[data-slot="insert-rows"]').value).toBe('2');
    await expect(cell(dialog, 2, 4)).toHaveAttribute('tabindex', '0');
    await expect(cell(dialog, 3, 3)).toHaveAttribute('tabindex', '-1');
  },
};

/** Booktabs rules in a project without the package: said in one line; the table is still inserted, with a caption and label. */
export const BooktabsWithoutPackage: Story = {
  args: { initial: { borders: 'booktabs', caption: 'Results by year', label: 'tab:years' } },
  play: async ({ canvasElement, args }) => {
    const dialog = await dialogOf(canvasElement);
    await expect(q(dialog, '[data-slot="insert-needs"]')).toHaveAttribute('data-package', 'booktabs');
    await userEvent.click(q(dialog, '[data-slot="insert-submit"]'));
    await expect(insertedText(args.onInsert)).toBe(expected({ rows: 3, columns: 3, header: true, borders: 'booktabs', caption: 'Results by year', label: 'tab:years' }));
  },
};

/** All lines, no header. */
export const AllLines: Story = {
  args: { initial: { borders: 'all', header: false, rows: '2', columns: '4' } },
};

/** Sizes outside 1 to 20 and a label that exists: each said next to its field; nothing inserted. */
export const Errors: Story = {
  args: { initial: { rows: '0', columns: '25', label: 'tab:results' } },
  play: async ({ canvasElement, args }) => {
    const dialog = await dialogOf(canvasElement);
    await expect(dialog.querySelectorAll('[data-slot="insert-field-error"]')).toHaveLength(3);
    await expect(q(dialog, '[data-slot="insert-rows"]')).toHaveAttribute('aria-invalid', 'true');
    await expect(q(dialog, '[data-slot="insert-columns"]')).toHaveAttribute('aria-invalid', 'true');
    await userEvent.click(q(dialog, '[data-slot="insert-submit"]'));
    await expect(args.onInsert).not.toHaveBeenCalled();
    await expect(q(dialog, '[data-slot="insert-rows"]')).toHaveFocus();
  },
};

/** Cancel closes without inserting. */
export const Cancel: Story = {
  play: async ({ canvasElement, args }) => {
    const dialog = await dialogOf(canvasElement);
    await userEvent.click(q(dialog, '[data-slot="insert-cancel"]'));
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
    await expect(args.onInsert).not.toHaveBeenCalled();
  },
};
