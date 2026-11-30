import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { PdfBox } from '@core/domain';
import { HIGHLIGHT } from '../src/viewer';
import { MIXED, loadFixture, type FixtureName } from './fixtures';
import { expectLastPoint, inkRect, inside, marks, mount, onlyMark, pageEl, rectOf, scroller, tick, viewRect, waitRendered, zoomInTo, type Rect } from './helpers';

const fixtures: Partial<Record<FixtureName, Uint8Array>> = {};
beforeAll(async () => {
  for (const name of ['mixed', 'solid-a', 'solid-b', 'solid-c'] as const) fixtures[name] = await loadFixture(name);
});
const fx = (name: FixtureName): Uint8Array => {
  const bytes = fixtures[name];
  if (!bytes) throw new Error(`missing fixture ${name}`);
  return bytes.slice();
};

afterEach(() => {
  vi.restoreAllMocks();
});

const hold = Number.POSITIVE_INFINITY;
let tokens = 0;
const hl = (box: PdfBox) => ({ box, token: (tokens += 1) });

/** Where the mark must be for a box drawn in black on the page: the ink, plus the padding on each side. */
function expectMarkOver(ink: Rect, mark: Rect) {
  const p = HIGHLIGHT.padPx;
  const want = { left: ink.left - p, top: ink.top - p, right: ink.right + p, bottom: ink.bottom + p };
  for (const side of ['left', 'top', 'right', 'bottom'] as const) {
    expect(Math.abs(mark[side] - want[side]), `${side}: mark ${mark[side]}, ink ${want[side]}`).toBeLessThanOrEqual(1.5);
  }
}

async function mountMixed(extra: Parameters<typeof mount>[0] = {}) {
  const m = await mount({ pdf: fx('mixed'), testHighlightDurationMs: hold, ...extra });
  await waitRendered(1);
  return m;
}

function parseRgb(css: string): [number, number, number, number] {
  const m = /rgba?\(([^)]+)\)/.exec(css);
  if (!m?.[1]) throw new Error(`not a color: ${css}`);
  const parts = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
}

function luminance([r, g, b]: readonly number[]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r ?? 0) + 0.7152 * lin(g ?? 0) + 0.0722 * lin(b ?? 0);
}

