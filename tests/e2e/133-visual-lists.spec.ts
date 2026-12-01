import { expect, test } from '@playwright/test';
import { cursorAtEndOf } from './collab';
import { createProject, documentText, expectOutcome, expectPdfText, replaceText } from './helpers';
import { chooseMode, drawn } from './visual';

const MAIN = String.raw`\documentclass{article}
\begin{document}
\begin{itemize}
  \item Apples
\end{itemize}
After the list.
\end{document}
`;

test('Enter adds an item, Enter on an empty item ends the list, Tab nests', async ({ page }, testInfo) => {
  await createProject(page, 'Lists');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');
  await chooseMode(page, 'Visual');
  const markers = drawn(page, 'cm-ol-visual-itemMarker');
  await expect(markers).toHaveCount(1);

  await cursorAtEndOf(page, 'Apples');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Bananas');
  await expect(markers).toHaveCount(2);
  await expectPdfText(page, 'Bananas');
  await page.locator('[data-editor-path]:not([hidden]) .cm-content').focus();

  await page.keyboard.press('Enter');
  await expect(markers).toHaveCount(3);
  await page.keyboard.press('Enter');
  await expect(markers).toHaveCount(2);
  await page.keyboard.type('Done.');

  await cursorAtEndOf(page, 'Bananas');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Small ones');
  await expect(markers).toHaveCount(3);
  await page.screenshot({ path: testInfo.outputPath('lists.png') });

  await chooseMode(page, 'Code');
  const text = await documentText(page);
  expect(text).toMatch(/\\item Bananas/);
  expect(text).toMatch(/\\begin\{itemize\}[\s\S]*\\item Bananas[\s\S]*\\begin\{itemize\}[\s\S]*\\item Small ones[\s\S]*\\end\{itemize\}[\s\S]*\\end\{itemize\}/);
  const done = text.split('\n').find((line) => line.includes('Done.')) ?? '';
  expect(done).not.toContain('\\item');
  expect(text.indexOf('Done.')).toBeGreaterThan(text.lastIndexOf('\\end{itemize}'));
  await expectOutcome(page, 'ok');
  await expectPdfText(page, 'Small ones');
  await expectPdfText(page, 'Done.');
});
