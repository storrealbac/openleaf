import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { withApp } from '../story-support';
import { SymbolPalette, type SymbolPaletteBlock } from './SymbolPalette';
import type { SymbolCategory } from './symbols';

// The symbol palette as it sits below the editor: a category, a search with results
// and with none, a symbol that needs a package, the keyboard, and read-only files.
// Searches use LaTeX commands, which are the same in every language.

interface Args {
  query?: string;
  category?: SymbolCategory;
  active?: string;
  blocked?: SymbolPaletteBlock;
  onInsert: (s: unknown) => void;
}

const meta = {
  title: 'App/Symbol palette',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
  args: { onInsert: fn() },
  render: ({ query, category, active, blocked, onInsert }: Args) => (
    <div className="flex h-[420px] w-[760px] flex-col border">
      {/* Where the editor would be. */}
      <div className="min-h-0 flex-1 bg-muted/20" />
      <SymbolPalette
        onInsert={onInsert}
        onClose={() => undefined}
        blocked={blocked ?? null}
        initialQuery={query ?? ''}
        initialCategory={category ?? 'greek'}
        {...(active ? { initialActive: active } : {})}
        autoFocus={false}
      />
    </div>
  ),
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;

const list = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-slot="symbol-list"]');

/** The Greek letters, the first category: glyph, command and name of the active one. */
export const Greek: Story = {
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-symbol="alpha"]')).toHaveAccessibleName(/, \\alpha$/);
  },
};

/** Another category: the constructs, with where the cursor goes after each. */
export const Constructs: Story = { args: { category: 'constructs' } };

/** A search by command: ≤ and the slanted ≤ first, then the arrows that start the same. */
export const SearchWithResults: Story = {
  args: { query: '\\le' },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-slot="symbol-list"] [role="option"]')).toHaveAttribute('data-symbol', 'leq');
  },
};

/** A search that finds nothing: said in words. */
export const SearchWithNone: Story = {
  args: { query: 'zzzz' },
  play: async ({ canvasElement }) => {
    await expect(list(canvasElement)).toBeNull();
    await expect(canvasElement.querySelector('[data-slot="symbol-count"]')).toHaveTextContent('zzzz');
  },
};

/** ∄ needs amssymb: marked on the symbol, said in its name and in words at the foot. */
export const NeedsAPackage: Story = {
  args: { query: 'nexists' },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-slot="symbol-needs"]')).toHaveTextContent('\\usepackage{amssymb}');
    await expect(canvasElement.querySelector('[data-symbol="nexists"]')).toHaveAccessibleName(/\\nexists.*amssymb/);
  },
};

/** By keyboard: two to the right, one row down, Enter inserts the symbol reached. */
export const Keyboard: Story = {
  play: async ({ canvasElement, args }) => {
    const box = list(canvasElement);
    if (!box) throw new Error('no list');
    box.focus();
    await userEvent.keyboard('{ArrowRight}{ArrowRight}');
    await waitFor(() => expect(box.getAttribute('aria-activedescendant')).toMatch(/gamma$/));
    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() => expect(box.querySelector('[aria-selected="true"]')?.getAttribute('data-symbol')).not.toBe('gamma'));
    await userEvent.keyboard('{Enter}');
    await expect(args.onInsert).toHaveBeenCalledTimes(1);
  },
};

/** A viewer: nothing can be inserted, and the palette says why. */
export const ReadOnlyViewer: Story = { args: { blocked: 'viewer' } };

/** A .bib file linked to Zotero: replaced on refresh, so nothing can be inserted. */
export const ReadOnlyLinkedFile: Story = { args: { blocked: 'linked' } };
