import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { withApp } from '../story-support';
import type { MathStatus } from './math';
import { MathNoteView } from './MathNote';

// The formulas' quiet notes at the foot of the editor (M4h): while MathJax loads, and when it
// could not be loaded (formulas stay source). Shown without the usual delay.

interface Args {
  status: MathStatus;
  onRetry: () => void;
}

const meta = {
  title: 'App/Visual editing/Formula notes',
  tags: ['feature'],
  decorators: [withApp({ router: false })],
  args: { status: 'loading', onRetry: fn() },
  render: ({ status, onRetry }: Args) => (
    <div className="relative h-40 w-[640px] border bg-background">
      <MathNoteView status={status} active onRetry={onRetry} delayMs={0} />
    </div>
  ),
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;

/** MathJax is being fetched: a small note. */
export const Loading: Story = {
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-slot="math-note"][data-kind="loading"]')).not.toBeNull();
  },
};

/** It could not be loaded: formulas stay source; "Try again", and a way to hide the note. */
export const Failed: Story = {
  args: { status: 'failed' },
  play: async ({ canvasElement, args }) => {
    const retry = canvasElement.querySelector<HTMLElement>('[data-slot="math-note-retry"]');
    if (!retry) throw new Error('no retry');
    await userEvent.click(retry);
    await expect(args.onRetry).toHaveBeenCalledTimes(1);
  },
};

/** Loaded: nothing is said. */
export const Ready: Story = {
  args: { status: 'ready' },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-slot="math-note"]')).toBeNull();
  },
};
