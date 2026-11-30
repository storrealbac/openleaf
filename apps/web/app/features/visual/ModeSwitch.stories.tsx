import type { EditorMode } from '@lib/editor';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { withApp } from '../story-support';
import { ModeSwitch } from './ModeSwitch';

// The "Code | Visual" switch as it sits at the end of the editor's tab bar (M4h): each state,
// the keyboard, and a file that is not LaTeX (it stays in code, and the switch says why).

interface Args {
  mode: EditorMode;
  unavailable?: boolean;
  onChange: (mode: EditorMode) => void;
}

function Harness({ mode, unavailable, onChange }: Args) {
  const [now, setNow] = useState(mode);
  return (
    <div className="flex h-9 w-[640px] items-end gap-px border-b bg-muted/30 px-1">
      {/* Where the file tabs would be. */}
      <div className="flex h-8 items-center rounded-t-md border border-b-0 bg-background px-2 text-xs">{unavailable ? 'refs.bib' : 'main.tex'}</div>
      <span aria-hidden className="ms-auto" />
      <ModeSwitch
        mode={now}
        unavailable={unavailable ?? false}
        onChange={(m) => {
          setNow(m);
          onChange(m);
        }}
      />
    </div>
  );
}

const meta = {
  title: 'App/Visual editing/Mode switch',
  tags: ['feature'],
  decorators: [withApp({ router: false })],
  args: { mode: 'source', onChange: fn() },
  render: (args: Args) => <Harness {...args} />,
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;

const radio = (root: HTMLElement, mode: EditorMode) => root.querySelector<HTMLElement>(`[data-slot="editor-mode"] [role="radio"][data-mode="${mode}"]`);

/** Code, the default: "Code" is checked. */
export const Code: Story = {
  play: async ({ canvasElement }) => {
    await expect(radio(canvasElement, 'source')).toHaveAttribute('aria-checked', 'true');
    await expect(radio(canvasElement, 'visual')).toHaveAttribute('aria-checked', 'false');
    await expect(canvasElement.querySelector('[role="radiogroup"]')).toHaveAccessibleName();
  },
};

/** Visual chosen on this device. */
export const Visual: Story = {
  args: { mode: 'visual' },
  play: async ({ canvasElement }) => {
    await expect(radio(canvasElement, 'visual')).toHaveAttribute('aria-checked', 'true');
  },
};

/** One tab stop; the arrow key moves to the other mode and chooses it. */
export const Keyboard: Story = {
  play: async ({ canvasElement, args }) => {
    const code = radio(canvasElement, 'source');
    code?.focus();
    await userEvent.keyboard('{ArrowRight}');
    await expect(args.onChange).toHaveBeenCalledWith('visual');
    await waitFor(() => expect(radio(canvasElement, 'visual')).toHaveFocus());
    await expect(radio(canvasElement, 'visual')).toHaveAttribute('tabindex', '0');
    await expect(radio(canvasElement, 'source')).toHaveAttribute('tabindex', '-1');
  },
};

/** A .bib file: it stays in code, the switch cannot be changed, and says why in words. */
export const NotLatex: Story = {
  args: { mode: 'visual', unavailable: true },
  play: async ({ canvasElement, args }) => {
    const group = canvasElement.querySelector('[role="radiogroup"]');
    await expect(group).toHaveAccessibleDescription(/LaTeX/);
    await expect(radio(canvasElement, 'source')).toHaveAttribute('aria-checked', 'true');
    const visual = radio(canvasElement, 'visual');
    if (visual) await userEvent.click(visual);
    await expect(args.onChange).not.toHaveBeenCalled();
  },
};
