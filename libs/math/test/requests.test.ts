// Nothing leaves our origin: loading MathJax, typesetting, and the fonts the page then draws with
// are all files of our own build. A second loadMath fetches nothing.
import { describe, expect, it } from 'vitest';
import { loadMath } from '../src/index';
import { WOFF2_FILES } from '../src/font-files';
import { clearStage, shown, startRequestLog, takeRequestLog } from './harness';

const ours = new Set(Object.values(WOFF2_FILES).map((u) => new URL(u, location.href).href));

/** The URLs in the `src` of every @font-face rule of MathJax's stylesheet. */
function fontFaceUrls(): string[] {
  const sheet = (document.getElementById('MJX-CHTML-styles') as HTMLStyleElement | null)?.sheet;
  expect(sheet).toBeTruthy();
  const urls: string[] = [];
  for (const rule of Array.from(sheet?.cssRules ?? [])) {
    if (!(rule instanceof CSSFontFaceRule)) continue;
    for (const m of rule.style.getPropertyValue('src').matchAll(/url\("?([^")]+)"?\)/g)) urls.push(new URL(m[1] ?? '', location.href).href);
  }
  return urls;
}

describe('requests', () => {
  it('loading and typesetting request only files from the page\'s own origin, and the fonts are our hashed copies', { timeout: 60_000 }, async () => {
    await startRequestLog();
    const math = await loadMath();
    shown(math, '\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}', { display: true });
    shown(math, '\\mathbb{R}^n \\to \\mathcal{C}, \\; \\alpha\\beta\\gamma', {});
    shown(math, '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}', { display: true });
    await document.fonts.ready;
    const seen = await takeRequestLog();
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const all = [...seen, ...resources];
    expect(all.length).toBeGreaterThan(0);
    const foreign = all.filter((url) => !url.startsWith('data:') && !url.startsWith('blob:') && new URL(url).origin !== location.origin);
    expect(foreign, foreign.join('\n')).toEqual([]);
    // Every font the stylesheet can ask for is one of our hashed files; every font requested is one.
    const faces = fontFaceUrls();
    expect(faces.length).toBeGreaterThan(0);
    for (const url of faces) expect(ours.has(url), url).toBe(true);
    // The dev server also answers `<file>.woff2?import…` with the small module that names the file:
    // that request is for the same file of ours, so it is judged without its query.
    const path = (u: string): string => new URL(u).origin + new URL(u).pathname;
    const ourPaths = new Set([...ours].map(path));
    const isOurs = (u: string): boolean => ours.has(u) || (new URL(u).searchParams.has('import') && ourPaths.has(path(u)));
    for (const url of all.filter((u) => /\.woff2(\?|$)/.test(new URL(u).pathname + new URL(u).search))) expect(isOurs(url), url).toBe(true);
    // At least one MathJax face has been loaded by the browser to draw what is on the page.
    const loaded = [...document.fonts].filter((f) => /MJX/i.test(f.family) && f.status === 'loaded');
    expect(loaded.length).toBeGreaterThan(0);
    clearStage();
  });

  it('a second loadMath resolves with the same renderer and requests nothing', async () => {
    const first = await loadMath();
    await startRequestLog();
    const second = await loadMath();
    const seen = await takeRequestLog();
    expect(second).toBe(first);
    // The test runner's own traffic goes over its WebSocket; anything that is a file is ours to explain.
    expect(seen.filter((u) => /mathjax|engine|font|woff2|\.m?[jt]s(\?|$)/i.test(u)), seen.join('\n')).toEqual([]);
  });
});
