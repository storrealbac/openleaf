import { expect, type Locator, type Page } from '@playwright/test';
import { COMPILE_TIMEOUT } from './helpers';

export const SPELL_TIMEOUT = COMPILE_TIMEOUT;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const misspellings = (page: Page): Locator => page.locator('[data-editor-path]:not([hidden]) .cm-spellingError');

export const misspelling = (page: Page, word: string): Locator => misspellings(page).filter({ hasText: new RegExp(`^${escape(word)}$`) });

export async function markedWords(page: Page): Promise<string[]> {
  return page.locator('[data-editor-path]:not([hidden]) .cm-content').evaluate((el) => {
    const out: string[] = [];
    for (const line of el.querySelectorAll('.cm-line')) {
      const copy = line.cloneNode(true) as HTMLElement;
      for (const caret of copy.querySelectorAll('.cm-remoteCaret')) caret.remove();
      copy.normalize();
      let word = '';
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

export async function expectMarked(page: Page, word: string): Promise<void> {
  await expect(misspelling(page, word).first()).toBeVisible({ timeout: SPELL_TIMEOUT });
}

export async function openSpellingMenu(page: Page, word: string): Promise<Locator> {
  await misspelling(page, word).first().click({ button: 'right' });
  const menu = page.getByRole('menu', { name: `Spelling of “${word}”`, exact: true });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Loading suggestions…' })).toHaveCount(0);
  return menu;
}

export const spellSwitch = (dialog: Locator): Locator => dialog.getByRole('switch', { name: 'Check spelling', exact: true });

export const spellLanguageSelect = (dialog: Locator): Locator => dialog.getByRole('combobox', { name: 'Language', exact: true });

export async function chooseSpellLanguage(page: Page, dialog: Locator, name: string): Promise<void> {
  await spellLanguageSelect(dialog).click();
  await page.getByRole('option', { name, exact: true }).click();
  await expect(spellLanguageSelect(dialog)).toContainText(name);
}

export const spellNote = (page: Page, kind: 'loading' | 'unavailable'): Locator => page.locator(`[data-slot="spellcheck-note"][data-kind="${kind}"]`);

export const SPELL_REQUEST = /\/assets\/(spell-engine-[^/]*\.js|hunspell-[^/]*\.wasm|index-[^/]*\.(aff|dic))(\?|$)/;

export function spellRequests(page: Page): { urls(): readonly string[] } {
  const seen: string[] = [];
  page.on('request', (req) => {
    if (SPELL_REQUEST.test(req.url())) seen.push(req.url());
  });
  return { urls: () => [...seen] };
}
