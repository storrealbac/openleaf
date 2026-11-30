import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { withApp } from '../story-support';
import { DEFAULT_BIB_PATH } from './model';
import { NewFromZoteroDialogView, type NewFromZoteroDialogViewProps } from './NewFromZoteroDialog';
import { MANY_WARNINGS, NO_WARNINGS, STORY_COLLECTIONS, STORY_LIBRARIES, STORY_ZOTERO_ACCOUNT } from './story-data';

const noop = () => {};

const BASE: NewFromZoteroDialogViewProps = {
  open: true,
  onOpenChange: noop,
  stage: 'choose',
  account: STORY_ZOTERO_ACCOUNT,
  connecting: false,
  forgetting: false,
  keyError: null,
  remember: false,
  onRememberChange: noop,
  onConnect: () => Promise.resolve(false),
  onInvalidKey: noop,
  onClearKeyError: noop,
  onForget: noop,
  libraries: STORY_LIBRARIES,
  librariesError: null,
  libraryId: 'user:1001',
  onLibraryChange: noop,
  collections: STORY_COLLECTIONS,
  collectionsError: null,
  collectionId: 'THESIS23',
  onCollectionChange: noop,
  format: 'bibtex',
  onFormatChange: noop,
  path: DEFAULT_BIB_PATH,
  onPathChange: noop,
  pathProblem: null,
  error: null,
  cancelled: false,
  progress: null,
  result: null,
  confirmReplace: null,
  onConfirmReplace: noop,
  onCancelReplace: noop,
  onSubmit: (e) => e.preventDefault(),
  onCancelFetch: noop,
  onRetry: noop,
  onOpenFile: noop,
};

const meta = {
  title: 'App/New file from Zotero',
  component: NewFromZoteroDialogView,
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
  args: BASE,
} satisfies Meta<typeof NewFromZoteroDialogView>;
export default meta;
type Story = StoryObj<typeof meta>;

const shows = (stage: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog');
  await expect(dialog).toHaveAttribute('data-stage', stage);
};

const failed = (kind: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog');
  await expect(within(dialog).getByRole('alert')).toHaveAttribute('data-kind', kind);
};

/** Not connected yet: the key form comes first, in the same dialog. */
export const NotConnected: Story = { args: { stage: 'connect', account: null }, play: shows('connect') };

/** A wrong key, from this dialog. */
export const WrongKey: Story = { args: { stage: 'connect', account: null, keyError: { kind: 'wrongKey' } }, play: failed('wrongKey') };

/** The libraries the key can read are on their way. */
export const LoadingLibraries: Story = { args: { libraries: 'loading', libraryId: null, collections: null, collectionId: null }, play: shows('choose') };

/** A collection of the user's own library ("My library"), with the format and the file name. */
export const ChooseCollection: Story = { play: shows('choose') };

/** The collection list: nested collections indented under their parents, and the whole library first. */
export const NestedCollections: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = await body.findByRole('dialog');
    const comboboxes = within(dialog).getAllByRole('combobox');
    const collection = comboboxes[1];
    if (!collection) throw new Error('no collection select');
    await userEvent.click(collection);
    await waitFor(() => expect(body.getAllByRole('option').length).toBe(STORY_COLLECTIONS.length + 1));
  },
};

/** The libraries: "My library", then the groups by name. */
export const LibraryList: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = await body.findByRole('dialog');
    const library = within(dialog).getAllByRole('combobox')[0];
    if (!library) throw new Error('no library select');
    await userEvent.click(library);
    await waitFor(() => expect(body.getAllByRole('option').length).toBe(STORY_LIBRARIES.length));
  },
};

/** A group the key cannot read: said before anything is fetched, and Fetch waits for a library it can read. */
export const GroupWithoutAccess: Story = {
  args: { libraryId: 'group:13', collections: null, collectionsError: { kind: 'noAccess' }, collectionId: null },
  play: failed('noAccess'),
};

/** The libraries could not be listed: why, and a retry. */
export const LibrariesFailed: Story = { args: { libraries: null, librariesError: { kind: 'network' }, libraryId: null, collections: null, collectionId: null }, play: failed('network') };

/** The file name must end in .bib. */
export const BadFileName: Story = { args: { path: 'references.txt', pathProblem: { problem: 'invalid' } }, play: shows('choose') };

/** A file is already at that name: replace it? Asked inside the dialog. */
export const ConfirmReplace: Story = {
  args: { confirmReplace: DEFAULT_BIB_PATH },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement.ownerDocument.body).findByRole('alertdialog')).toBeVisible();
  },
};

/** 2,500 entries arriving in pages: a count that moves, and Cancel. The dialog cannot be closed by accident. */
export const Fetching: Story = { args: { stage: 'fetching', progress: { done: 1200, total: 2500 } }, play: shows('fetching') };

/** The first page has not answered yet: no total. */
export const FetchingStarted: Story = { args: { stage: 'fetching', progress: { done: 0, total: null } }, play: shows('fetching') };

/** Cancelled: back to the choice, and nothing was written. */
export const Cancelled: Story = { args: { cancelled: true }, play: shows('choose') };

/** Linked, with the warnings about keys: duplicates (cut with a count), a pair that differs by case, keys that look generated. */
export const LinkedWithWarnings: Story = {
  args: { stage: 'done', result: { path: DEFAULT_BIB_PATH, entries: 2500, keys: MANY_WARNINGS, source: 'Analytical Engine reading group › Plans' } },
  play: shows('done'),
};

/** Linked, nothing to warn about. */
export const Linked: Story = {
  args: { stage: 'done', result: { path: 'bib/engines.bib', entries: 1, keys: NO_WARNINGS, source: 'Analytical Engine reading group' } },
  play: shows('done'),
};

/** The key cannot read the chosen library (a collaborator's group, access removed). */
export const NoAccess: Story = { args: { error: { kind: 'noAccess' } }, play: failed('noAccess') };

/** The collection was deleted in Zotero meanwhile. */
export const CollectionGone: Story = { args: { error: { kind: 'collectionGone', collection: 'Thesis' } }, play: failed('collectionGone') };

/** Zotero asks to wait longer than the app sits out: how long. */
export const ZoteroAsksToWait: Story = { args: { error: { kind: 'busy', retryAfterMs: 45_000 } }, play: failed('busy') };

/** Offline. */
export const Offline: Story = { args: { error: { kind: 'offline' } }, play: failed('offline') };

/** Zotero cannot be reached. */
export const ZoteroUnreachable: Story = { args: { error: { kind: 'network' } }, play: failed('network') };
