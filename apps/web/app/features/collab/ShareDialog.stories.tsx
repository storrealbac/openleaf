import type { SharePerson } from '@core/application';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { STORY_ACCOUNT, withApp } from '../story-support';
import { ShareDialogView, type ShareDialogViewProps } from './ShareDialog';

const noop = () => {};

const PEOPLE: SharePerson[] = [
  { id: 'perm-owner', email: STORY_ACCOUNT.email, name: STORY_ACCOUNT.name, role: 'owner' },
  { id: 'perm-bob', email: 'bob@example.test', name: 'Bob Babbage', role: 'editor' },
  { id: 'perm-cy', email: 'cy.young-whitlock@example.test', name: 'Cy Young-Whitlock', role: 'viewer' },
  // Invited, has not opened Drive yet: Google knows only the address.
  { id: 'perm-dee', email: 'dee@example.test', name: null, role: 'viewer' },
];

const BASE: ShareDialogViewProps = {
  open: true,
  onOpenChange: noop,
  name: 'Notes on Quokkas',
  stage: 'ready',
  people: PEOPLE,
  me: STORY_ACCOUNT.email,
  canManage: true,
  link: 'https://openleaf.example/join#1AbCdEfGhIjKlMnOpQrStUvWxYz012345',
  email: '',
  onEmailChange: noop,
  inviteRole: 'editor',
  onInviteRoleChange: noop,
  inviting: false,
  busyPerson: null,
  error: null,
  copied: false,
  saving: false,
  confirmRemove: null,
  onSaveToDrive: noop,
  onSignIn: noop,
  onPrepareSignIn: noop,
  onRetry: noop,
  onInvite: (e) => e.preventDefault(),
  onRoleChange: noop,
  onAskRemove: noop,
  onConfirmRemove: noop,
  onCancelRemove: noop,
  onCopyLink: noop,
};

const meta = {
  title: 'App/Share dialog',
  component: ShareDialogView,
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
  args: BASE,
} satisfies Meta<typeof ShareDialogView>;
export default meta;
type Story = StoryObj<typeof meta>;

const dialogShows = (stage: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog');
  await expect(dialog).toHaveAttribute('data-stage', stage);
};

/** A project only in this browser: save it to Google Drive first. */
export const NotInDrive: Story = { args: { stage: 'not-in-drive', link: null }, play: dialogShows('not-in-drive') };

/** Saving it to Drive from the dialog. */
export const SavingToDrive: Story = { args: { stage: 'not-in-drive', link: null, saving: true }, play: dialogShows('not-in-drive') };

/** Signed out: sign in from the click. */
export const SignedOut: Story = { args: { stage: 'signed-out', link: null }, play: dialogShows('signed-out') };

/** The browser is offline: said at once, with a retry; nothing spins. */
export const Offline: Story = { args: { stage: 'offline', link: null }, play: dialogShows('offline') };

/** The list is loading. */
export const Loading: Story = { args: { people: 'loading' }, play: dialogShows('ready') };

/** The owner, an editor, a viewer and an invited address: roles to change, people to remove, the link to copy. */
export const People: Story = { args: {}, play: dialogShows('ready') };

/** An invitation on its way. */
export const Inviting: Story = { args: { email: 'eli.ng@example.test', inviteRole: 'viewer', inviting: true }, play: dialogShows('ready') };

/** A change failed: the reason, and the dialog stays usable. */
export const ChangeFailed: Story = { args: { error: { kind: 'denied', message: '' } }, play: dialogShows('ready') };

/** The list could not be loaded: the reason and a retry. */
export const LoadFailed: Story = { args: { people: null, error: { kind: 'network', message: '' } }, play: dialogShows('ready') };

/** The link was copied: said in the dialog too, for screen readers. */
export const LinkCopied: Story = { args: { copied: true }, play: dialogShows('ready') };

/** Removing a person asks first, naming them, and says the link stops working for them. */
export const ConfirmRemoval: Story = {
  args: { confirmRemove: PEOPLE[1] ?? null },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement.ownerDocument.body).findByRole('alertdialog')).toBeVisible();
  },
};

/** A viewer sees who has access, and that only the owner and editors can change it. */
export const AsViewer: Story = {
  args: { canManage: false, me: 'cy.young-whitlock@example.test' },
  play: dialogShows('ready'),
};
