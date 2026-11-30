import type { FormatCommand, FormatState } from '@lib/editor';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import type { KeyBindingsChoice } from '../editor-aids/settings';
import { withApp } from '../story-support';
import type { InsertCommand } from './commands';
import { FormatToolbar } from './FormatToolbar';

// The formatting toolbar above the editor (M4h), in each state the cursor can give it: nothing
// active, in bold text, in a heading, in a list; folded at a narrow width; with Vim's keys. A
// viewer has no toolbar at all (see the visual workspace stories).

interface Args {
  state: FormatState | null;
  width: number;
  keyBindings?: KeyBindingsChoice;
  onFormat: (command: FormatCommand) => void;
  onInsert: (command: InsertCommand) => void;
  onFocusText: () => void;
}

const PLAIN: FormatState = { bold: false, italic: false, heading: 'text', list: null };

const meta = {
  title: 'App/Visual editing/Formatting toolbar',
  tags: ['feature'],
  decorators: [withApp({ router: false })],
  args: { state: PLAIN, width: 720, onFormat: fn(), onInsert: fn(), onFocusText: fn() },
  render: ({ state, width, keyBindings, onFormat, onInsert, onFocusText }: Args) => (
    <div className="flex h-48 flex-col border" style={{ width }}>
      <FormatToolbar state={state} onFormat={onFormat} onInsert={onInsert} onFocusText={onFocusText} keyBindings={keyBindings ?? 'default'} mac={false} />
      {/* Where the text would be. */}
      <div className="min-h-0 flex-1 bg-muted/20" />
    </div>
  ),
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;

const button = (root: HTMLElement, command: string) => root.querySelector<HTMLElement>(`[data-slot="format-toolbar"] [data-command="${command}"]`);
const heading = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-slot="format-heading"]');

/** Plain text at the cursor: nothing pressed, "Normal text" in the select, every button shown. */
export const NothingActive: Story = {
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[role="toolbar"]')).toHaveAccessibleName();
    await expect(button(canvasElement, 'bold')).toHaveAttribute('aria-pressed', 'false');
    await expect(button(canvasElement, 'bold')).toHaveAttribute('aria-keyshortcuts', 'Control+B');
    await expect(button(canvasElement, 'link')).not.toHaveAttribute('aria-pressed');
    await expect(canvasElement.querySelector('[data-slot="format-toolbar"]')).toHaveAttribute('data-folded', '0');
    await expect(canvasElement.querySelector('[data-slot="format-more"]')).toBeNull();
  },
};

/** The cursor in bold text. */
export const BoldActive: Story = {
  args: { state: { ...PLAIN, bold: true } },
  play: async ({ canvasElement }) => {
    await expect(button(canvasElement, 'bold')).toHaveAttribute('aria-pressed', 'true');
    await expect(button(canvasElement, 'italic')).toHaveAttribute('aria-pressed', 'false');
  },
};

/** The cursor in a section heading: the select says so. */
export const InHeading: Story = {
  args: { state: { ...PLAIN, heading: 'section' } },
};

/** The cursor in a bulleted list. */
export const InList: Story = {
  args: { state: { ...PLAIN, list: 'itemize' } },
  play: async ({ canvasElement }) => {
    await expect(button(canvasElement, 'itemize')).toHaveAttribute('aria-pressed', 'true');
    await expect(button(canvasElement, 'enumerate')).toHaveAttribute('aria-pressed', 'false');
  },
};

/** A selection that spans styles: no level in the select, only its placeholder. */
export const MixedSelection: Story = {
  args: { state: { bold: false, italic: true, heading: null, list: null } },
};

