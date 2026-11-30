// The font: our tables cover every file the font names, and a character of a range not fetched up
// front is typeset once its data arrives (the element is filled in place).
import { describe, expect, it, vi } from 'vitest';
import { MathJaxNewcmFont } from '@mathjax/mathjax-newcm-font/js/chtml.js';
import { DYNAMIC_FILES, WOFF2_FILES } from '../src/font-files';
import { PRELOADED_FONT_FILES } from '../src/engine';
import { loadMath, MATH_FAILED_ATTRIBUTE, MATH_PENDING_ATTRIBUTE, MATH_SETTLED_EVENT } from '../src/index';
import { clearStage, rendered, stage } from './harness';

/** The font's own tables, which MathJax's types keep protected. */
const font = MathJaxNewcmFont as unknown as {
  dynamicFiles: Record<string, unknown>;
  defaultFonts: Record<string, { src?: string }>;
};

describe('font files', () => {
  it('every dynamic range the font names has a loader, and no loader is for a range it does not name', () => {
    const named = Object.keys(font.dynamicFiles).sort();
    expect(named.length).toBe(40);
    expect(Object.keys(DYNAMIC_FILES).sort()).toEqual(named);
    for (const name of PRELOADED_FONT_FILES) expect(named).toContain(name);
  });

  it('every WOFF2 file the stylesheet can name is in the table, with a URL of our own', () => {
    const files = Object.values(font.defaultFonts).map((f) => /%%URL%%\/([^")]+)/.exec(f.src ?? '')?.[1]);
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) expect(file && WOFF2_FILES[file], String(file)).toBeTruthy();
    expect(Object.keys(WOFF2_FILES)).toHaveLength(105);
    for (const url of Object.values(WOFF2_FILES)) expect(new URL(url, location.href).origin).toBe(location.origin);
  });

  it('the WOFF2 files are fonts, not a page answered in their place', async () => {
    const url = WOFF2_FILES['mjx-ncm-n.woff2'];
    expect(url).toBeTruthy();
    const bytes = new Uint8Array(await (await fetch(url as string)).arrayBuffer());
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('wOF2');
  });
});

describe('a range fetched when first needed', () => {
  it('a Hebrew letter in \\text: an element at once, filled when its range arrives; then synchronous', { timeout: 30_000 }, async () => {
    const math = await loadMath();
    const first = rendered(math, '\\text{שלום} = x');
    expect(first).not.toBeNull();
    const el = first as HTMLElement;
    stage().append(el);
    expect(el.getAttribute('aria-label')).toBe('\\text{שלום} = x');
    expect(el.getAttribute('role')).toBe('math');
    // Either it was already there (another test fetched it), or it is pending and gets filled.
    const wasPending = el.hasAttribute(MATH_PENDING_ATTRIBUTE);
    const events: { pending: boolean; failed: boolean; typeset: boolean }[] = [];
    el.addEventListener(MATH_SETTLED_EVENT, () =>
      events.push({ pending: el.hasAttribute(MATH_PENDING_ATTRIBUTE), failed: el.hasAttribute(MATH_FAILED_ATTRIBUTE), typeset: el.querySelector('mjx-math') !== null }),
    );
    await vi.waitFor(() => expect(el.hasAttribute('data-math-pending')).toBe(false), { timeout: 20_000, interval: 50 });
    if (wasPending) {
      // Once, and only after the element has its final content and attributes.
      await new Promise((r) => setTimeout(r, 50));
      expect(events).toEqual([{ pending: false, failed: false, typeset: true }]);
    } else {
      expect(events).toEqual([]);
    }
    expect(el.hasAttribute('data-math-failed')).toBe(false);
    expect(el.querySelector('mjx-math')).not.toBeNull();
    expect(el.querySelector('mjx-assistive-mml')?.textContent).toContain('שלום');
    expect(el.getAttribute('aria-label')).toBe('\\text{שלום} = x');
    // Now the range is loaded: the same formula is typeset synchronously.
    const again = rendered(math, '\\text{שלום} = y');
    expect(again?.hasAttribute('data-math-pending')).toBe(false);
    expect(again?.querySelector('mjx-math')).not.toBeNull();
    clearStage();
  });

  it('while a range is being fetched, a rejected formula is still null at once', async () => {
    const math = await loadMath();
    const pending = rendered(math, '\\text{Привет}');
    expect(pending).not.toBeNull();
    expect(rendered(math, '\\frac{1}')).toBeNull();
    expect(rendered(math, '\\undefinedmacro')).toBeNull();
    const ok = rendered(math, 'a + b');
    expect(ok).not.toBeNull();
    await vi.waitFor(() => expect(ok?.hasAttribute('data-math-pending')).toBe(false), { timeout: 20_000, interval: 50 });
    expect(ok?.querySelector('mjx-math')).not.toBeNull();
  });
});
