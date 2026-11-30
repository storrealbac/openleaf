import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { withApp } from '../story-support';
import { ChatButton } from './ChatButton';

// The top bar's chat toggle (M4i): this device's unread count on it and in its name.
// Every story runs in four languages: the checks use the slot and the number, not words.

interface Args {
  open: boolean;
  unread: number;
}

const meta = {
  title: 'App/Chat button',
  tags: ['feature'],
  parameters: { layout: 'padded' },
  decorators: [withApp({ router: false })],
  render: (args: Args) => (
    <div className="flex h-11 items-center gap-1 border-b bg-background px-2">
      <ChatButton open={args.open} unread={args.unread} onClick={() => undefined} />
    </div>
  ),
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;

function button(el: HTMLElement): HTMLElement {
  const found = el.querySelector<HTMLElement>('[data-slot="chat-open"]');
  if (!found) throw new Error('no chat button');
  return found;
}
const badge = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-slot="chat-unread"]');

/** Nothing unread: no badge, no number in the name. */
export const NothingUnread: Story = {
  args: { open: false, unread: 0 },
  play: async ({ canvasElement }) => {
    await expect(button(canvasElement)).toHaveAttribute('aria-pressed', 'false');
    await expect(button(canvasElement)).toHaveAccessibleName(/^\D+$/);
    await expect(badge(canvasElement)).toBeNull();
  },
};

/** Three unread messages: on the badge and in the name. */
export const ThreeUnread: Story = {
  args: { open: false, unread: 3 },
  play: async ({ canvasElement }) => {
    await expect(button(canvasElement)).toHaveAccessibleName(/\b3\b/);
    await expect(button(canvasElement)).toHaveAttribute('data-unread', '3');
    await expect(badge(canvasElement)).toHaveTextContent('3');
  },
};

/** One unread message: the singular. */
export const OneUnread: Story = {
  args: { open: false, unread: 1 },
  play: async ({ canvasElement }) => {
    await expect(button(canvasElement)).toHaveAccessibleName(/\b1\b/);
  },
};

/** Many: the badge says 99+, the name the number. */
export const ManyUnread: Story = {
  args: { open: false, unread: 150 },
  play: async ({ canvasElement }) => {
    // The name says what the badge shows ("more than 99"), so the text on the button is part of its name.
    await expect(button(canvasElement)).toHaveAccessibleName(/\b99\b/);
    await expect(button(canvasElement)).not.toHaveAccessibleName(/150/);
    await expect(badge(canvasElement)).toHaveTextContent('99+');
  },
};

/** Pressed while the pane is shown. */
export const Open: Story = {
  args: { open: true, unread: 0 },
  play: async ({ canvasElement }) => {
    await expect(button(canvasElement)).toHaveAttribute('aria-pressed', 'true');
  },
};
