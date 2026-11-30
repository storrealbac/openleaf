// e2e 66: a second account with view access (Cy) opens the history of Ada's shared
// project: the versions Ada named, with her name, and their diffs; no control that
// names or restores. Same set-up as e2e 44 (Drive simulator, two relays).
import { expect, test } from '@playwright/test';
import { ADA, CY, adaOpensSharedProject, browse, closeAll, cursorAtEndOf, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { expectSync, simReset } from './drive';
import { editor } from './helpers';
import { closeHistory, compareWith, comparison, diff, fileItem, nameFromEditor, namedItems, openHistory, selectVersion, versionNamed } from './history';
import { startRelays, type Relays } from './relays';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Guillemots crowd the stacks.
\end{document}
`;

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

test('a viewer browses the history and its diffs, and has no naming or restoring control', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let cy: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared history', MAIN);
    await nameFromEditor(ada.page, 'Stacks');
    await cursorAtEndOf(ada.page, 'Guillemots crowd the stacks.');
    await ada.page.keyboard.type(' Typed by Ada.');
    await nameFromEditor(ada.page, 'Typed');
    await expectSync(ada.page, 'synced');

    cy = await browse(browser, testInfo, CY, relays);
    await shareAndJoin(ada, cy, file, 'viewer');
    const { page } = cy;
    await expect(page.locator('[data-slot="read-only"]')).toContainText('View only');

    const view = await openHistory(page);
    await expect(namedItems(view)).toHaveCount(2);
    await expect(namedItems(view).nth(0)).toHaveAttribute('data-label', 'Typed');
    await expect(namedItems(view).nth(1)).toHaveAttribute('data-label', 'Stacks');
    for (const i of [0, 1]) await expect(namedItems(view).nth(i).locator('[data-slot="history-version-author"]')).toHaveText('by Ada Lovelace');
    await expect(view).toContainText('Only the owner and the editors of this project can name or restore versions.');

    await selectVersion(versionNamed(view, 'Typed'));
    await compareWith(page, /^Stacks \(/);
    await expect(comparison(view)).toContainText('Changes from “Stacks”');
    await expect(fileItem(view, 'changed', 'main.tex')).toHaveAttribute('aria-current', 'true');
    await expect(diff(view).locator('.cm-changedLine', { hasText: 'Typed by Ada.' })).toHaveCount(1);

    // Nothing that names or restores, for the selected version, its file or the project now.
    for (const name of ['Name the current state', 'Name this version', 'Rename', 'Remove the name', 'Restore this version', 'Restore this file']) {
      await expect(view.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
    await view.locator('[data-slot="history-now"]').click();
    await expect(view.locator('[data-slot="history-now"]')).toHaveAttribute('aria-current', 'true');
    await expect(view.getByRole('button', { name: /^(Name|Rename|Remove|Restore)/ })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('viewer-history.png') });

    await closeHistory(page);
    await expect(editor(page)).toContainText('Typed by Ada.');
  } finally {
    await closeAll(cy, ada);
  }
});
