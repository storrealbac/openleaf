// Shared steps of e2e 40 to 52: live collaboration between browser contexts that
// are different Google accounts, on one Drive simulator and two Node relays.
//
// A context is one person: its init script points the app at the simulator, picks
// its fake account (FakeAuth issues `<name>-token-N`, which the simulator maps to
// that account, see playwright.config.ts) and lists the relays its rooms use. All
// three switches exist only in a build made with VITE_E2E_HOOKS=1, like the Drive
// switch of e2e 30 to 38 (apps/web/app/composition/drive.ts).
import { expect, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page, type TestInfo } from '@playwright/test';
import { SIM, SYNC_TIMEOUT, accountControl, openProject, projectInDrive, saveStatus, type SimFile } from './drive';
import { expectOutcome } from './helpers';
import type { Relays } from './relays';

export interface Person {
  email: string;
  name: string;
  tokenPrefix: string;
}

export const ADA: Person = { email: 'ada@example.test', name: 'Ada Lovelace', tokenPrefix: 'ada-token-' };
export const BOB: Person = { email: 'bob@example.test', name: 'Bob Babbage', tokenPrefix: 'bob-token-' };
export const CY: Person = { email: 'cy@example.test', name: 'Cy Young', tokenPrefix: 'cy-token-' };

/** Live updates arrive within this long (the plan's 2 s). */
export const LIVE_TIMEOUT = 2_000;
/** Joining a room and hearing from the others: a sync request, a 3 s wait for an answer, an access list read again. */
export const ROOM_TIMEOUT = 45_000;

export interface Browsing {
  person: Person;
  context: BrowserContext;
  page: Page;
}

/** The end-to-end origin, which each relay accepts and nothing else. */
export function e2eOrigin(testInfo: TestInfo): string {
  const base = testInfo.project.use.baseURL;
  if (!base) throw new Error('no baseURL in the Playwright config');
  return new URL(base).origin;
}

/** A new browser context, empty storage, as `person`, using `relays`. Close it in a finally. */
export async function browse(browser: Browser, testInfo: TestInfo, person: Person, relays: Relays): Promise<Browsing> {
  const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL, viewport: { width: 1280, height: 720 } });
  await context.addInitScript(
    ({ sim, account, urls }) => {
      window.__driveSimulator = sim;
      window.__driveAccount = account;
      window.__collabRelays = urls;
    },
    { sim: SIM, account: { email: person.email, name: person.name, tokenPrefix: person.tokenPrefix }, urls: [...relays.urls] },
  );
  const page = await context.newPage();
  return { person, context, page };
}

/** Closes every context given, ignoring ones already closed. */
export async function closeAll(...people: readonly (Browsing | null | undefined)[]): Promise<void> {
  for (const p of people) await p?.context.close().catch(() => {});
}

/** The page's Google account control (header of the projects and join pages). */
export async function expectSignedInAs(page: Page, person: Person): Promise<void> {
  await expect(accountControl(page)).toHaveAttribute('data-status', 'signed-in');
  await expect(accountControl(page)).toContainText(person.email);
}

/** The live session's line in the workspace's top bar. */
export const collabState = (page: Page): Locator => page.locator('[data-slot="collab-state"]');

/** The other people present (the avatars button). */
export const peoplePresent = (page: Page): Locator => page.locator('[data-slot="people-present"]');

/**
 * Waits until the page is live with `people` people in the room (itself included)
 * and recognises `editors` of the others as editors (their signed announcements
 * verified against its own access list).
 */
export async function expectLive(page: Page, people: number, editors: number): Promise<void> {
  await expect(collabState(page)).toHaveAttribute('data-status', 'live', { timeout: ROOM_TIMEOUT });
  await expect(collabState(page)).toHaveAttribute('data-people', String(people), { timeout: ROOM_TIMEOUT });
  if (people > 1) await expect(peoplePresent(page)).toHaveAttribute('data-editors', String(editors), { timeout: ROOM_TIMEOUT });
}

/** The Share dialog of the open project. */
export const shareDialog = (page: Page): Locator => page.getByRole('dialog', { name: /^Share / });

