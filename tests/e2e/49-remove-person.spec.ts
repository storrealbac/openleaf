// e2e 49 (Review Focus 2): the owner removes the second account. The dialog asks
// first, naming the person and saying the link stops working for them. Then Bob's
// page says his access was removed (the project stays in his browser), and the
// file in the simulator has a new room and epoch 2, without his key.
import { expect, test } from '@playwright/test';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, collabState, e2eOrigin, openShareDialog, shareAndJoin, shareRow, type Browsing } from './collab';
import { SIM, SYNC_TIMEOUT, simReset } from './drive';
import { editor } from './helpers';
import { startRelays, type Relays } from './relays';
import { readAccess, waitForAccess } from './room';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Skuas chase the terns.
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

test('the owner removes the second account: its page says access was removed, and the room moves', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared skuas', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');
    // Bob's key is in the file before he is removed.
    const before = await waitForAccess(request, file.id, (a) => a.editors.some((e) => e.email === BOB.email));
    expect(before.epoch).toBe(1);

    const dialog = await openShareDialog(ada.page);
    const row = shareRow(dialog, BOB.email);
    await expect(row).toBeVisible({ timeout: SYNC_TIMEOUT });
    await row.getByRole('button', { name: /^Remove / }).click();
    const confirm = ada.page.getByRole('alertdialog');
    await expect(confirm).toContainText('the link stops working for them');
    await expect(confirm.getByRole('heading')).toContainText(/Remove (Bob Babbage|bob@example\.test)\?/);
    await ada.page.screenshot({ path: testInfo.outputPath('confirm-removal.png') });
    await confirm.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(shareRow(dialog, BOB.email)).toHaveCount(0, { timeout: SYNC_TIMEOUT });

    // Drive: no permission for Bob, and a new room at epoch 2 whose list does not hold his key.
    const permissions = (await (await request.get(`${SIM}/__sim/files/${encodeURIComponent(file.id)}/permissions`)).json()) as { email: string }[];
    expect(permissions.map((p) => p.email)).not.toContain(BOB.email);
    const after = await waitForAccess(request, file.id, (a) => a.epoch === 2);
    expect(after.roomId).not.toBe(before.roomId);
    expect(after.roomKey).not.toBe(before.roomKey);
    expect(after.editors.map((e) => e.email)).not.toContain(BOB.email);
    const bobKeys = before.editors.filter((e) => e.email === BOB.email).map((e) => e.publicKey);
    expect(after.removed.map((r) => r.publicKey)).toEqual(expect.arrayContaining(bobKeys));

    // Bob: told plainly, and the project is still in his browser.
    await expect(collabState(bob.page)).toHaveAttribute('data-status', 'access-lost', { timeout: SYNC_TIMEOUT });
    await expect(bob.page.locator('[data-slot="collab-banner"]')).toContainText('Your access to this project was removed');
    await expect(editor(bob.page)).toContainText('Skuas chase the terns.');
    await bob.page.screenshot({ path: testInfo.outputPath('access-removed.png') });

    // Ada carries on in the new room.
    await adaLiveAgain(ada);
    expect((await readAccess(request, file.id))?.epoch).toBe(2);
  } finally {
    await closeAll(bob, ada);
  }
});

/** Ada's dialog closes and she is live again (in the new room). */
async function adaLiveAgain(ada: Browsing): Promise<void> {
  await ada.page.keyboard.press('Escape');
  await expect(collabState(ada.page)).toHaveAttribute('data-status', 'live', { timeout: SYNC_TIMEOUT });
}
