// e2e 65: the history lives in the project document, so it survives a reload and
// travels through Google Drive: after a reload, and on a second device (same
// account, empty storage) that opens the project from Drive, the same versions are
// listed with the same names and the same author.
import { expect, test } from '@playwright/test';
import { expectSync, openFromDrive, openProject, projectInDrive, secondDevice, simReset, useDrive } from './drive';
import { expectOutcome, replaceText } from './helpers';
import { listedVersions, nameCurrentState, nameFromEditor, namedItems, openHistory } from './history';

const ONE = String.raw`\documentclass{article}
\begin{document}
Kittiwakes nest on ledges.
\end{document}
`;
const TWO = String.raw`\documentclass{article}
\begin{document}
Kittiwakes nest on narrow ledges.
\end{document}
`;

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

test('after a reload and on a second device the history and its names are the same', async ({ page, request, browser }, testInfo) => {
  await projectInDrive(page, request, 'History travels', ONE);
  await openProject(page, 'History travels');
  await nameFromEditor(page, 'Ledges');
  await replaceText(page, TWO);
  // In step with Drive before the last version, so the next upload is the one that carries it.
  await expectSync(page, 'pending');
  await expectSync(page, 'synced');
  let view = await openHistory(page);
  await nameCurrentState(page, 'Narrow ledges');
  // The new version is uploaded like any change (an upload waits 5 s after the last save).
  await expectSync(page, 'pending');
  await expectSync(page, 'synced');
  const listed = await listedVersions(view);
  expect(listed.filter((v) => v.endsWith('|Narrow ledges') || v.endsWith('|Ledges'))).toHaveLength(2);

  // After a reload: the same list.
  await page.reload();
  await expectOutcome(page, 'ok');
  view = await openHistory(page);
  await expect(namedItems(view)).toHaveCount(2);
  expect(await listedVersions(view)).toEqual(listed);
  // One engine at a time: device A is done.
  await page.close();

  const b = await secondDevice(browser, testInfo);
  try {
    await openFromDrive(b.page, 'History travels');
    await expectOutcome(b.page, 'ok');
    const there = await openHistory(b.page);
    await expect(namedItems(there)).toHaveCount(2);
    // Every version of device A is there, in the same order, with the same names
    // (device B may add one of its own later, when it closes the project).
    expect((await listedVersions(there)).slice(-listed.length)).toEqual(listed);
    await expect(namedItems(there).nth(0)).toHaveAttribute('data-label', 'Narrow ledges');
    await expect(namedItems(there).nth(1)).toHaveAttribute('data-label', 'Ledges');
    for (const i of [0, 1]) await expect(namedItems(there).nth(i).locator('[data-slot="history-version-author"]')).toHaveText('by Ada Lovelace');
    await b.page.screenshot({ path: testInfo.outputPath('second-device.png') });
  } finally {
    await b.context.close();
  }
});
