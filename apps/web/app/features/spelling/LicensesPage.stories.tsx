import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { withApp } from '../story-support';
import { licensePage } from './licenses';
import { LicensesPage } from './LicensesPage';

// The "Licenses" page (routes/licenses.tsx), with the very entries and notice texts the build
// prerenders: the app itself and its offer of source, the editor, the PDF viewer, the TeX
// engine and TeX Live, the spell check, and every other npm package of the build. Texts that
// several entries share are shown once at the end. A notice still missing says so.

const DATA = licensePage();
const SOURCE = 'https://example.org/openleaf/openleaf';

const meta = {
  title: 'App/Licenses',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
  args: { sourceUrl: null as string | null },
  render: ({ sourceUrl }) => <LicensesPage entries={DATA.entries} texts={DATA.texts} missing={DATA.missing} sourceUrl={sourceUrl} />,
} satisfies Meta<{ sourceUrl: string | null }>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Every entry, its texts collapsed; the build had no source address, so the page says where it will be. */
export const Collapsed: Story = {
  play: async ({ canvasElement }) => {
    const main = await within(canvasElement).findByRole('main');
    await expect(main.querySelectorAll('[data-slot="license-entry"]')).toHaveLength(DATA.entries.length);
    await expect(main.querySelectorAll('[data-slot="license-missing"]')).toHaveLength(DATA.missing.length);
    await expect(main.querySelectorAll('[data-slot="shared-text"]')).toHaveLength(DATA.texts.length);
    const offer = main.querySelector('[data-slot="source-offer"]');
    await expect(offer).toHaveAttribute('data-source-set', 'false');
    await expect(offer?.querySelector('a')).toBeNull();
    // The app's own entry says the same where its source would be.
    await expect(main.querySelector('[data-package="Openleaf"] [data-slot="source-missing"]')).not.toBeNull();
  },
};

/** A build made with VITE_SOURCE_REPOSITORY_URL: the offer links to it, and so does the app's entry. */
export const SourceLinked: Story = {
  args: { sourceUrl: SOURCE },
  play: async ({ canvasElement }) => {
    const main = await within(canvasElement).findByRole('main');
    const offer = main.querySelector('[data-slot="source-offer"]');
    await expect(offer).toHaveAttribute('data-source-set', 'true');
    await expect(offer?.querySelector('a')).toHaveAttribute('href', SOURCE);
    await expect(main.querySelector(`[data-package="Openleaf"] a[href="${SOURCE}"]`)).not.toBeNull();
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

/** React's MIT text is the one most packages share: its entry links to it, shown once, without copyright lines. */
export const SharedTextShown: Story = {
  play: async ({ canvasElement }) => {
    const main = await within(canvasElement).findByRole('main');
    const entry = main.querySelector<HTMLElement>('[data-package="react"]');
    const link = entry?.querySelector<HTMLAnchorElement>('[data-slot="shared-text-link"] a');
    if (!entry || !link) throw new Error('no shared text link on the react entry');
    const target = main.querySelector<HTMLElement>(link.getAttribute('href') ?? '#none');
    if (!target) throw new Error('the shared text the react entry links to is not on the page');
    const summary = target.querySelector<HTMLElement>('summary');
    if (!summary) throw new Error('no disclosure on the shared text');
    await userEvent.click(summary);
    const text = target.querySelector('pre')?.textContent ?? '';
    await expect(text).toContain('Permission is hereby granted, free of charge');
    await expect(text).not.toMatch(/^Copyright/m);
    // React's own copyright line stays with React.
    await expect(entry.textContent).toContain('Meta Platforms');
  },
};
