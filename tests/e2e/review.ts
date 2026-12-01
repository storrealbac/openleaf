import { expect, type Locator, type Page } from '@playwright/test';
import { lineWith } from './editor-aids';
import { COMPILE_TIMEOUT, downloadPdf, pdfText } from './helpers';

export const reviewButton = (page: Page): Locator =>
  page.getByRole('banner', { name: 'Project toolbar' }).getByRole('button', { name: 'Review', exact: true });

export const reviewPanel = (page: Page): Locator => page.getByRole('region', { name: 'Review', exact: true });

export async function openReview(page: Page): Promise<Locator> {
  const panel = reviewPanel(page);
  if ((await reviewButton(page).getAttribute('aria-pressed')) !== 'true') await reviewButton(page).click();
  await expect(panel).toBeVisible();
  await expect(reviewButton(page)).toHaveAttribute('aria-pressed', 'true');
  return panel;
}

export const openItems = (panel: Locator): Locator => panel.locator('[data-slot="review-list"] > li > article');

export const thread = (panel: Locator, text: string): Locator => panel.locator('[data-slot="review-thread"]', { hasText: text });

export const changes = (panel: Locator, kind?: 'insert' | 'delete'): Locator =>
  panel.locator(kind ? `[data-slot="review-change"][data-kind="${kind}"]` : '[data-slot="review-change"]');

export const trackingIndicator = (page: Page): Locator => page.locator('[data-slot="tracking-indicator"]');

export async function turnTrackingOn(page: Page): Promise<void> {
  const panel = await openReview(page);
  const toggle = panel.getByRole('switch', { name: 'Track changes', exact: true });
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(trackingIndicator(page)).toContainText('Track changes is on');
}

async function lineText(line: Locator): Promise<string> {
  return line.evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    for (const extra of copy.querySelectorAll('.cm-review-deletion, .cm-remoteCaret')) extra.remove();
    return copy.textContent ?? '';
  });
}

export async function selectPhrase(page: Page, phrase: string): Promise<void> {
  const line = lineWith(page, phrase);
  await expect(line).toHaveCount(1);
  const at = (await lineText(line)).indexOf(phrase);
  if (at < 0) throw new Error(`"${phrase}" is not in its line`);
  await line.click({ position: { x: 1, y: 2 } });
  await page.keyboard.press('Home');
  for (let i = 0; i < at; i++) await page.keyboard.press('ArrowRight');
  for (let i = 0; i < phrase.length; i++) await page.keyboard.press('Shift+ArrowRight');
}

export async function commentOn(page: Page, phrase: string, text: string): Promise<Locator> {
  await selectPhrase(page, phrase);
  await page.getByRole('button', { name: 'Comment on the selection', exact: true }).click();
  const panel = reviewPanel(page);
  const box = panel.getByLabel('New comment', { exact: true });
  await expect(box).toBeFocused();
  await box.fill(text);
  await panel.getByRole('button', { name: 'Post comment', exact: true }).click();
  const item = thread(panel, text);
  await expect(item).toBeVisible();
  await expect(item).toContainText(`On “${phrase}”`);
  return item;
}

export async function replyTo(item: Locator, author: string, text: string): Promise<void> {
  await item.getByRole('button', { name: `Reply to the comment by ${author}`, exact: true }).click();
  const box = item.getByLabel('Your reply', { exact: true });
  await expect(box).toBeFocused();
  await box.fill(text);
  await item.getByRole('button', { name: 'Send reply', exact: true }).click();
  await expect(item.locator('[data-slot="review-message"]', { hasText: text })).toBeVisible();
}

export async function expectPdfLacks(page: Page, text: string): Promise<void> {
  await expect
    .poll(async () => pdfText(await downloadPdf(page)), { timeout: COMPILE_TIMEOUT, intervals: [1000, 2000, 3000] })
    .not.toContain(text);
}

export async function expectSaved(page: Page): Promise<void> {
  await expect(page.locator('[data-slot="save-state"]')).toHaveAttribute('data-status', 'saved');
}