export async function openShareDialog(page: Page): Promise<Locator> {
  await page.getByRole('banner', { name: 'Project toolbar' }).getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = shareDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

/** A person's row in the Share dialog. */
export const shareRow = (dialog: Locator, email: string): Locator => dialog.locator(`[data-slot="share-person"][data-email="${email}"]`);

/** From the open project: invites `email` with `role` through the Share dialog, waits until the list shows them, closes the dialog. */
export async function invite(page: Page, email: string, role: 'editor' | 'viewer'): Promise<void> {
  const dialog = await openShareDialog(page);
  await expect(dialog).toHaveAttribute('data-stage', 'ready');
  await dialog.getByLabel('Invite by email').fill(email);
  if (role === 'viewer') {
    await dialog.getByRole('combobox', { name: 'Access of the invited person' }).click();
    await page.getByRole('option', { name: 'Can view', exact: true }).click();
  }
  await dialog.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(shareRow(dialog, email)).toBeVisible({ timeout: SYNC_TIMEOUT });
  await expect(shareRow(dialog, email)).toHaveAttribute('data-role', role);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

/**
 * Ada's side: a project in Drive with this main.tex, open in her workspace and in
 * step with Drive. Signs in as Ada on the way (her context's account).
 */
export async function adaOpensSharedProject(ada: Browsing, request: APIRequestContext, name: string, mainTex: string): Promise<SimFile> {
  const file = await projectInDrive(ada.page, request, name, mainTex);
  await openProject(ada.page, name);
  await expect(saveStatus(ada.page)).toHaveAttribute('data-sync', 'synced', { timeout: SYNC_TIMEOUT });
  return file;
}

/**
 * Someone opens the share link: signs in on the join page, approves the file in the
 * (stand-in) Google chooser, and lands in the workspace with the project compiled.
 */
export async function joinFromLink(p: Browsing, fileId: string): Promise<void> {
  const { page } = p;
  await page.goto(`/join#${fileId}`);
  const main = page.getByRole('main');
  await expect(main).toHaveAttribute('data-status', 'signed-out');
  await main.getByRole('button', { name: 'Sign in with Google', exact: true }).click();
  await expectSignedInAs(page, p.person);
  // Shared with this account, but not approved for the app yet: Drive answers "not found" until it is.
  await expect(main).toHaveAttribute('data-status', 'needs-approval', { timeout: SYNC_TIMEOUT });
  await main.getByRole('button', { name: 'Choose the file in Google Drive', exact: true }).click();
  await expect(page).toHaveURL(/\/p\//, { timeout: SYNC_TIMEOUT });
  await expectOutcome(page, 'ok');
}

/**
 * Ada shares her project with `other` (invite through the Share dialog) and they
 * join from the link. Ends with both live in the room, each recognising the
 * other's role.
 */
export async function shareAndJoin(ada: Browsing, other: Browsing, file: SimFile, role: 'editor' | 'viewer'): Promise<void> {
  await invite(ada.page, other.person.email, role);
  await expect(collabState(ada.page)).toHaveAttribute('data-status', 'live', { timeout: ROOM_TIMEOUT });
  await joinFromLink(other, file.id);
  // Ada sees the other as an editor only once their signed announcement checks out
  // against her access list, which she re-reads from Drive after their device key is listed.
  await expectLive(ada.page, 2, role === 'editor' ? 1 : 0);
  await expectLive(other.page, 2, 1);
}

/** Puts the cursor at the end of the line holding `text` in the visible editor. */
export async function cursorAtEndOf(page: Page, text: string): Promise<void> {
  await page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: text }).click();
  await page.keyboard.press('End');
}

/**
 * The text of the visible editor, line by line, without the other people's caret
 * labels that @lib/editor draws inside the lines (so two copies compare equal).
 */
export async function documentText(page: Page): Promise<string> {
  return page.locator('[data-editor-path]:not([hidden]) .cm-content').evaluate((el) =>
    [...el.querySelectorAll('.cm-line')]
      .map((line) => {
        const copy = line.cloneNode(true) as HTMLElement;
        for (const caret of copy.querySelectorAll('.cm-remoteCaret')) caret.remove();
        return copy.textContent ?? '';
      })
      .join('\n'),
  );
}

/** Counts the content uploads (files.update with content: PATCH /upload/drive/v3/files/<id>) that this page sends to the simulator. */
export function countContentUploads(page: Page): { count(): number; reset(): void } {
  let n = 0;
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.origin === new URL(SIM).origin && req.method() === 'PATCH' && /^\/upload\/drive\/v3\/files\/[^/]+$/.test(url.pathname)) n++;
  });
  return { count: () => n, reset: () => (n = 0) };
}
