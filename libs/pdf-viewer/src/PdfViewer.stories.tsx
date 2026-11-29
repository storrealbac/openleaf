import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { PdfViewer, type PdfViewerLabels } from './PdfViewer';

const labels: PdfViewerLabels = {
  toolbar: 'PDF toolbar',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  fitWidth: 'Fit width',
  empty: 'Compile the project to see the PDF here.',
  pageStatus: (page, total) => `Page ${page} of ${total}`,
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
