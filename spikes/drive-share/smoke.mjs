// Smoke test for the harness. Makes no request to Google: every non-localhost
// request is aborted and counted, and Google's scripts are stubbed in case B.
//
// A: config.local.js absent -> page shows "config missing", probe buttons disabled, no console errors.
// B: fake config + stubbed Google scripts -> "Ready", buttons enabled, ?file= fills the field,
//    a probe clicked without a token logs "no-token", still no console errors.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 5173;
const ORIGIN = `http://localhost:${PORT}`;
let failures = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`);
  if (!cond) failures++;
};

const server = spawn(process.execPath, ['server.mjs'], {
  cwd: new URL('.', import.meta.url),
  env: { ...process.env, PORT: String(PORT), SPIKE_HIDE_LOCAL_CONFIG: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('server did not start in 5 s')), 5000);
  server.stdout.on('data', (d) => { if (String(d).includes(ORIGIN)) { clearTimeout(t); resolve(); } });
  server.stderr.on('data', (d) => { clearTimeout(t); reject(new Error(`server error (is port ${PORT} busy?): ${d}`)); });
  server.on('exit', (code) => { clearTimeout(t); reject(new Error(`server exited with ${code}`)); });
});

const browser = await chromium.launch();
try {
  await caseA();
  await caseB();
} finally {
  await browser.close();
  server.kill();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nsmoke: all checks passed');
process.exit(failures ? 1 : 0);

async function newPage() {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  const external = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await context.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(ORIGIN)) return route.fallback();
    external.push(u);
    return route.abort();
  });
  return { context, page, errors, external };
}

async function caseA() {
  console.log('Case A: config.local.js absent');
  const { context, page, errors, external } = await newPage();
  await page.goto(ORIGIN);
  await page.getByTestId('status').filter({ hasText: 'config missing' }).waitFor({ timeout: 5000 });
  check(true, 'status shows "config missing"');
  check((await page.title()) === 'Drive share spike', 'title is "Drive share spike"');
  const buttons = page.locator('button[data-probe]');
  const n = await buttons.count();
  check(n === 19, `19 probe buttons rendered (got ${n})`);
  const enabled = await buttons.evaluateAll((bs) => bs.filter((b) => !b.disabled).length);
  check(enabled === 0, `all probe buttons disabled (enabled: ${enabled})`);
  const html = (await page.content()).toLowerCase();
  check(!html.includes('openleaf'), 'page does not contain the repository name');
  check(external.length === 0, `no requests outside localhost (got ${external.length}: ${external.join(', ')})`);
  check(errors.length === 0, `no console errors (got ${errors.length}: ${errors.join(' | ')})`);
  await context.close();
}

async function caseB() {
  console.log('Case B: fake config, stubbed Google scripts');
  const { context, page, errors, external } = await newPage();
  await context.route(`${ORIGIN}/config.local.js`, (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: "export default { clientId: 'fake.apps.googleusercontent.com', apiKey: 'AIzaFAKE', projectNumber: '123456789012' };",
    }));
  const stub = (body) => (route) => route.fulfill({ contentType: 'text/javascript', body });
  await context.route('https://accounts.google.com/gsi/client', stub(
    'window.google = window.google || {}; google.accounts = { oauth2: { initTokenClient: () => ({ requestAccessToken() {} }), hasGrantedAllScopes: () => false } };'));
  await context.route('https://apis.google.com/js/api.js', stub('window.gapi = { load: (name, cb) => cb() };'));
  await page.goto(`${ORIGIN}/?file=FAKEFILEID`);
  await page.getByTestId('status').filter({ hasText: 'Ready' }).waitFor({ timeout: 5000 });
  check(true, 'status shows "Ready" with a config present');
  const disabled = await page.locator('button[data-probe]').evaluateAll((bs) => bs.filter((b) => b.disabled).length);
  check(disabled === 0, `all probe buttons enabled (disabled: ${disabled})`);
  check((await page.getByTestId('fileId').inputValue()) === 'FAKEFILEID', '?file= pre-fills the main file id');
  await page.locator('button[data-probe="4"]').click();
  await page.getByTestId('log').filter({ hasText: 'no-token' }).waitFor({ timeout: 5000 });
  check(true, 'probe 4 without a token logs "no-token" and sends nothing');
  const unexpected = external.filter((u) => !u.startsWith('https://accounts.google.com/gsi/client') && !u.startsWith('https://apis.google.com/js/api.js'));
  check(unexpected.length === 0, `no unstubbed outside requests (got ${unexpected.length}: ${unexpected.join(', ')})`);
  check(errors.length === 0, `no console errors (got ${errors.length}: ${errors.join(' | ')})`);
  await context.close();
}
