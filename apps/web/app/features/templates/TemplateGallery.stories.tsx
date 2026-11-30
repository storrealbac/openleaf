import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { fakeServices } from '../../composition/selftest';
import { withApp } from '../story-support';
import type { TemplateCatalog } from './catalog';
import { STORY_TEMPLATES, storyCatalog } from './story-catalog';
import { TemplateGallery } from './TemplateGallery';

// The templates gallery ("New project → From a template"): every template's card
// with its first page, what it uses and that it is free of any condition; one
// category; the name step; the list loading or failing; a card whose image is
// missing.

interface Args {
  catalog: TemplateCatalog;
  initialTemplate?: string;
}

const meta = {
  title: 'App/Templates gallery',
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  decorators: [withApp({ services: () => fakeServices({ runs: [] }), path: '/projects' })],
  render: (args: Args) => <TemplateGallery open onOpenChange={() => undefined} catalog={args.catalog} {...(args.initialTemplate ? { initialTemplate: args.initialTemplate } : {})} />,
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;

const body = (canvasElement: HTMLElement) => within(canvasElement.ownerDocument.body);

/** Waits until every image shown has loaded or failed, so the screenshot is stable. */
async function imagesSettled(dialog: HTMLElement): Promise<void> {
  await waitFor(() => {
    for (const img of dialog.querySelectorAll('img')) expect(img.complete).toBe(true);
  });
}

/** Every template, all categories. */
export const Gallery: Story = {
  args: { catalog: storyCatalog() },
  play: async ({ canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog');
    const cards = await within(dialog).findAllByRole('listitem');
    await expect(cards.length).toBe(STORY_TEMPLATES.length);
    // Every card names its template, says what it uses, and is free of any condition.
    for (const card of cards) {
      await expect(within(card).getByRole('img').getAttribute('alt')).not.toBe('');
      await expect(within(card).getByRole('button')).toBeEnabled();
    }
    await imagesSettled(dialog);
  },
};

/** One category chosen: only its templates. */
export const OneCategory: Story = {
  args: { catalog: storyCatalog() },
  play: async ({ canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog');
    await within(dialog).findAllByRole('listitem');
    const group = within(dialog).getByRole('group');
    const buttons = within(group).getAllByRole('button');
    // The third button: the third category present (presentations).
    const third = buttons[2];
    if (!third) throw new Error('no category');
    await userEvent.click(third);
    await expect(third).toHaveAttribute('aria-pressed', 'true');
    const presentations = STORY_TEMPLATES.filter((t) => t.category === 'presentation').length;
    await waitFor(() => expect(within(dialog).getAllByRole('listitem').length).toBe(presentations));
    await imagesSettled(dialog);
  },
};

/** A template chosen: its name step. */
export const NameStep: Story = {
  args: { catalog: storyCatalog(), initialTemplate: 'presentation' },
  play: async ({ canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog');
    const input = await within(dialog).findByRole('textbox');
    await expect(input).toHaveFocus();
    await expect((input as HTMLInputElement).value).not.toBe('');
  },
};

/** A name that cannot be one is refused with the reason. */
export const NameRefused: Story = {
  args: { catalog: storyCatalog(), initialTemplate: 'article' },
  play: async ({ canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog');
    const input = await within(dialog).findByRole('textbox');
    await userEvent.clear(input);
    await userEvent.type(input, '   ');
    await userEvent.keyboard('{Enter}');
    await expect(await within(dialog).findByRole('alert')).toBeVisible();
    await expect(input).toHaveAttribute('aria-invalid', 'true');
  },
};

/** The list on its way. */
export const Loading: Story = {
  args: { catalog: storyCatalog({ state: 'loading' }) },
  play: async ({ canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog');
    await expect(await within(dialog).findByRole('status')).toBeVisible();
  },
};

/** The list could not be read: says so, with Retry. */
export const Failed: Story = {
  args: { catalog: storyCatalog({ state: 'failed' }) },
  play: async ({ canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog');
    await expect(await within(dialog).findByRole('alert')).toBeVisible();
  },
};

/** Two images missing: those cards keep their place, name and button. */
export const MissingImages: Story = {
  args: { catalog: storyCatalog({ missingImages: ['acm-conference', 'article'] }) },
  play: async ({ canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog');
    await within(dialog).findAllByRole('listitem');
    await waitFor(() => expect(dialog.querySelectorAll('[data-template] [role="img"]:not(img)').length).toBe(2));
    await imagesSettled(dialog);
  },
};
