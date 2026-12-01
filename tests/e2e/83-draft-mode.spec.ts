import { expect, test, type Page } from '@playwright/test';
import { choicesNote, expectCompiledAfter, finishedCompiles, importAndCompile, noisePng, pdfImageCount, setChoice } from './compile-tools';
import { downloadPdf, expectOutcome, pdfPages, pdfText, status } from './helpers';

const SIDE = 1600;
const MAIN = String.raw`\documentclass{article}
\usepackage{graphicx}
\begin{document}
Beforetext of the report.

\includegraphics[width=8cm]{figures/big.png}

Aftertext of the report.
\end{document}
`;

const msOf = async (page: Page) => Number(await status(page).getAttribute('data-ms'));

test('draft mode leaves a large image out and keeps its box; normal mode puts it back', async ({ page }, testInfo) => {
  const image = noisePng(SIDE);
  await importAndCompile(page, 'Draft report', { 'main.tex': MAIN, 'figures/big.png': image });
  await expectOutcome(page, 'ok');
  const normalMs = await msOf(page);
  const normal = await downloadPdf(page);
  expect(pdfImageCount(normal)).toBe(1);
  expect(normal.length).toBeGreaterThan(SIDE * SIDE * 3 * 0.9);
  expect(pdfText(normal)).toContain('Aftertext of the report.');

  await setChoice(page, 'Draft mode', true);
  await expectOutcome(page, 'ok');
  await expect(choicesNote(page)).toContainText('Draft: images are left out.');
  const draftMs = await msOf(page);
  const draft = await downloadPdf(page);
  expect(pdfImageCount(draft)).toBe(0);
  expect(draft.length).toBeLessThan(image.length / 10);
  expect(pdfText(draft)).toContain('big.png');
  expect(pdfPages(draft)).toBe(pdfPages(normal));
  expect(pdfText(draft)).toContain('Aftertext of the report.');
  await page.screenshot({ path: testInfo.outputPath('draft.png') });

  const before = await finishedCompiles(page);
  await choicesNote(page).getByRole('button', { name: 'Turn off draft mode', exact: true }).click();
  await expectCompiledAfter(page, before);
  await expectOutcome(page, 'ok');
  await expect(choicesNote(page)).toHaveCount(0);
  const again = await downloadPdf(page);
  expect(pdfImageCount(again)).toBe(1);
  expect(again.length).toBeGreaterThan(SIDE * SIDE * 3 * 0.9);
  const normalAgainMs = await msOf(page);

  const times = `normal ${normalMs} ms (first compile, engine warm-up included), draft ${draftMs} ms, normal again ${normalAgainMs} ms`;
  testInfo.annotations.push({ type: 'compile times', description: times });
  console.log(`e2e 83 compile times: ${times}`);
});
