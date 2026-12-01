import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { ROOM_TIMEOUT, collabState, expectLive, invite, joinFromLink, type Browsing } from './collab';
import { SYNC_TIMEOUT, type SimFile } from './drive';
import { projectFile } from './room';

export const CHAT_LIVE = 5_000;

export const chatButton = (page: Page): Locator => page.getByRole('banner', { name: 'Project toolbar' }).locator('[data-slot="chat-open"]');

export const chatPane = (page: Page): Locator => page.getByRole('region', { name: 'Chat', exact: true });

export const chatLog = (pane: Locator): Locator => pane.getByRole('log', { name: 'Chat messages', exact: true });

export const chatInput = (pane: Locator): Locator => pane.getByRole('textbox', { name: 'Message to everyone in the project', exact: true });

export const chatMessages = (pane: Locator): Locator => pane.locator('[data-slot="chat-message"]');

export const chatMessage = (pane: Locator, text: string): Locator => chatMessages(pane).filter({ has: pane.page().locator('[data-slot="chat-text"]', { hasText: text }) });

export const chatMessageById = (pane: Locator, id: string): Locator => pane.locator(`[data-slot="chat-message"][data-message-id="${id}"]`);

export const chatGroupOf = (pane: Locator, text: string): Locator => {
  const page = pane.page();
  const message = page.locator('[data-slot="chat-message"]').filter({ has: page.locator('[data-slot="chat-text"]', { hasText: text }) });
  return pane.locator('[data-slot="chat-group"]').filter({ has: message });
};

export async function openChat(page: Page): Promise<Locator> {
  const pane = chatPane(page);
  if ((await chatButton(page).getAttribute('aria-pressed')) !== 'true') await chatButton(page).click();
  await expect(pane).toBeVisible();
  await expect(chatButton(page)).toHaveAttribute('aria-pressed', 'true');
  return pane;
}

export async function closeChat(page: Page): Promise<void> {
  const pane = chatPane(page);
  await pane.getByRole('button', { name: 'Close the chat', exact: true }).click();
  await expect(pane).toBeHidden();
  await expect(chatButton(page)).toBeFocused();
}

export async function postMessage(page: Page, text: string): Promise<Locator> {
  const pane = await openChat(page);
  const box = chatInput(pane);
  await box.fill(text);
  await box.press('Enter');
  const posted = chatMessage(pane, text.length > 200 ? text.slice(0, 200) : text);
  await expect(posted).toHaveCount(1);
  await expect(box).toHaveValue('');
  await expect(box).toBeFocused();
  return posted;
}

export async function messageTexts(pane: Locator): Promise<string[]> {
  return pane.locator('[data-slot="chat-text"]').evaluateAll((els) => els.map((el) => el.textContent ?? ''));
}

export async function chatBin(request: APIRequestContext, fileId: string): Promise<Buffer | null> {
  return (await projectFile(request, fileId)).get('.project/chat.bin') ?? null;
}

export async function expectChatFile(request: APIRequestContext, fileId: string, text: string, held: boolean): Promise<void> {
  const needle = Buffer.from(text, 'utf8');
  await expect
    .poll(async () => ((await chatBin(request, fileId))?.includes(needle) ?? false), { timeout: SYNC_TIMEOUT, intervals: [1000, 2000, 3000] })
    .toBe(held);
}

export async function thirdJoins(ada: Browsing, bob: Browsing, third: Browsing, file: SimFile, role: 'editor' | 'viewer'): Promise<void> {
  await invite(ada.page, third.person.email, role);
  await joinFromLink(third, file.id);
  await expectLive(third.page, 3, 2);
  await expectLive(ada.page, 3, role === 'editor' ? 2 : 1);
  await expect(collabState(bob.page)).toHaveAttribute('data-people', '3', { timeout: ROOM_TIMEOUT });
}

export async function setPageHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((h) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

export async function setOffline(p: Browsing, offline: boolean): Promise<void> {
  await p.context.setOffline(offline);
  await p.page.evaluate((o) => window.dispatchEvent(new Event(o ? 'offline' : 'online')), offline);
}

interface YArray {
  push(content: unknown[]): void;
}
interface YDoc {
  share: Map<string, unknown>;
  getArray(name: string): YArray;
}
interface Yjs {
  Doc: new () => YDoc;
  applyUpdate(doc: YDoc, update: Uint8Array): void;
  encodeStateVector(doc: YDoc): Uint8Array;
  encodeStateAsUpdate(doc: YDoc, vector?: Uint8Array): Uint8Array;
}

function yjs(): Yjs {
  const require = createRequire(fileURLToPath(new URL('../../libs/collab-yjs/package.json', import.meta.url)));
  return require('yjs') as Yjs;
}

export function chatPostUpdate(message: { id: string; author: { id: string; name: string }; at: number; text: string }): Uint8Array {
  const Y = yjs();
  const name = 'chat';
  const doc = new Y.Doc();
  const before = Y.encodeStateVector(doc);
  doc.getArray(name).push([{ ...message, editedAt: null }]);
  return Y.encodeStateAsUpdate(doc, before);
}
