// Shared steps of e2e 110 to 115: spell check (apps/web/app/features/spelling, libs/editor's
// spelling.ts), with the real Hunspell engine and dictionaries the build serves as files.
//
// A misspelling is a `.cm-spellingError` span around the word in the editor. The editor checks
// a file when it opens and one second after the last edit; the engine loads after the first
// compile has started. Specs wait for a mark, never for a time.
//
// The menu on a misspelling (right click, or Ctrl+.) is a menu named `Spelling of “<word>”`;
// its items are the engine's suggestions and "Add to my words". The editor settings dialog
// ("Editor settings") holds the switch "Check spelling" (this browser), the combobox
// "Language" (the project's) and the "My words" list, each word with a button
// `Remove “<word>” from my words`. The quiet note at the foot of the editor is
// `[data-slot="spellcheck-note"]` with `data-kind` loading or unavailable.
import { expect, type Locator, type Page } from '@playwright/test';
import { COMPILE_TIMEOUT } from './helpers';

/** The engine's first load (the worker, the .wasm, a dictionary) after the first compile has started. */
export const SPELL_TIMEOUT = COMPILE_TIMEOUT;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every misspelling drawn in the visible editor. */
export const misspellings = (page: Page): Locator => page.locator('[data-editor-path]:not([hidden]) .cm-spellingError');

/** The marks on exactly `word` in the visible editor. */
export const misspelling = (page: Page, word: string): Locator => misspellings(page).filter({ hasText: new RegExp(`^${escape(word)}$`) });

/**
 * The words marked in the visible editor, as text. Use this where another person's cursor may be
 * inside a marked word: their caret is drawn inside the line and splits the mark's span in two,
 * so a locator for the whole word finds nothing although the word is marked.
 */
export async function markedWords(page: Page): Promise<string[]> {
  return page.locator('[data-editor-path]:not([hidden]) .cm-content').evaluate((el) => {
    const out: string[] = [];
    for (const line of el.querySelectorAll('.cm-line')) {
      const copy = line.cloneNode(true) as HTMLElement;
      for (const caret of copy.querySelectorAll('.cm-remoteCaret')) caret.remove();
      copy.normalize();
      let word = '';
      // Marks that touch (nothing but a removed caret between them) are one word.
      const walk = (node: Node, marked: boolean): void => {
        if (node.nodeType === Node.TEXT_NODE) {
          if (marked) word += node.textContent ?? '';
          else if ((node.textContent ?? '') !== '') {
            if (word) out.push(word);
            word = '';
          }
          return;
        }
        const inMark = marked || (node instanceof HTMLElement && node.classList.contains('cm-spellingError'));
        for (const child of node.childNodes) walk(child, inMark);
      };
      walk(copy, false);
      if (word) out.push(word);
    }
    return out;
  });
}

/** Waits until `word` is marked in the visible editor. */
export async function expectMarked(page: Page, word: string): Promise<void> {
  await expect(misspelling(page, word).first()).toBeVisible({ timeout: SPELL_TIMEOUT });
}

/** Opens the menu on `word` with a right click; waits until its suggestions are in. */
export async function openSpellingMenu(page: Page, word: string): Promise<Locator> {
  await misspelling(page, word).first().click({ button: 'right' });
  const menu = page.getByRole('menu', { name: `Spelling of “${word}”`, exact: true });
  await expect(menu).toBeVisible();
  // While the suggestions load, the menu holds one disabled item that says so.
  await expect(menu.getByRole('menuitem', { name: 'Loading suggestions…' })).toHaveCount(0);
  return menu;
}

/** The editor settings' "Check spelling" switch. */
export const spellSwitch = (dialog: Locator): Locator => dialog.getByRole('switch', { name: 'Check spelling', exact: true });

/** The editor settings' spell check language (the project's). */
export const spellLanguageSelect = (dialog: Locator): Locator => dialog.getByRole('combobox', { name: 'Language', exact: true });

/** Picks the project's spell check language in the open editor settings. */
export async function chooseSpellLanguage(page: Page, dialog: Locator, name: string): Promise<void> {
  await spellLanguageSelect(dialog).click();
  await page.getByRole('option', { name, exact: true }).click();
  // The trigger's text also holds the glyph of its arrow.
  await expect(spellLanguageSelect(dialog)).toContainText(name);
}

/** The quiet note at the foot of the editor. */
export const spellNote = (page: Page, kind: 'loading' | 'unavailable'): Locator => page.locator(`[data-slot="spellcheck-note"][data-kind="${kind}"]`);

/** The requests that belong to spell check: the engine's adapter chunk, the engine's .wasm, a dictionary's .aff or .dic. */
export const SPELL_REQUEST = /\/assets\/(spell-engine-[^/]*\.js|hunspell-[^/]*\.wasm|index-[^/]*\.(aff|dic))(\?|$)/;

/** Records the page's requests for spell check files, from now on. */
export function spellRequests(page: Page): { urls(): readonly string[] } {
  const seen: string[] = [];
  page.on('request', (req) => {
    if (SPELL_REQUEST.test(req.url())) seen.push(req.url());
  });
  return { urls: () => [...seen] };
}
