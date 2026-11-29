// Quick manual check: one cold compile of a project in headless Chromium (or Firefox).
// Usage: node scripts/smoke.mjs <project> <engine> [chromium|firefox] [mode]
import { chromium, firefox } from 'playwright';
import fs from 'node:fs';

const [project = 'article', engine = 'pdflatex', which = 'chromium', mode = 'full'] = process.argv.slice(2);
const browser = await (which === 'firefox' ? firefox : chromium).launch();
const page = await (await browser.newContext()).newPage();
page.on('console', (m) => { if (process.env.CONSOLE) console.log('[console]', m.text().slice(0, 300)); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto('http://localhost:5181/');
await page.waitForFunction(() => window.bench);
const r = await page.evaluate(({ project, engine, mode }) => window.bench.compile({ project, engine, mode }), { project, engine, mode });
const { pdfB64, log, ...rest } = r;
console.log(JSON.stringify(rest, null, 1));
if (pdfB64) fs.writeFileSync(`/tmp/claude-1000/-home-storrealbac-Desktop-openleaf/442a8c61-e00c-4825-b3b2-dbf4ed0a3ce6/scratchpad/${project}-${engine}.pdf`, Buffer.from(pdfB64, 'base64'));
fs.writeFileSync(`/tmp/claude-1000/-home-storrealbac-Desktop-openleaf/442a8c61-e00c-4825-b3b2-dbf4ed0a3ce6/scratchpad/${project}-${engine}.log`, log || '');
await browser.close();
