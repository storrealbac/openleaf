// e2e 83: draft mode leaves a large image out of the PDF and keeps its box (the
// frame graphicx draws, with the file's name in it); the layout does not change;
// normal mode puts the image back. The times of a normal and a draft compile are
// reported, not compared: the machine is shared, so a ratio would be noise.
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
  // The image's pixels are in the PDF: about SIDE² x 3 bytes that do not compress.
  expect(normal.length).toBeGreaterThan(SIDE * SIDE * 3 * 0.9);
  expect(pdfText(normal)).toContain('Aftertext of the report.');

  await setChoice(page, 'Draft mode', true);
  await expectOutcome(page, 'ok');
  // Said in words near the PDF while it is on.
  await expect(choicesNote(page)).toContainText('Draft: images are left out.');
  const draftMs = await msOf(page);
  const draft = await downloadPdf(page);
  // The image's bytes are not in the PDF; its box is (graphicx draws a frame with the file's name).
  expect(pdfImageCount(draft)).toBe(0);
  expect(draft.length).toBeLessThan(image.length / 10);
  expect(pdfText(draft)).toContain('big.png');
  // The layout does not change.
  expect(pdfPages(draft)).toBe(pdfPages(normal));
  expect(pdfText(draft)).toContain('Aftertext of the report.');
  await page.screenshot({ path: testInfo.outputPath('draft.png') });

  // Back to normal from the words above the PDF: the image is in the PDF again.
  const before = await finishedCompiles(page);
  await choicesNote(page).getByRole('button', { name: 'Turn off draft mode', exact: true }).click();
  await expectCompiledAfter(page, before);
  await expectOutcome(page, 'ok');
  await expect(choicesNote(page)).toHaveCount(0);
  const again = await downloadPdf(page);
  expect(pdfImageCount(again)).toBe(1);
  expect(again.length).toBeGreaterThan(SIDE * SIDE * 3 * 0.9);
  const normalAgainMs = await msOf(page);

  // Reported, not asserted.
  const times = `normal ${normalMs} ms (first compile, engine warm-up included), draft ${draftMs} ms, normal again ${normalAgainMs} ms`;
  testInfo.annotations.push({ type: 'compile times', description: times });
  console.log(`e2e 83 compile times: ${times}`);
});
