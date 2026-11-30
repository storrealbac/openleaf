import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, within } from 'storybook/test';
import { withApp } from '../story-support';
import { EditorSettingsDialog } from './EditorSettingsDialog';
import { DEFAULT_EDITOR_SETTINGS, type EditorSettings } from './settings';

// The editor settings of this device, in each key binding mode (Emacs with the app
// shortcuts it keeps inside the editor, Vim with none), and with every other choice
// away from its default. Keys are named as on Linux and Windows.

function Harness({ settings: initial }: { settings: EditorSettings }) {
  const [settings, setSettings] = useState(initial);
  return <EditorSettingsDialog open onOpenChange={() => undefined} settings={settings} onChange={(patch) => setSettings((s) => ({ ...s, ...patch }))} mac={false} />;
}

const meta = {
  title: 'App/Editor settings',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
  render: (args: { settings: EditorSettings }) => <Harness {...args} />,
} satisfies Meta<{ settings: EditorSettings }>;
export default meta;
type Story = StoryObj<typeof meta>;

const shown = (mode: string, collisions: number | null) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('data-key-bindings', mode);
  const list = dialog.querySelector('[data-slot="key-binding-collisions"]');
  if (collisions === null) await expect(list).toBeNull();
  else await expect(list).toHaveAttribute('data-count', String(collisions));
};

/** The defaults: standard keys, 14 px, wrapping and completion on. */
export const Standard: Story = { args: { settings: DEFAULT_EDITOR_SETTINGS }, play: shown('default', null) };

/** Vim: it keeps none of the app's shortcuts; Ctrl+B and Ctrl+I format only in insert mode (M4h), and it says so. */
export const Vim: Story = { args: { settings: { ...DEFAULT_EDITOR_SETTINGS, keyBindings: 'vim' } }, play: shown('vim', 2) };

/** Emacs: Ctrl+S, Ctrl+K, Ctrl+Shift+P and the bold key Ctrl+B do what Emacs does inside the editor; the palette and the toolbar still have their commands. */
export const Emacs: Story = { args: { settings: { ...DEFAULT_EDITOR_SETTINGS, keyBindings: 'emacs' } }, play: shown('emacs', 4) };

/** A large font, no wrapping, no completion while typing. */
export const EverythingChanged: Story = {
  args: { settings: { ...DEFAULT_EDITOR_SETTINGS, fontSize: 20, lineWrapping: false, completion: false } },
  play: async (context) => {
    await shown('default', null)(context);
    const dialog = await within(context.canvasElement.ownerDocument.body).findByRole('dialog');
    await expect(dialog.querySelector('[data-slot="line-wrapping"]')).toHaveAttribute('aria-checked', 'false');
    await expect(dialog.querySelector('[data-slot="completion"]')).toHaveAttribute('aria-checked', 'false');
  },
};
