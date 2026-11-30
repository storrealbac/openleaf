// e2e 90: nothing goes to Zotero until the user connects. Then a wrong key is refused
// in words and the form stays usable, and the good key shows who is connected. The
// key travels in a header only, never in a URL, and the field is a password field
// that no browser should offer to remember.
import { expect, test } from '@playwright/test';
import { createProject } from './helpers';
import { openNewFromZotero, submitKey, useZotero, zoteroFixture, zoteroRequests, zoteroReset } from './zotero';

test.beforeEach(async ({ request, context }) => {
  await zoteroReset(request);
  await useZotero(context);
});

test('nothing is requested before connecting; a wrong key is refused; the good key shows the account', async ({ page, request }, testInfo) => {
  const F = await zoteroFixture(request);
  await createProject(page, 'Zotero connect');

  // The page started (restore ran, with no key remembered) and the dialog opened: no request yet.
  const dialog = await openNewFromZotero(page);
  await expect(dialog).toHaveAttribute('data-stage', 'connect');
  expect(await zoteroRequests(request)).toEqual([]);

  // What the key is, where to make one (a new tab), and a password field without autocomplete.
  const link = dialog.getByRole('link', { name: /Create a key on zotero\.org/ });
  await expect(link).toHaveAttribute('href', 'https://www.zotero.org/settings/keys/new');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(dialog).toContainText('read-only API key');
  await expect(dialog).toContainText('Allow library access');
  const field = dialog.getByLabel('Zotero API key', { exact: true });
  await expect(field).toHaveAttribute('type', 'password');
  await expect(field).toHaveAttribute('autocomplete', 'off');
  await expect(dialog.getByRole('switch', { name: 'Remember on this device' })).toHaveAttribute('aria-checked', 'false');
  // Show and hide.
  await field.fill(F.keys.wrong);
  await dialog.getByRole('button', { name: 'Show key', exact: true }).click();
  await expect(field).toHaveAttribute('type', 'text');
  await dialog.getByRole('button', { name: 'Hide key', exact: true }).click();
  await expect(field).toHaveAttribute('type', 'password');

  // Not shaped like a key: refused before anything is sent.
  await field.fill('not a key');
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveAttribute('data-kind', 'keyShape');
  expect(await zoteroRequests(request)).toEqual([]);

  // A key Zotero does not know: said in words; the form stays usable.
  await submitKey(dialog, F.keys.wrong);
  const refused = dialog.getByRole('alert');
  await expect(refused).toHaveAttribute('data-kind', 'wrongKey');
  await expect(refused).toContainText('Zotero did not accept this key');
  await expect(dialog).toHaveAttribute('data-stage', 'connect');
  await expect(field).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('wrong-key.png') });

  // The good key: who is connected, and the choice of what to fetch.
  await submitKey(dialog, F.keys.good);
  await expect(dialog).toHaveAttribute('data-stage', 'choose');
  await expect(dialog.locator('[data-slot="zotero-account"]')).toContainText(`Connected to Zotero as ${F.users.ada.displayName}`);
  await expect(dialog.getByRole('combobox', { name: 'Library', exact: true })).toContainText('My library');
  await expect(dialog.getByLabel('Zotero API key', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('connected.png') });

  const requests = await zoteroRequests(request);
  expect(requests[0]?.path).toBe('/keys/current');
  // The key went in a header, never in a path or a query string.
  for (const r of requests) {
    expect(r.path).not.toContain(F.keys.good);
    expect(r.query).not.toContain(F.keys.good);
    expect(r.path).not.toContain(F.keys.wrong);
    expect(r.query).not.toContain(F.keys.wrong);
  }
  expect(requests.some((r) => r.key === F.keys.good)).toBe(true);
  // Not remembered: nothing on the device holds it.
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toContain(F.keys.good);
});