/** A narrow editor: the least used buttons fold into "More formatting" instead of wrapping. */
export const FoldedNarrow: Story = {
  args: { width: 380 },
  play: async ({ canvasElement, args }) => {
    const bar = canvasElement.querySelector<HTMLElement>('[data-slot="format-toolbar"]');
    await waitFor(() => expect(Number(bar?.getAttribute('data-folded'))).toBeGreaterThan(0));
    // Nothing overflows: the last control ends inside the bar.
    const more = canvasElement.querySelector<HTMLElement>('[data-slot="format-more"]');
    if (!bar || !more) throw new Error('no folded toolbar');
    await expect(more.getBoundingClientRect().right).toBeLessThanOrEqual(bar.getBoundingClientRect().right);
    await expect(button(canvasElement, 'bold')).not.toBeNull();
    await expect(button(canvasElement, 'outdent')).toBeNull();
    await userEvent.click(more);
    const item = await waitFor(() => {
      const found = canvasElement.ownerDocument.querySelector<HTMLElement>('[role="menu"] [data-command="outdent"]');
      expect(found).not.toBeNull();
      return found;
    });
    if (item) await userEvent.click(item);
    await expect(args.onFormat).toHaveBeenCalledWith({ kind: 'outdent' });
    // The menu has gone before the picture and the accessibility check: while it closes, its
    // focus guards are still in the page.
    await waitFor(() => expect(canvasElement.ownerDocument.querySelector('[role="menu"]')).toBeNull());
  },
};

/** Vim keys: Ctrl+B formats only in insert mode, so the button names no key shortcut for assistive technology. */
export const VimKeys: Story = {
  args: { keyBindings: 'vim' },
  play: async ({ canvasElement }) => {
    await expect(button(canvasElement, 'bold')).not.toHaveAttribute('aria-keyshortcuts');
  },
};

/** One tab stop: the arrow keys move between the controls; Enter on a button formats. */
export const Keyboard: Story = {
  play: async ({ canvasElement, args }) => {
    const select = heading(canvasElement);
    await expect(select).toHaveAttribute('tabindex', '0');
    await expect(button(canvasElement, 'bold')).toHaveAttribute('tabindex', '-1');
    select?.focus();
    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => expect(button(canvasElement, 'bold')).toHaveFocus());
    await expect(button(canvasElement, 'bold')).toHaveAttribute('tabindex', '0');
    await userEvent.keyboard('{End}');
    await waitFor(() => expect(button(canvasElement, 'insertTable')).toHaveFocus());
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    await waitFor(() => expect(button(canvasElement, 'ref')).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    await expect(args.onFormat).toHaveBeenCalledWith({ kind: 'ref' });
  },
};

/** A click formats and does not take the focus from the text (mousedown does nothing). */
export const ClickKeepsFocus: Story = {
  play: async ({ canvasElement, args }) => {
    const bold = button(canvasElement, 'bold');
    if (!bold) throw new Error('no bold button');
    await userEvent.click(bold);
    await expect(args.onFormat).toHaveBeenCalledWith({ kind: 'bold' });
    await expect(bold).not.toHaveFocus();
  },
};

/** The insert buttons, last in the bar: each opens its dialog (onInsert), never a format command. */
export const InsertButtons: Story = {
  play: async ({ canvasElement, args }) => {
    const figure = button(canvasElement, 'insertFigure');
    const table = button(canvasElement, 'insertTable');
    await expect(figure).toHaveAccessibleName();
    await expect(figure).not.toHaveAttribute('aria-pressed');
    if (!figure || !table) throw new Error('no insert buttons');
    await userEvent.click(figure);
    await expect(args.onInsert).toHaveBeenCalledWith('insertFigure');
    await userEvent.click(table);
    await expect(args.onInsert).toHaveBeenCalledWith('insertTable');
    await expect(args.onFormat).not.toHaveBeenCalled();
  },
};

/** Narrower: the insert buttons fold first; from "More formatting" the dialog opens once the menu has closed. */
export const InsertFolded: Story = {
  args: { width: 560 },
  play: async ({ canvasElement, args }) => {
    const bar = canvasElement.querySelector<HTMLElement>('[data-slot="format-toolbar"]');
    await waitFor(() => expect(Number(bar?.getAttribute('data-folded'))).toBeGreaterThan(0));
    await expect(button(canvasElement, 'insertTable')).toBeNull();
    const more = canvasElement.querySelector<HTMLElement>('[data-slot="format-more"]');
    if (!more) throw new Error('no folded toolbar');
    await userEvent.click(more);
    const item = await waitFor(() => {
      const found = canvasElement.ownerDocument.querySelector<HTMLElement>('[role="menu"] [data-command="insertTable"]');
      expect(found).not.toBeNull();
      return found;
    });
    if (item) await userEvent.click(item);
    await waitFor(() => expect(args.onInsert).toHaveBeenCalledWith('insertTable'));
    await expect(args.onFormat).not.toHaveBeenCalled();
    await expect(args.onFocusText).not.toHaveBeenCalled();
  },
};
