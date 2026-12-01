#!/usr/bin/env node
import { chromium } from 'playwright';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const app = arg('--app', 'http://127.0.0.1:5201');

const browser = await chromium.launch();
const context = await browser.newContext();
const page = await context.newPage();
const bytesByOrigin = new Map();
let total = 0;
let requests = 0;
context.on('requestfinished', async (request) => {
  try {
    const sizes = await request.sizes();
    const n = sizes.responseBodySize + sizes.responseHeadersSize;
    const url = request.url();
    const origin = url.startsWith('http') ? new URL(url).origin : 'other';
    bytesByOrigin.set(origin, (bytesByOrigin.get(origin) ?? 0) + n);
    total += n;
    requests++;
  } catch {}
});

async function firstPdf(label) {
  const started = performance.now();
  await page.locator('[data-slot="compile-status"][data-outcome="ok"]').waitFor({ timeout: 300_000 });
  const fetches = await page.locator('[data-slot="compile-status"]').getAttribute('data-tree-fetches');
  return { label, seconds: (performance.now() - started) / 1000, fetches };
}

total = 0;
const t0 = performance.now();
await page.goto(`${app}/projects`);
await page.getByRole('button', { name: 'New project' }).first().click();
await page.getByRole('button', { name: 'Create project' }).click();
const first = await firstPdf('first visit');
first.seconds = (performance.now() - t0) / 1000;
await page.waitForTimeout(500);
const firstBytes = total;
const firstRequests = requests;
const firstByOrigin = new Map(bytesByOrigin);

bytesByOrigin.clear();
total = 0;
requests = 0;
const t1 = performance.now();
await page.reload();
const second = await firstPdf('reload');
second.seconds = (performance.now() - t1) / 1000;
await page.waitForTimeout(500);

const mb = (n) => (n / 1e6).toFixed(1);
console.log(JSON.stringify({
  firstVisit: { seconds: first.seconds.toFixed(1), megabytes: mb(firstBytes), requests: firstRequests, byOrigin: Object.fromEntries([...firstByOrigin].map(([o, b]) => [o, mb(b)])), treeFetches: first.fetches },
  reload: { seconds: second.seconds.toFixed(1), megabytes: mb(total), requests, treeFetches: second.fetches },
}, null, 2));
await browser.close();
