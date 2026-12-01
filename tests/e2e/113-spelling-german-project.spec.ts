import { expect, test } from '@playwright/test';
import { ADA, BOB, adaOpensSharedProject, browse, closeAll, e2eOrigin, shareAndJoin, type Browsing } from './collab';
import { simReset } from './drive';
import { closeEditorSettings, openEditorSettings } from './editor-aids';
import { startRelays, type Relays } from './relays';
import { chooseSpellLanguage, expectMarked, misspelling, spellLanguageSelect } from './spelling';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Mein Lebenslauf und meine Berufserfahrung finden Sie in der Vorschau.

Die Muttersprache ist Deutsch, the house is green.
\end{document}
`;

const GERMAN = ['Lebenslauf', 'Berufserfahrung', 'Vorschau', 'Muttersprache', 'finden'];

let relays: Relays | null = null;

test.beforeEach(async ({ request }, testInfo) => {
  await simReset(request);
  relays = await startRelays(e2eOrigin(testInfo));
});

test.afterEach(async () => {
  await relays?.stopAll();
  relays = null;
});

test('a project in German: German words pass, English is marked, and the language reaches a collaborator', async ({ browser, request }, testInfo) => {
  if (!relays) throw new Error('no relays');
  let ada: Browsing | null = null;
  let bob: Browsing | null = null;
  try {
    ada = await browse(browser, testInfo, ADA, relays);
    const file = await adaOpensSharedProject(ada, request, 'Lebenslauf', MAIN);
    bob = await browse(browser, testInfo, BOB, relays);
    await shareAndJoin(ada, bob, file, 'editor');
    const { page } = ada;

    await expectMarked(page, 'Lebenslauf');
    const dialog = await openEditorSettings(page);
    await expect(spellLanguageSelect(dialog)).toContainText('English (United States)');
    await chooseSpellLanguage(page, dialog, 'German');
    await closeEditorSettings(page);

    await expectMarked(page, 'house');
    for (const word of GERMAN) await expect(misspelling(page, word)).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('ada-german.png') });

    await expectMarked(bob.page, 'house');
    for (const word of GERMAN) await expect(misspelling(bob.page, word)).toHaveCount(0);
    const bobs = await openEditorSettings(bob.page);
    await expect(spellLanguageSelect(bobs)).toContainText('German');
    await closeEditorSettings(bob.page);
    await bob.page.screenshot({ path: testInfo.outputPath('bob-german.png') });
  } finally {
    await closeAll(bob, ada);
  }
});
