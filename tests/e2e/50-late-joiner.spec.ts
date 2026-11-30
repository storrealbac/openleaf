// e2e 50 (Review Focus 6): a third context joins a room on a 1 MB document and
// receives at most 1.5 times the document's size through the relays. A joiner starts
// from the Drive file and asks the room only for what it lacks; one editor answers.
// Two relays deliver every frame twice: the bytes of a frame are the same on both,
// so each distinct frame is counted once.
import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { ADA, BOB, CY, browse, closeAll, collabState, cursorAtEndOf, e2eOrigin, invite, joinFromLink, shareAndJoin, type Browsing } from './collab';
import { SYNC_TIMEOUT, expectSync, openProject, saveToDrive, signIn, simReset, waitForOneFile } from './drive';
import { editor, expectOutcome } from './helpers';
import { startRelays, type Relays } from './relays';
import { writeZip } from './zip';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Storm petrels patter on the water.
\end{document}
`;
const DOCUMENT_BYTES = 1_000_000;

/** About 1 MB of LaTeX comments, every line different, not included by main.tex. */
function bigFile(): string {
  const lines: string[] = [];
  let size = 0;
  for (let i = 0; size < DOCUMENT_BYTES; i++) {
    const line = `% ${String(i).padStart(6, '0')} ${createHash('sha256').update(String(i)).digest('hex')}\n`;
    lines.push(line);
    size += line.length;
  }
  return lines.join('');
}

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

test('a late joiner on a 1 MB document receives at most 1.5 MB through the relays', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  let cy: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const { page } = ada;
    await page.goto('/projects');
    const zip = writeZip([
      { path: 'main.tex', bytes: new TextEncoder().encode(MAIN) },
      { path: 'notes/big.tex', bytes: new TextEncoder().encode(bigFile()) },
    ]);
    await page.getByTestId('import-zip-input').setInputFiles({ name: 'Big petrels.zip', mimeType: 'application/zip', buffer: zip });
    await page.waitForURL(/\/p\//);
    await expectOutcome(page, 'ok');
    await expect(page.locator('[data-slot="save-state"]')).toHaveAttribute('data-status', 'saved');
    await page.goto('/projects');
    await signIn(page);
    await saveToDrive(page, 'Big petrels');
    const file = await waitForOneFile(request, 'Big petrels.texproj');
    await openProject(page, 'Big petrels');
    await expectSync(page, 'synced');

    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');
    await invite(page, CY.email, 'editor');

    // Something the Drive file does not have yet: the room must bring it.
    await cursorAtEndOf(page, 'Storm petrels patter');
    await page.keyboard.type(' Typed just before Cy came.');
    await expect(editor(bob.page)).toContainText('Typed just before Cy came.');

    cy = await browse(browser, testInfo, CY, relays);
    const seen = new Set<string>();
    let received = 0;
    let duplicates = 0;
    cy.page.on('websocket', (ws) => {
      ws.on('framereceived', ({ payload }) => {
        if (typeof payload === 'string') return; // the relay's heartbeat answer
        const key = createHash('sha256').update(payload).digest('hex');
        if (seen.has(key)) {
          duplicates++;
          return;
        }
        seen.add(key);
        received += payload.length;
      });
    });
    await joinFromLink(cy, file.id);
    await expect(collabState(cy.page)).toHaveAttribute('data-status', 'live', { timeout: SYNC_TIMEOUT });
    await expect(collabState(cy.page)).toHaveAttribute('data-people', '3', { timeout: SYNC_TIMEOUT });
    await expect(editor(cy.page)).toContainText('Typed just before Cy came.', { timeout: SYNC_TIMEOUT });

    testInfo.annotations.push({ type: 'room bytes received by the joiner', description: `${received} (and ${duplicates} second copies)` });
    expect(received).toBeLessThanOrEqual(1.5 * DOCUMENT_BYTES);
  } finally {
    await closeAll(cy, bob, ada);
  }
});
