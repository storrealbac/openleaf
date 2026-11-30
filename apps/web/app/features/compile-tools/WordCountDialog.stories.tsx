import type { WordCount } from '@core/application';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { withApp } from '../story-support';
import { WordCountDialog } from './WordCountDialog';

// The word count dialog: a small project, 200 files, missing \input files, and a
// project with no main file to count from.

const count = (perFile: [string, number][], rest: Partial<WordCount> = {}): WordCount => {
  const words = perFile.reduce((n, [, w]) => n + w, 0);
  return { words, headers: 14, captions: 23, inlineMath: 9, displayMath: 3, perFile: new Map(perFile), missing: [], ...rest };
};

const SMALL = count([
  ['main.tex', 412],
  ['chapters/habitat.tex', 1_286],
  ['chapters/diet.tex', 2_043],
]);

const MANY = count(
  [['thesis.tex', 318], ...Array.from({ length: 199 }, (_, i): [string, number] => [`chapters/part-${String(Math.floor(i / 20) + 1).padStart(2, '0')}/section-${String(i + 1).padStart(3, '0')}.tex`, 150 + ((i * 7919) % 2400)])],
  { headers: 1_204, captions: 3_810, inlineMath: 2_731, displayMath: 912 },
);

const MISSING = count(
  [
    ['main.tex', 387],
    ['chapters/habitat.tex', 1_286],
  ],
  { missing: ['chapters/diet.tex', 'appendix/a-very-long-folder-name/with-a-long-file-name-that-has-to-wrap.tex'] },
);

const EMPTY: WordCount = { words: 0, headers: 0, captions: 0, inlineMath: 0, displayMath: 0, perFile: new Map(), missing: [] };

const meta = {
  title: 'App/Word count',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
  render: (args: { count: WordCount }) => <WordCountDialog count={args.count} onOpenChange={() => undefined} />,
} satisfies Meta<{ count: WordCount }>;
export default meta;
type Story = StoryObj<typeof meta>;

const dialogShown = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await expect(await within(canvasElement.ownerDocument.body).findByRole('dialog')).toBeVisible();
};

/** Three files: the totals and each file's words. */
export const SmallProject: Story = { args: { count: SMALL }, play: dialogShown };

/** A thesis of 200 files: the list scrolls inside the dialog, and the numbers are in the language's format. */
export const TwoHundredFiles: Story = { args: { count: MANY }, play: dialogShown };

/** Two files named by \input are not in the project: named below the list. */
export const MissingFiles: Story = { args: { count: MISSING }, play: dialogShown };

/** No main file: nothing to count. */
export const EmptyProject: Story = { args: { count: EMPTY }, play: dialogShown };
