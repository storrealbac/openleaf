// e2e 92: Refresh with nothing changed in Zotero says so and leaves the file as it
// was; after the library changes in the simulator, Refresh brings the change into
// the file and, through the compile that follows, into the PDF.
import { expect, test } from '@playwright/test';
import { createProject, documentText, expectPdfText, replaceText } from './helpers';
import { adaLibrary, linkCollection, linkedBar, useZotero, zoteroAddItem, zoteroFixture, zoteroRequests, zoteroReset, zoteroUpdateItem } from './zotero';

const MAIN = String.raw`\documentclass{article}
\begin{document}
As noted~\cite{quokkasworth1843}.
\bibliographystyle{plain}
\bibliography{references}
\end{document}
`;

test.beforeEach(async ({ request, context }) => {
  await zoteroReset(request);
  await useZotero(context);
});

test('Refresh says when nothing changed, and brings a change into the file and the PDF', async ({ page, request }, testInfo) => {
  const F = await zoteroFixture(request);
  const lib = adaLibrary(F);
  const item = await zoteroAddItem(request, lib, {
    itemType: 'book',
    title: 'Notes on the Analytical Engine',
    creators: [{ firstName: 'Ada', lastName: 'Quokkasworth' }],
    date: '1843',
    citationKey: 'quokkasworth1843',
    collections: [F.collections.thesis],
  });

  await createProject(page, 'Zotero refresh');
  await replaceText(page, MAIN);
  await linkCollection(page, { key: F.keys.good, collection: 'Thesis', entries: 5 });
  await expectPdfText(page, 'Quokkasworth.');
  const before = await documentText(page);

  // Nothing changed: one cheap question, the answer said in words, the file untouched.
  const bar = linkedBar(page);
  await bar.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(bar).toHaveAttribute('data-state', 'unchanged');
  await expect(bar.locator('[data-slot="linked-file-status"]')).toHaveText(/Nothing changed in Zotero since the last refresh/);
  expect(await documentText(page)).toBe(before);
  const asked = (await zoteroRequests(request)).filter((r) => r.ifModifiedSinceVersion !== null);
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.at(-1)?.status).toBe(304);

  // The entry changes in Zotero (another author name), and a new entry is added to the collection.
  await zoteroUpdateItem(request, lib, item, { creators: [{ firstName: 'Ada', lastName: 'Quokkasmith' }] });
  await zoteroAddItem(request, lib, { title: 'Sketch of the engine', creators: [{ firstName: 'Luigi', lastName: 'Menabrea' }], date: '1842', citationKey: 'menabrea1842', collections: [F.collections.thesis] });
  await bar.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(bar).toHaveAttribute('data-state', 'updated');
  await expect(bar.locator('[data-slot="linked-file-status"]')).toHaveText(/Updated from Zotero: 6 entries/);
  await expect.poll(() => documentText(page)).toContain('Quokkasmith');
  expect(await documentText(page)).toContain('menabrea1842');
  await page.screenshot({ path: testInfo.outputPath('updated.png') });
  await expectPdfText(page, 'Quokkasmith.');
});
