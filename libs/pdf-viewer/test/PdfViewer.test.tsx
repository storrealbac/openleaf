import { beforeAll, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { PdfViewer, type PdfViewerLabels, type PdfViewerProps } from '../src/index';
import { documentStats } from '../src/documents';
import { LAYOUT } from '../src/viewer';
import { MARKS, SOLID, loadFixture, type Rgb } from './fixtures';

const labels: PdfViewerLabels = {
  toolbar: 'PDF toolbar',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  fitWidth: 'Fit width',
  empty: 'No PDF yet',
  pageStatus: (p, total) => `Page ${p} of ${total}`,
};

const fixtures: Record<string, Uint8Array> = {};
beforeAll(async () => {
  for (const name of ['solid-a', 'solid-b', 'solid-c', 'article-20', 'landscape'] as const) fixtures[name] = await loadFixture(name);
});
const fx = (name: string): Uint8Array => {
  const bytes = fixtures[name];
  if (!bytes) throw new Error(`missing fixture ${name}`);
  return bytes.slice();
};

function Box(props: PdfViewerProps) {
  return (
    <div style={{ width: 600, height: 500 }}>
      <PdfViewer {...props} />
    </div>
  );
}

async function mount(pdf: Uint8Array | null, extra: Partial<PdfViewerProps> = {}) {
  const screen = await render(<Box pdf={pdf} theme="light" labels={labels} {...extra} />);
  const rerender = (next: Uint8Array | null) => screen.rerender(<Box pdf={next} theme="light" labels={labels} {...extra} />);
  return { screen, rerender };
}

function scroller(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-slot="pdf-scroll"]');
  if (!el) throw new Error('no scroll container');
  return el;
}

