#!/usr/bin/env node
import { chromium } from 'playwright';

const SITE = (process.env.SITE ?? 'https://openleaf.seba.zip').replace(/\/$/, '');
const TEX_HOST = 'openleaf-tex.seba.zip';
const SOURCE = 'https://github.com/storrealbac/openleaf';
const COMPILE_TIMEOUT = 240_000;

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'ok   ' : 'FAIL '} ${name}${detail ? `: ${detail}` : ''}`);
};

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1366, height: 800 } });
const page = await context.newPage();

const violations = [];
const errors = [];
const tex = { count: 0, tree: 0, paths: [], bad: [], noCors: 0, cache: {}, coreEncoding: null };
const notFound = [];
page.on('console', (m) => {
  const text = m.text();
  if (/Content Security Policy|Content-Security-Policy|\[Report Only\]|Refused to /i.test(text)) violations.push(text.slice(0, 300));
  else if (m.type() === 'error') errors.push(text.slice(0, 300));
});
page.on('pageerror', (e) => errors.push(`page error: ${e.message.slice(0, 300)}`));
context.on('response', (r) => {
  const url = new URL(r.url());
  if (r.status() === 404 && url.pathname !== '/no-such-page') notFound.push(`${url.host}${url.pathname}`.slice(-90));
  if (url.host !== TEX_HOST) return;
  tex.count += 1;
  if (url.pathname.includes('/texmf/')) tex.tree += 1;
  tex.paths.push(url.pathname.split('/').slice(2).join('/'));
  if (r.status() !== 200 && r.status() !== 404) tex.bad.push(`${r.status()} ${url.pathname.slice(-60)}`);
  const headers = r.headers();
  if (r.status() === 200 && headers['access-control-allow-origin'] !== SITE) tex.noCors += 1;
  const cache = headers['cf-cache-status'] ?? 'none';
  tex.cache[cache] = (tex.cache[cache] ?? 0) + 1;
  if (url.pathname.endsWith('/core/core.data')) tex.coreEncoding = headers['content-encoding'] ?? 'none';
});

for (const [path, lang] of [['/', 'en'], ['/es/', 'es'], ['/de/', 'de'], ['/fr/', 'fr'], ['/privacy/', 'en'], ['/licenses/', 'en'], ['/es/licenses/', 'es']]) {
  const response = await page.goto(SITE + path, { waitUntil: 'load' });
  const seen = await page.evaluate(() => document.documentElement.lang);
  check(`${path} loads in its language`, response?.status() === 200 && seen === lang, `status ${response?.status()}, lang "${seen}"`);
}

await page.goto(`${SITE}/licenses/`, { waitUntil: 'load' });
check('/licenses links to the source', (await page.locator(`a[href="${SOURCE}"]`).count()) > 0);
check('/licenses shows the copyright line', (await page.getByText('Copyright (C) 2026 Sebastián Torrealba and the Openleaf contributors').count()) > 0);
check('/licenses lists pplib, xpdf and libpaper', (await page.getByText('pplib', { exact: true }).count()) > 0 && (await page.getByText('xpdf', { exact: true }).count()) > 0 && (await page.getByText('libpaper', { exact: true }).count()) > 0);

for (const path of ['/projects', '/selftest', '/p/anything']) {
  const response = await page.goto(SITE + path, { waitUntil: 'load' });
  check(`${path} is served at its own address`, response?.status() === 200 && new URL(page.url()).pathname === path, `status ${response?.status()}, at ${new URL(page.url()).pathname}`);
}
const missing = await page.goto(`${SITE}/no-such-page`, { waitUntil: 'load' });
const missingHeaders = missing?.headers() ?? {};
check('/no-such-page is a 404 with the policy', missing?.status() === 404 && Boolean(missingHeaders['content-security-policy'] ?? missingHeaders['content-security-policy-report-only']), `status ${missing?.status()}`);
const home = await page.goto(`${SITE}/`, { waitUntil: 'load' });
const homeHeaders = home?.headers() ?? {};
const homeHtml = await page.content();
check('the host adds no analytics script to the page', !/cloudflareinsights|data-cf-beacon/.test(homeHtml));
check('the host asks for no network error reports', !('nel' in homeHeaders) && !('report-to' in homeHeaders), 'nel' in homeHeaders ? 'a NEL header is sent' : '');
const plain = await fetch(SITE.replace(/^https:/, 'http:') + '/', { redirect: 'manual' }).catch(() => null);
check('plain http is redirected to https', plain !== null && plain.status >= 301 && plain.status <= 308 && (plain.headers.get('location') ?? '').startsWith('https://'), `status ${plain?.status}`);
check('the policy is enforced', Boolean(homeHeaders['content-security-policy']), homeHeaders['content-security-policy'] ? '' : 'report-only for now');
check('COOP allows the sign-in window', homeHeaders['cross-origin-opener-policy'] === 'same-origin-allow-popups');

await page.goto(`${SITE}/selftest`, { waitUntil: 'load' });
await page.getByRole('button', { name: 'Run the checks' }).click();
const passed = await page
  .getByText('Every check passed.')
  .waitFor({ timeout: COMPILE_TIMEOUT })
  .then(() => true, () => false);
check('/selftest: every check passes', passed, passed ? '' : (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 400));

const status = page.locator('[data-slot="compile-status"]');
const compiled = async (label) => {
  const ok = await page
    .waitForFunction(() => {
      const s = document.querySelector('[data-slot="compile-status"]');
      return s?.getAttribute('data-status') === 'done' && s.getAttribute('data-outcome') !== null;
    }, null, { timeout: COMPILE_TIMEOUT })
    .then(() => true, () => false);
  const outcome = await status.getAttribute('data-outcome').catch(() => null);
  const ms = await status.getAttribute('data-ms').catch(() => null);
  check(`a project compiles on ${label}`, ok && outcome === 'ok', `outcome ${outcome}, ${ms} ms`);
};
await page.goto(`${SITE}/projects`, { waitUntil: 'load' });
await page.getByRole('button', { name: 'New project' }).first().click();
await page.getByLabel('Project name').fill('Live check');
await page.getByRole('button', { name: 'Create project' }).click();
await page.waitForURL(/\/p\//, { timeout: 60_000 });
await compiled('pdfLaTeX');
for (const engine of ['XeLaTeX', 'LuaLaTeX']) {
  const before = await status.getAttribute('data-compiles');
  await page.getByRole('combobox', { name: 'Engine' }).click();
  await page.getByRole('option', { name: engine }).click();
  await page.waitForFunction((n) => document.querySelector('[data-slot="compile-status"]')?.getAttribute('data-compiles') !== n, before, { timeout: COMPILE_TIMEOUT }).catch(() => {});
  await compiled(engine);
}

check(`TeX files came from ${TEX_HOST}`, tex.count > 0, `${tex.count} answers, cache ${JSON.stringify(tex.cache)}`);
check('every TeX answer was a 200 or a 404', tex.bad.length === 0, tex.bad.slice(0, 5).join('; '));
check('every TeX file allowed the site (CORS)', tex.noCors === 0, `${tex.noCors} without the header`);
check('core.data came Brotli-compressed', tex.coreEncoding === 'br', `content-encoding ${tex.coreEncoding}`);

const beforeReload = { tree: tex.tree, count: tex.count };
await page.reload({ waitUntil: 'load' });
await compiled('LuaLaTeX again, after a reload');
check('a reload fetched no file of the TeX tree again', tex.tree === beforeReload.tree, `${tex.tree - beforeReload.tree} tree files; other answers: ${tex.paths.slice(beforeReload.count).join(', ')}`);

check('no policy violation in the console', violations.length === 0, [...new Set(violations)].slice(0, 6).join(' | '));
const expected404 = notFound.every((u) => u.startsWith(TEX_HOST));
const realErrors = errors.filter((e) => !(expected404 && /Failed to load resource: the server responded with a status of 404/.test(e)));
check('no error in the console', realErrors.length === 0, [...new Set(realErrors)].slice(0, 6).join(' | '));
check('nothing of the site itself is missing (404)', expected404, [...new Set(notFound)].slice(0, 6).join(', '));
if (notFound.length) console.log(`      404 answers: ${[...new Set(notFound)].slice(0, 8).join(', ')}`);

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks pass`);
process.exit(failed.length ? 1 : 0);
