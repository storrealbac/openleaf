import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { withApp } from '../story-support';
import { licensePage } from './licenses';
import { LicensesPage } from './LicensesPage';
import { DEFAULT_SOURCE_REPOSITORY_URL } from './source-repository';

// The "Licenses" page (routes/licenses.tsx), with the very entries and notice texts the build
// prerenders: the app itself and its offer of source, the editor (with MathJax), the PDF viewer,
// the TeX engine and TeX Live, the spell check, and every other npm package of the build. Texts
// that several entries share are shown once at the end. A notice still missing says so.

const DATA = licensePage();
const COPYRIGHT = 'Copyright (C) 2026 Sebastián Torrealba and the Openleaf contributors';

const meta = {
  title: 'App/Licenses',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ router: false })],
  args: { sourceUrl: DEFAULT_SOURCE_REPOSITORY_URL as string | null },
  render: ({ sourceUrl }) => <LicensesPage entries={DATA.entries} texts={DATA.texts} missing={DATA.missing} sourceUrl={sourceUrl} />,
} satisfies Meta<{ sourceUrl: string | null }>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Every entry, its texts collapsed; the source code is linked at the owner's repository, and the app's entry carries its copyright line. */
export const Collapsed: Story = {
  play: async ({ canvasElement }) => {
    const main = await within(canvasElement).findByRole('main');
    await expect(main.querySelectorAll('[data-slot="license-entry"]')).toHaveLength(DATA.entries.length);
    await expect(main.querySelectorAll('[data-slot="license-missing"]')).toHaveLength(DATA.missing.length);
    await expect(main.querySelectorAll('[data-slot="shared-text"]')).toHaveLength(DATA.texts.length);
    const offer = main.querySelector('[data-slot="source-offer"]');
    await expect(offer).toHaveAttribute('data-source-set', 'true');
    await expect(offer?.querySelector('a')).toHaveAttribute('href', DEFAULT_SOURCE_REPOSITORY_URL);
    const app = main.querySelector<HTMLElement>('[data-package="Openleaf"]');
    await expect(app?.querySelector(`a[href="${DEFAULT_SOURCE_REPOSITORY_URL}"]`)).not.toBeNull();
    await expect(app?.textContent).toContain(COPYRIGHT);
    // The page calls it source code and says nothing about the repository being public.
    await expect(`${offer?.textContent ?? ''} ${app?.querySelector('dl')?.textContent ?? ''}`).not.toMatch(/public (?:repository|repo)\b|repositorio público|öffentlich\w* Repositor|dépôt public/i);
  },
};

/** A build made with an empty VITE_SOURCE_REPOSITORY_URL (a fork not published yet): the page says where the source will be. */
export const NoSourceAddress: Story = {
  args: { sourceUrl: null },
  play: async ({ canvasElement }) => {
    const main = await within(canvasElement).findByRole('main');
    const offer = main.querySelector('[data-slot="source-offer"]');
    await expect(offer).toHaveAttribute('data-source-set', 'false');
    await expect(offer?.querySelector('a')).toBeNull();
    // The app's own entry says the same where its source would be.
    await expect(main.querySelector('[data-package="Openleaf"] [data-slot="source-missing"]')).not.toBeNull();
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
