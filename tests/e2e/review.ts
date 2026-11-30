// Shared steps of e2e 70 to 79: comments and track changes (apps/web/app/features/review).
//
// The panel is a region named "Review" beside the editor, opened by the top bar's
// Review toggle. Its items carry `data-slot` "review-thread" or "review-change"
// (with `data-kind` insert or delete); their buttons are named for what they act
// on ("Accept insertion by Ada Lovelace"). A project used signed out writes under
// "Anonymous". The editor draws a comment's text with a fill, an insertion with a
// line under it (`.cm-review-insert`) and a deletion as a struck-through widget
// (`.cm-review-deletion`) that is not part of the text.
import { expect, type Locator, type Page } from '@playwright/test';
import { COMPILE_TIMEOUT, downloadPdf, pdfText } from './helpers';

/** The top bar's Review toggle. */
export const reviewButton = (page: Page): Locator =>
  page.getByRole('banner', { name: 'Project toolbar' }).getByRole('button', { name: 'Review', exact: true });

/** The review panel. */
export const reviewPanel = (page: Page): Locator => page.getByRole('region', { name: 'Review', exact: true });

/** Opens the review panel (when it is closed) and returns it. */
export async function openReview(page: Page): Promise<Locator> {
  const panel = reviewPanel(page);
  if ((await reviewButton(page).getAttribute('aria-pressed')) !== 'true') await reviewButton(page).click();
  await expect(panel).toBeVisible();
  await expect(reviewButton(page)).toHaveAttribute('aria-pressed', 'true');
  return panel;
}

/** The open comment threads and suggestions of the file, in text order (not the detached or resolved ones). */
export const openItems = (panel: Locator): Locator => panel.locator('[data-slot="review-list"] > li > article');

/** A thread of the panel, by a text it holds. */
export const thread = (panel: Locator, text: string): Locator => panel.locator('[data-slot="review-thread"]', { hasText: text });

/** The suggestions of the panel. */
export const changes = (panel: Locator, kind?: 'insert' | 'delete'): Locator =>
  panel.locator(kind ? `[data-slot="review-change"][data-kind="${kind}"]` : '[data-slot="review-change"]');

/** The words above the editor while track changes is on. */
export const trackingIndicator = (page: Page): Locator => page.locator('[data-slot="tracking-indicator"]');

/** Turns the project's track changes switch on from the panel; the indicator says so above the editor. */
export async function turnTrackingOn(page: Page): Promise<void> {
  const panel = await openReview(page);
  const toggle = panel.getByRole('switch', { name: 'Track changes', exact: true });
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(trackingIndicator(page)).toContainText('Track changes is on');
}

/** The visible editor's line that holds `text`. */
const lineWith = (page: Page, text: string): Locator => page.locator('[data-editor-path]:not([hidden]) .cm-line', { hasText: text });

/** The text of a line as the user reads it: without deletion widgets and other people's caret labels. */
async function lineText(line: Locator): Promise<string> {
  return line.evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    for (const extra of copy.querySelectorAll('.cm-review-deletion, .cm-remoteCaret')) extra.remove();
    return copy.textContent ?? '';
  });
}

/** Selects `phrase` in the visible editor with the keyboard (its line is clicked at its start, then Home, arrows and Shift+arrows). */
export async function selectPhrase(page: Page, phrase: string): Promise<void> {
  const line = lineWith(page, phrase);
  await expect(line).toHaveCount(1);
  const at = (await lineText(line)).indexOf(phrase);
  if (at < 0) throw new Error(`"${phrase}" is not in its line`);
  // Clicked at its very start: the editor wraps lines, and on a line wrapped in two
  // Home goes to the start of the visual row the click landed in, not of the line.
  await line.click({ position: { x: 1, y: 2 } });
  await page.keyboard.press('Home');
  for (let i = 0; i < at; i++) await page.keyboard.press('ArrowRight');
  for (let i = 0; i < phrase.length; i++) await page.keyboard.press('Shift+ArrowRight');
}

/**
 * Comments on `phrase`: selects it, uses the editor's "Comment on the selection"
 * control, writes `text` in the new comment box (which has the focus) and posts it.
 * Returns the new thread's item.
 */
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

/** Replies `text` to a thread through its Reply button (named for the thread's author). */
export async function replyTo(item: Locator, author: string, text: string): Promise<void> {
  await item.getByRole('button', { name: `Reply to the comment by ${author}`, exact: true }).click();
  const box = item.getByLabel('Your reply', { exact: true });
  await expect(box).toBeFocused();
  await box.fill(text);
  await item.getByRole('button', { name: 'Send reply', exact: true }).click();
  await expect(item.locator('[data-slot="review-message"]', { hasText: text })).toBeVisible();
}

/**
 * The visible editor's text as the file holds it: line by line, without the
 * deletion widgets (whose struck-through text is not in the file) and without
 * other people's caret labels.
 */
export async function sourceText(page: Page): Promise<string> {
  return page.locator('[data-editor-path]:not([hidden]) .cm-content').evaluate((el) =>
    [...el.querySelectorAll('.cm-line')]
      .map((line) => {
        const copy = line.cloneNode(true) as HTMLElement;
        for (const extra of copy.querySelectorAll('.cm-review-deletion, .cm-remoteCaret')) extra.remove();
        return copy.textContent ?? '';
      })
      .join('\n'),
  );
}

/** Polls the downloaded PDF's text until it no longer contains `text`. */
export async function expectPdfLacks(page: Page, text: string): Promise<void> {
  await expect
    .poll(async () => pdfText(await downloadPdf(page)), { timeout: COMPILE_TIMEOUT, intervals: [1000, 2000, 3000] })
    .not.toContain(text);
}

/** Waits until the latest change is saved in this browser (after the panel showed it, so the save state has moved). */
export async function expectSaved(page: Page): Promise<void> {
  await expect(page.locator('[data-slot="save-state"]')).toHaveAttribute('data-status', 'saved');
}
