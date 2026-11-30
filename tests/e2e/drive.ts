// Shared steps of e2e 30 to 38: the app against the Drive simulator.
//
// The simulator runs as a second Playwright web server (playwright.config.ts). A page
// uses it when `window.__driveSimulator` is set before the app loads (useDrive below):
// the app then signs in with FakeAuth (no Google window, tokens fake-token-N) and the
// real Drive adapter talks to the simulator. Every context signs in as the same account,
// so two contexts are two devices of one user. The app's test hooks are on
// `window.__driveTest` (apps/web/app/composition/drive.ts).
//
// The switch exists only in a build made with VITE_E2E_HOOKS=1. `bun run selftest e2e`
// builds that way; a plain `cd apps/web && bun run build` does not, and these specs
// then fail at the first Drive control.
import { expect, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page, type TestInfo } from '@playwright/test';
import { createProject, expectOutcome, replaceText } from './helpers';

export const SIM = `http://localhost:${Number(process.env['DRIVE_SIM_PORT'] ?? 5206)}`;

/** Uploads wait 5 s after the last local save; a sync then takes a few requests. */
export const SYNC_TIMEOUT = 45_000;

/** What the simulator's GET /__sim/files returns per file. */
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

/** One request as the simulator answered it (GET /__sim/requests). */
export interface SimRequest {
  method: string;
  path: string;
  uploadType: string | null;
  session: boolean;
  contentRange: string | null;
  bodyBytes: number;
  authorized: boolean;
  /** The `spaces` query parameter, or null (M4g: e2e 129b checks nothing asked for appDataFolder). */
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
  /** M4g Task 6: windows that asked for drive.appdata (tests/e2e/personal-sync.ts). */
  scopeWindowsOpened(): number;
  simulatorDown(on: boolean): Promise<void>;
  nextPicker(outcome: 'grant' | 'cancel' | 'unavailable' | 'error' | 'silent'): void;
}

declare global {
  interface Window {
    __driveSimulator?: string;
    /** e2e 40 to 52: the context's fake account (tests/e2e/collab.ts). */
    __driveAccount?: { email: string; name: string | null; tokenPrefix: string };
    /** e2e 40 to 52: the relays of the context's rooms. */
    __collabRelays?: readonly string[];
    __driveTest?: DriveTestHooks;
  }
}

/** Every page of this context uses the Drive simulator. Call before the first navigation. */
export async function useDrive(context: BrowserContext): Promise<void> {
  await context.addInitScript((origin) => {
    window.__driveSimulator = origin;
  }, SIM);
}

async function post(request: APIRequestContext, path: string, data?: unknown): Promise<void> {
  const res = await request.post(`${SIM}${path}`, data === undefined ? {} : { data });
  expect(res.ok(), `POST ${path}`).toBe(true);
}

/** Forgets every file, token rule, failure and request: the tests share one simulator. */
export const simReset = (request: APIRequestContext) => post(request, '/__sim/reset');

/** Every Drive connection drops while on (the browser's fetch rejects). */
export const simDown = (request: APIRequestContext, on: boolean) => post(request, '/__sim/down', { on });

/** Every token answers 401 while on, as when Google revokes or rejects a token. */
export const simRejectTokens = (request: APIRequestContext, on: boolean) => post(request, '/__sim/reject-tokens', { on });

/** The user moves the file to the Drive trash. */
export const simTrash = (request: APIRequestContext, id: string) => post(request, `/__sim/files/${encodeURIComponent(id)}/trash`);

export async function simFiles(request: APIRequestContext): Promise<SimFile[]> {
  const res = await request.get(`${SIM}/__sim/files`);
  expect(res.ok()).toBe(true);
  return (await res.json()) as SimFile[];
}

/** The live (not trashed) files. */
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

/** Waits until the simulator holds exactly one live file named `name` and returns it. */
export async function waitForOneFile(request: APIRequestContext, name: string): Promise<SimFile> {
  await expect
    .poll(async () => (await liveFiles(request)).map((f) => f.name), { timeout: SYNC_TIMEOUT })
    .toEqual([name]);
  const [file] = await liveFiles(request);
  if (!file) throw new Error('no file');
  return file;
}

/** The revision Drive holds now for this file. */
export async function currentRevision(request: APIRequestContext, id: string): Promise<string> {
  const file = (await simFiles(request)).find((f) => f.id === id);
  if (!file) throw new Error(`no file ${id} in the simulator`);
  return file.headRevisionId;
}

/** Waits until the file's content changed from `revision` and returns the new revision. */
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

/** The header's Google account control (projects page). */
export const accountControl = (page: Page): Locator => page.getByRole('banner').locator('[data-slot="account"]');

/** Signs in from the projects page header and waits until the account shows. */
export async function signIn(page: Page): Promise<void> {
  await page.getByRole('banner').getByRole('button', { name: 'Sign in with Google', exact: true }).click();
  await expect(accountControl(page)).toHaveAttribute('data-status', 'signed-in');
  await expect(accountControl(page)).toContainText('ada@example.test');
}

