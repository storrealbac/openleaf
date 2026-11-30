// e2e 52: the relay is not trusted. A raw socket in the same room (its id read from
// the project file in the simulator, opened from Node with the site's Origin, as
// any program could) sees the room's traffic while two editors type a marker text,
// and none of the marker is in any frame: no text, no name, no email, no path.
import { expect, test } from '@playwright/test';
import { ADA, BOB, LIVE_TIMEOUT, adaOpensSharedProject, browse, closeAll, cursorAtEndOf, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { simReset } from './drive';
import { editor } from './helpers';
import { startRelays, type Relays } from './relays';
import { rawRoomSocket, waitForAccess, type RawRoomSocket } from './room';

const MARKER = 'QuetzalMarker-7f3a9c';
const MAIN = String.raw`\documentclass{article}
\begin{document}
Boobies have blue feet.
\end{document}
`;

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

test('a raw socket in the room sees none of a marker typed during the test', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  let raw: RawRoomSocket | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Shared boobies', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');

    const access = await waitForAccess(request, file.id, (a) => a.epoch === 1);
    raw = await rawRoomSocket(relays.urls[0] ?? '', access.roomId, e2eOrigin(testInfo));
    const before = raw.frames.length;

    await cursorAtEndOf(ada.page, 'Boobies have');
    await ada.page.keyboard.type(` ${MARKER} from Ada.`);
    await expect(editor(bob.page)).toContainText(`${MARKER} from Ada.`, { timeout: LIVE_TIMEOUT });
    await cursorAtEndOf(bob.page, 'from Ada.');
    await bob.page.keyboard.type(` ${MARKER} from Bob.`);
    await expect(editor(ada.page)).toContainText(`${MARKER} from Bob.`, { timeout: LIVE_TIMEOUT });
    // The raw socket did get the room's traffic meanwhile (updates, presence).
    await expect.poll(() => raw?.frames.length ?? 0, { timeout: 10_000 }).toBeGreaterThan(before + 2);

    const needles = [MARKER, ADA.name, BOB.name, ADA.email, BOB.email, 'main.tex', 'Boobies have blue feet'].map((s) => Buffer.from(s, 'utf8'));
    const utf16 = Buffer.from(MARKER, 'utf16le');
    for (const frame of raw.frames) {
      for (const needle of needles) expect(frame.includes(needle), `a frame holds "${needle.toString('utf8')}"`).toBe(false);
      expect(frame.includes(utf16)).toBe(false);
      // Frame version 1, then a 12-byte nonce and ciphertext: nothing else is in clear.
      expect(frame[0]).toBe(1);
    }
  } finally {
    raw?.close();
    await closeAll(bob, ada);
  }
});
