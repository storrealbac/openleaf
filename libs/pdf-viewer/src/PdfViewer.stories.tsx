import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { PdfViewer, type PdfViewerLabels } from './PdfViewer';

const labels: PdfViewerLabels = {
  toolbar: 'PDF toolbar',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  fitWidth: 'Fit width',
  empty: 'Compile the project to see the PDF here.',
  pageStatus: (page, total) => `Page ${page} of ${total}`,
  pages: 'PDF pages',
  locate: 'Go to the source of the center of the view',
  highlighted: (page) => `Highlighted on page ${page}`,
};

const articleUrl = new URL('../test/fixtures/article-20.pdf', import.meta.url);

async function loadArticle(): Promise<{ pdf: Uint8Array }> {
  const response = await fetch(articleUrl);
  return { pdf: new Uint8Array(await response.arrayBuffer()) };
}

/** Waits until the first page has been drawn, so screenshots show the page. */
async function firstPageRendered(canvasElement: HTMLElement): Promise<void> {
  await waitFor(() => expect(canvasElement.querySelector('[data-slot="pdf-page"][data-page="1"][data-rendered]')).not.toBeNull(), { timeout: 10_000 });
}

/**
 * Waits until the highlight is drawn on page `page`, the page is drawn under it
 * at its current size, and the mark is inside the view: the state a screenshot
 * must show. The stories hold the mark (testHighlightDurationMs: Infinity).
 */
async function highlightShown(canvasElement: HTMLElement, page: number): Promise<void> {
  await waitFor(
    () => {
      const el = canvasElement.querySelector<HTMLElement>(`[data-slot="pdf-page"][data-page="${page}"]`);
      const drawn = el?.querySelector('canvas');
      const mark = el?.querySelector('[data-slot="pdf-highlight"]');
      const view = canvasElement.querySelector('[data-slot="pdf-scroll"]')?.getBoundingClientRect();
      expect(el && drawn && mark && view).toBeTruthy();
      if (!el || !drawn || !mark || !view) return;
      expect(Math.abs(drawn.width / window.devicePixelRatio - el.getBoundingClientRect().width)).toBeLessThanOrEqual(2);
      const r = mark.getBoundingClientRect();
      expect(r.top >= view.top && r.bottom <= view.bottom && r.left >= view.left && r.right <= view.right).toBe(true);
    },
    { timeout: 10_000 },
  );
  await expect(within(canvasElement).getByRole('status')).toHaveTextContent(`Highlighted on page ${page}`);
}

const meta = {
  title: 'PDF/PdfViewer',
  component: PdfViewer,
  parameters: { layout: 'fullscreen' },
  args: { pdf: null, theme: 'light', labels },
  render: (args, context) => {
    const loaded = context.loaded as { pdf?: Uint8Array };
    const theme = context.globals['theme'] === 'dark' ? 'dark' : 'light';
    return (
      <div style={{ height: '100vh' }}>
        <PdfViewer {...args} pdf={loaded.pdf ?? args.pdf} theme={theme} />
      </div>
    );
  },
} satisfies Meta<typeof PdfViewer>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};

export const Document: Story = {
  loaders: [loadArticle],
  play: async ({ canvasElement }) => {
    await firstPageRendered(canvasElement);
    await expect(within(canvasElement).getByText('Page 1 of 20')).toBeInTheDocument();
  },
};

export const ZoomedIn: Story = {
  loaders: [loadArticle],
  play: async ({ canvasElement }) => {
    await firstPageRendered(canvasElement);
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Zoom in' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Zoom in' }));
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Fit width' })).toHaveAttribute('aria-pressed', 'false'));
    // Wait for the re-render at the new size, not the stretched old canvas.
    await waitFor(() => {
      const page = canvasElement.querySelector<HTMLElement>('[data-slot="pdf-page"][data-page="1"]');
      const drawn = page?.querySelector('canvas');
      expect(page && drawn && Math.abs(drawn.width / window.devicePixelRatio - page.getBoundingClientRect().width) <= 2).toBe(true);
    });
  },
};

/** A box near the top of page 1 (the title): in view already, so nothing scrolls. */
export const HighlightNearTop: Story = {
  loaders: [loadArticle],
  args: { highlight: { box: { page: 1, x: 162, y: 702, width: 288, height: 18 }, token: 1 }, testHighlightDurationMs: Number.POSITIVE_INFINITY },
  play: async ({ canvasElement }) => {
    await highlightShown(canvasElement, 1);
    await expect(canvasElement.querySelector('[data-slot="pdf-scroll"]')?.scrollTop).toBe(0);
  },
};

/** A box in the middle of page 4: the view scrolls only as far as needed to show it. */
export const HighlightOnLaterPage: Story = {
  loaders: [loadArticle],
  args: { highlight: { box: { page: 4, x: 72, y: 400, width: 468, height: 33 }, token: 1 }, testHighlightDurationMs: Number.POSITIVE_INFINITY },
  play: async ({ canvasElement }) => {
    await highlightShown(canvasElement, 4);
  },
};

/** A paragraph-sized box, as SyncTeX gives for a long source line. */
export const HighlightParagraph: Story = {
  loaders: [loadArticle],
  args: { highlight: { box: { page: 2, x: 66, y: 420, width: 480, height: 160 }, token: 1 }, testHighlightDurationMs: Number.POSITIVE_INFINITY },
  play: async ({ canvasElement }) => {
    await highlightShown(canvasElement, 2);
  },
};

/** The mark in the dark theme (in both Storybook projects). Pages stay white, so the mark is the same. */
export const HighlightDark: Story = {
  ...HighlightOnLaterPage,
  globals: { theme: 'dark' },
};

/** Zoomed in while the mark shows: the mark follows the zoom and the view does not jump to it. */
export const HighlightZoomed: Story = {
  loaders: [loadArticle],
  // A line near the center of the first view, which the zoom keeps in place.
  args: { highlight: { box: { page: 1, x: 200, y: 579, width: 212, height: 8.5 }, token: 1 }, testHighlightDurationMs: Number.POSITIVE_INFINITY },
  play: async ({ canvasElement }) => {
    await highlightShown(canvasElement, 1);
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Zoom in' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Zoom in' }));
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Fit width' })).toHaveAttribute('aria-pressed', 'false'));
    await highlightShown(canvasElement, 1);
  },
};

/** With onLocate: the toolbar button, and Shift+F10 on the focused pages, ask where the center of the view comes from. */
export const Locate: Story = {
  loaders: [loadArticle],
  args: { onLocate: fn() },
  play: async ({ args, canvasElement }) => {
    await firstPageRendered(canvasElement);
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Go to the source of the center of the view' }));
    await expect(args.onLocate).toHaveBeenCalledWith(expect.objectContaining({ page: 1 }));
    canvas.getByRole('region', { name: 'PDF pages' }).focus();
    await userEvent.keyboard('{Shift>}{F10}{/Shift}');
    await expect(args.onLocate).toHaveBeenCalledTimes(2);
  },
};
