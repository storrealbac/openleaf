// Shared steps of e2e 129a to 129c: one person's own data (tags, archived, trashed, left, personal
// words) kept in the app's hidden folder in their Google Drive (M4g, Task 6).
//
// The switch "Keep my tags and my words in my Google Drive" is
// `[data-slot="personal-sync"]`, with `data-place` dashboard (the projects page, under the tags)
// or editor (the editor settings, after "My words"), and `data-status` one of needs-sign-in, off,
// turned-off, asking, syncing, synced, offline, declined, error (`data-reason` newer-app,
// remote-full or other). `data-synced-at` is the time of the last successful sync: it changes
// with every sync, so a spec waits for it to change rather than for a time.
//
// The sync's own timing (packages/application/src/features/personal-sync/personal-sync.ts): right after
// sign-in and after turnOn; 2 s after the last change of the tags or the words
// (PERSONAL_SYNC_DEBOUNCE_MS); every 5 min while on (PERSONAL_SYNC_PULL_MS), too long for a spec;
// 30 s after a failed sync (PERSONAL_SYNC_RETRY_MS). So a device receives another's changes at its
// own next change, or at a sign-in (the `grant` test hook signs in again with no window).
//
// Google's consent to drive.appdata is the simulator's (apps/web/app/composition/personal-remote.ts):
// an account declines it after POST /__sim/declines (undone by /__sim/reset).
import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { SIM, SYNC_TIMEOUT, hook } from './drive';

/** The switch's accessible name. */
export const PERSONAL_SYNC_NAME = 'Keep my tags and my words in my Google Drive';

/** The switch's part on the projects page. */
export const dashboardSync = (page: Page): Locator => page.locator('[data-slot="personal-sync"][data-place="dashboard"]');

/** The switch's part in the open editor settings dialog. */
export const editorSync = (dialog: Locator): Locator => dialog.locator('[data-slot="personal-sync"][data-place="editor"]');

/** The switch itself, inside one of the parts above. */
export const syncSwitch = (part: Locator): Locator => part.getByRole('switch', { name: PERSONAL_SYNC_NAME, exact: true });

/** Waits until the part says `status`. */
export async function expectSyncStatus(part: Locator, status: string, timeout = SYNC_TIMEOUT): Promise<void> {
  await expect(part).toHaveAttribute('data-status', status, { timeout });
}

/** The time of the last sync the part shows ('' when none). */
export async function syncedAt(part: Locator): Promise<string> {
  return (await part.getAttribute('data-synced-at')) ?? '';
}

/** Waits until the part shows a sync newer than `before` (from syncedAt), then "In sync". */
export async function expectNewSync(part: Locator, before: string, timeout = SYNC_TIMEOUT): Promise<void> {
  await expect.poll(async () => syncedAt(part), { timeout }).not.toBe(before);
  await expectSyncStatus(part, 'synced', timeout);
}

/** Turns the switch on from the projects page and waits until the first sync is done. */
export async function turnOnInDashboard(page: Page): Promise<void> {
  const part = dashboardSync(page);
  await expectSyncStatus(part, 'off');
  await syncSwitch(part).click();
  await expectSyncStatus(part, 'synced');
  await expect(syncSwitch(part)).toHaveAttribute('aria-checked', 'true');
}

/** Signs in again with no window (the `grant` hook): the personal sync runs right after, as after any sign-in. */
export async function signInAgainAndSync(page: Page, part: Locator): Promise<void> {
  const before = await syncedAt(part);
  await hook(page, 'grant');
  await expectNewSync(part, before);
}

/** Consent windows for drive.appdata the page has opened. */
export async function scopeWindows(page: Page): Promise<number> {
  return page.evaluate(() => window.__driveTest?.scopeWindowsOpened() ?? -1);
}

/** The document in the account's hidden folder, as the app wrote it. */
export interface PersonalDoc {
  format: number;
  organization: {
    tags: { id: string; name: string; color: string }[];
    tagged: Record<string, string[]>;
    archived: string[];
    trashed: string[];
    left: string[];
  };
  words: string[];
}

/** One file of GET /__sim/appdata/<email>. */
export interface AppDataFile {
  id: string;
  name: string;
  text: string;
}

export async function appDataFiles(request: APIRequestContext, email: string): Promise<AppDataFile[]> {
  const res = await request.get(`${SIM}/__sim/appdata/${encodeURIComponent(email)}`);
  expect(res.ok()).toBe(true);
  return (await res.json()) as AppDataFile[];
}

/** The account's personal document (the oldest file of that name, as the app reads it), or null. */
export async function personalDoc(request: APIRequestContext, email: string): Promise<PersonalDoc | null> {
  const file = (await appDataFiles(request, email)).find((f) => f.name === 'openleaf-personal.json');
  if (!file) return null;
  try {
    return JSON.parse(file.text) as PersonalDoc;
  } catch {
    return null;
  }
}

/** Waits until the account's document in Drive satisfies `check`. */
export async function waitForDoc(request: APIRequestContext, email: string, check: (doc: PersonalDoc) => boolean, timeout = SYNC_TIMEOUT): Promise<PersonalDoc> {
  const seen: { doc: PersonalDoc | null } = { doc: null };
  await expect
    .poll(
      async () => {
        seen.doc = await personalDoc(request, email);
        return seen.doc !== null && check(seen.doc);
      },
      { timeout },
    )
    .toBe(true);
  if (!seen.doc) throw new Error('no personal document');
  return seen.doc;
}

/** The account declines drive.appdata whenever asked, until the simulator is reset. */
export async function simDeclines(request: APIRequestContext, email: string): Promise<void> {
  const res = await request.post(`${SIM}/__sim/declines`, { data: { email } });
  expect(res.ok()).toBe(true);
}

/** The names of the tags in a document. */
export const tagNames = (doc: PersonalDoc): string[] => doc.organization.tags.map((t) => t.name);
