import type { CollabPeer } from '@core/application';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { withApp } from '../story-support';
import { PeoplePresent } from './PeoplePresent';

const BOB: CollabPeer = { id: 'p-bob', name: 'Bob Babbage', color: '#1c7ed6', role: 'editor', path: 'main.tex' };
const CY: CollabPeer = { id: 'p-cy', name: 'Cy Young', color: '#2b8a3e', role: 'viewer', path: 'chapters/habitat.tex' };
const DEE: CollabPeer = { id: 'p-dee', name: 'Dorothea Featherstonehaugh-Montgomery', color: '#ae3ec9', role: 'editor', path: null };
const MANY: CollabPeer[] = [
  BOB,
  CY,
  DEE,
  { id: 'p-eli', name: 'Eli Ng', color: '#d9480f', role: 'editor', path: 'main.tex' },
  { id: 'p-fay', name: 'Fay Okafor', color: '#1c7ed6', role: 'viewer', path: 'main.tex' },
  // A name that came from another browser with direction marks in it: shown as plain text, the marks dropped.
  { id: 'p-gil', name: '‮Gil‬ <b>Ortega</b>', color: 'red; background: url(x)', role: 'editor', path: 'refs.bib' },
];

/** The avatars at the end of a top bar, as in the workspace. */
function Bar({ peers }: { peers: readonly CollabPeer[] }) {
  return (
    <div className="flex h-11 w-full max-w-xl items-center justify-end gap-1 border-b px-2">
      <PeoplePresent peers={peers} onOpenFile={() => {}} />
    </div>
  );
}

const meta = {
  title: 'App/People present',
  component: Bar,
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
} satisfies Meta<typeof Bar>;
export default meta;
type Story = StoryObj<typeof meta>;

const trigger = (canvasElement: HTMLElement) => within(canvasElement).getByRole('button');

export const One: Story = {
  args: { peers: [BOB] },
  play: async ({ canvasElement }) => {
    await expect(trigger(canvasElement)).toHaveAttribute('data-count', '1');
  },
};

export const Three: Story = { args: { peers: [BOB, CY, DEE] } };

/** Six people: two avatars and "+4"; the name lists all six. */
export const Many: Story = {
  args: { peers: MANY },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-slot="people-more"]')).not.toBeNull();
  },
};

/** The list: each person's name, role (in words and with an icon) and file. */
export const ManyListOpen: Story = {
  args: { peers: MANY },
  play: async ({ canvasElement }) => {
    await userEvent.click(trigger(canvasElement));
    await expect(await within(canvasElement.ownerDocument.body).findByRole('menu')).toBeVisible();
  },
};
