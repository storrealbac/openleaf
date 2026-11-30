// e2e 61: between two named versions (one line replaced), the history shows main.tex
// as changed, says which side is older, and its diff shows the removed line and the
// added one.
import { expect, test } from '@playwright/test';
import { createProject, replaceText } from './helpers';
import { comparison, compareWith, diff, fileItem, nameCurrentState, nameFromEditor, openHistory, selectVersion, versionNamed } from './history';

const ONE = String.raw`\documentclass{article}
\begin{document}
Shearwaters fly at night.
Their burrows are on the cliffs.
\end{document}
`;
const TWO = String.raw`\documentclass{article}
\begin{document}
Shearwaters return at dusk.
Their burrows are on the cliffs.
\end{document}
`;

test('the diff between two versions shows the removed and the added line', async ({ page }, testInfo) => {
  await createProject(page, 'Version diff');
  await replaceText(page, ONE);
  await nameFromEditor(page, 'Before dusk');
  await replaceText(page, TWO);
  const view = await openHistory(page);
  await nameCurrentState(page, 'After dusk');

  await selectVersion(versionNamed(view, 'After dusk'));
  // Compared with the named one explicitly: an automatic version could come between them on a slow run.
  await compareWith(page, /^Before dusk \(/);
  await expect(comparison(view)).toContainText('Changes from “Before dusk”');
  await expect(comparison(view)).toContainText('to “After dusk”');

  const main = fileItem(view, 'changed', 'main.tex');
  await expect(main).toHaveAttribute('aria-current', 'true');
  await expect(view.locator('[data-slot="history-file"]')).toHaveCount(1);

  const shown = diff(view);
  // The diff's own toolbar counts them (its live status for screen readers says the same, elsewhere).
  const counts = shown.getByRole('group', { name: 'Changes', exact: true });
  await expect(counts.getByText('1 line added', { exact: true })).toBeVisible();
  await expect(counts.getByText('1 line removed', { exact: true })).toBeVisible();
  await expect(shown.locator('.cm-deletedChunk .cm-deletedLine', { hasText: 'Shearwaters fly at night.' })).toHaveCount(1);
  await expect(shown.locator('.cm-changedLine', { hasText: 'Shearwaters return at dusk.' })).toHaveCount(1);
  // The unchanged line is not marked.
  await expect(shown.locator('.cm-changedLine', { hasText: 'Their burrows' })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('diff.png') });

  // Side by side: the old text on the left, the new on the right.
  await view.getByRole('button', { name: 'Side by side', exact: true }).click();
  await expect(shown.locator('.cm-merge-a .cm-changedLine', { hasText: 'Shearwaters fly at night.' })).toHaveCount(1);
  await expect(shown.locator('.cm-merge-b .cm-changedLine', { hasText: 'Shearwaters return at dusk.' })).toHaveCount(1);
});
