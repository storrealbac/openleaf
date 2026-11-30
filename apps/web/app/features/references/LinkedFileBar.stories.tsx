import { SIGNED_OUT_AUTHOR } from '@core/application';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { STORY_NOW, withApp } from '../story-support';
import { LinkedFileBarView, type LinkedFileBarViewProps } from './LinkedFileBar';
import { MANY_WARNINGS, STORY_LINK } from './story-data';

const noop = () => {};

const BASE: LinkedFileBarViewProps = {
  path: 'references.bib',
  link: STORY_LINK,
  now: STORY_NOW,
  canEdit: true,
  state: { kind: 'idle' },
  onRefresh: noop,
  onCancel: noop,
  onAskUnlink: noop,
  onAccount: noop,
  onDismiss: noop,
  confirmUnlink: false,
  onConfirmUnlink: noop,
  onCancelUnlink: noop,
};

/** The bar where it sits: above the linked file's editor, in the source pane's width. */
function Frame(props: LinkedFileBarViewProps) {
  return (
    <div className="flex h-[420px] w-[620px] flex-col border bg-background">
      <LinkedFileBarView {...props} />
      <pre className="min-h-0 flex-1 overflow-hidden p-3 font-mono text-xs text-muted-foreground">
        {'@book{lovelace1843,\n\ttitle = {Notes on the Analytical Engine},\n\tauthor = {Lovelace, Ada},\n\tyear = {1843},\n}\n'}
      </pre>
    </div>
  );
}

const meta = {
  title: 'App/Linked file bar',
  component: Frame,
  tags: ['feature'],
  decorators: [withApp({ router: false })],
  args: BASE,
} satisfies Meta<typeof Frame>;
export default meta;
type Story = StoryObj<typeof meta>;

const bar = (canvasElement: HTMLElement) => within(canvasElement).getByRole('region', { name: /Zotero/ });

const inState = (state: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await expect(bar(canvasElement)).toHaveAttribute('data-state', state);
};

/** For an editor: where the file comes from, when and by whom it was refreshed, Refresh, Unlink and the Zotero account. */
export const Editor: Story = {
  play: async ({ canvasElement }) => {
    const region = bar(canvasElement);
    await expect(within(region).getAllByRole('button')).toHaveLength(3);
  },
};

/** A whole library, refreshed by someone who was not signed in. */
export const WholeLibrary: Story = {
  args: { link: { ...STORY_LINK, collectionId: null, collectionName: null, libraryName: 'Analytical Engine reading group', refreshedBy: SIGNED_OUT_AUTHOR, refreshedAt: STORY_NOW - 2 * 24 * 3600 * 1000 } },
  play: inState('idle'),
};

/** For a viewer: the bar, and no action. */
export const Viewer: Story = {
  args: { canEdit: false },
  play: async ({ canvasElement }) => {
    await expect(within(bar(canvasElement)).queryAllByRole('button')).toHaveLength(0);
  },
};

/** Long names from other people's libraries: cut, never wrapped over the editor. */
export const LongNames: Story = {
  args: {
    link: {
      ...STORY_LINK,
      libraryName: 'History of computing — shared bibliography of the department and its visiting researchers',
      collectionName: 'Chapter 4: punched cards, looms, difference engines and their documentation',
      refreshedBy: 'Augusta Ada King, Countess of Lovelace and of the Analytical Engine',
    },
  },
  play: inState('idle'),
};

/** Refreshing: the count moves, and Cancel stops it. */
export const Refreshing: Story = { args: { state: { kind: 'refreshing', done: 300, total: 1250 } }, play: inState('refreshing') };

/** Nothing changed in Zotero: said, and the file was not touched. */
export const NothingChanged: Story = { args: { state: { kind: 'unchanged' } }, play: inState('unchanged') };

/** Refreshed with changes, and the warnings about keys. */
export const UpdatedWithWarnings: Story = {
  args: { state: { kind: 'updated', entries: 1251, keys: MANY_WARNINGS }, link: { ...STORY_LINK, refreshedAt: STORY_NOW - 5_000, refreshedBy: 'Ada Marlow-Whitfield' } },
  play: inState('updated'),
};

/** Cancelled: the file was not changed. */
export const RefreshCancelled: Story = { args: { state: { kind: 'cancelled' } }, play: inState('cancelled') };

/** A collaborator without a key of their own: connect your own key. */
export const NoKeyOfYourOwn: Story = { args: { state: { kind: 'error', error: { kind: 'noKey' } } }, play: inState('error') };

/** The key cannot read this library. */
export const NoAccess: Story = { args: { state: { kind: 'error', error: { kind: 'noAccess' } } }, play: inState('error') };

/** The collection was deleted in Zotero: the file and its link stay. */
export const CollectionGone: Story = { args: { state: { kind: 'error', error: { kind: 'collectionGone', collection: 'Thesis' } } }, play: inState('error') };

/** The library is gone. */
export const LibraryGone: Story = { args: { state: { kind: 'error', error: { kind: 'libraryGone' } } }, play: inState('error') };

/** Zotero asks to wait: how long. */
export const ZoteroAsksToWait: Story = { args: { state: { kind: 'error', error: { kind: 'busy', retryAfterMs: 5 * 60_000 } } }, play: inState('error') };

/** Offline. */
export const Offline: Story = { args: { state: { kind: 'error', error: { kind: 'offline' } } }, play: inState('error') };

/** Unlink asks first, and says the file stays. */
export const ConfirmUnlink: Story = {
  args: { confirmUnlink: true },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement.ownerDocument.body).findByRole('alertdialog')).toBeVisible();
  },
};
