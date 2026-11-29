// Does CDP CPU throttling reach the engine's dedicated worker?
// Compares one-pass article compiles at x1, page-only x4, and page+worker x4.
import { chromium } from 'playwright';

const BASE = 'http://localhost:5181';
const browser = await chromium.launch();
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1]; };

async function measure(label, setup) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(BASE);
  await page.waitForFunction(() => window.bench);
  await page.evaluate(() => window.bench.init());
  await page.evaluate(() => window.bench.compile({ project: 'article', engine: 'pdflatex', mode: 'full' }));
  const info = await setup(page);
  const ms = [];
  for (let i = 0; i < 3; i++) ms.push(Math.round((await page.evaluate(() => window.bench.compile({ project: 'article', engine: 'pdflatex', mode: 'incremental', edit: true }))).ms));
  console.log(label, 'median', median(ms), ms, info ? JSON.stringify(info) : '');
  await ctx.close();
}

await measure('x1', async () => null);
await measure('page-only x4', async (page) => { const s = await page.context().newCDPSession(page); await s.send('Emulation.setCPUThrottlingRate', { rate: 4 }); return null; });
await measure('page+worker x4', async (page) => {
  const s = await page.context().newCDPSession(page); await s.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const b = await browser.newBrowserCDPSession();
  const { targetInfos } = await b.send('Target.getTargets');
  const out = [];
  for (const t of targetInfos.filter((x) => x.type === 'worker')) {
    const { sessionId } = await b.send('Target.attachToTarget', { targetId: t.targetId, flatten: false });
    const got = new Promise((r) => b.on('Target.receivedMessageFromTarget', (ev) => { if (ev.sessionId === sessionId && JSON.parse(ev.message).id === 1) r(ev.message); }));
    await b.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: 1, method: 'Emulation.setCPUThrottlingRate', params: { rate: 4 } }) });
    out.push({ url: t.url, reply: await Promise.race([got, new Promise((r) => setTimeout(() => r('timeout'), 3000))]) });
  }
  return out;
});
await browser.close();
