import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { withApp } from '../story-support';
import { STORY_ZOTERO_ACCOUNT } from './story-data';
import { ZoteroAccountDialogView, type ZoteroAccountDialogViewProps } from './ZoteroAccountDialog';

const noop = () => {};

const BASE: ZoteroAccountDialogViewProps = {
  open: true,
  onOpenChange: noop,
  account: null,
  connecting: false,
  forgetting: false,
  error: null,
  remember: false,
  onRememberChange: noop,
  onConnect: () => Promise.resolve(false),
  onInvalid: noop,
  onClearError: noop,
  onForget: noop,
};

const meta = {
  title: 'App/Zotero account',
  component: ZoteroAccountDialogView,
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
  args: BASE,
} satisfies Meta<typeof ZoteroAccountDialogView>;
export default meta;
type Story = StoryObj<typeof meta>;

const shows = (status: string, check?: (dialog: HTMLElement) => Promise<void>) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog');
  await expect(dialog).toHaveAttribute('data-status', status);
  await check?.(dialog);
};

/**
 * Not connected: what a read-only key is, the link to Zotero's key page (a new
 * tab), the boxes to tick named in words, the key in a password field, and
 * "Remember on this device" off.
 */
export const NotConnected: Story = {
  play: shows('not-connected', async (dialog) => {
    const d = within(dialog);
    const link = d.getByRole('link');
    await expect(link).toHaveAttribute('href', 'https://www.zotero.org/settings/keys/new');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    const field = dialog.querySelector('input[autocomplete="off"]');
    await expect(field).toHaveAttribute('type', 'password');
    await expect(d.getByRole('switch')).not.toBeChecked();
  }),
};

/** Remember on this device, turned on by the user. */
export const RememberOn: Story = { args: { remember: true }, play: shows('not-connected') };

/** The key is being checked: nothing can be changed, and the dialog cannot be closed by accident. */
export const Connecting: Story = { args: { connecting: true }, play: shows('connecting') };

/** Zotero refused the key: said in words, with what to do; the form stays usable. */
export const WrongKey: Story = { args: { error: { kind: 'wrongKey' } }, play: shows('not-connected') };

/** What was pasted is not shaped like a key: said before anything is sent. */
export const NotAKey: Story = { args: { error: { kind: 'keyShape' } }, play: shows('not-connected') };

/** Zotero cannot be reached. */
export const ZoteroUnreachable: Story = { args: { error: { kind: 'network' } }, play: shows('not-connected') };

/** Offline. */
export const Offline: Story = { args: { error: { kind: 'offline' } }, play: shows('not-connected') };

/** Zotero asked to wait: how long, in words. */
export const ZoteroAsksToWait: Story = { args: { error: { kind: 'busy', retryAfterMs: 150_000 } }, play: shows('not-connected') };

/** Connected: who, what the key can read, and "Forget key". */
export const Connected: Story = { args: { account: STORY_ZOTERO_ACCOUNT }, play: shows('connected') };

/** A key that reads the groups but not the user's own library. */
export const ConnectedGroupsOnly: Story = {
  args: { account: { ...STORY_ZOTERO_ACCOUNT, libraryAccess: false, groupAccess: 'all' } },
  play: shows('connected'),
};

/** Forgetting the key. */
export const Forgetting: Story = { args: { account: STORY_ZOTERO_ACCOUNT, forgetting: true }, play: shows('connected') };
