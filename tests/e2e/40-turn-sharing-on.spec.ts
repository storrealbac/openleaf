// e2e 40: turning sharing on (inviting someone from the Share dialog) writes
// .project/access.json to the project file in Drive: a room, its key, epoch 1, and
// this device's key listed for the owner. Before that the project opens no socket;
// after, it is live in the room. The link the dialog copies is <origin>/join#<file id>.
import { expect, test } from '@playwright/test';
import { ADA, BOB, browse, closeAll, collabState, e2eOrigin, openShareDialog, adaOpensSharedProject, invite, type Browsing } from './collab';
import { SIM, simReset } from './drive';
import { startRelays, type Relays } from './relays';
import { readAccess, waitForAccess } from './room';

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

test('inviting someone turns sharing on: the access list is in the Drive file and the project is live', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const sockets: string[] = [];
    ada.page.on('websocket', (ws) => sockets.push(ws.url()));
    await ada.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: e2eOrigin(testInfo) });

    const file = await adaOpensSharedProject(ada, request, 'Shared terns', String.raw`\documentclass{article}
\begin{document}
Arctic terns fly far.
\end{document}
`);
    // Not shared: no access list, no collaboration state, no socket.
    expect(await readAccess(request, file.id)).toBeNull();
    await expect(collabState(ada.page)).toHaveCount(0);
    expect(sockets).toEqual([]);

    await invite(ada.page, BOB.email, 'editor');
    const access = await waitForAccess(request, file.id, (a) => a.epoch === 1);
    expect(access.roomId).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(access.roomKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(access.editors.map((e) => e.email)).toEqual([ADA.email]);
    expect(access.editors[0]?.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(access.removed).toEqual([]);

    // Google was asked to tell Bob (the simulator records the email it would send).
    const notifications = (await (await request.get(`${SIM}/__sim/notifications`)).json()) as { fileId: string; to: string }[];
    expect(notifications.some((n) => n.fileId === file.id && n.to === BOB.email)).toBe(true);

    // Live in the room, alone: one socket per relay, to the room of the access list (its id is the only thing a relay learns).
    await expect(collabState(ada.page)).toHaveAttribute('data-status', 'live', { timeout: 30_000 });
    await expect(collabState(ada.page)).toHaveAttribute('data-people', '1');
    expect(new Set(sockets)).toEqual(new Set(relays.urls.map((u) => `${u}/r/${access.roomId}`)));

    // Copy link: the Clipboard API inside the click, said in the dialog (also to screen readers).
    const dialog = await openShareDialog(ada.page);
    await dialog.getByRole('button', { name: 'Copy link', exact: true }).click();
    await expect(dialog.locator('[data-slot="share-copied"]')).toHaveText('Link copied.');
    expect(await ada.page.evaluate(() => navigator.clipboard.readText())).toBe(`${e2eOrigin(testInfo)}/join#${file.id}`);
    await ada.page.screenshot({ path: testInfo.outputPath('share-dialog.png') });
  } finally {
    await closeAll(ada);
  }
});
