// Shared by the highlight and locate tests: mounting, finding pages, and finding
// what a page shows from its pixels, independently of the viewer's own math.
import { expect, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { PdfViewer, type PdfViewerLabels, type PdfViewerProps } from '../src/index';

export const labels: PdfViewerLabels = {
  toolbar: 'PDF toolbar',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  fitWidth: 'Fit width',
  empty: 'No PDF yet',
  pageStatus: (p, total) => `Page ${p} of ${total}`,
  pages: 'PDF pages',
  locate: 'Go to the source of the center of the view',
  highlighted: (p) => `Highlighted on page ${p}`,
};

function Box(props: PdfViewerProps) {
  return (
    <div style={{ width: 600, height: 500 }}>
      <PdfViewer {...props} />
    </div>
  );
}

export type Props = Partial<PdfViewerProps>;

export async function mount(props: Props) {
  const base: PdfViewerProps = { pdf: null, theme: 'light', labels };
  let current: PdfViewerProps = { ...base, ...props };
  const screen = await render(<Box {...current} />);
  /** Re-renders with these props changed and the others kept. */
  const update = async (next: Props) => {
    current = { ...current, ...next };
    await screen.rerender(<Box {...current} />);
  };
  return { screen, update };
}

export function scroller(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-slot="pdf-scroll"]');
  if (!el) throw new Error('no scroll container');
  return el;
}

export function pageEl(n: number): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-slot="pdf-page"][data-page="${n}"]`);
  if (!el) throw new Error(`no page ${n}`);
  return el;
}

export const isRendered = (n: number): boolean => document.querySelector(`[data-slot="pdf-page"][data-page="${n}"]`)?.hasAttribute('data-rendered') ?? false;

/** Waits until page `n` shows a canvas drawn at its current size. */
export async function waitRendered(n: number) {
  await vi.waitFor(
    () => {
      expect(isRendered(n)).toBe(true);
      const canvas = pageEl(n).querySelector('canvas');
      expect(Math.abs((canvas?.width ?? 0) / window.devicePixelRatio - pageEl(n).getBoundingClientRect().width)).toBeLessThanOrEqual(2);
    },
    { timeout: 10_000, interval: 20 },
  );
}

export const marks = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>('[data-slot="pdf-highlight"]'));

export function onlyMark(): HTMLElement {
  const all = marks();
  expect(all).toHaveLength(1);
  return all[0] as HTMLElement;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The client rectangle of the pixels on page `n` whose gray value is in
 * [min, max], within the given part of the page. Found in the canvas pixels.
 */
export function inkRect(n: number, half: 'top' | 'bottom' | 'middle', min = 0, max = 40): Rect {
  const canvas = pageEl(n).querySelector('canvas');
  if (!canvas) throw new Error(`page ${n} has no canvas`);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d context');
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  // 'middle' is the band from 10 % to 90 % of the height, clear of the boxes near the edges.
  const y0 = half === 'bottom' ? Math.floor(height / 2) : half === 'middle' ? Math.floor(height * 0.1) : 0;
  const y1 = half === 'top' ? Math.floor(height / 2) : half === 'middle' ? Math.floor(height * 0.9) : height;
  let l = Infinity;
  let t = Infinity;
  let r = -Infinity;
  let b = -Infinity;
  for (let y = y0; y < y1; y += 1)
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const v = data[i] ?? 255;
      if (v >= min && v <= max && Math.abs(v - (data[i + 1] ?? 0)) < 8 && Math.abs(v - (data[i + 2] ?? 0)) < 8) {
        l = Math.min(l, x);
        t = Math.min(t, y);
        r = Math.max(r, x + 1);
        b = Math.max(b, y + 1);
      }
    }
  if (!Number.isFinite(l)) throw new Error(`no ink on page ${n} (${half})`);
  const rect = canvas.getBoundingClientRect();
  const sx = rect.width / canvas.width;
  const sy = rect.height / canvas.height;
  return { left: rect.left + l * sx, top: rect.top + t * sy, right: rect.left + r * sx, bottom: rect.top + b * sy };
}

/** The visible area of the scroll container, in client coordinates. */
export function viewRect(): Rect {
  const s = scroller();
  const r = s.getBoundingClientRect();
  const left = r.left + s.clientLeft;
  const top = r.top + s.clientTop;
  return { left, top, right: left + s.clientWidth, bottom: top + s.clientHeight };
}

export const inside = (inner: Rect, outer: Rect, tol = 0.5) =>
  inner.left >= outer.left - tol && inner.top >= outer.top - tol && inner.right <= outer.right + tol && inner.bottom <= outer.bottom + tol;

export function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

/** The zoom percentage the toolbar shows. */
function shownZoom(): number {
  const spans = Array.from(document.querySelectorAll('[role="toolbar"] span'));
  for (const s of spans) {
    const m = /^(\d+)\s*%$/.exec(s.textContent.trim());
    if (m?.[1]) return Number(m[1]);
  }
  return 0;
}

/** Clicks "Zoom in" until the zoom percentage shown reaches `percent`. */
export async function zoomInTo(percent: number) {
  for (let i = 0; i < 20; i += 1) {
    if (shownZoom() >= percent) return;
    const before = shownZoom();
    await userEvent.click(page.getByRole('button', { name: 'Zoom in' }));
    await vi.waitFor(() => expect(shownZoom()).toBeGreaterThan(before));
  }
  throw new Error(`could not zoom to ${percent} %`);
}

/** The last call of `fn` was at this page and point, within `tol` PDF points (a CSS pixel is up to 1.5 pt at the zooms used). */
export function expectLastPoint(fn: { mock: { lastCall?: unknown[] | undefined } }, want: { page: number; x: number; y: number }, tol = 2) {
  const got = fn.mock.lastCall?.[0] as { page: number; x: number; y: number } | undefined;
  expect(got, 'called').toBeDefined();
  if (!got) return;
  expect(got.page).toBe(want.page);
  expect(Math.abs(got.x - want.x), `x ${got.x}, want ${want.x}`).toBeLessThanOrEqual(tol);
  expect(Math.abs(got.y - want.y), `y ${got.y}, want ${want.y}`).toBeLessThanOrEqual(tol);
}

export const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
