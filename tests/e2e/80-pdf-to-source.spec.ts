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
  await expect(revealed).toHaveText('Petrels follow the trawlers.');
  await expect(editorTab(page, 'parts/deep/three.tex')).toHaveAttribute('aria-current', 'true');
  await expect(deep).toBeFocused();
  await expect(page.locator('[data-editor-path="parts/deep/three.tex"]:not([hidden]) .cm-activeLine')).toHaveText('Petrels follow the trawlers.');
  await page.screenshot({ path: testInfo.outputPath('pdf-to-source.png') });
  await expect(revealed).toHaveCount(0, { timeout: 10_000 });

  await doubleClickWord(page, pdf, 'Albatrosses');
  await expect(page.locator('[data-editor-path="main.tex"]:not([hidden]) .cm-activeLine')).toHaveText('Albatrosses open the report.');
  await expect(editorOf(page, 'main.tex')).toBeFocused();
});
