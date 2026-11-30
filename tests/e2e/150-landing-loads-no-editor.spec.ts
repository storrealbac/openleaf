// e2e 150 (M5 Review Focus 6): a first visit to the landing page downloads no code of the
// editor, the PDF viewer, the engine, the spell check, MathJax, Yjs or CodeMirror; opening the
// app then does download the editor's. Checked two ways, because chunk names are not a
// contract: by the names the split gives its chunks (route modules are named after their
// files, a lazy part after the module it imports: apps/web/CODE-SPLITTING.md), and by
// strings each library's code always holds, whatever chunk it lands in.
import { expect, test, type Page } from '@playwright/test';
import { createProject } from './helpers';

/** Every JavaScript file the page downloads while `run` runs: its URL and its text. */
async function scriptsDuring(page: Page, run: () => Promise<void>): Promise<{ url: string; text: string }[]> {
  const found: Promise<{ url: string; text: string }>[] = [];
  const onResponse = (response: { url(): string; text(): Promise<string> }) => {
    const url = response.url();
    if (/\.m?js(\?|$)/.test(url)) found.push(response.text().then((text) => ({ url, text }), () => ({ url, text: '' })));
  };
  page.context().on('response', onResponse);
  await run();
  await page.waitForLoadState('networkidle');
  page.context().off('response', onResponse);
  return Promise.all(found);
}

const fileName = (url: string) => new URL(url).pathname.split('/').pop() ?? '';

/** Chunk names of the app's own parts (Vite names a chunk after its module): the editor's route, the app layout, the lazy parts. */
const APP_CHUNKS = /^(project|projects|app-layout|Workspace|EditorPane|HistoryView|ReviewPanel|ChatPane|ShareDialog|CommandPalette|SymbolPalette|FormatToolbar|pdf-viewer\.client|pdf\.worker|worker|spell-engine|math-engine)-[\w-]+\.js$/;

/** A string each library's code holds, minified or not. */
const MARKERS: Readonly<Record<string, string>> = {
  CodeMirror: '.cm-scroller',
  'merge view': 'cm-mergeView',
  'PDF.js': 'GlobalWorkerOptions',
  Yjs: 'Yjs was already imported',
  engine: 'busytex.wasm',
  'spell check': 'hunspell',
  MathJax: 'MathJax',
};

test('the landing page downloads no editor, PDF viewer, engine, spell check, MathJax, Yjs or CodeMirror code', async ({ page }) => {
  const scripts = await scriptsDuring(page, async () => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });
  expect(scripts.length).toBeGreaterThan(0);
  const names = scripts.map((s) => fileName(s.url));
  expect(names.filter((n) => APP_CHUNKS.test(n))).toEqual([]);
  expect(names.filter((n) => /editor|pdf|codemirror|yjs|mathjax|hunspell|busytex|engine|spell/i.test(n))).toEqual([]);
  for (const [library, marker] of Object.entries(MARKERS)) {
    expect(
      scripts.filter((s) => s.text.includes(marker)).map((s) => fileName(s.url)),
      `${library} on the landing page`,
    ).toEqual([]);
  }
});

test('opening a project does download the editor, Yjs, the engine adapter and, with a PDF, PDF.js', async ({ page }) => {
  await page.goto('/');
  const scripts = await scriptsDuring(page, async () => {
    // Waits for the first compile, so the PDF viewer has been asked for.
    await createProject(page, 'Code splitting check');
    await expect(page.locator('[data-slot="pdf-page"]').first()).toBeVisible({ timeout: 120_000 });
  });
  const names = scripts.map((s) => fileName(s.url));
  expect(names.some((n) => /^project-[\w-]+\.js$/.test(n))).toBe(true);
  expect(names.some((n) => /^pdf-viewer\.client-[\w-]+\.js$/.test(n))).toBe(true);
  // The spell check and MathJax are not asserted: they load later still (an idle moment, the
  // visual mode or a formula), and only when used.
  for (const library of ['CodeMirror', 'PDF.js', 'Yjs', 'engine'] as const) {
    const marker = MARKERS[library] ?? '';
    expect(
      scripts.some((s) => s.text.includes(marker)),
      `${library} in the app`,
    ).toBe(true);
  }
  // The history (with the merge view) is not opened, so its code is not downloaded.
  expect(names.filter((n) => /^HistoryView-[\w-]+\.js$/.test(n))).toEqual([]);
});

// The public pages are read on phones too (the app itself is for desktop browsers): none of
// them is wider than a phone's screen, in any language. Found by looking: the header's links
// and a licence note's long address each pushed a page sideways.
test('the public pages fit a phone’s width, in every language', async ({ page }) => {
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 740 });
    for (const path of ['/', '/es', '/de', '/fr', '/privacy', '/es/privacy', '/de/privacy', '/fr/privacy', '/licenses', '/es/licenses', '/de/licenses', '/fr/licenses']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(scrollWidth, `${path} at ${width} px`).toBeLessThanOrEqual(width);
    }
  }
});
