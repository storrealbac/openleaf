import { expect, test } from '@playwright/test';
import { createProject, documentText, editor, expectOutcome, replaceText } from './helpers';
import { changes, selectPhrase, turnTrackingOn } from './review';
import { chooseMode, drawn, toolButton } from './visual';

const MAIN = String.raw`\documentclass{article}
\begin{document}
We like quokkas very much.
\end{document}
`;

test('bold from the toolbar with track changes on is two tracked insertions, shown as source until accepted', async ({ page }, testInfo) => {
  await createProject(page, 'Tracked bold');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');
  await turnTrackingOn(page);
  const panel = page.getByRole('region', { name: 'Review', exact: true });
  await expect(changes(panel)).toHaveCount(0);
  await chooseMode(page, 'Visual');

  await selectPhrase(page, 'quokkas');
  await toolButton(page, 'Bold').click();
  await expect(editor(page)).toBeFocused();

  const inserted = changes(panel, 'insert');
  await expect(inserted).toHaveCount(2);
  await expect(changes(panel)).toHaveCount(2);
  for (const item of await inserted.all()) await expect(item.getByRole('button', { name: 'Accept insertion by Anonymous', exact: true })).toBeVisible();
  await expect(panel).toContainText('\\textbf{');
  await expect(editor(page)).toContainText('\\textbf{quokkas}');
  await expect.poll(() => documentText(page)).toContain('We like \\textbf{quokkas} very much.');
  await page.screenshot({ path: testInfo.outputPath('tracked.png') });

  for (let i = 0; i < 2; i++) await panel.getByRole('button', { name: 'Accept insertion by Anonymous', exact: true }).first().click();
  await expect(changes(panel)).toHaveCount(0);
  await editor(page).focus();
  await page.keyboard.press('ControlOrMeta+End');
  await expect(drawn(page, 'cm-ol-visual-bold')).toHaveText('quokkas');
  await expect(editor(page)).not.toContainText('\\textbf{');
});
