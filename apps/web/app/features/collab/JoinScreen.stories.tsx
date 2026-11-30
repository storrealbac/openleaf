import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { fakeServices } from '../../composition/selftest';
import type { Services } from '../../composition/services';
import { STORY_ACCOUNT, STORY_NOW, storyDrive, withApp } from '../story-support';
import { JoinView, type JoinStage } from './JoinScreen';

const noop = () => {};

/** A header with Drive configured, signed in or not, as on the real page. */
async function header(signedIn: boolean): Promise<{ services: Services }> {
  return { services: fakeServices({ runs: [] }, () => STORY_NOW, storyDrive({ signedIn })) };
}

const meta = {
  title: 'App/Join',
  component: JoinView,
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ path: '/join' })],
  args: { stage: { status: 'opening' }, onSignIn: noop, onPrepareSignIn: noop, onApprove: noop, onRetry: noop },
} satisfies Meta<typeof JoinView>;
export default meta;
type Story = StoryObj<typeof meta>;

const story = (stage: JoinStage, signedIn = true): Story => ({
  args: { stage },
  loaders: [() => header(signedIn && stage.status !== 'signed-out')],
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('[data-slot="join"]')?.getAttribute('data-status')).toBe(stage.status));
  },
});

/** Someone opened a share link while signed out. */
export const SignedOut = story({ status: 'signed-out', signingIn: false });

/** Downloading the project from Drive. */
export const Opening = story({ status: 'opening' });

/** The file is shared with this account but not approved for the app yet: one choice in Google's window. */
export const NeedsApproval = story({ status: 'needs-approval', cancelled: false, busy: false });

/** The user closed Google's window without choosing the file. */
export const ApprovalCancelled = story({ status: 'needs-approval', cancelled: true, busy: false });

/** Google's chooser could not load here: open it from Google Drive with "Open with". */
export const ChooserUnavailable = story({ status: 'chooser-unavailable' });

/** Not shared with this account, or gone. */
export const NotFound = story({ status: 'not-found', email: STORY_ACCOUNT.email });

/** Drive could not be reached. */
export const Failed = story({ status: 'failed' });

/** Opened: on the way to the project. */
export const Opened = story({ status: 'opened' });

/** A link without a file id. */
export const InvalidLink = story({ status: 'invalid' });
