import { expect, test } from '@playwright/test';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { SYNC_TIMEOUT, expectSync, simReset } from './drive';
import { documentText, editor } from './helpers';
import { startRelays, type Relays } from './relays';
import {
  linkCollection,
  linkedBar,
  submitKey,
  treeFile,
  useZotero,
  zoteroClearRequests,
  zoteroFixture,
  zoteroRequests,
  zoteroReset,
} from './zotero';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Linked references, shared with Bob.
\end{document}
`;

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  await zoteroReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

test('a second account sees the file as linked and cannot refresh it without a key of their own', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  const F = await zoteroFixture(request);
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    await useZotero(ada.context);
    const file = await adaOpensSharedProject(ada, request, 'Shared references', MAIN);
    await linkCollection(ada.page, { key: F.keys.good, collection: 'Thesis', entries: 4 });
    const adaText = await documentText(ada.page);
    await expectSync(ada.page, 'synced');

    bob = await browse(browser, testInfo, BOB, relays);
    await useZotero(bob.context);
    await shareAndJoin(ada, bob, file, 'editor');
    const { page } = bob;

    await expect(treeFile(page, 'references.bib').locator('[data-slot="linked-mark"]')).toHaveCount(1, { timeout: SYNC_TIMEOUT });
    await treeFile(page, 'references.bib').click();
    const bar = linkedBar(page);
    await expect(bar).toContainText('From the Zotero collection “Thesis” in “Ada Lovelace”');
    await expect(bar).toContainText(`by ${ADA.name}`);
    await expect(editor(page)).toHaveAttribute('aria-readonly', 'true');
    await expect.poll(() => documentText(page)).toBe(adaText);

    await zoteroClearRequests(request);
    await bar.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(bar).toHaveAttribute('data-state', 'error');
    await expect(bar.getByRole('alert')).toHaveAttribute('data-kind', 'noKey');
    await expect(bar.getByRole('alert')).toContainText('Connect your own Zotero key to refresh this file');
    expect(await zoteroRequests(request)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('bob-no-key.png') });

    await bar.getByRole('button', { name: 'Connect your Zotero key', exact: true }).click();
    const account = page.getByRole('dialog', { name: 'Zotero account' });
    await expect(account).toBeVisible();
    await submitKey(account, F.keys.charles);
    await expect(account).toHaveAttribute('data-status', 'connected');
    await expect(account).toContainText(`Connected to Zotero as ${F.users.charles.displayName}`);
    await account.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(account).toBeHidden();
    await bar.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(bar.getByRole('alert')).toHaveAttribute('data-kind', 'noAccess');
    await expect(bar.getByRole('alert')).toContainText('cannot read this library');
    expect(await documentText(page)).toBe(adaText);
    expect(await documentText(ada.page)).toBe(adaText);
    const sent = await zoteroRequests(request);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((r) => r.key === null || r.key === F.keys.charles)).toBe(true);
  } finally {
    await closeAll(bob, ada);
  }
});
