// e2e 44 (Review Focus 1): a viewer sees live changes and cannot change anything:
// the editor is read-only and says so, and the controls that change the project
// are gone. A content frame forced out of the viewer's page (encrypted with the room
// key the viewer holds, signed with a key no access list has, and once unsigned)
// changes nothing for the others.
import { expect, test } from '@playwright/test';
import {
  ADA,
  CY,
  LIVE_TIMEOUT,
  adaOpensSharedProject,
  browse,
  closeAll,
  cursorAtEndOf,
  e2eOrigin,
  peoplePresent,
  shareAndJoin,
  type Browsing,
} from './collab';
import { simReset } from './drive';
import { editor } from './helpers';
import { startRelays, type Relays } from './relays';
import { contentUpdate, forgedUpdateFrame, projectFile, readAccess } from './room';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Cormorants dry their wings.
\end{document}
`;
const FORGED = 'Forged by the viewer. ';

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

test('a viewer watches live, cannot type, and a content frame it forces out changes nothing', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let cy: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared cormorants', MAIN);
    cy = await browse(browser, testInfo, CY, relays);
    await shareAndJoin(ada, cy, file, 'viewer');
    const { page } = cy;

    // Said in words, and the editor is read-only for assistive technology too.
    await expect(page.locator('[data-slot="read-only"]')).toContainText('View only');
    await expect(editor(page)).toHaveAttribute('aria-readonly', 'true');
    // Nothing that changes the project is offered.
    const files = page.getByRole('navigation', { name: 'Project files' });
    await expect(page.getByRole('button', { name: 'New file', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Upload files', exact: true })).toHaveCount(0);
    await expect(files.getByRole('button', { name: 'Actions for main.tex', exact: true })).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: 'Engine' })).toBeDisabled();
    await expect(page.getByRole('combobox', { name: 'Main file' })).toBeDisabled();
    // The project name is a heading, not a button that renames.
    await expect(page.getByRole('heading', { level: 1, name: 'Shared cormorants' })).toBeVisible();
    await expect(page.getByRole('banner', { name: 'Project toolbar' }).locator('button:has(h1)')).toHaveCount(0);
    // Ada sees Cy as a viewer.
    await expect(peoplePresent(ada.page)).toHaveAttribute('data-editors', '0');

    // Live changes reach the viewer.
    await cursorAtEndOf(ada.page, 'Cormorants dry');
    await ada.page.keyboard.type(' Typed by Ada.');
    await expect(editor(page)).toContainText('Typed by Ada.', { timeout: LIVE_TIMEOUT });

    // Typing does nothing.
    await cursorAtEndOf(page, 'Typed by Ada.');
    await page.keyboard.type(' Typed by Cy.');
    await expect(editor(page)).not.toContainText('Typed by Cy.');

    // A content update made on the viewer's copy, forced into the room from the viewer's page.
    const access = await readAccess(request, file.id);
    if (!access) throw new Error('no access list in the project file');
    const documentBin = (await projectFile(request, file.id)).get('.project/document.bin');
    if (!documentBin) throw new Error('no document in the project file');
    const update = contentUpdate(new Uint8Array(documentBin), 'main.tex', FORGED);
    const frames = [await forgedUpdateFrame(access, update, true), await forgedUpdateFrame(access, update, false)];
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

    // A later change that does count arrives, so the forged frames, sent before it, were seen and dropped.
    await ada.page.keyboard.type(' After the forgery.');
    await expect(editor(page)).toContainText('After the forgery.', { timeout: LIVE_TIMEOUT });
    await expect(editor(ada.page)).not.toContainText(FORGED.trim());
    await expect(editor(page)).not.toContainText(FORGED.trim());
    await page.screenshot({ path: testInfo.outputPath('viewer.png') });
  } finally {
    await closeAll(cy, ada);
  }
});
