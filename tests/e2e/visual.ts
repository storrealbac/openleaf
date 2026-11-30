// Shared steps of e2e 130 to 137: the visual mode (apps/web/app/features/visual, M4h).
//
// The switch is a radio group named "Editing mode" at the end of the editor's tab bar, with
// the radios "Code" and "Visual" (aria-checked says which). It is this browser's choice
// (editor-aids/settings.ts), never the project's. The formatting toolbar is a `toolbar` named
// "Formatting" above the text (editors of a LaTeX file only): a combobox "Text style", then
// buttons named "Bold", "Italic", "Bulleted list", "Numbered list", ... (aria-pressed on the
// toggles). Narrow, the least used fold into "More formatting".
//
// In visual mode the editor draws its text with classes of its own (libs/editor/src/visual):
// `.cm-ol-visual-heading` (and `-section` ...), `.cm-ol-visual-bold`, `.cm-ol-visual-itemMarker`
// (a list's marker, not part of the text), `.cm-ol-visual-math` (a formula: while it waits
// `.cm-ol-visual-mathPending` with its source; typeset, MathJax's `mjx-container` inside),
// `.cm-ol-visual-mathRejected` (a formula MathJax rejected, shown as source with a dotted line).
// The DOM's text is then not the file's: read the file in code mode (`documentText`), or
// through the export.
import { expect, type Locator, type Page } from '@playwright/test';

/** The switch's group. */
export const modeSwitch = (page: Page): Locator => page.getByRole('radiogroup', { name: 'Editing mode', exact: true });

/** One of the switch's two radios. */
export const modeRadio = (page: Page, mode: 'Code' | 'Visual'): Locator => modeSwitch(page).getByRole('radio', { name: mode, exact: true });

/** Chooses a mode with the switch (a click) and waits until the shown editor has it. */
export async function chooseMode(page: Page, mode: 'Code' | 'Visual'): Promise<void> {
  await modeRadio(page, mode).click();
  await expect(modeRadio(page, mode)).toHaveAttribute('aria-checked', 'true');
  const editorRoot = page.locator('[data-editor-path]:not([hidden]) .cm-editor');
  if (mode === 'Visual') await expect(editorRoot).toHaveClass(/cm-ol-visualMode/);
  else await expect(editorRoot).not.toHaveClass(/cm-ol-visualMode/);
}

/** The visible editor's root (`.cm-editor`), which carries `cm-ol-visualMode` in visual mode. */
export const editorRoot = (page: Page): Locator => page.locator('[data-editor-path]:not([hidden]) .cm-editor');

/** Something the visible editor draws, by its class (without the leading dot). */
export const drawn = (page: Page, cls: string): Locator => page.locator(`[data-editor-path]:not([hidden]) .${cls}`);

/** The formatting toolbar. */
export const toolbar = (page: Page): Locator => page.getByRole('toolbar', { name: 'Formatting', exact: true });

/** A toolbar button by its name ("Bold", "Italic", ...). */
export const toolButton = (page: Page, name: string): Locator => toolbar(page).getByRole('button', { name, exact: true });

/** The toolbar's text style select. */
export const styleSelect = (page: Page): Locator => toolbar(page).getByRole('combobox', { name: 'Text style', exact: true });

/**
 * Typeset formulas in the visible editor: @lib/math's element (role math, named by its source)
 * inside a formula that is not waiting, with its final content (not pending, not fallen back).
 */
export const typesetFormulas = (page: Page): Locator =>
  page.locator('[data-editor-path]:not([hidden]) .cm-ol-visual-math:not(.cm-ol-visual-mathPending) [role="math"]:not([data-math-pending]):not([data-math-failed])');

/**
 * The requests that belong to MathJax: the app's chunk that imports it (composition/math-engine.ts,
 * built as `math-engine-<hash>.js`) and the font's WOFF2 faces (`mjx-ncm-…-<hash>.woff2`).
 */
export const MATH_REQUEST = /\/assets\/(math-engine-[^/]*\.js|mjx-ncm[^/]*\.woff2)(\?|$)/;

/** Records the page's MathJax requests from now on. */
export function mathRequests(page: Page): { urls(): readonly string[] } {
  const seen: string[] = [];
  page.on('request', (req) => {
    if (MATH_REQUEST.test(req.url())) seen.push(req.url());
  });
  return { urls: () => [...seen] };
}

/** This browser's stored editor settings (localStorage "editor-settings"), as the page reads them. */
export async function storedSettings(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(() => JSON.parse(localStorage.getItem('editor-settings') ?? '{}') as Record<string, unknown>);
}

/**
 * Leaves the editor for the toolbar with the keyboard: Escape (CodeMirror then lets the next Tab
 * move the focus instead of indenting), then Shift+Tab, which lands on the toolbar's tab stop
 * (the control above the text, just before the editor in the tab order).
 */
export async function keyboardToToolbar(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+Tab');
  await expect(toolbar(page).locator(':focus')).toHaveCount(1);
}