const contrast = (a: readonly number[], b: readonly number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

describe('highlight: where the mark is drawn', () => {
  for (const zoom of ['fit width', '125 %'] as const) {
    for (const where of ['top', 'bottom'] as const) {
      for (const n of [1, 2, 3] as const) {
        it(`marks a box near the ${where} of page ${n} (${MIXED.sizes[n - 1]?.width} x ${MIXED.sizes[n - 1]?.height} pt) at ${zoom}, and shows it`, async () => {
          const { update } = await mountMixed();
          if (zoom !== 'fit width') {
            await zoomInTo(125);
            await waitRendered(1);
          }
          await update({ highlight: hl(MIXED[where][n - 1] as PdfBox) });
          await vi.waitFor(() => expect(marks()).toHaveLength(1));
          await waitRendered(n);
          const mark = onlyMark();
          expect(mark.closest('[data-slot="pdf-page"]')).toBe(pageEl(n));
          expectMarkOver(inkRect(n, where), rectOf(mark));
          expect(inside(rectOf(mark), viewRect())).toBe(true);
        });
      }
    }
  }

  it('marks a paragraph-sized box', async () => {
    const { update } = await mountMixed();
    await update({ highlight: hl(MIXED.paragraph) });
    await waitRendered(3);
    expectMarkOver(inkRect(3, 'middle', 120, 180), rectOf(onlyMark()));
  });

  it('follows a zoom while the mark is showing, without scrolling to it again', async () => {
    const { update } = await mountMixed();
    await update({ highlight: hl(MIXED.bottom[1] as PdfBox) });
    await waitRendered(2);
    const before = scroller().scrollTop;
    await userEvent.click(page.getByRole('button', { name: 'Zoom in' }));
    await waitRendered(2);
    // The zoom keeps the center of the view in place, as without a mark.
    expect(scroller().scrollTop).not.toBe(before);
    expectMarkOver(inkRect(2, 'bottom'), rectOf(onlyMark()));
  });

  it('a page that does not exist is ignored: no mark, no scroll, no announcement', async () => {
    const { update } = await mountMixed();
    await update({ highlight: hl({ page: 9, x: 10, y: 10, width: 10, height: 10 }) });
    await tick(200);
    expect(marks()).toHaveLength(0);
    expect(scroller().scrollTop).toBe(0);
    expect(page.getByRole('status').element().textContent).toBe('');
  });

  it('clamps a box that runs off the page to the page', async () => {
    const { update } = await mountMixed();
    await update({ highlight: hl({ page: 1, x: -50, y: 700, width: 2000, height: 400 }) });
    await vi.waitFor(() => expect(marks()).toHaveLength(1));
    const m = rectOf(onlyMark());
    const p = rectOf(pageEl(1));
    expect(inside(m, p, HIGHLIGHT.padPx + 0.5)).toBe(true);
  });
});

describe('highlight: scrolling', () => {
  it('does not scroll when the box is already in view', async () => {
    const { update } = await mountMixed();
    await update({ highlight: hl(MIXED.top[0] as PdfBox) });
    await vi.waitFor(() => expect(marks()).toHaveLength(1));
    await tick(100);
    expect(scroller().scrollTop).toBe(0);
    expect(scroller().scrollLeft).toBe(0);
    // A box in the middle of the view, away from both edges, does not move it either.
    const box = MIXED.bottom[0];
    const s = scroller();
    const p1 = pageEl(1);
    s.scrollTop = Math.round(p1.offsetTop + p1.offsetHeight * (1 - box.y / MIXED.sizes[0].height) - s.clientHeight / 2);
    await tick(50);
    const at = s.scrollTop;
    await update({ highlight: hl(box) });
    await tick(100);
    expect(s.scrollTop).toBe(at);
    expect(inside(rectOf(onlyMark()), viewRect())).toBe(true);
  });

  it('scrolls down only as far as needed, with a margin', async () => {
    const { update } = await mountMixed();
    await update({ highlight: hl(MIXED.bottom[0] as PdfBox) });
    await vi.waitFor(() => expect(marks()).toHaveLength(1));
    expect(Math.abs(rectOf(onlyMark()).bottom - (viewRect().bottom - HIGHLIGHT.marginPx))).toBeLessThanOrEqual(1);
  });

  it('scrolls up only as far as needed, with a margin, and renders the page', async () => {
    const { update } = await mountMixed();
    scroller().scrollTop = pageEl(3).offsetTop;
    await waitRendered(3);
    await tick(400);
    await update({ highlight: hl(MIXED.top[1] as PdfBox) });
    await waitRendered(2);
    expect(Math.abs(rectOf(onlyMark()).top - (viewRect().top + HIGHLIGHT.marginPx))).toBeLessThanOrEqual(1);
    expectMarkOver(inkRect(2, 'top'), rectOf(onlyMark()));
  });

  it('scrolls sideways when zoomed in', async () => {
    const { update } = await mountMixed();
    await zoomInTo(125);
    await update({ highlight: hl(MIXED.top[1] as PdfBox) });
    await waitRendered(2);
    expect(scroller().scrollLeft).toBeGreaterThan(0);
    expect(inside(rectOf(onlyMark()), viewRect())).toBe(true);
    expect(Math.abs(rectOf(onlyMark()).right - (viewRect().right - HIGHLIGHT.marginPx))).toBeLessThanOrEqual(1);
  });

  it('puts the top of a box taller than the view near the top', async () => {
    const { update } = await mountMixed();
    await zoomInTo(125);
    await update({ highlight: hl(MIXED.paragraph) });
    await waitRendered(3);
    const m = rectOf(onlyMark());
    expect(m.bottom - m.top).toBeGreaterThan(viewRect().bottom - viewRect().top);
    expect(Math.abs(m.top - (viewRect().top + HIGHLIGHT.marginPx))).toBeLessThanOrEqual(1);
  });

  it('a re-render with the same token does not scroll; a new token for the same box does', async () => {
    const { update } = await mountMixed();
    const box = MIXED.bottom[0] as PdfBox;
    await update({ highlight: { box, token: 41 } });
    await vi.waitFor(() => expect(marks()).toHaveLength(1));
    scroller().scrollTop = pageEl(3).offsetTop;
    await tick(50);
    const away = scroller().scrollTop;
    await update({ highlight: { box: { ...box }, token: 41 } });
    await update({ pdf: fx('mixed') }); // identical bytes, new array
    await tick(200);
    expect(scroller().scrollTop).toBe(away);
    await update({ highlight: { box, token: 42 } });
    await vi.waitFor(() => expect(inside(rectOf(onlyMark()), viewRect())).toBe(true));
  });

  it('null clears the mark at once and does not scroll', async () => {
    const { update } = await mountMixed();
    await update({ highlight: hl(MIXED.bottom[0] as PdfBox) });
    await vi.waitFor(() => expect(marks()).toHaveLength(1));
    const at = scroller().scrollTop;
    await update({ highlight: null });
    expect(marks()).toHaveLength(0);
    expect(scroller().scrollTop).toBe(at);
  });

  it('the mark fading does not scroll', async () => {
    const { update } = await mountMixed({ testHighlightDurationMs: 100 });
    await update({ highlight: hl(MIXED.bottom[0] as PdfBox) });
    await vi.waitFor(() => expect(marks()).toHaveLength(1));
    scroller().scrollTop = 5;
    await tick(50);
    await vi.waitFor(() => expect(marks()).toHaveLength(0), { timeout: 3000 });
    expect(scroller().scrollTop).toBe(5);
  });

  it('never takes the focus', async () => {
    const input = document.createElement('input');
    input.setAttribute('aria-label', 'editor');
    document.body.append(input);
    try {
      const { update } = await mountMixed();
      input.focus();
      await update({ highlight: hl(MIXED.bottom[1] as PdfBox) });
      await waitRendered(2);
      expect(marks()).toHaveLength(1);
      expect(document.activeElement).toBe(input);
    } finally {
      input.remove();
    }
  });
});

describe('highlight: how long it lasts', () => {
  it('lasts about two seconds by default, counted from when its page is drawn', async () => {
    const { update } = await mount({ pdf: fx('mixed') });
    await waitRendered(1);
    await update({ highlight: hl(MIXED.top[0] as PdfBox) });
    await vi.waitFor(() => expect(marks()).toHaveLength(1));
    await tick(1500);
    expect(marks()).toHaveLength(1);
    await vi.waitFor(() => expect(marks()).toHaveLength(0), { timeout: 1500, interval: 20 });
  });

  it('is held for stories and screenshots with an infinite test duration', async () => {
    const { update } = await mountMixed();
    await update({ highlight: hl(MIXED.top[0] as PdfBox) });
    await vi.waitFor(() => expect(marks()).toHaveLength(1));
    await tick(HIGHLIGHT.durationMs + HIGHLIGHT.fadeMs + 200);
    expect(marks()).toHaveLength(1);
    expect(onlyMark().dataset['state']).toBe('shown');
  });

  it('appears at once and fades out at the end', async () => {
    const { update } = await mountMixed({ testHighlightDurationMs: 80 });
    await update({ highlight: hl(MIXED.top[0] as PdfBox) });
    await vi.waitFor(() => expect(marks()).toHaveLength(1));
    expect(getComputedStyle(onlyMark()).opacity).toBe('1');
    await vi.waitFor(
      () => {
        expect(onlyMark().dataset['state']).toBe('fading');
        expect(onlyMark().style.transition).toContain('opacity');
      },
      { interval: 5 },
    );
    await vi.waitFor(() => expect(marks()).toHaveLength(0));
  });

  it('with reduced motion, disappears without a fade', async () => {
    const real = window.matchMedia.bind(window);
    vi.spyOn(window, 'matchMedia').mockImplementation((q: string): MediaQueryList => {
      if (!q.includes('prefers-reduced-motion')) return real(q);
      const reduced: Pick<MediaQueryList, 'matches' | 'media' | 'onchange' | 'addListener' | 'removeListener' | 'addEventListener' | 'removeEventListener' | 'dispatchEvent'> = {
        matches: true,
        media: q,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      };
      return reduced;
    });
    const { update } = await mountMixed({ testHighlightDurationMs: 80 });
    const states: string[] = [];
    const observer = new MutationObserver(() => {
      for (const m of marks()) states.push(`${m.dataset['state']}|${m.style.transition}`);
    });
    observer.observe(document.body, { subtree: true, attributes: true, childList: true });
    await update({ highlight: hl(MIXED.top[0] as PdfBox) });
    await vi.waitFor(() => expect(marks()).toHaveLength(1));
    await vi.waitFor(() => expect(marks()).toHaveLength(0));
    observer.disconnect();
    expect(states.length).toBeGreaterThan(0);
    expect(states.some((s) => s.startsWith('fading'))).toBe(false);
    expect(states.some((s) => s.includes('opacity'))).toBe(false);
  });
});

describe('highlight: a new PDF', () => {
  async function swapped(n: number, old: HTMLElement) {
    await vi.waitFor(() => expect(pageEl(n)).not.toBe(old), { timeout: 10_000 });
  }

  it('removes the mark when a new PDF replaces the one it is on, and does not move the view', async () => {
    const { update } = await mount({ pdf: fx('solid-a'), testHighlightDurationMs: hold });
    await waitRendered(1);
    await update({ highlight: hl({ page: 2, x: 100, y: 100, width: 50, height: 20 }) });
    await vi.waitFor(() => expect(marks()).toHaveLength(1));
    const old = pageEl(2);
    const top = old.getBoundingClientRect().top;
    await update({ pdf: fx('solid-b') });
    await swapped(2, old);
    expect(marks()).toHaveLength(0);
    expect(pageEl(2).getBoundingClientRect().top).toBeCloseTo(top, 0);
    await tick(200);
    expect(marks()).toHaveLength(0);
  });

  it('a highlight that comes with a new PDF is shown on the new PDF once it is on screen', async () => {
    const { update } = await mount({ pdf: fx('solid-a'), testHighlightDurationMs: hold });
    await waitRendered(1);
    const old = pageEl(3);
    await update({ pdf: fx('solid-b'), highlight: hl({ page: 3, x: 100, y: 600, width: 200, height: 40 }) });
    // Never drawn on the old document's page.
    expect(old.querySelector('[data-slot="pdf-highlight"]')).toBeNull();
    await swapped(3, old);
    await vi.waitFor(() => expect(marks()).toHaveLength(1));
    expect(onlyMark().closest('[data-slot="pdf-page"]')).toBe(pageEl(3));
    expect(inside(rectOf(onlyMark()), viewRect())).toBe(true);
    await expect.element(page.getByRole('status')).toHaveTextContent('Highlighted on page 3');
  });

  it('a pending highlight is dropped when the PDF changes again before it is shown', async () => {
    const { update } = await mount({ pdf: fx('solid-a'), testHighlightDurationMs: hold });
    await waitRendered(1);
    const old = pageEl(1);
    await update({ pdf: fx('solid-b'), highlight: hl({ page: 3, x: 100, y: 600, width: 200, height: 40 }) });
    await update({ pdf: fx('solid-c') });
    await swapped(1, old);
    await tick(300);
    expect(marks()).toHaveLength(0);
    expect(scroller().scrollTop).toBe(0);
    expect(page.getByRole('status').element().textContent).toBe('');
  });

  it('a highlight with no PDF is dropped, and not shown when a PDF arrives later', async () => {
    const { update } = await mount({ pdf: null, testHighlightDurationMs: hold, highlight: hl(MIXED.bottom[0] as PdfBox) });
    await update({ pdf: fx('mixed') });
    await waitRendered(1);
    await tick(200);
    expect(marks()).toHaveLength(0);
    expect(scroller().scrollTop).toBe(0);
  });

  it('a highlight given with the first PDF is shown when it appears', async () => {
    await mount({ pdf: fx('mixed'), testHighlightDurationMs: hold, highlight: hl(MIXED.bottom[1] as PdfBox) });
    await waitRendered(2);
    expect(inside(rectOf(onlyMark()), viewRect())).toBe(true);
  });
});

describe('highlight: how it looks and what it says', () => {
  for (const theme of ['light', 'dark'] as const) {
    it(`has an outline with at least 3:1 contrast against the page and a light fill (${theme})`, async () => {
      const { update } = await mountMixed({ theme });
      await update({ highlight: hl(MIXED.top[0] as PdfBox) });
      await vi.waitFor(() => expect(marks()).toHaveLength(1));
      const style = getComputedStyle(onlyMark());
      const pageBg = parseRgb(getComputedStyle(pageEl(1)).backgroundColor);
      for (const side of ['top', 'right', 'bottom', 'left'] as const) {
        expect(style.getPropertyValue(`border-${side}-style`)).toBe('solid');
        expect(parseFloat(style.getPropertyValue(`border-${side}-width`))).toBeGreaterThanOrEqual(2);
      }
      const outline = parseRgb(style.borderTopColor);
      expect(outline[3]).toBe(1);
      expect(contrast(outline, pageBg)).toBeGreaterThanOrEqual(3);
      const fill = parseRgb(style.backgroundColor);
      expect(fill[3]).toBeGreaterThan(0);
      expect(fill[3]).toBeLessThanOrEqual(0.2);
    });
  }

  it('is decorative: hidden from assistive technology and lets clicks through', async () => {
    const onPointClick = vi.fn();
    const { update } = await mountMixed({ onPointClick });
    await update({ highlight: hl(MIXED.top[0] as PdfBox) });
    await vi.waitFor(() => expect(marks()).toHaveLength(1));
    expect(onlyMark().getAttribute('aria-hidden')).toBe('true');
    expect(getComputedStyle(onlyMark()).pointerEvents).toBe('none');
    const m = rectOf(onlyMark());
    const p = rectOf(pageEl(1));
    const center = { x: (m.left + m.right) / 2 - p.left, y: (m.top + m.bottom) / 2 - p.top };
    expect(document.elementFromPoint(p.left + center.x, p.top + center.y)?.closest('[data-slot="pdf-highlight"]')).toBeNull();
    await userEvent.click(page.elementLocator(pageEl(1)), { position: center });
    const box = MIXED.top[0];
    expectLastPoint(onPointClick, { page: 1, x: box.x + box.width / 2, y: box.y + box.height / 2 });
  });

  it('announces politely which page it is on, again for a new token', async () => {
    const { update } = await mountMixed();
    const status = page.getByRole('status');
    expect(status.element().getAttribute('aria-live')).toBe('polite');
    const box = MIXED.bottom[1] as PdfBox;
    await update({ highlight: { box, token: 7 } });
    await expect.element(status).toHaveTextContent('Highlighted on page 2');
    const first = status.element().textContent;
    await update({ highlight: { box, token: 8 } });
    await vi.waitFor(() => expect(status.element().textContent).not.toBe(first));
    expect(status.element().textContent?.trim()).toBe('Highlighted on page 2');
    await update({ highlight: null });
    expect(status.element().textContent).toBe('');
  });
});
