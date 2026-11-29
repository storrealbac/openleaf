import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import { LatexEditor } from '../src/index';

describe('editor scaffold', () => {
  it('renders in a real browser', async () => {
    const screen = await render(<LatexEditor diagnostics={[]} theme="light" />);
    await expect.element(screen.container.querySelector<HTMLElement>('[data-slot="latex-editor"]')).toBeInTheDocument();
  });
});
