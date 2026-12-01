import { expect, test } from '@playwright/test';
import { createProject, documentText, editor, expectPdfText, pdfText, downloadPdf, replaceText } from './helpers';
import { adaLibrary, linkCollection, linkedBar, treeFile, useZotero, zoteroAddItem, zoteroFixture, zoteroReset } from './zotero';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Engines, as Quokkasworth wrote~\cite{quokkasworth1843}.
\bibliographystyle{plain}
\bibliography{references}
\end{document}
`;

test.beforeEach(async ({ request, context }) => {
  await zoteroReset(request);
  await useZotero(context);
});

test('a collection becomes references.bib, and a citation of it is in the PDF', async ({ page, request }, testInfo) => {
  const F = await zoteroFixture(request);
  await zoteroAddItem(request, adaLibrary(F), {
    itemType: 'book',
    title: 'Notes on the Analytical Engine',
    creators: [{ firstName: 'Ada', lastName: 'Quokkasworth' }],
    date: '1843',
    citationKey: 'quokkasworth1843',
    collections: [F.collections.thesis],
  });

  await createProject(page, 'Zotero citations');
  await replaceText(page, MAIN);
  await linkCollection(page, { key: F.keys.good, collection: 'Thesis', entries: 5 });

  await expect(treeFile(page, 'references.bib').locator('[data-slot="linked-mark"]')).toHaveCount(1);
  const bar = linkedBar(page);
  await expect(bar).toContainText('From the Zotero collection “Thesis” in “Ada Lovelace”');
  await expect(bar).toContainText('Refreshed');
  await expect(bar.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Unlink', exact: true })).toBeVisible();
  await expect(editor(page)).toHaveAttribute('aria-readonly', 'true');
  expect(await documentText(page)).toContain('@book{quokkasworth1843,');
  await editor(page).click();
  await page.keyboard.type('typed into a linked file');
  expect(await documentText(page)).not.toContain('typed into a linked file');
  await page.screenshot({ path: testInfo.outputPath('linked.png') });

  await expectPdfText(page, 'Quokkasworth.');
  await expect(page.locator('[data-slot="compile-status"]')).toHaveAttribute('data-outcome', 'ok', { timeout: 60_000 });
  const text = pdfText(await downloadPdf(page));
  expect(text).toContain('[1]');
  expect(text).not.toContain('[?]');
});
