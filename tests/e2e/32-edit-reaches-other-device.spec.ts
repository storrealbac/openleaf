// e2e 32: an edit on device A reaches device B, which has the project open, when B's
// tab regains focus (B checks Drive then, without waiting for its 60 s check). The
// focus check never opens a sign-in window.
import { expect, test } from '@playwright/test';
import { cursorBeforeEndDocument, editor, expectPdfText } from './helpers';
import { currentRevision, expectSync, openFromDrive, openProject, projectInDrive, regainFocus, secondDevice, simReset, useDrive, waitForNewRevision, windowsOpened } from './drive';

const MAIN = String.raw`\documentclass{article}
\begin{document}
\section{Shared Shearwaters}
Both devices have this line.

\end{document}
`;

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

test('an edit on one device shows on the other when its tab regains focus', async ({ page, request, browser }, testInfo) => {
  const file = await projectInDrive(page, request, 'Drive three', MAIN);
  const b = await secondDevice(browser, testInfo);
  try {
    await openFromDrive(b.page, 'Drive three');
    await expectSync(b.page, 'synced');
    await expect(editor(b.page)).toContainText('Both devices have this line.');
    const windowsBefore = await windowsOpened(b.page);

    // A opens the project again (signed in still: the projects page navigated inside the app).
    await openProject(page, 'Drive three');
    await expectSync(page, 'synced');
    // Reopening may have uploaded once (closing a session can record a version): start from what Drive holds now.
    const before = await currentRevision(request, file.id);
    await cursorBeforeEndDocument(page);
    await page.keyboard.type('Arrived from device A.\n');
    await expectSync(page, 'pending');
    // Uploaded 5 s after the local save.
    await waitForNewRevision(request, file.id, before);
    await expectSync(page, 'synced');

    // B has not looked yet; its tab comes back and it does.
    await regainFocus(b.page);
    await expect(editor(b.page)).toContainText('Arrived from device A.');
    await expectPdfText(b.page, 'Arrived from device A.');
    await expectSync(b.page, 'synced');
    expect(await windowsOpened(b.page)).toBe(windowsBefore);
    await b.page.screenshot({ path: testInfo.outputPath('device-b-after-focus.png') });
  } finally {
    await b.context.close();
  }
});
