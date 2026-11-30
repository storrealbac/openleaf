import { beforeAll, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { MIXED, loadFixture } from './fixtures';
import { expectLastPoint, inkRect, mount, pageEl, scroller, tick, viewRect, waitRendered, zoomInTo, type Rect } from './helpers';

let mixed: Uint8Array = new Uint8Array();
beforeAll(async () => {
  mixed = await loadFixture('mixed');
});

const center = (r: Rect) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });

/** Double-clicks the center of a black box found in the pixels of page `n`. */
async function doubleClickInk(n: number, half: 'top' | 'bottom') {
  const c = center(inkRect(n, half));
  const p = pageEl(n).getBoundingClientRect();
  await userEvent.dblClick(page.elementLocator(pageEl(n)), { position: { x: c.x - p.left, y: c.y - p.top } });
}

/** The PDF point under the center of the view, from the page's size in the fixture, not from the viewer. */
function expectedCenter(): { page: number; x: number; y: number } {
  const c = center(viewRect());
  const el = document.elementFromPoint(c.x, c.y)?.closest<HTMLElement>('[data-slot="pdf-page"]');
  if (!el) throw new Error('no page at the center of the view');
  const n = Number(el.dataset['page']);
  const size = MIXED.sizes[n - 1];
  if (!size) throw new Error(`no size for page ${n}`);
  const r = el.getBoundingClientRect();
  return { page: n, x: ((c.x - r.left) / r.width) * size.width, y: size.height - ((c.y - r.top) / r.height) * size.height };
}

describe('onLocate', () => {
  for (const [n, half, zoom] of [
    [1, 'top', 'fit width'],
    [2, 'bottom', 'fit width'],
    [3, 'top', '125 %'],
  ] as const) {
    it(`a double click reports the page and PDF point (page ${n}, ${half}, ${zoom})`, async () => {
      const onLocate = vi.fn();
      const onPointClick = vi.fn();
      await mount({ pdf: mixed, onLocate, onPointClick });
      await waitRendered(1);
      if (zoom !== 'fit width') await zoomInTo(125);
      pageEl(n).scrollIntoView({ block: half === 'top' ? 'start' : 'end', inline: 'center' });
      await waitRendered(n);
      await doubleClickInk(n, half);
      const box = MIXED[half][n - 1];
      if (!box) throw new Error('no box');
      expect(onLocate).toHaveBeenCalledTimes(1);
      const want = { page: n, x: box.x + box.width / 2, y: box.y + box.height / 2 };
      expectLastPoint(onLocate, want);
      // The clicks of a double click are still clicks.
      expect(onPointClick).toHaveBeenCalledTimes(2);
      expectLastPoint(onPointClick, want);
    });
  }

  it('a single click reports a point click and does not locate', async () => {
    const onLocate = vi.fn();
    const onPointClick = vi.fn();
    await mount({ pdf: mixed, onLocate, onPointClick });
    await waitRendered(1);
    await userEvent.click(page.elementLocator(pageEl(1)), { position: { x: 100, y: 100 } });
    await tick(400);
    expect(onPointClick).toHaveBeenCalledTimes(1);
    expect(onLocate).not.toHaveBeenCalled();
  });

  it('a double click outside the pages does not locate', async () => {
    const onLocate = vi.fn();
    await mount({ pdf: mixed, onLocate });
    await waitRendered(1);
    await userEvent.dblClick(page.elementLocator(scroller()), { position: { x: 4, y: 4 } });
    expect(onLocate).not.toHaveBeenCalled();
  });

  for (const key of ['{Shift>}{F10}{/Shift}', '{ContextMenu}'] as const) {
    it(`on the focused pages, ${key} locates the center of the view`, async () => {
      const onLocate = vi.fn();
      await mount({ pdf: mixed, onLocate });
      await waitRendered(1);
      scroller().scrollTop = pageEl(2).offsetTop - 100;
      await waitRendered(2);
      const pages = page.getByRole('region', { name: 'PDF pages' });
      await expect.element(pages).toHaveAttribute('aria-keyshortcuts', 'Shift+F10 ContextMenu');
      (pages.element() as HTMLElement).focus();
      const expected = expectedCenter();
      await userEvent.keyboard(key);
      expect(onLocate).toHaveBeenCalledTimes(1);
      expect(onLocate).toHaveBeenCalledWith({ page: expected.page, x: expect.closeTo(expected.x, 0) as number, y: expect.closeTo(expected.y, 0) as number });
      expect(document.activeElement).toBe(pages.element());
    });
  }

  it('the toolbar button locates the center of the view', async () => {
    const onLocate = vi.fn();
    await mount({ pdf: mixed, onLocate });
    await waitRendered(1);
    await zoomInTo(125);
    scroller().scrollTop = pageEl(3).offsetTop + 50;
    scroller().scrollLeft = pageEl(3).offsetLeft;
    await waitRendered(3);
    const expected = expectedCenter();
    await userEvent.click(page.getByRole('button', { name: 'Go to the source of the center of the view' }));
    expect(onLocate).toHaveBeenCalledWith({ page: 3, x: expect.closeTo(expected.x, 0) as number, y: expect.closeTo(expected.y, 0) as number });
  });

  it('the center of the view in the gap between pages locates the nearest edge of the page above', async () => {
    const onLocate = vi.fn();
    await mount({ pdf: mixed, onLocate });
    await waitRendered(1);
    const s = scroller();
    const gapMiddle = pageEl(2).offsetTop - 6;
    s.scrollTop = gapMiddle - s.clientHeight / 2;
    await waitRendered(1);
    await userEvent.click(page.getByRole('button', { name: 'Go to the source of the center of the view' }));
    expect(onLocate).toHaveBeenCalledWith({ page: 1, x: expect.any(Number) as number, y: expect.closeTo(0, 0) as number });
  });

  it('without onLocate there is no button, no shortcut, and the keys do nothing', async () => {
    await mount({ pdf: mixed });
    await waitRendered(1);
    expect(page.getByRole('button', { name: 'Go to the source of the center of the view' }).query()).toBeNull();
    expect(scroller().hasAttribute('aria-keyshortcuts')).toBe(false);
    for (const init of [{ key: 'F10', shiftKey: true }, { key: 'ContextMenu' }]) {
      const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
      scroller().dispatchEvent(event);
      expect(event.defaultPrevented, init.key).toBe(false);
    }
  });

  it('with no document the button is disabled and the keys do nothing', async () => {
    const onLocate = vi.fn();
    await mount({ pdf: null, onLocate });
    await expect.element(page.getByRole('button', { name: 'Go to the source of the center of the view' })).toBeDisabled();
    scroller().focus();
    await userEvent.keyboard('{Shift>}{F10}{/Shift}');
    expect(onLocate).not.toHaveBeenCalled();
  });

  it('a double click on a page does not select text around the viewer', async () => {
    await mount({ pdf: mixed, onLocate: () => undefined });
    await waitRendered(1);
    await userEvent.dblClick(page.elementLocator(pageEl(1)), { position: { x: 200, y: 200 } });
    expect(window.getSelection()?.toString() ?? '').toBe('');
  });
});
