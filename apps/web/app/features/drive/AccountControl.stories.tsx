import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { fakeServices } from '../../composition/selftest';
import type { Services } from '../../composition/services';
import { AppHeader } from '../settings/AppHeader';
import { STORY_NOW, storyDrive, withApp } from '../story-support';

/** The header of the projects page with a Google account in the given state. */
async function header(state: 'signed-out' | 'signing-in' | 'signed-in' | 'expired'): Promise<{ services: Services }> {
  const drive = storyDrive({ signedIn: state === 'signed-in' || state === 'expired' });
  if (state === 'expired') drive.auth.expire();
  if (state === 'signing-in') {
    // The window stays open for the whole story.
    drive.auth.holdNextSignIn();
    drive.auth.signIn().catch(() => {});
  }
  return { services: fakeServices({ runs: [] }, () => STORY_NOW, drive) };
}

const account = (canvasElement: HTMLElement) => canvasElement.ownerDocument.querySelector<HTMLElement>('[data-slot="account"]');

const meta = {
  title: 'App/Google account',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ path: '/projects' })],
  render: () => <AppHeader />,
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** Drive configured, nobody signed in: one button. */
export const SignedOut: Story = {
  loaders: [() => header('signed-out')],
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(account(canvasElement)?.dataset['status']).toBe('signed-out'));
  },
};

/** The Google window is open. */
export const SigningIn: Story = {
  loaders: [() => header('signing-in')],
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(account(canvasElement)?.dataset['status']).toBe('signing-in'));
  },
};

/** Signed in: the account's address (cut when long). */
export const SignedIn: Story = {
  loaders: [() => header('signed-in')],
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(account(canvasElement)?.dataset['status']).toBe('signed-in'));
  },
};

/** The menu of a signed-in account: who, and sign out. */
export const SignedInMenu: Story = {
  loaders: [() => header('signed-in')],
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(account(canvasElement)).not.toBeNull());
    await userEvent.click(account(canvasElement) ?? canvasElement);
    await expect(await within(canvasElement.ownerDocument.body).findByRole('menu')).toBeVisible();
  },
};

/** The token ran out: the address with a warning, and the menu offers to sign in again. */
export const Expired: Story = {
  loaders: [() => header('expired')],
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(account(canvasElement)?.dataset['status']).toBe('expired'));
    await userEvent.click(account(canvasElement) ?? canvasElement);
    await expect(await within(canvasElement.ownerDocument.body).findByRole('menu')).toBeVisible();
  },
};
