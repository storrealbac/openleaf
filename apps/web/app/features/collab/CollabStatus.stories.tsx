import type { CollabPeer, CollabState } from '@core/application';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { withApp } from '../story-support';
import { CollabBannerView, CollabStatusView } from './CollabStatus';

const STORY_PEERS: readonly CollabPeer[] = [
  { id: 'p-bob', name: 'Bob Babbage', color: '#1c7ed6', role: 'editor', path: 'main.tex' },
  { id: 'p-cy', name: 'Cy Young', color: '#2b8a3e', role: 'viewer', path: 'chapters/habitat.tex' },
];

/** The live session's line in a top bar as narrow as the workspace's left part, with the banner under it (only when access was lost). */
function StatusBar({ state }: { state: CollabState }) {
  return (
    <div className="flex w-full max-w-2xl flex-col border-b">
      <div className="flex h-11 items-center gap-1 border-b px-2">
        <span className="h-7 max-w-64 min-w-0 truncate rounded-md px-2 text-sm leading-7 font-medium">Notes on Quokkas</span>
        <CollabStatusView state={state} />
      </div>
      <CollabBannerView state={state} />
    </div>
  );
}

const meta = {
  title: 'App/Collaboration state',
  component: StatusBar,
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
} satisfies Meta<typeof StatusBar>;
export default meta;
type Story = StoryObj<typeof meta>;

const shows = (status: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await waitFor(() => expect(canvasElement.querySelector('[data-slot="collab-state"]')?.getAttribute('data-status')).toBe(status));
};

/** Sharing is off, or no relay is configured: nothing is shown. */
export const Off: Story = {
  args: { state: { status: 'off' } },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-slot="collab-state"]')).toBeNull();
  },
};

export const Connecting: Story = { args: { state: { status: 'connecting' } }, play: shows('connecting') };

/** In the room, nobody else there. */
export const LiveAlone: Story = { args: { state: { status: 'live', relaysOpen: 2, relayCount: 2, peers: [], saver: 'me' } }, play: shows('live') };

/** Live with two other people: their avatars follow the line. */
export const Live: Story = { args: { state: { status: 'live', relaysOpen: 2, relayCount: 2, peers: STORY_PEERS, saver: 'peer' } }, play: shows('live') };

/** No relay can be reached: working alone, reconnecting. */
export const Reconnecting: Story = { args: { state: { status: 'unreachable', reason: 'no-relay' } }, play: shows('unreachable') };

/** The room is full: working alone. */
export const RoomFull: Story = { args: { state: { status: 'unreachable', reason: 'room-full' } }, play: shows('unreachable') };

/** This account was removed: the line and a banner say so; the project stays here. */
export const AccessLost: Story = {
  args: { state: { status: 'access-lost' } },
  play: async (context) => {
    await shows('access-lost')(context);
    await expect(context.canvasElement.querySelector('[data-slot="collab-banner"]')).not.toBeNull();
  },
};
