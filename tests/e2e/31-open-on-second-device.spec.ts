import { expect, test } from '@playwright/test';
import { expectPdfText } from './helpers';
import { expectSync, projectList, projectRows, openFromDrive, projectInDrive, secondDevice, simReset, useDrive } from './drive';

const MAIN = String.raw`\documentclass{article}
\begin{document}
\section{Travelling Terns}
Written on the first device.
\end{document}
`;

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

test('another device signs in, opens the project from Drive, and gets the same PDF', async ({ page, request, browser }, testInfo) => {
  await projectInDrive(page, request, 'Drive two', MAIN);
  await page.close();

  const b = await secondDevice(browser, testInfo);
  try {
    await expect(b.page.getByRole('link', { name: 'Open Drive two', exact: true })).toHaveCount(0);
    await expect(projectList(b.page)).toContainText('Drive two');
    await b.page.screenshot({ path: testInfo.outputPath('project-list.png'), fullPage: true });
    await openFromDrive(b.page, 'Drive two');
    await expectPdfText(b.page, 'Travelling Terns');
    await expectPdfText(b.page, 'Written on the first device.');
    await expectSync(b.page, 'synced');

    await b.page.getByRole('link', { name: 'Back to projects' }).click();
    const row = projectRows(b.page);
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute('data-remote', 'linked');
    await expect(projectList(b.page)).toHaveAttribute('data-status', 'ready');
    await expect(projectList(b.page).getByRole('button', { name: 'Open Drive two from Google Drive', exact: true })).toHaveCount(0);
  } finally {
    await b.context.close();
  }
});
