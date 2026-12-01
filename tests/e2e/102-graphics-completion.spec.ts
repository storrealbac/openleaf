// e2e 102: an image dropped on the file tree is offered after \includegraphics{ by its
// path (text files are not), the choice goes in, and the image is in the PDF.
import { expect, test } from '@playwright/test';
import { dropFiles, editorOf, fileRow, treeSection } from './actions';
import { cursorAtEndOf } from './collab';
import { expectCompiledAfter, finishedCompiles, importAndCompile, noisePng, pdfImageCount } from './compile-tools';
import { completionOption, expectOffered, lineWith } from './editor-aids';
import { COMPILE_TIMEOUT, documentText, downloadPdf, expectOutcome } from './helpers';

const MAIN = String.raw`\documentclass{article}
\usepackage{graphicx}
\begin{document}
Figure:
\end{document}
`;

test('\\includegraphics{ offers an uploaded image by its path, and the image is in the PDF', async ({ page }, testInfo) => {
  await importAndCompile(page, 'Graphics completion', { 'main.tex': MAIN, 'notes.tex': 'Notes.\n' });
  await expectOutcome(page, 'ok');

  await dropFiles(treeSection(page), [{ name: 'quokka.png', bytes: new Uint8Array(noisePng(48)), type: 'image/png' }]);
  await expect(fileRow(page, 'quokka.png')).toBeVisible();
  await fileRow(page, 'main.tex').click();
  await expect(editorOf(page, 'main.tex')).toBeVisible();

  const before = await finishedCompiles(page);
  await cursorAtEndOf(page, 'Figure:');
  await page.keyboard.type(' \\includegraphics[width=2cm]{');
  const option = await expectOffered(page, 'quokka.png');
  // Only images: the .tex files are not offered here.
  await expect(completionOption(page, 'notes.tex')).toHaveCount(0);
  await expect(completionOption(page, 'main.tex')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('graphics-list.png') });
  await option.click();
  await expect(lineWith(page, 'Figure:')).toHaveText('Figure: \\includegraphics[width=2cm]{quokka.png}');
  expect(await documentText(page)).toContain('\\includegraphics[width=2cm]{quokka.png}');

  await expectCompiledAfter(page, before);
  await expectOutcome(page, 'ok');
  await expect.poll(async () => pdfImageCount(await downloadPdf(page)), { timeout: COMPILE_TIMEOUT, intervals: [1000, 2000, 3000] }).toBeGreaterThanOrEqual(1);
});
