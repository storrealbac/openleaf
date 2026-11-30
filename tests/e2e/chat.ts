// Shared steps of e2e 140 to 145: the project's chat (apps/web/app/features/chat).
//
// The pane is a region named "Chat" beside the editor, opened by the top bar's
// chat toggle (`data-slot="chat-open"`), whose name is "Chat" or "Chat, N unread
// message(s)" and which carries `data-unread`. The messages are a log named "Chat
// messages"; each message is `data-slot="chat-message"` with its text in
// `data-slot="chat-text"`, inside a group (`data-slot="chat-group"`, `data-author`
// the author's email) whose first line names the author. The text box is named
// "Message to everyone in the project": Enter sends. A message's buttons are named
// for whose message they act on ("Edit your message sent at 10:42 AM", "Delete the
// message by Ada Lovelace sent at 10:42 AM"). The chat is saved in the project
// file as `.project/chat.bin` (a Yjs document; its strings are UTF-8 in the bytes).
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { ROOM_TIMEOUT, collabState, expectLive, invite, joinFromLink, type Browsing } from './collab';
import { SYNC_TIMEOUT, type SimFile } from './drive';
import { projectFile } from './room';

/** A message reaches the other pages within the plan's 2 s; a pane draws it at once. Generous for a loaded machine. */
export const CHAT_LIVE = 5_000;

/** The top bar's chat toggle. */
export const chatButton = (page: Page): Locator => page.getByRole('banner', { name: 'Project toolbar' }).locator('[data-slot="chat-open"]');

/** The chat pane. */
export const chatPane = (page: Page): Locator => page.getByRole('region', { name: 'Chat', exact: true });

/** The pane's message list. */
export const chatLog = (pane: Locator): Locator => pane.getByRole('log', { name: 'Chat messages', exact: true });

/** The pane's text box. */
export const chatInput = (pane: Locator): Locator => pane.getByRole('textbox', { name: 'Message to everyone in the project', exact: true });

/** Every message drawn, in order. */
export const chatMessages = (pane: Locator): Locator => pane.locator('[data-slot="chat-message"]');

/** The message whose text holds `text`. */
export const chatMessage = (pane: Locator, text: string): Locator => chatMessages(pane).filter({ has: pane.page().locator('[data-slot="chat-text"]', { hasText: text }) });

/** A message by its id (`data-message-id`): found also while it is being edited. */
export const chatMessageById = (pane: Locator, id: string): Locator => pane.locator(`[data-slot="chat-message"][data-message-id="${id}"]`);

/** The group (author's run of messages) that holds the message with `text`. */
export const chatGroupOf = (pane: Locator, text: string): Locator => {
  // The inner locator is looked for inside each group, so it must not start at the pane.
  const page = pane.page();
  const message = page.locator('[data-slot="chat-message"]').filter({ has: page.locator('[data-slot="chat-text"]', { hasText: text }) });
  return pane.locator('[data-slot="chat-group"]').filter({ has: message });
};

/** Opens the chat pane (when it is closed) and returns it. */
export async function openChat(page: Page): Promise<Locator> {
  const pane = chatPane(page);
  if ((await chatButton(page).getAttribute('aria-pressed')) !== 'true') await chatButton(page).click();
  await expect(pane).toBeVisible();
  await expect(chatButton(page)).toHaveAttribute('aria-pressed', 'true');
  return pane;
}

/** Closes the chat pane through its close button; the focus goes back to the toggle. */
export async function closeChat(page: Page): Promise<void> {
  const pane = chatPane(page);
  await pane.getByRole('button', { name: 'Close the chat', exact: true }).click();
  await expect(pane).toBeHidden();
  await expect(chatButton(page)).toBeFocused();
}

/** Writes `text` in the open pane's text box and sends it with Enter; it shows in the pane and the box is empty and focused again. */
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

/** The texts of the messages drawn in the pane, in order. */
export async function messageTexts(pane: Locator): Promise<string[]> {
  return pane.locator('[data-slot="chat-text"]').evaluateAll((els) => els.map((el) => el.textContent ?? ''));
}

/** The chat part of the project file in the Drive simulator, or null when it has none. */
export async function chatBin(request: APIRequestContext, fileId: string): Promise<Buffer | null> {
  return (await projectFile(request, fileId)).get('.project/chat.bin') ?? null;
}

/** Polls the project file in Drive until its chat part holds (or no longer holds) `text`. */
export async function expectChatFile(request: APIRequestContext, fileId: string, text: string, held: boolean): Promise<void> {
  const needle = Buffer.from(text, 'utf8');
  await expect
    .poll(async () => ((await chatBin(request, fileId))?.includes(needle) ?? false), { timeout: SYNC_TIMEOUT, intervals: [1000, 2000, 3000] })
    .toBe(held);
}

/**
 * A third person joins the room that Ada and Bob are in: Ada invites them with
 * `role`, they open the link. Ends with all three live, each seeing three people.
 */
export async function thirdJoins(ada: Browsing, bob: Browsing, third: Browsing, file: SimFile, role: 'editor' | 'viewer'): Promise<void> {
  await invite(ada.page, third.person.email, role);
  await joinFromLink(third, file.id);
  await expectLive(third.page, 3, 2);
  // Ada, who invited them, recognises them as an editor once their device key is listed.
  await expectLive(ada.page, 3, role === 'editor' ? 2 : 1);
  // Bob sees three people; he checks the newcomer's key against the access list when it next signs something.
  await expect(collabState(bob.page)).toHaveAttribute('data-people', '3', { timeout: ROOM_TIMEOUT });
}

/** Makes the page say it is hidden or shown (the Page Visibility API), as switching tabs does. */
export async function setPageHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((h) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

/** Takes a browser context off the network (sockets drop, Drive cannot be reached), or back. */
export async function setOffline(p: Browsing, offline: boolean): Promise<void> {
  await p.context.setOffline(offline);
  await p.page.evaluate((o) => window.dispatchEvent(new Event(o ? 'offline' : 'online')), offline);
}

// --- a chat change made outside the app (a forged post) ---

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

/** Yjs, resolved from libs/collab-yjs (the version the app uses). */
function yjs(): Yjs {
  const require = createRequire(fileURLToPath(new URL('../../libs/collab-yjs/package.json', import.meta.url)));
  return require('yjs') as Yjs;
}

/**
 * A Yjs update that appends `message` to the chat, as a copy of the chat would
 * send it. The chat is a `Y.Array` of plain message objects in a document of its
 * own (plan M4i, Task 2); the array is named "chat", as the adapter in
 * `libs/collab-yjs/src/chat.ts` names it, so the update is a real chat change. The
 * tests that use it check that its text reaches no page and no saved file.
 */
export function chatPostUpdate(saved: Uint8Array | null, message: { id: string; author: { id: string; name: string }; at: number; text: string }): Uint8Array {
  const Y = yjs();
  // The adapter's layout (libs/collab-yjs/src/chat.ts): the array is named "chat", and the saved
  // part is a marker and a format byte followed by a Yjs update, so it is not read here.
  void saved;
  const name = 'chat';
  const doc = new Y.Doc();
  const before = Y.encodeStateVector(doc);
  doc.getArray(name).push([{ ...message, editedAt: null }]);
  return Y.encodeStateAsUpdate(doc, before);
}
