import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { SIM, SYNC_TIMEOUT, hook } from './drive';

export const PERSONAL_SYNC_NAME = 'Keep my tags and my words in my Google Drive';

export const dashboardSync = (page: Page): Locator => page.locator('[data-slot="personal-sync"][data-place="dashboard"]');

export const editorSync = (dialog: Locator): Locator => dialog.locator('[data-slot="personal-sync"][data-place="editor"]');

export const syncSwitch = (part: Locator): Locator => part.getByRole('switch', { name: PERSONAL_SYNC_NAME, exact: true });

export async function expectSyncStatus(part: Locator, status: string, timeout = SYNC_TIMEOUT): Promise<void> {
  await expect(part).toHaveAttribute('data-status', status, { timeout });
}

export async function syncedAt(part: Locator): Promise<string> {
  return (await part.getAttribute('data-synced-at')) ?? '';
}

export async function expectNewSync(part: Locator, before: string, timeout = SYNC_TIMEOUT): Promise<void> {
  await expect.poll(async () => syncedAt(part), { timeout }).not.toBe(before);
  await expectSyncStatus(part, 'synced', timeout);
}

export async function turnOnInDashboard(page: Page): Promise<void> {
  const part = dashboardSync(page);
  await expectSyncStatus(part, 'off');
  await syncSwitch(part).click();
  await expectSyncStatus(part, 'synced');
  await expect(syncSwitch(part)).toHaveAttribute('aria-checked', 'true');
}

export async function signInAgainAndSync(page: Page, part: Locator): Promise<void> {
  const before = await syncedAt(part);
  await hook(page, 'grant');
  await expectNewSync(part, before);
}

export async function scopeWindows(page: Page): Promise<number> {
  return page.evaluate(() => window.__driveTest?.scopeWindowsOpened() ?? -1);
}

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

export async function personalDoc(request: APIRequestContext, email: string): Promise<PersonalDoc | null> {
  const file = (await appDataFiles(request, email)).find((f) => f.name === 'openleaf-personal.json');
  if (!file) return null;
  try {
    return JSON.parse(file.text) as PersonalDoc;
  } catch {
    return null;
  }
}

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

export async function simDeclines(request: APIRequestContext, email: string): Promise<void> {
  const res = await request.post(`${SIM}/__sim/declines`, { data: { email } });
  expect(res.ok()).toBe(true);
}

export const tagNames = (doc: PersonalDoc): string[] => doc.organization.tags.map((t) => t.name);
