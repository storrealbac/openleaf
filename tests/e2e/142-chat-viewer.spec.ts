// e2e 142 (Review Focus 2): a viewer (Cy) reads the chat and cannot post: no text
// box, one line that says only editors write, no edit or delete. A chat change
// forced out of the viewer's page (encrypted with the room key the viewer holds,
// signed with a key no access list has, and once unsigned) appears on no page and
// is not in the saved file. Same set-up as e2e 44.
import { expect, test } from '@playwright/test';
import { CHAT_LIVE, chatBin, chatMessage, chatPostUpdate, expectChatFile, openChat, postMessage } from './chat';
import { ADA, CY, adaOpensSharedProject, browse, closeAll, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { simReset } from './drive';
import { startRelays, type Relays } from './relays';
import { forgedUpdateFrame, readAccess } from './room';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Shags nest lower on the cliff than cormorants.
\end{document}
`;
const FROM_ADA = 'Ada: the nest heights are from the 2024 survey.';
const FORGED = 'Forged in the chat by the viewer.';
const AFTER = 'Ada again, after the forgery.';

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

test('a viewer reads the chat, cannot post, and a chat change it forces out changes nothing', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let cy: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared shags', MAIN);
    cy = await browse(browser, testInfo, CY, relays);
    await shareAndJoin(ada, cy, file, 'viewer');
    const { page } = cy;

    const cyPane = await openChat(page);
    await postMessage(ada.page, FROM_ADA);
    await expect(chatMessage(cyPane, FROM_ADA)).toBeVisible({ timeout: CHAT_LIVE });
    // Said in words, once; nothing that writes.
    await expect(cyPane.locator('[data-slot="chat-read-only"]')).toHaveText('You can read the chat. Only the owner and the editors of this project can write in it.');
    await expect(cyPane.getByRole('textbox')).toHaveCount(0);
    await expect(cyPane.getByRole('button', { name: /^(Edit|Delete) / })).toHaveCount(0);
    // Opened from its toggle, the viewer's pane gives the focus to its heading (there is no text box).
    await expect(cyPane.getByRole('heading', { level: 2, name: 'Chat' })).toBeFocused();
    // Ada's message is in the saved file before the forgery, so its chat part names the chat's array.
    await expectChatFile(request, file.id, FROM_ADA, true);

    // A chat change made outside the app, forced into the room from the viewer's page.
    const access = await readAccess(request, file.id);
    if (!access) throw new Error('no access list in the project file');
    const saved = await chatBin(request, file.id);
    const update = chatPostUpdate(saved ? new Uint8Array(saved) : null, {
      id: 'forged-by-the-viewer',
      author: { id: CY.email, name: CY.name },
      at: Date.now(),
      text: FORGED,
    });
    const frames = [await forgedUpdateFrame(access, update, true, 'chat-update'), await forgedUpdateFrame(access, update, false, 'chat-update')];
    await page.evaluate(
      async ({ urls, frames }) => {
        await Promise.all(
          urls.map(
            (url) =>
              new Promise<void>((resolve, reject) => {
                const socket = new WebSocket(url);
                socket.binaryType = 'arraybuffer';
                socket.onerror = () => reject(new Error(`could not open ${url}`));
                socket.onopen = () => {
                  for (const f of frames) socket.send(new Uint8Array(f));
                  const drained = () => (socket.bufferedAmount === 0 ? resolve() : setTimeout(drained, 20));
                  drained();
                };
              }),
          ),
        );
      },
      { urls: relays.urls.map((u) => `${u}/r/${access.roomId}`), frames: frames.map((f) => [...f]) },
    );

    // A later message that does count arrives, so the forged frames, sent before it, were seen and dropped.
    const adaPane = await openChat(ada.page);
    await postMessage(ada.page, AFTER);
    await expect(chatMessage(cyPane, AFTER)).toBeVisible({ timeout: CHAT_LIVE });
    await expect(chatMessage(adaPane, FORGED)).toHaveCount(0);
    await expect(chatMessage(cyPane, FORGED)).toHaveCount(0);
    // And it is not in the file saved after it.
    await expectChatFile(request, file.id, AFTER, true);
    expect((await chatBin(request, file.id))?.includes(Buffer.from(FORGED, 'utf8'))).toBe(false);
    await page.screenshot({ path: testInfo.outputPath('viewer-chat.png') });
  } finally {
    await closeAll(cy, ada);
  }
});
