import { expect, test } from '@playwright/test';
import { editorOf, fileRow } from './actions';
import { cursorAtEndOf } from './collab';
import { expectCompiledAfter, finishedCompiles, importAndCompile, noisePng, pdfImageCount } from './compile-tools';
import { COMPILE_TIMEOUT, documentText, downloadPdf, editor, expectOutcome, expectPdfText } from './helpers';
import { chooseMode, drawn } from './visual';
import { insertButton, insertDialog, openInsertFromToolbar } from './visual-insert';

const MAIN = String.raw`\documentclass{article}
\usepackage{graphicx}
\begin{document}
Quokkas live on Rottnest Island.
\end{document}
`;

const CAPTION = 'A quokka on Rottnest.';

test('insert a figure with an uploaded image: the PDF has the image and the caption, and visual mode draws it', async ({ page }, testInfo) => {
  await importAndCompile(page, 'Insert figure', { 'main.tex': MAIN });
  await expectOutcome(page, 'ok');
  await fileRow(page, 'main.tex').click();
  await expect(editorOf(page, 'main.tex')).toBeVisible();
  await cursorAtEndOf(page, 'Quokkas live');

  const dialog = await openInsertFromToolbar(page, 'figure');
  await expect(dialog.getByRole('note')).toHaveCount(0);
  await expect(dialog.getByRole('radio')).toHaveCount(0);

  await expect(dialog.getByRole('textbox', { name: 'Folder for uploads', exact: true })).toHaveValue('figures');
  await dialog.getByTestId('insert-figure-upload-input').setInputFiles({ name: 'quokka.png', mimeType: 'image/png', buffer: noisePng(48) });
  const image = dialog.getByRole('radio', { name: 'figures/quokka.png', exact: true });
  await expect(image).toBeChecked();
  await expect(dialog.getByRole('textbox', { name: 'Label (optional)', exact: true })).toHaveValue('fig:quokka');

  const width = dialog.getByRole('slider', { name: 'Width', exact: true });
  await expect(width).toHaveValue('80');
  await width.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
  await expect(width).toHaveValue('60');
  await dialog.getByRole('textbox', { name: 'Caption (optional)', exact: true }).fill(CAPTION);
  await page.screenshot({ path: testInfo.outputPath('dialog.png') });

  const before = await finishedCompiles(page);
  await insertButton(dialog).click();
  await expect(insertDialog(page, 'figure')).toBeHidden();
  await expect(editor(page)).toBeFocused();

  const text = await documentText(page);
  expect(text).toContain(
    [
      'Quokkas live on Rottnest Island.',
      '\\begin{figure}[htbp]',
      '  \\centering',
      '  \\includegraphics[width=0.6\\textwidth]{figures/quokka.png}',
      `  \\caption{${CAPTION}}`,
      '  \\label{fig:quokka}',
      '\\end{figure}',
    ].join('\n'),
  );

  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => documentText(page)).not.toContain('\\begin{figure}');
  await page.keyboard.press('ControlOrMeta+Shift+Z');
  await expect.poll(() => documentText(page)).toContain('\\label{fig:quokka}');

  await expectCompiledAfter(page, before);
  await expectOutcome(page, 'ok');
  await expect.poll(async () => pdfImageCount(await downloadPdf(page)), { timeout: COMPILE_TIMEOUT, intervals: [1000, 2000, 3000] }).toBeGreaterThanOrEqual(1);
  await expectPdfText(page, CAPTION);

  await chooseMode(page, 'Visual');
  const drawnImage = drawn(page, 'cm-ol-visual-image');
  await expect(drawnImage).toBeVisible();
  await expect(drawnImage).toHaveAttribute('src', /^blob:/);
  await expect(drawn(page, 'cm-ol-visual-caption')).toContainText(CAPTION);
  await page.screenshot({ path: testInfo.outputPath('visual.png') });
});
