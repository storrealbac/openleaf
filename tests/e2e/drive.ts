import { expect, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page, type TestInfo } from '@playwright/test';
import { createProject, expectOutcome, replaceText } from './helpers';

export const SIM = `http://localhost:${Number(process.env['DRIVE_SIM_PORT'] ?? 5206)}`;

export const SYNC_TIMEOUT = 45_000;

export interface SimFile {
  id: string;
  name: string;
  mimeType: string;
  appProperties: Record<string, string>;
  trashed: boolean;
  headRevisionId: string;
  version: number;
  size: number;
}

export interface SimRequest {
  method: string;
  path: string;
  uploadType: string | null;
  session: boolean;
  contentRange: string | null;
  bodyBytes: number;
  authorized: boolean;
  spaces: string | null;
  status: number;
}

interface DriveTestHooks {
  grant(): void;
  expire(): void;
  revoke(): void;
  cancelNextSignIn(): void;
  authState(): string;
  windowsOpened(): number;
  scopeWindowsOpened(): number;
  simulatorDown(on: boolean): Promise<void>;
  nextPicker(outcome: 'grant' | 'cancel' | 'unavailable' | 'error' | 'silent'): void;
}

declare global {
  interface Window {
    __driveSimulator?: string;
    __driveAccount?: { email: string; name: string | null; tokenPrefix: string };
    __collabRelays?: readonly string[];
    __driveTest?: DriveTestHooks;
  }
}

export async function useDrive(context: BrowserContext): Promise<void> {
  await context.addInitScript((origin) => {
    window.__driveSimulator = origin;
  }, SIM);
}

async function post(request: APIRequestContext, path: string, data?: unknown): Promise<void> {
  const res = await request.post(`${SIM}${path}`, data === undefined ? {} : { data });
  expect(res.ok(), `POST ${path}`).toBe(true);
}

export const simReset = (request: APIRequestContext) => post(request, '/__sim/reset');

export const simDown = (request: APIRequestContext, on: boolean) => post(request, '/__sim/down', { on });

export const simRejectTokens = (request: APIRequestContext, on: boolean) => post(request, '/__sim/reject-tokens', { on });

export const simTrash = (request: APIRequestContext, id: string) => post(request, `/__sim/files/${encodeURIComponent(id)}/trash`);

export async function simFiles(request: APIRequestContext): Promise<SimFile[]> {
  const res = await request.get(`${SIM}/__sim/files`);
  expect(res.ok()).toBe(true);
  return (await res.json()) as SimFile[];
}

export async function liveFiles(request: APIRequestContext): Promise<SimFile[]> {
  return (await simFiles(request)).filter((f) => !f.trashed);
}

export async function simContent(request: APIRequestContext, id: string): Promise<Buffer> {
  const res = await request.get(`${SIM}/__sim/files/${encodeURIComponent(id)}/content`);
  expect(res.ok()).toBe(true);
  return Buffer.from(await res.body());
}

export async function simRequests(request: APIRequestContext): Promise<SimRequest[]> {
  const res = await request.get(`${SIM}/__sim/requests`);
  expect(res.ok()).toBe(true);
  return (await res.json()) as SimRequest[];
}

export async function waitForOneFile(request: APIRequestContext, name: string): Promise<SimFile> {
  await expect
    .poll(async () => (await liveFiles(request)).map((f) => f.name), { timeout: SYNC_TIMEOUT })
    .toEqual([name]);
  const [file] = await liveFiles(request);
  if (!file) throw new Error('no file');
  return file;
}

export async function currentRevision(request: APIRequestContext, id: string): Promise<string> {
  const file = (await simFiles(request)).find((f) => f.id === id);
  if (!file) throw new Error(`no file ${id} in the simulator`);
  return file.headRevisionId;
}

export async function waitForNewRevision(request: APIRequestContext, id: string, revision: string, timeout = SYNC_TIMEOUT): Promise<string> {
  let now = revision;
  await expect
    .poll(
      async () => {
        now = (await simFiles(request)).find((f) => f.id === id)?.headRevisionId ?? revision;
        return now;
      },
      { timeout },
    )
    .not.toBe(revision);
  return now;
}

