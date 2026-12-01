import { expect, test } from '@playwright/test';
import { chatLog, chatMessage, openChat, postMessage } from './chat';
import { bytesOf, createProject, expectOutcome, replaceText } from './helpers';
import { readZip, writeZip } from './zip';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Storm petrels feed on plankton.
\end{document}
`;
const LINK = 'https://example.org/petrel-survey';
const WITH_LINK = `The survey is at ${LINK}.`;
const WITH_FORMULA = 'Their mass is about $m \\approx 28\\,\\mathrm{g}$ on average.';
const MARKUP = '<img src=x onerror="document.title=\'pwned\'"><script>document.title=\'pwned\'</script><b>bold?</b>';
const JS_LINK = 'Click javascript:document.title=\'pwned\' or [here](javascript:alert(1)).';
const HREF_IN_MATH = 'A formula with a link: $\\href{javascript:alert(1)}{x}$';
const LONG_WORD = `Petrel${'abcdefghij'.repeat(900)}`.slice(0, 9_000);

test('links open safely, formulas are drawn, hostile text stays text, and no chat leaves in an export or a copy', async ({ page, context }, testInfo) => {
  await context.route('https://example.org/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Survey</title>' }));
  await createProject(page, 'Chat petrels');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');

  const pane = await openChat(page);
  await expect(pane).toHaveAttribute('data-connection', 'alone');
  await expect(pane.locator('[data-slot="chat-connection-note"]')).toContainText('This project is not shared.');

  const linkMessage = await postMessage(page, WITH_LINK);
  const link = linkMessage.getByRole('link', { name: LINK, exact: true });
  await expect(link).toHaveAttribute('href', LINK);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()]);
  await popup.waitForLoadState();
  expect(popup.url()).toBe(LINK);
  expect(await popup.evaluate(() => window.opener === null)).toBe(true);
  expect(await popup.evaluate(() => document.referrer)).toBe('');
  await popup.close();

  await postMessage(page, WITH_FORMULA);
  const formula = chatMessage(pane, 'Their mass is about').locator('[data-slot="chat-math"]');
  await expect(formula).toHaveCount(1);
  await expect(formula).toHaveAttribute('data-display', 'false');
  await expect(formula).toHaveAttribute('data-typeset', 'true', { timeout: 30_000 });
  await expect(formula.locator('mjx-math')).toHaveCount(1);
  await expect(formula.locator('code')).toHaveCount(0);
  await expect(formula.locator('a, script, img')).toHaveCount(0);

  for (const text of [MARKUP, JS_LINK, HREF_IN_MATH]) await postMessage(page, text);
  await expect(chatMessage(pane, MARKUP).locator('[data-slot="chat-text"]')).toHaveText(MARKUP);
  await expect(chatMessage(pane, 'Click javascript:').locator('[data-slot="chat-text"]')).toHaveText(JS_LINK);
  const log = chatLog(pane);
  await expect(log.locator('img, script, b, iframe, object, embed')).toHaveCount(0);
  await expect(log.locator('a')).toHaveCount(1);
  await expect(log.locator('a[href^="javascript"], a[href^="data"]')).toHaveCount(0);
  await expect(chatMessage(pane, 'A formula with a link').locator('[data-slot="chat-math"] code')).toHaveText('$\\href{javascript:alert(1)}{x}$');
  await expect(page).toHaveTitle(/^Chat petrels · /);

  await postMessage(page, LONG_WORD);
  const long = chatMessage(pane, LONG_WORD.slice(0, 200));
  await long.getByRole('button', { name: 'Show all', exact: true }).click();
  await expect(long.locator('[data-slot="chat-text"]')).toHaveText(LONG_WORD);
  expect(await log.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('chat-safety.png') });

  await expect(page.locator('[data-slot="save-state"]')).toHaveAttribute('data-status', 'saved');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export zip', exact: true }).click()]);
  const zip = readZip(await bytesOf(download));
  expect([...zip.keys()]).toContain('main.tex');
  expect([...zip.keys()].filter((path) => path.startsWith('.project') || /chat/i.test(path))).toEqual([]);
  for (const message of ['petrel-survey', 'Their mass is about', 'onerror', LONG_WORD.slice(0, 40)]) {
    for (const bytes of zip.values()) expect(bytes.includes(Buffer.from(message, 'utf8'))).toBe(false);
  }

  await page.goto('/projects');
  await page.getByTestId('import-zip-input').setInputFiles({ name: 'Chat petrels copy.zip', mimeType: 'application/zip', buffer: writeZip([...zip].map(([path, bytes]) => ({ path, bytes }))) });
  await page.waitForURL(/\/p\//);
  await expectOutcome(page, 'ok');
  const copyPane = await openChat(page);
  await expect(copyPane.locator('[data-slot="chat-empty"]')).toBeVisible();
  await expect(copyPane.locator('[data-slot="chat-message"]')).toHaveCount(0);
});
