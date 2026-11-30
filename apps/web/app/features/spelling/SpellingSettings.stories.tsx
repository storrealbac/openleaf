import type { SpellLanguage, SpellingState } from '@core/application';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, waitFor, within } from 'storybook/test';
import { EditorSettingsDialog, type EditorSettingsFocus } from '../editor-aids/EditorSettingsDialog';
import { DEFAULT_EDITOR_SETTINGS } from '../editor-aids/settings';
import { withApp } from '../story-support';

// The spell check in the editor settings (M4f): the switch (this device's), the project's
// language (an editor changes it; a viewer sees it and why it cannot), "My words" (this
// device's), and where the spell check stands: off, loading, ready, unavailable.

const WORDS = ['Kubernetes', 'arXiv', 'Rottnest', 'quokka', 'Schrödinger', 'Überraschungsei', 'électrophorèse', 'microservices', 'TensorFlow', 'nocturnality'];

interface Args {
  enabled: boolean;
  state: SpellingState;
  viewer?: boolean;
  words?: readonly string[];
  focus?: EditorSettingsFocus;
}

function Harness({ enabled: initialEnabled, state: initialState, viewer = false, words: initialWords = [], focus }: Args) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [language, setLanguage] = useState<SpellLanguage>(initialState.language);
  const [words, setWords] = useState(initialWords);
  const state = { ...initialState, language };
  return (
    <EditorSettingsDialog
      open
      onOpenChange={() => undefined}
      settings={{ ...DEFAULT_EDITOR_SETTINGS, spellCheck: enabled }}
      onChange={(patch) => {
        if (patch.spellCheck !== undefined) setEnabled(patch.spellCheck);
      }}
      mac={false}
      focus={focus ?? null}
      spelling={{
        state,
        onLanguageChange: viewer ? null : setLanguage,
        words,
        onRemoveWord: (word) => setWords((list) => list.filter((w) => w !== word)),
        onRetry: () => undefined,
        licensesHref: '/licenses',
      }}
    />
  );
}

const meta = {
  title: 'App/Spell check settings',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
  render: (args: Args) => <Harness {...args} />,
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;

const ready = (language: SpellLanguage = 'en-US'): SpellingState => ({ status: 'ready', language, progress: null });

async function section(canvasElement: HTMLElement): Promise<HTMLElement> {
  const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog');
  await expect(dialog).toBeVisible();
  const part = dialog.querySelector<HTMLElement>('[data-slot="spellcheck-settings"]');
  if (!part) throw new Error('no spell check settings');
  return part;
}

/** On and ready, in the project's language; no words of my own yet. */
export const On: Story = {
  args: { enabled: true, state: ready() },
  play: async ({ canvasElement }) => {
    const part = await section(canvasElement);
    await expect(part).toHaveAttribute('data-status', 'ready');
    await expect(part.querySelector('[data-slot="spell-check"]')).toHaveAttribute('aria-checked', 'true');
    await expect(part.querySelector('[data-slot="my-words-empty"]')).not.toBeNull();
  },
};

/** Switched off in this browser: nothing is loaded; the language and the words are still shown. */
export const Off: Story = {
  args: { enabled: false, state: { status: 'off', language: 'en-US', progress: null } },
  play: async ({ canvasElement }) => {
    const part = await section(canvasElement);
    await expect(part.querySelector('[data-slot="spell-check"]')).toHaveAttribute('aria-checked', 'false');
  },
};

/** The dictionary is loading, 38% of it so far. */
export const Loading: Story = {
  args: { enabled: true, state: { status: 'loading', language: 'de', progress: { loaded: 425_000, total: 1_118_194 } } },
  play: async ({ canvasElement }) => {
    const part = await section(canvasElement);
    await expect(part).toHaveAttribute('data-status', 'loading');
  },
};

/** It could not be loaded (no WebAssembly, a failed download): said once, with "Try again". */
export const Unavailable: Story = {
  args: { enabled: true, state: { status: 'unavailable', language: 'fr', progress: null } },
  play: async ({ canvasElement }) => {
    const part = await section(canvasElement);
    await expect(part.querySelector('[data-slot="spellcheck-retry"]')).not.toBeNull();
  },
};

/** "My words" with words, some long or accented, scrolled in their own box; the dialog opened at them. */
export const MyWords: Story = {
  args: { enabled: true, state: ready('en-GB'), words: WORDS, focus: 'myWords' },
  play: async ({ canvasElement }) => {
    const part = await section(canvasElement);
    await expect(part.querySelectorAll('[data-slot="my-words-list"] li')).toHaveLength(WORDS.length);
  },
};

/** An editor of the project: the language can be changed (for everyone); the dialog opened at it. */
export const LanguageForAnEditor: Story = {
  args: { enabled: true, state: ready('es'), focus: 'spellLanguage' },
  play: async ({ canvasElement }) => {
    const part = await section(canvasElement);
    const select = part.querySelector('[data-slot="spell-language"]');
    await expect(select).not.toHaveAttribute('data-disabled');
    // The focus is given after the section is drawn.
    await waitFor(() => expect(select).toHaveFocus());
  },
};

/** A viewer of the project: sees the language and why they cannot change it. */
export const LanguageForAViewer: Story = {
  args: { enabled: true, state: ready('de'), viewer: true, words: WORDS.slice(0, 3) },
  play: async ({ canvasElement }) => {
    const part = await section(canvasElement);
    await expect(part.querySelector('[data-slot="spell-language"]')).toHaveAttribute('data-disabled');
  },
};
