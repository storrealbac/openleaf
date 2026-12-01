// e2e 80 (Review Focus 1): a double click on a word in the PDF that comes from an
// \input file three levels deep opens that file, puts the cursor on its line, rings
// the line and gives the editor the focus. A second double click, on main.tex's own
// text, goes back to main.tex.
import { expect, test } from '@playwright/test';
import { editorOf, editorTab } from './actions';
import { doubleClickWord, expectLocateReady, importAndCompile } from './compile-tools';
import { downloadPdf, expectOutcome, pdfText } from './helpers';

const FILES = {
  'main.tex': String.raw`\documentclass{article}
\begin{document}
Albatrosses open the report.

\input{parts/one}
\end{document}
`,
  'parts/one.tex': String.raw`\input{parts/two}
`,
  'parts/two.tex': String.raw`\input{parts/deep/three}
`,
  // Line 3 holds the word double-clicked below. Short paragraphs: one line each in the PDF.
  'parts/deep/three.tex': String.raw`Shearwaters skim the swell.

Petrels follow the trawlers.

Fulmars nest on the cliffs.
`,
};

test('a double click on text from an \\input file three levels deep opens that file at its line', async ({ page }, testInfo) => {
  await importAndCompile(page, 'Seabird report', FILES);
  await expectOutcome(page, 'ok');
  const pdf = await downloadPdf(page);
  expect(pdfText(pdf)).toContain('Petrels follow the trawlers.');
  await expectLocateReady(page);

  await doubleClickWord(page, pdf, 'Petrels');
  const deep = editorOf(page, 'parts/deep/three.tex');
  const revealed = page.locator('[data-editor-path="parts/deep/three.tex"]:not([hidden]) .cm-revealedLine');
  // The ring lasts about two seconds: checked first.
  await expect(revealed).toHaveText('Petrels follow the trawlers.');
  await expect(editorTab(page, 'parts/deep/three.tex')).toHaveAttribute('aria-current', 'true');
  await expect(deep).toBeFocused();
  await expect(page.locator('[data-editor-path="parts/deep/three.tex"]:not([hidden]) .cm-activeLine')).toHaveText('Petrels follow the trawlers.');
  await page.screenshot({ path: testInfo.outputPath('pdf-to-source.png') });
  // The ring goes by itself.
  await expect(revealed).toHaveCount(0, { timeout: 10_000 });

  // Back to main.tex from its own text.
  await doubleClickWord(page, pdf, 'Albatrosses');
  await expect(page.locator('[data-editor-path="main.tex"]:not([hidden]) .cm-activeLine')).toHaveText('Albatrosses open the report.');
  await expect(editorOf(page, 'main.tex')).toBeFocused();
});
