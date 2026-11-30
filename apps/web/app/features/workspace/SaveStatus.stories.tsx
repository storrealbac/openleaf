import type { SaveState, SyncState } from '@core/application';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { withApp } from '../story-support';
import { StatusLine } from './SaveIndicator';
import { SyncBannerView } from './SyncBanner';

interface Args {
  save: SaveState;
  sync: SyncState;
}

const SAVED: SaveState = { status: 'saved' };
const noop = () => {};

/**
 * The workspace's one save status, in a top bar as narrow as the workspace's
 * left part, with the banner the state calls for under it (none for most).
 */
function StatusBar({ save, sync }: Args) {
  return (
    <div className="flex w-full max-w-xl flex-col border-b">
      <div className="flex h-11 items-center gap-1 border-b px-2">
        <span className="h-7 max-w-64 min-w-0 truncate rounded-md px-2 text-sm leading-7 font-medium">Notes on Quokkas</span>
        <StatusLine save={save} sync={sync} />
      </div>
      <SyncBannerView sync={sync} onSignIn={noop} onSaveAsNew={noop} onKeepLocal={noop} onRetry={noop} />
    </div>
  );
}

const meta = {
  title: 'App/Save status',
  component: StatusBar,
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
} satisfies Meta<typeof StatusBar>;
export default meta;
type Story = StoryObj<typeof meta>;

const shows = (status: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await waitFor(() => expect(canvasElement.querySelector('[data-slot="save-state"]')?.getAttribute('data-sync')).toBe(status));
};

/** A project only in this browser (also every project when Drive is not configured). */
export const LocalOnly: Story = { args: { save: SAVED, sync: { status: 'local-only' } }, play: shows('local-only') };

export const Synced: Story = { args: { save: SAVED, sync: { status: 'synced', at: 0 } }, play: shows('synced') };

/** Saved here; the upload follows a few seconds after the last change. */
export const Pending: Story = { args: { save: SAVED, sync: { status: 'pending' } }, play: shows('pending') };

export const Syncing: Story = { args: { save: SAVED, sync: { status: 'syncing' } }, play: shows('syncing') };

/** The token ended or Google refused it: the banner asks to sign in. */
export const NeedsSignIn: Story = { args: { save: SAVED, sync: { status: 'needs-sign-in' } }, play: shows('needs-sign-in') };

export const Offline: Story = { args: { save: SAVED, sync: { status: 'offline' } }, play: shows('offline') };

export const DriveFull: Story = {
  args: { save: SAVED, sync: { status: 'error', reason: 'remote-full', message: 'update: the storage is full' } },
  play: shows('error'),
};

/** The Drive file was deleted or access removed: save as a new file, or keep it here only. */
export const NoLongerInDrive: Story = {
  args: { save: SAVED, sync: { status: 'error', reason: 'remote-gone', message: 'download: the file is in the Google Drive trash' } },
  play: shows('error'),
};

export const OtherError: Story = {
  args: { save: SAVED, sync: { status: 'error', reason: 'other', message: 'the remote file kept changing during 3 merge rounds' } },
  play: shows('error'),
};

/** Local saving comes first: a change not saved in this browser is not in Drive either. */
export const UnsavedWhileLinked: Story = { args: { save: { status: 'unsaved' }, sync: { status: 'pending' } }, play: shows('pending') };

/** The browser refused to save: said first, even for a project in Drive. */
export const BrowserFullWhileLinked: Story = {
  args: { save: { status: 'error', reason: 'storage-full', message: 'QuotaExceededError' }, sync: { status: 'pending' } },
  play: shows('pending'),
};
