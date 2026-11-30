import type { CompileChoices } from '@core/application';
import { useT } from '@lib/i18n';
import { Button } from '@lib/ui';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Play } from 'lucide-react';
import { useState } from 'react';
import { expect, waitFor, within } from 'storybook/test';
import { withApp } from '../story-support';
import { CompileChoicesMenu } from './CompileChoicesMenu';

// The compile choices beside Recompile, in each state, closed and open.

interface Args {
  choices: CompileChoices;
  open: boolean;
}

function Harness({ choices: initial, open }: Args) {
  const t = useT('editor');
  const [choices, setChoices] = useState(initial);
  return (
    <div className="flex h-[480px] items-start justify-end gap-1 p-4">
      <Button size="sm">
        <Play aria-hidden />
        {t('recompile')}
      </Button>
      <CompileChoicesMenu choices={choices} onChange={(patch) => setChoices((c) => ({ ...c, ...patch }))} defaultOpen={open} />
    </div>
  );
}

const meta = {
  title: 'App/Compile options',
  tags: ['feature'],
  decorators: [withApp({ router: false })],
  render: (args: Args) => <Harness {...args} />,
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;

const menuShown = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const menu = await within(canvasElement.ownerDocument.body).findByRole('menu');
  await waitFor(() => expect(menu).toBeVisible());
};

/** Both off (the default): the trigger is plain. */
export const DefaultClosed: Story = { args: { choices: { stopOnFirstError: false, draft: false }, open: false } };

/** The menu open with both off. */
export const DefaultOpen: Story = { args: { choices: { stopOnFirstError: false, draft: false }, open: true }, play: menuShown };

/** Stop at the first error on: the trigger carries a dot and says "changed". */
export const StopOnFirstError: Story = { args: { choices: { stopOnFirstError: true, draft: false }, open: true }, play: menuShown };

/** Draft mode on. */
export const Draft: Story = { args: { choices: { stopOnFirstError: false, draft: true }, open: true }, play: menuShown };

/** Both on, menu closed: the trigger still shows they are changed. */
export const BothOnClosed: Story = {
  args: { choices: { stopOnFirstError: true, draft: true }, open: false },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-slot="compile-choices"]')).toHaveAttribute('data-draft', 'true');
  },
};
