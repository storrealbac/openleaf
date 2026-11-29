// e2e 11: dropping a zip on the project list imports it and opens it; dropping a
// file that is not a zip says so and imports nothing.
import { expect, test } from '@playwright/test';
import { dropFiles, exportFiles, fileRow, text } from './actions';
import { expectOutcome } from './helpers';
import { writeZip } from './zip';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Dropped \input{body}
\end{document}
`;

test('a zip dropped on the project list becomes a project', async ({ page }, testInfo) => {
  await page.goto('/projects');
  const main = page.getByRole('main');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Projects');

  // Not a zip: refused with a message, no project.
  await dropFiles(main, [{ name: 'notes.txt', bytes: text('hello'), type: 'text/plain' }]);
  await expect(page.getByText('notes.txt is not a zip file.')).toBeVisible();
  await expect(page).toHaveURL(/\/projects$/);

  const zip = writeZip([
    { path: 'main.tex', bytes: text(MAIN) },
    { path: 'body.tex', bytes: text('from a dropped zip.\n') },
  ]);
  await dropFiles(main, [{ name: 'Dropped paper.zip', bytes: zip, type: 'application/zip' }]);
  await expect(page).toHaveURL(/\/p\//);
  await expectOutcome(page, 'ok');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dropped paper');
  await expect(fileRow(page, 'body.tex')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('dropped.png') });

  const files = await exportFiles(page);
  expect([...files.keys()].sort()).toEqual(['body.tex', 'main.tex']);
  expect(files.get('body.tex')?.toString('utf8')).toBe('from a dropped zip.\n');

  await page.goto('/projects');
  await expect(page.getByRole('link', { name: 'Open Dropped paper' })).toBeVisible();
});
