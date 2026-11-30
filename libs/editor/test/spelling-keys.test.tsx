import { closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, historyKeymap } from '@codemirror/commands';
import { lintKeymap } from '@codemirror/lint';
import { searchKeymap } from '@codemirror/search';
import type { KeyBinding } from '@codemirror/view';
import { getCM } from '@replit/codemirror-vim';
import { describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { keyBindingCollisions, showInPdfKey, spellingKeys, type KeyBindings } from '../src/index';
import { reviewKeys } from '../src/review-marks';
import { frames, mount } from './mount';
import { announced, marksAre, standInSource } from './spelling-source';

// The spell check's keys must not collide with the app's window shortcuts, CodeMirror's keymaps,
// the review keys, "show in PDF", or the Vim and Emacs modes; and they must work in each mode.

const TEXT = 'Some teh text with a mistkae.\n';
const OURS = Object.values(spellingKeys);
/** The app's window shortcuts (apps/web), the review keys and "show in PDF". */
const APP = ['Mod-s', 'Mod-Enter', 'Mod-k', 'Mod-Shift-p', showInPdfKey, ...Object.values(reviewKeys)];

/** Every key a keymap binds, on every platform, normalised for comparison (Ctrl and Cmd as Mod). */
function bound(keymaps: readonly (readonly KeyBinding[])[]): Set<string> {
  const out = new Set<string>();
  const norm = (k: string) => k.replace(/\b(Ctrl|Cmd|Meta)-/g, 'Mod-').toLowerCase();
  for (const km of keymaps) for (const b of km) for (const k of [b.key, b.mac, b.win, b.linux]) if (k) out.add(norm(k));
  return out;
}

describe('spelling keys: collisions', () => {
  it('none is an app shortcut, a review key or "show in PDF"', () => {
    for (const k of OURS) expect(APP.map((a) => a.toLowerCase())).not.toContain(k.toLowerCase());
  });

  it('none is bound by the keymaps the editor installs', () => {
    const taken = bound([defaultKeymap, searchKeymap, historyKeymap, lintKeymap, closeBracketsKeymap, completionKeymap]);
    for (const k of [...OURS, 'Shift-F10', 'ContextMenu']) expect(taken.has(k.toLowerCase())).toBe(false);
  });

  it('no mode takes an app shortcut it did not take before (keyBindingCollisions is unchanged)', () => {
    expect(keyBindingCollisions).toEqual({ default: [], vim: [], emacs: ['Mod-s', 'Mod-k', 'Mod-Shift-p'] });
  });
});

const cases: [KeyBindings, 'normal' | 'insert'][] = [
  ['default', 'normal'],
  ['vim', 'normal'],
  ['vim', 'insert'],
  ['emacs', 'normal'],
];

describe('spelling keys in each mode', () => {
  it.each(cases)('%s (%s): the menu keys open the menu, next and previous move, and the text stays', async (mode, state) => {
    const s = standInSource(['teh', 'mistkae'], { suggestions: { teh: ['the'], mistkae: ['mistake'] } });
    const { view, textbox, screen } = await mount({ initialText: TEXT, spelling: s.source, keyBindings: mode });
    await marksAre(screen.container, ['teh', 'mistkae']);
    await textbox.click();
    if (mode === 'vim') await userEvent.keyboard(state === 'insert' ? 'i' : '{Escape}');
    view.dispatch({ selection: { anchor: 0 } });
    await frames();
    await userEvent.keyboard('{Control>}{Alt>}.{/Alt}{/Control}');
    expect(view.state.selection.main.head).toBe(TEXT.indexOf('teh'));
    expect(announced(view)).toBe('Misspelling “teh”, 1 of 2');
    for (const key of ['{Control>}.{/Control}', '{Shift>}{F10}{/Shift}', '{ContextMenu}']) {
      await userEvent.keyboard(key);
      await expect.element(page.getByRole('menu', { name: 'Spelling of “teh”' })).toBeVisible();
      await userEvent.keyboard('{Escape}');
      await expect.poll(() => document.querySelector('[role="menu"]')).toBeNull();
      await expect.poll(() => document.activeElement === view.contentDOM).toBe(true);
    }
    await userEvent.keyboard('{Control>}{Alt>},{/Alt}{/Control}');
    expect(view.state.selection.main.head).toBe(TEXT.indexOf('mistkae'));
    expect(view.state.doc.toString()).toBe(TEXT);
    if (mode === 'vim') {
      // Escape closed the menu, not Vim's insert mode.
      const vim = (getCM(view)?.state as { vim?: { insertMode?: boolean } } | undefined)?.vim;
      expect(vim?.insertMode === true).toBe(state === 'insert');
    }
  });
});
