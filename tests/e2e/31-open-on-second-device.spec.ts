// e2e 31: a second browser context with empty storage (another device of the same
// user) signs in, sees the project under "In your Google Drive", opens it, and its
// PDF has the text device A wrote.
import { expect, test } from '@playwright/test';
import { expectPdfText } from './helpers';
import { driveSection, expectSync, openFromDrive, projectInDrive, secondDevice, simReset, useDrive } from './drive';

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
  // One engine at a time: device A is done.
  await page.close();

  const b = await secondDevice(browser, testInfo);
  try {
    // B has no projects of its own; the Drive section offers A's.
    await expect(b.page.getByRole('link', { name: 'Open Drive two', exact: true })).toHaveCount(0);
    await expect(driveSection(b.page)).toContainText('Drive two');
    await b.page.screenshot({ path: testInfo.outputPath('drive-section.png'), fullPage: true });
    await openFromDrive(b.page, 'Drive two');
    await expectPdfText(b.page, 'Travelling Terns');
    await expectPdfText(b.page, 'Written on the first device.');
    // Opened from Drive, so linked: in step with Drive from the start.
    await expectSync(b.page, 'synced');

    // Back on the projects page, it is now a project of this device, saved in Drive.
    // The control is a link to /projects that the UI kit exposes with the button role.
    await b.page.getByRole('button', { name: 'Back to projects' }).click();
    const row = b.page.getByRole('region', { name: 'Your projects' }).getByRole('listitem');
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute('data-remote', 'linked');
    await expect(driveSection(b.page)).toHaveAttribute('data-status', 'ready');
    await expect(driveSection(b.page).getByRole('button', { name: 'Open Drive two from Google Drive', exact: true })).toHaveCount(0);
  } finally {
    await b.context.close();
  }
});
