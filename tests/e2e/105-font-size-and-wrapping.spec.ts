// e2e 105: the font size and line wrapping of the editor settings change every open
// editor at once (the one shown and one in another tab), in place (the same editors,
// not new ones), and survive a reload. A hidden editor scrolled to its end is still
// there when its tab is shown again, before and after the change.
import { expect, test, type Page } from '@playwright/test';
import { editorTab, editorOf, fileRow } from './actions';
import { importProject } from './compile-tools';
import { chooseIn, closeEditorSettings, fontSizeOf, openEditorSettings, setSwitch } from './editor-aids';
import { expectOutcome } from './helpers';

const MAIN = String.raw`\documentclass{article}
\begin{document}
\input{chapters/long}
\end{document}
`;
const LONG = Array.from({ length: 300 }, (_, i) => `Line ${i + 1} of a long chapter about quokkas and their islands, written out so that it is wider than the editor pane at the default size.`).join('\n') + '\n';
const PATHS = ['main.tex', 'chapters/long.tex'];

const wraps = (page: Page, path: string) => editorOf(page, path);

/** Marks each mounted editor's element, to tell later whether it is still the same one. */
async function markEditors(page: Page): Promise<void> {
  for (const path of PATHS) await page.locator(`[data-editor-path="${path}"] .cm-editor`).evaluate((el) => ((el as HTMLElement & { e2eMark?: true }).e2eMark = true));
}

async function stillMarked(page: Page, path: string): Promise<boolean> {
  return page.locator(`[data-editor-path="${path}"] .cm-editor`).evaluate((el) => (el as HTMLElement & { e2eMark?: true }).e2eMark === true);
}

/**
 * Shows the tab of `path` and checks that its last line is in view (it was scrolled there).
 * Soft: the rest of the test runs either way, and the report says which of the two
 * moments (hidden and shown with no change, or after a change made while hidden) lost it.
 */
async function showAndExpectEnd(page: Page, path: string, moment: string): Promise<void> {
  await editorTab(page, path).click();
  await expect(editorOf(page, path)).toBeVisible();
  await expect.soft(page.locator(`[data-editor-path="${path}"] .cm-line`, { hasText: 'Line 300 of' }), `still at its end ${moment}`).toBeInViewport();
}

test('font size and wrapping change every open editor in place, and survive a reload', async ({ page }, testInfo) => {
  await importProject(page, 'Editor look', { 'main.tex': MAIN, 'chapters/long.tex': LONG });
  await expectOutcome(page, 'ok');

  // Both files open; the long one scrolled to its end, then hidden behind main.tex.
  await fileRow(page, 'chapters/long.tex').click();
  await expect(editorOf(page, 'chapters/long.tex')).toBeVisible();
  await editorOf(page, 'chapters/long.tex').click();
  await page.keyboard.press('ControlOrMeta+End');
  await expect(page.locator('[data-editor-path="chapters/long.tex"] .cm-line', { hasText: 'Line 300 of' })).toBeInViewport();
  await editorTab(page, 'main.tex').click();
  await expect(editorOf(page, 'main.tex')).toBeVisible();
  // Hidden and shown again without any change: still at its end.
  await showAndExpectEnd(page, 'chapters/long.tex', 'after being hidden with no change');
  await editorTab(page, 'main.tex').click();

  for (const path of PATHS) {
    expect(await fontSizeOf(page, path)).toBe('14px');
    await expect(wraps(page, path)).toHaveClass(/cm-lineWrapping/);
  }
  await markEditors(page);

  const dialog = await openEditorSettings(page);
  await chooseIn(page, dialog, 'Font size', '20 px');
  await setSwitch(dialog, 'Wrap long lines', false);
  await closeEditorSettings(page);

  // Every open editor, the hidden one too, at once and in place.
  for (const path of PATHS) {
    await expect.poll(() => fontSizeOf(page, path)).toBe('20px');
    await expect(wraps(page, path)).not.toHaveClass(/cm-lineWrapping/);
    expect(await stillMarked(page, path)).toBe(true);
  }
  // The hidden editor changed while it had no size on screen: shown again, it is still at its end.
  await showAndExpectEnd(page, 'chapters/long.tex', 'after the font size and wrapping changed while it was hidden');
  await page.screenshot({ path: testInfo.outputPath('large-no-wrap.png') });

  // A reload keeps both: they are this browser's settings.
  await page.reload();
  await expectOutcome(page, 'ok');
  await fileRow(page, 'chapters/long.tex').click();
  await expect(editorOf(page, 'chapters/long.tex')).toBeVisible();
  for (const path of PATHS) {
    await expect.poll(() => fontSizeOf(page, path)).toBe('20px');
    await expect(wraps(page, path)).not.toHaveClass(/cm-lineWrapping/);
  }
  const again = await openEditorSettings(page);
  await expect(again.getByRole('combobox', { name: 'Font size', exact: true })).toContainText('20 px');
  await expect(again.getByRole('switch', { name: 'Wrap long lines', exact: true })).toHaveAttribute('aria-checked', 'false');
  await closeEditorSettings(page);
});