/** The workspace's one save status: data-status is the local save, data-sync the Drive state. */
export const saveStatus = (page: Page): Locator => page.locator('[data-slot="save-state"]');

/** The status's short text (without the longer reason that follows it for screen readers). */
export const saveLabel = (page: Page): Locator => page.locator('[data-slot="save-state-label"]');

export async function expectSync(page: Page, sync: string, timeout = SYNC_TIMEOUT): Promise<void> {
  await expect(saveStatus(page)).toHaveAttribute('data-sync', sync, { timeout });
}

/** The banner under the workspace's top bar (sign in, file gone, Drive full). */
export const syncBanner = (page: Page): Locator => page.locator('[data-slot="sync-banner"]');

/** Every project row of the projects page's table (the list shown: "All projects" unless a spec picks another). */
export const projectRows = (page: Page): Locator => page.locator('[data-slot="project-table"] tbody tr');

/** A project's row on the projects page, found by its checkbox ("Select <name>"), which every row has. */
export const projectRow = (page: Page, name: string): Locator =>
  projectRows(page).filter({ has: page.getByRole('checkbox', { name: `Select ${name}`, exact: true }) });

/**
 * On the projects page, saves a local project to Drive through its row menu and
 * waits until the row says so. Signs in first through the header when needed.
 */
export async function saveToDrive(page: Page, name: string): Promise<void> {
  const row = projectRow(page, name);
  await expect(row).toHaveAttribute('data-remote', 'local');
  await row.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Save to Google Drive', exact: true }).click();
  await expect(row).toHaveAttribute('data-remote', 'linked', { timeout: SYNC_TIMEOUT });
  await expect(row.locator('[data-slot="where-saved"]')).toHaveText('In Google Drive');
}

/**
 * The projects page's list (M4g: one list of this browser's projects and Drive's). Its
 * data-status is Drive's listing: off (no Drive), signed-out, signing-in, needs-sign-in,
 * loading, ready, offline or failed.
 */
export const projectList = (page: Page): Locator => page.locator('[data-slot="project-list"]');

/** From the projects page of a signed-in context: opens a project that is in Drive but not here (its row's name is a button). */
export async function openFromDrive(page: Page, name: string): Promise<void> {
  await expect(projectList(page)).toHaveAttribute('data-status', 'ready', { timeout: SYNC_TIMEOUT });
  await projectList(page).getByRole('button', { name: `Open ${name} from Google Drive`, exact: true }).click();
  await expect(page).toHaveURL(/\/p\//, { timeout: SYNC_TIMEOUT });
}

/** What the app does when its tab comes back to the front: the focus event the workspace listens to. */
export async function regainFocus(page: Page): Promise<void> {
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
}

/** Calls one of the app's Drive test hooks. */
export async function hook(page: Page, name: 'grant' | 'expire' | 'revoke' | 'cancelNextSignIn'): Promise<void> {
  await page.evaluate((n) => {
    const hooks = window.__driveTest;
    if (!hooks) throw new Error('the app is not using the Drive simulator');
    hooks[n]();
  }, name);
}

/** What the page's next Google Picker (the stand-in) does. */
export async function nextPicker(page: Page, outcome: 'grant' | 'cancel' | 'unavailable'): Promise<void> {
  await page.evaluate((o) => {
    const hooks = window.__driveTest;
    if (!hooks) throw new Error('the app is not using the Drive simulator');
    hooks.nextPicker(o);
  }, outcome);
}

/** Sign-in windows the page's FakeAuth has opened. */
export async function windowsOpened(page: Page): Promise<number> {
  return page.evaluate(() => window.__driveTest?.windowsOpened() ?? -1);
}

/** The full text of a file in the visible editor (CodeMirror keeps short documents fully rendered). */
export async function editorText(page: Page): Promise<string> {
  return page.locator('[data-editor-path]:not([hidden]) .cm-content').evaluate((el) =>
    [...el.querySelectorAll('.cm-line')].map((line) => line.textContent ?? '').join('\n'),
  );
}

/**
 * Device A: creates a project (optionally with this main.tex), saves it in this
 * browser, signs in and saves it to Drive from the projects page. Ends on the
 * projects page, signed in. Returns the Drive file.
 */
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

/**
 * Device B: a second browser context with empty storage, on the same Drive
 * account, signed in on its projects page. Close it at the end of the test.
 */
export async function secondDevice(browser: Browser, testInfo: TestInfo): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL, viewport: { width: 1280, height: 720 } });
  await useDrive(context);
  const page = await context.newPage();
  await page.goto('/projects');
  await signIn(page);
  return { context, page };
}

/** Opens a project of the projects page by its row link and waits for its first compile. */
export async function openProject(page: Page, name: string): Promise<void> {
  await page.getByRole('link', { name: `Open ${name}`, exact: true }).click();
  await expect(page).toHaveURL(/\/p\//);
  await expectOutcome(page, 'ok');
}
