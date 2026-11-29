// e2e 1: create a project, type a section title, read that title back from the PDF's text.
import { expect, test } from '@playwright/test';
import { createProject, cursorBeforeEndDocument, expectPdfText } from './helpers';

test('a new project compiles what you type', async ({ page }, testInfo) => {
  await createProject(page, 'Typing test');
  await cursorBeforeEndDocument(page);
  await page.keyboard.type('\\section{Quokka Observations}\nSome text.\n');
  await expectPdfText(page, 'Quokka Observations');
  await page.screenshot({ path: testInfo.outputPath('workspace.png') });
});
