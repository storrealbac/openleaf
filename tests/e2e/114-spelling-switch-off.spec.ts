// e2e 114: with this browser's spell check switch off, no file of spell check is requested
// (neither the engine's chunk, nor its .wasm, nor a dictionary) and nothing is marked, while a
// project is created, edited and compiled. Switching it on in the editor settings loads the
// engine and the English dictionary, and the misspelling is marked.
import { expect, test } from '@playwright/test';
import { closeEditorSettings, openEditorSettings } from './editor-aids';
import { createProject, expectOutcome, replaceText } from './helpers';
import { SPELL_REQUEST, expectMarked, misspellings, spellRequests, spellSwitch } from './spelling';

const MAIN = String.raw`\documentclass{article}
\begin{document}
We wrote teh first draft.
\end{document}
`;

/** Longer than the wait before the checker would load (3 s after opening without a compile) plus the editor's 1 s pause. */
const QUIET_MS = 5_000;

test('switched off, nothing of spell check is downloaded; switched on, the word is marked', async ({ page }, testInfo) => {
  // This browser's editor settings, as a visitor who switched spell check off earlier left them.
  await page.addInitScript(() => {
    if (localStorage.getItem('editor-settings') === null) localStorage.setItem('editor-settings', JSON.stringify({ v: 1, spellCheck: false }));
  });
  const requests = spellRequests(page);

  await createProject(page, 'Switched off');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');
  // Nothing to wait for when nothing happens: a bounded quiet time, longer than any wait of the spell check.
  await page.waitForTimeout(QUIET_MS);
  expect(requests.urls()).toEqual([]);
  await expect(misspellings(page)).toHaveCount(0);
  const dialog = await openEditorSettings(page);
  await expect(spellSwitch(dialog)).toHaveAttribute('aria-checked', 'false');

  // On: the engine and the dictionary of the project's language load, and the word is marked.
  await spellSwitch(dialog).click();
  await expect(spellSwitch(dialog)).toHaveAttribute('aria-checked', 'true');
  await closeEditorSettings(page);
  await expectMarked(page, 'teh');
  await expect(misspellings(page)).toHaveCount(1);
  const urls = requests.urls();
  expect(urls.some((u) => /spell-engine-/.test(u))).toBe(true);
  expect(urls.some((u) => /hunspell-[^/]*\.wasm/.test(u))).toBe(true);
  // One language: one .aff and one .dic.
  expect(urls.filter((u) => /\.dic(\?|$)/.test(u))).toHaveLength(1);
  expect(urls.filter((u) => /\.aff(\?|$)/.test(u))).toHaveLength(1);
  expect(urls.every((u) => SPELL_REQUEST.test(u))).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('switched-on.png') });
});
