import { expect, test, type Page } from '@playwright/test';
import { documentText, editor } from './helpers';
import { expectSync, openFromDrive, openProject, projectInDrive, regainFocus, secondDevice, simDown, simReset, useDrive } from './drive';

const PARAGRAPH = 'Herons wade in shallow water.';
const MAIN = String.raw`\documentclass{article}
\begin{document}
${PARAGRAPH}
\end{document}
`;
const FROM_A = 'Early in the morning, ';
const FROM_B = ' They stand very still.';

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

async function cursorInParagraph(page: Page, where: 'Home' | 'End'): Promise<void> {
  await page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: 'shallow water' }).click();
  await page.keyboard.press(where);
}

test('edits of one paragraph made apart on two devices both survive the merge', async ({ page, request, browser }, testInfo) => {
  await projectInDrive(page, request, 'Drive four', MAIN);
  const b = await secondDevice(browser, testInfo);
  try {
    await openFromDrive(b.page, 'Drive four');
    await openProject(page, 'Drive four');
    await expectSync(page, 'synced');
    await expectSync(b.page, 'synced');
    await expect(editor(b.page)).toContainText(PARAGRAPH);

    await simDown(request, true);
    await cursorInParagraph(page, 'Home');
    await page.keyboard.type(FROM_A);
    await cursorInParagraph(b.page, 'End');
    await b.page.keyboard.type(FROM_B);
    await expect(page.locator('[data-slot="save-state"]')).toHaveAttribute('data-status', 'saved');
    await expect(b.page.locator('[data-slot="save-state"]')).toHaveAttribute('data-status', 'saved');
    await expectSync(page, 'offline');
    await expectSync(b.page, 'offline');

    await simDown(request, false);
    await regainFocus(page);
    await expectSync(page, 'synced');
    await regainFocus(b.page);
    await expectSync(b.page, 'synced');
    await expect(editor(b.page)).toContainText(FROM_A.trim());
    await regainFocus(page);
    await expect(editor(page)).toContainText(FROM_B.trim());
    await expectSync(page, 'synced');

    await expect.poll(async () => (await documentText(page)) === (await documentText(b.page)), { timeout: 15_000 }).toBe(true);
    const text = await documentText(page);
    const line = text.split('\n').find((l) => l.includes('shallow water')) ?? '';
    expect(line).toContain(FROM_A.trim());
    expect(line).toContain(FROM_B.trim());
    expect(line).toContain(PARAGRAPH.replace('.', ''));
    await page.screenshot({ path: testInfo.outputPath('device-a-merged.png') });
    await b.page.screenshot({ path: testInfo.outputPath('device-b-merged.png') });
  } finally {
    await simDown(request, false);
    await b.context.close();
  }
});
