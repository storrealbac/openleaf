import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import { PdfViewer } from '../src/index';

describe('pdf-viewer scaffold', () => {
  it('renders in a real browser', async () => {
    const screen = await render(<PdfViewer pdf={null} theme="dark" />);
    await expect.element(screen.container.querySelector<HTMLElement>('[data-slot="pdf-viewer"]')).toBeInTheDocument();
  });
});
