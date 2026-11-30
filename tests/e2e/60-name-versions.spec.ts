// e2e 60: naming the current state twice, with an edit between: the history lists
// both, newest first, with their names and the name of the signed-in account
// (FakeAuth's default account, Ada Lovelace, through the Drive simulator). The
// view opens with the focus in the list and closes back to the History control.
import { expect, test } from '@playwright/test';
import { openProject, signIn, simReset, useDrive } from './drive';
import { createProject, editor, replaceText } from './helpers';
import { closeHistory, historyButton, nameCurrentState, nameFromEditor, namedItems, openHistory } from './history';

const ONE = String.raw`\documentclass{article}
\begin{document}
Gannets dive from thirty metres.
\end{document}
`;
const TWO = String.raw`\documentclass{article}
\begin{document}
Gannets dive from forty metres.
\end{document}
`;

test.beforeEach(async ({ request, context }) => {
  await simReset(request);
  await useDrive(context);
});

test('two named versions are listed newest first, with their names and who recorded them', async ({ page }, testInfo) => {
  await createProject(page, 'Named versions');
  await page.goto('/projects');
  await signIn(page);
  await openProject(page, 'Named versions');

  await replaceText(page, ONE);
  await nameFromEditor(page, 'First draft');
  await replaceText(page, TWO);

  const view = await openHistory(page);
  // The focus is in the version list: on its first item, the project as it is now.
  await expect(view.locator('[data-slot="history-now"]')).toBeFocused();
  await nameCurrentState(page, 'Second draft');

  const named = namedItems(view);
  await expect(named).toHaveCount(2);
  await expect(named.nth(0)).toHaveAttribute('data-label', 'Second draft');
  await expect(named.nth(1)).toHaveAttribute('data-label', 'First draft');
  for (const i of [0, 1]) await expect(named.nth(i).locator('[data-slot="history-version-author"]')).toHaveText('by Ada Lovelace');
  // Both were recorded today.
  await expect(view.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await expect(view.getByRole('list', { name: 'Today', exact: true }).locator('[data-slot="history-version"][data-label]')).toHaveCount(2);
  // The list is operable by keyboard: one tab stop, arrows move, Enter selects.
  const now = view.locator('[data-slot="history-now"]');
  const newest = view.locator('[data-slot="history-version"]').first();
  await now.focus();
  await page.keyboard.press('ArrowDown');
  await expect(newest).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(newest).toHaveAttribute('aria-current', 'true');
  await expect(newest).toHaveAttribute('tabindex', '0');
  await expect(now).toHaveAttribute('tabindex', '-1');
  await page.keyboard.press('Home');
  await expect(now).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath('history.png') });

  await closeHistory(page);
  await expect(historyButton(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(editor(page)).toContainText('forty metres');
});
