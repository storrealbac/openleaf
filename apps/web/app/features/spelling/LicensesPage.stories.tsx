import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { withApp } from '../story-support';
import { licenseEntries, missingNotices } from './licenses';
import { LicensesPage } from './LicensesPage';

// The "Licenses" page (M4f, routes/licenses.tsx), with the very entries and notice texts the
// build prerenders: the spell check's engine, what is compiled into it, its dictionaries, and
// the Emacs key bindings. A notice still missing says so.

const ENTRIES = licenseEntries();

const meta = {
  title: 'App/Licenses',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
  render: () => <LicensesPage entries={ENTRIES} missing={missingNotices} />,
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** Every entry, its texts collapsed. */
export const Collapsed: Story = {
  play: async ({ canvasElement }) => {
    const main = await within(canvasElement).findByRole('main');
    await expect(main.querySelectorAll('[data-slot="license-entry"]')).toHaveLength(ENTRIES.length);
    await expect(main.querySelectorAll('[data-slot="license-missing"]')).toHaveLength(missingNotices.length);
  },
};

/** The full text of the German dictionary's notices, shown. */
export const TextShown: Story = {
  play: async ({ canvasElement }) => {
    const main = await within(canvasElement).findByRole('main');
    const entry = main.querySelector<HTMLElement>('[data-package="dictionary-de"]');
    const summary = entry?.querySelector<HTMLElement>('summary');
    if (!entry || !summary) throw new Error('no dictionary-de entry');
    await userEvent.click(summary);
    await expect(entry.querySelector('details')).toHaveAttribute('open');
  },
};