export const accountControl = (page: Page): Locator => page.getByRole('banner').locator('[data-slot="account"]');

export async function signIn(page: Page): Promise<void> {
  await page.getByRole('banner').getByRole('button', { name: 'Sign in with Google', exact: true }).click();
  await expect(accountControl(page)).toHaveAttribute('data-status', 'signed-in');
  await expect(accountControl(page)).toContainText('ada@example.test');
}

export const saveStatus = (page: Page): Locator => page.locator('[data-slot="save-state"]');

export const saveLabel = (page: Page): Locator => page.locator('[data-slot="save-state-label"]');

export async function expectSync(page: Page, sync: string, timeout = SYNC_TIMEOUT): Promise<void> {
  await expect(saveStatus(page)).toHaveAttribute('data-sync', sync, { timeout });
}

export const syncBanner = (page: Page): Locator => page.locator('[data-slot="sync-banner"]');

export const projectRows = (page: Page): Locator => page.locator('[data-slot="project-table"] tbody tr');

export const projectRow = (page: Page, name: string): Locator =>
  projectRows(page).filter({ has: page.getByRole('checkbox', { name: `Select ${name}`, exact: true }) });

export async function saveToDrive(page: Page, name: string): Promise<void> {
  const row = projectRow(page, name);
  await expect(row).toHaveAttribute('data-remote', 'local');
  await row.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Save to Google Drive', exact: true }).click();
  await expect(row).toHaveAttribute('data-remote', 'linked', { timeout: SYNC_TIMEOUT });
  await expect(row.locator('[data-slot="where-saved"]')).toHaveText('In Google Drive');
}

export const projectList = (page: Page): Locator => page.locator('[data-slot="project-list"]');

export async function openFromDrive(page: Page, name: string): Promise<void> {
  await expect(projectList(page)).toHaveAttribute('data-status', 'ready', { timeout: SYNC_TIMEOUT });
  await projectList(page).getByRole('button', { name: `Open ${name} from Google Drive`, exact: true }).click();
  await expect(page).toHaveURL(/\/p\//, { timeout: SYNC_TIMEOUT });
}

export async function regainFocus(page: Page): Promise<void> {
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
}

export async function hook(page: Page, name: 'grant' | 'expire' | 'revoke' | 'cancelNextSignIn'): Promise<void> {
  await page.evaluate((n) => {
    const hooks = window.__driveTest;
    if (!hooks) throw new Error('the app is not using the Drive simulator');
    hooks[n]();
  }, name);
}

export async function nextPicker(page: Page, outcome: 'grant' | 'cancel' | 'unavailable' | 'silent'): Promise<void> {
  await page.evaluate((o) => {
    const hooks = window.__driveTest;
    if (!hooks) throw new Error('the app is not using the Drive simulator');
    hooks.nextPicker(o);
  }, outcome);
}

export async function windowsOpened(page: Page): Promise<number> {
  return page.evaluate(() => window.__driveTest?.windowsOpened() ?? -1);
}

export async function projectInDrive(page: Page, request: APIRequestContext, name: string, mainTex?: string): Promise<SimFile> {
  await createProject(page, name);
  if (mainTex !== undefined) {
    await replaceText(page, mainTex);
    await expectOutcome(page, 'ok');
  }
  await expect(saveStatus(page)).toHaveAttribute('data-status', 'saved');
  await page.goto('/projects');
  await signIn(page);
  await saveToDrive(page, name);
  return waitForOneFile(request, `${name}.texproj`);
}

export async function secondDevice(browser: Browser, testInfo: TestInfo): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL, viewport: { width: 1280, height: 720 } });
  await useDrive(context);
  const page = await context.newPage();
  await page.goto('/projects');
  await signIn(page);
  return { context, page };
}

export async function openProject(page: Page, name: string): Promise<void> {
  await page.getByRole('link', { name: `Open ${name}`, exact: true }).click();
  await expect(page).toHaveURL(/\/p\//);
  await expectOutcome(page, 'ok');
}