function pageEl(n: number): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-slot="pdf-page"][data-page="${n}"]`);
  if (!el) throw new Error(`no page ${n}`);
  return el;
}

function canvasOf(n: number): HTMLCanvasElement | null {
  return pageEl(n).querySelector('canvas');
}

const isRendered = (n: number): boolean => document.querySelector(`[data-slot="pdf-page"][data-page="${n}"]`)?.hasAttribute('data-rendered') ?? false;

async function waitRendered(n: number) {
  await vi.waitFor(() => expect(isRendered(n)).toBe(true), { timeout: 10_000, interval: 20 });
}

function readPixel(canvas: HTMLCanvasElement, cssX: number, cssY: number): Rgb {
  const rect = canvas.getBoundingClientRect();
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d context');
  const px = Math.floor((cssX / rect.width) * canvas.width);
  const py = Math.floor((cssY / rect.height) * canvas.height);
  const d = ctx.getImageData(px, py, 1, 1).data;
  return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0];
}

/** What the user sees at the center of the viewer: which page, and the canvas pixel there. */
function centerSample(): { page: string | null; rgb: Rgb | null } {
  const r = scroller().getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const el = document.elementFromPoint(x, y);
  if (!(el instanceof HTMLCanvasElement)) return { page: el?.closest<HTMLElement>('[data-page]')?.dataset['page'] ?? null, rgb: null };
  const cr = el.getBoundingClientRect();
  return { page: el.closest<HTMLElement>('[data-page]')?.dataset['page'] ?? null, rgb: readPixel(el, x - cr.left, y - cr.top) };
}

const near = (a: Rgb | null, b: Rgb, tol = 6) => a !== null && a.every((v, i) => Math.abs(v - (b[i] ?? 0)) <= tol);

/** Samples the center of the viewer on every animation frame until stopped. */
function sampleFrames() {
  const samples: { page: string | null; rgb: Rgb | null }[] = [];
  let running = true;
  const loop = () => {
    if (!running) return;
    samples.push(centerSample());
    requestAnimationFrame(loop);
  };
  samples.push(centerSample());
  requestAnimationFrame(loop);
  return {
    samples,
    stop: () => {
      running = false;
    },
  };
}

async function scrollToPage(n: number, offset: number) {
  scroller().scrollTop = pageEl(n).offsetTop + offset;
  await waitRendered(n);
  await expect.element(page.getByText(new RegExp(`^Page ${n} of `))).toBeInTheDocument();
}

const pageTopInViewer = (n: number) => pageEl(n).getBoundingClientRect().top - scroller().getBoundingClientRect().top;

describe('PdfViewer', () => {
  it('shows the empty state when pdf is null', async () => {
    await mount(null);
    await expect.element(page.getByText('No PDF yet')).toBeVisible();
    expect(document.querySelector('canvas')).toBeNull();
    await expect.element(page.getByRole('toolbar', { name: 'PDF toolbar' })).toBeInTheDocument();
  });

  it('shows page 1 of a 3-page document and reports 3 pages', async () => {
    await mount(fx('solid-a'));
    await waitRendered(1);
    await expect.element(page.getByText('Page 1 of 3')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-slot="pdf-page"]')).toHaveLength(3);
    expect(centerSample().page).toBe('1');
    expect(near(centerSample().rgb, SOLID.a[0] as Rgb)).toBe(true);
  });

  it('does not detach or modify the buffer it is given', async () => {
    const bytes = fx('solid-a');
    const copy = bytes.slice();
    await mount(bytes);
    await waitRendered(1);
    expect(bytes.byteLength).toBe(copy.byteLength);
    expect(bytes).toEqual(copy);
  });

  it('renders only the pages near the viewport', async () => {
    await mount(fx('article-20'));
    await waitRendered(1);
    await expect.element(page.getByText('Page 1 of 20')).toBeInTheDocument();
    // Let any near-viewport prefetch finish, then count.
    await new Promise((r) => setTimeout(r, 300));
    const rendered = () => Array.from({ length: 20 }, (_, i) => i + 1).filter(isRendered);
    expect(rendered()).toContain(1);
    expect(rendered().length).toBeLessThanOrEqual(3);
    expect(rendered()).not.toContain(10);

    await scrollToPage(15, 0);
    await new Promise((r) => setTimeout(r, 300));
    expect(rendered()).toContain(15);
    expect(rendered()).not.toContain(1);
    expect(rendered().length).toBeLessThanOrEqual(5);
  });

  it('renders at the device pixel ratio', async () => {
    const original = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: () => 2 });
    try {
      await mount(fx('solid-a'));
      await waitRendered(1);
      const canvas = canvasOf(1);
      if (!canvas) throw new Error('no canvas');
      const cssWidth = canvas.getBoundingClientRect().width;
      expect(Math.abs(canvas.width - cssWidth * 2)).toBeLessThanOrEqual(2);
    } finally {
      if (original) Object.defineProperty(window, 'devicePixelRatio', original);
    }
  });

  it('zooms in, zooms out and fits the width', async () => {
    await mount(fx('solid-a'));
    await waitRendered(1);
    const width = () => pageEl(1).getBoundingClientRect().width;
    const fit = scroller().clientWidth - 2 * LAYOUT.padding;
    expect(Math.abs(width() - fit)).toBeLessThanOrEqual(1);

    await userEvent.click(page.getByRole('button', { name: 'Zoom in' }));
    await vi.waitFor(() => expect(width()).toBeGreaterThan(fit * 1.05));
    const zoomedIn = width();
    await waitRendered(1);
    // The canvas is re-rendered at the new size, not just stretched.
    await vi.waitFor(() => expect(Math.abs((canvasOf(1)?.width ?? 0) / window.devicePixelRatio - zoomedIn)).toBeLessThanOrEqual(2));

    await userEvent.click(page.getByRole('button', { name: 'Zoom out' }));
    await userEvent.click(page.getByRole('button', { name: 'Zoom out' }));
    await vi.waitFor(() => expect(width()).toBeLessThan(fit * 0.95));

    await userEvent.click(page.getByRole('button', { name: 'Fit width' }));
    await vi.waitFor(() => expect(Math.abs(width() - fit)).toBeLessThanOrEqual(1));
  });

  it('keeps fitting the width when the viewer is resized', async () => {
    const screen = await render(
      <div data-testid="box" style={{ width: 600, height: 500 }}>
        <PdfViewer pdf={fx('landscape')} theme="light" labels={labels} />
      </div>,
    );
    await waitRendered(1);
    const box = screen.getByTestId('box').element() as HTMLElement;
    box.style.width = '400px';
    await vi.waitFor(() => expect(Math.abs(pageEl(1).getBoundingClientRect().width - (scroller().clientWidth - 2 * LAYOUT.padding))).toBeLessThanOrEqual(1));
  });

  it('reports the page and PDF coordinates of a click, at any zoom', async () => {
    const onPointClick = vi.fn();
    await mount(fx('solid-a'), { onPointClick });
    await waitRendered(1);

    const clickMark = async (n: number) => {
      const canvas = canvasOf(n);
      if (!canvas) throw new Error('no canvas');
      // Find the black mark in the rendered pixels, independently of the viewer's math.
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let sx = 0;
      let sy = 0;
      let count = 0;
      for (let y = 0; y < height; y += 1)
        for (let x = 0; x < width; x += 1) {
          const i = (y * width + x) * 4;
          if ((data[i] ?? 255) < 30 && (data[i + 1] ?? 255) < 30 && (data[i + 2] ?? 255) < 30) {
            sx += x + 0.5;
            sy += y + 0.5;
            count += 1;
          }
        }
      expect(count).toBeGreaterThan(0);
      const rect = canvas.getBoundingClientRect();
      const cssX = ((sx / count) * rect.width) / canvas.width;
      const cssY = ((sy / count) * rect.height) / canvas.height;
      await userEvent.click(page.elementLocator(pageEl(n)), { position: { x: cssX, y: cssY } });
    };

    const mark1 = MARKS[0];
    await clickMark(1);
    expect(onPointClick).toHaveBeenLastCalledWith({ page: 1, x: expect.closeTo(mark1.x, 0) as number, y: expect.closeTo(mark1.y, 0) as number });

    await userEvent.click(page.getByRole('button', { name: 'Zoom in' }));
    await userEvent.click(page.getByRole('button', { name: 'Zoom in' }));
    const mark2 = MARKS[1];
    await scrollToPage(2, 0);
    await vi.waitFor(() => expect(Math.abs((canvasOf(2)?.width ?? 0) / window.devicePixelRatio - pageEl(2).getBoundingClientRect().width)).toBeLessThanOrEqual(2));
    await clickMark(2);
    expect(onPointClick).toHaveBeenLastCalledWith({ page: 2, x: expect.closeTo(mark2.x, 0) as number, y: expect.closeTo(mark2.y, 0) as number });
  });

  it('swaps in a new document at the same page and offset with no blank frame', async () => {
    const { rerender } = await mount(fx('solid-a'));
    await waitRendered(1);
    await userEvent.click(page.getByRole('button', { name: 'Zoom in' }));
    await scrollToPage(2, 150);
    const topBefore = pageTopInViewer(2);
    const widthBefore = pageEl(2).getBoundingClientRect().width;
    expect(near(centerSample().rgb, SOLID.a[1] as Rgb)).toBe(true);

    const frames = sampleFrames();
    await rerender(fx('solid-b'));
    await vi.waitFor(() => expect(near(centerSample().rgb, SOLID.b[1] as Rgb)).toBe(true), { timeout: 10_000, interval: 5 });
    frames.stop();

    expect(frames.samples.length).toBeGreaterThan(0);
    for (const s of frames.samples) {
      expect(s.page).toBe('2');
      expect(near(s.rgb, SOLID.a[1] as Rgb) || near(s.rgb, SOLID.b[1] as Rgb), `sample ${JSON.stringify(s)}`).toBe(true);
    }
    expect(Math.abs(pageTopInViewer(2) - topBefore)).toBeLessThanOrEqual(1);
    expect(pageEl(2).getBoundingClientRect().width).toBeCloseTo(widthBefore, 0);
    await expect.element(page.getByText('Page 2 of 3')).toBeInTheDocument();
  });

  it('when documents arrive faster than they render, the newest wins and nothing leaks', async () => {
    const before = documentStats().live;
    const { rerender } = await mount(fx('solid-a'));
    await waitRendered(1);
    await scrollToPage(2, 40);

    const frames = sampleFrames();
    await rerender(fx('solid-b'));
    await rerender(fx('solid-c'));
    await vi.waitFor(() => expect(near(centerSample().rgb, SOLID.c[1] as Rgb)).toBe(true), { timeout: 10_000, interval: 5 });
    await new Promise((r) => setTimeout(r, 200));
    frames.stop();

    for (const s of frames.samples) {
      expect(s.page).toBe('2');
      expect(near(s.rgb, SOLID.a[1] as Rgb) || near(s.rgb, SOLID.c[1] as Rgb), `sample ${JSON.stringify(s)}`).toBe(true);
    }
    await vi.waitFor(() => expect(documentStats().live).toBe(before + 1));

    await rerender(null);
    await expect.element(page.getByText('No PDF yet')).toBeVisible();
    await vi.waitFor(() => expect(documentStats().live).toBe(before));
  });

  it('a new array with identical bytes does not reload the document', async () => {
    const { rerender } = await mount(fx('solid-a'));
    await waitRendered(1);
    const loads = documentStats().loads;
    await rerender(fx('solid-a'));
    await new Promise((r) => setTimeout(r, 200));
    expect(documentStats().loads).toBe(loads);
    expect(isRendered(1)).toBe(true);
  });

  it('going back to the shown bytes while another document loads cancels that load', async () => {
    const { rerender } = await mount(fx('solid-a'));
    await waitRendered(1);
    const loads = documentStats().loads;
    const live = documentStats().live;
    const frames = sampleFrames();
    await rerender(fx('solid-b'));
    await rerender(fx('solid-a'));
    await new Promise((r) => setTimeout(r, 500));
    frames.stop();
    expect(documentStats().loads).toBe(loads + 1);
    expect(documentStats().live).toBe(live);
    for (const s of frames.samples) expect(near(s.rgb, SOLID.a[0] as Rgb), `sample ${JSON.stringify(s)}`).toBe(true);
  });

  it('keeps the last document when the new bytes are not a valid PDF', async () => {
    const { rerender } = await mount(fx('solid-a'));
    await waitRendered(1);
    await rerender(new TextEncoder().encode('not a pdf'));
    await new Promise((r) => setTimeout(r, 500));
    expect(near(centerSample().rgb, SOLID.a[0] as Rgb)).toBe(true);
    await expect.element(page.getByText('Page 1 of 3')).toBeInTheDocument();
  });

  it('unmounting releases the document', async () => {
    const before = documentStats().live;
    const { screen } = await mount(fx('solid-a'));
    await waitRendered(1);
    expect(documentStats().live).toBe(before + 1);
    await screen.unmount();
    await vi.waitFor(() => expect(documentStats().live).toBe(before));
  });
});
