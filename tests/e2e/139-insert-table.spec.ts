// e2e 139 (M4h Task 8): "Insert table". From the toolbar, Escape closes the dialog without a change
// and the text has the focus again. From the command palette: a 3 by 2 table picked in the grid,
// with a header; Insert puts a table environment at the cursor with the cursor in the first cell;
// two cells filled by typing in the source; the PDF has their text.
import { expect, test } from '@playwright/test';
import { editorOf, fileRow } from './actions';
import { cursorAtEndOf } from './collab';
import { expectCompiledAfter, finishedCompiles, importAndCompile } from './compile-tools';
import { documentText, editor, expectOutcome, expectPdfText } from './helpers';
import { insertButton, insertDialog, openInsertFromPalette, openInsertFromToolbar } from './visual-insert';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Results:
\end{document}
`;

test('insert a 3 by 2 table with a header, fill two cells in the source, and the PDF has them', async ({ page }, testInfo) => {
  await importAndCompile(page, 'Insert table', { 'main.tex': MAIN });
  await expectOutcome(page, 'ok');
  await fileRow(page, 'main.tex').click();
  await expect(editorOf(page, 'main.tex')).toBeVisible();
  await cursorAtEndOf(page, 'Results:');

  // From the toolbar, then cancelled with Escape: nothing changes and the text has the focus.
  const cancelled = await openInsertFromToolbar(page, 'table');
  await page.keyboard.press('Escape');
  await expect(cancelled).toBeHidden();
  await expect(editor(page)).toBeFocused();
  // The editor's lines joined, the last one empty: the file as it was.
  expect(await documentText(page)).toBe(MAIN);

  // From the command palette: 3 rows and 2 columns in the grid, which the number fields follow.
  const dialog = await openInsertFromPalette(page, 'table');
  await dialog.getByRole('button', { name: 'Rows: 3, columns: 2', exact: true }).click();
  await expect(dialog.getByRole('spinbutton', { name: 'Rows', exact: true })).toHaveValue('3');
  await expect(dialog.getByRole('spinbutton', { name: 'Columns', exact: true })).toHaveValue('2');
  await expect(dialog.getByRole('switch', { name: 'First row is a header', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(dialog.getByRole('radio', { name: 'No lines', exact: true })).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath('dialog.png') });

  const before = await finishedCompiles(page);
  await insertButton(dialog).click();
  await expect(insertDialog(page, 'table')).toBeHidden();
  await expect(editor(page)).toBeFocused();
  expect(await documentText(page)).toContain(
    [
      'Results:',
      '\\begin{table}[htbp]',
      '  \\centering',
      '  \\begin{tabular}{ll}',
      '     &  \\\\',
      '    \\hline',
      '     &  \\\\',
      '     &  \\\\',
      '  \\end{tabular}',
      '\\end{table}',
    ].join('\n'),
  );

  // The cursor is in the first cell: type there, then three steps right (" & ") into the second.
  await page.keyboard.type('Alpha');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.type('Beta');
  expect(await documentText(page)).toContain('  \\begin{tabular}{ll}\n    Alpha & Beta \\\\\n    \\hline\n');

  await expectCompiledAfter(page, before);
  await expectOutcome(page, 'ok');
  await expectPdfText(page, 'Alpha');
  await expectPdfText(page, 'Beta');
});
