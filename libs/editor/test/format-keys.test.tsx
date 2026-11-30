import { undoDepth } from '@codemirror/commands';
import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { formatKeyCollisions, formatKeys, keyBindingCollisions } from '../src/index';
import { frames, mount } from './mount';

/*
 * Mod-b and Mod-i (src/format.ts), in the three key-binding modes, on Linux and Windows where
 * Mod is Ctrl (as the other key tests here). CodeMirror's own Mod-i (select the parent syntax
 * node) is overridden. Vim keeps Ctrl-b and Ctrl-i for itself in normal and visual mode and
 * leaves them in insert mode; Emacs keeps C-b (backward-char) and leaves C-i.
 */

const BOLD = '{Control>}b{/Control}';
const ITALIC = '{Control>}i{/Control}';

describe('format keys', () => {
  it('are Mod-b and Mod-i, which are none of the app’s window shortcuts', () => {
    expect(formatKeys).toEqual({ bold: 'Mod-b', italic: 'Mod-i' });
    const app = ['Mod-s', 'Mod-Enter', 'Mod-k', 'Mod-Shift-p', 'Mod-Alt-Enter', 'Mod-Alt-n', 'Mod-Alt-p', 'Mod-Alt-o', 'Mod-Alt-m'];
    expect(app).not.toContain(formatKeys.bold);
    expect(app).not.toContain(formatKeys.italic);
    // The modes' collisions with the app's shortcuts are unchanged by these keys.
    expect(keyBindingCollisions.vim).not.toContain('Mod-b');
    expect(formatKeyCollisions).toEqual({ default: [], vim: ['Mod-b', 'Mod-i'], emacs: ['Mod-b'] });
  });

  it('default keys: Ctrl-b bolds the selection, Ctrl-i italicises it (not CodeMirror’s select-parent)', async () => {
    const { view, textbox } = await mount({ initialText: 'a b c' });
    await textbox.click();
    view.dispatch({ selection: { anchor: 2, head: 3 } });
    await userEvent.keyboard(BOLD);
    expect(view.state.doc.toString()).toBe('a \\textbf{b} c');
    expect(view.state.selection.main.from).toBe(10);
    expect(view.state.selection.main.to).toBe(11);
    await userEvent.keyboard(ITALIC);
    expect(view.state.doc.toString()).toBe('a \\textbf{\\textit{b}} c');
  });

  it('default keys: each key press is one undo step', async () => {
    const { view, textbox } = await mount({ initialText: 'a b c' });
    await textbox.click();
    view.dispatch({ selection: { anchor: 2, head: 3 } });
    const depth = undoDepth(view.state);
    await userEvent.keyboard(BOLD);
    await userEvent.keyboard(BOLD);
    expect(view.state.doc.toString()).toBe('a b c');
    expect(undoDepth(view.state)).toBe(depth + 2);
  });

  it('read-only: the keys change nothing and keep the selection', async () => {
    const { view, textbox } = await mount({ initialText: 'a b c', readOnly: true });
    await textbox.click();
    view.dispatch({ selection: { anchor: 2, head: 3 } });
    await userEvent.keyboard(BOLD);
    await userEvent.keyboard(ITALIC);
    await frames();
    expect(view.state.doc.toString()).toBe('a b c');
    expect(view.state.selection.main.from).toBe(2);
    expect(view.state.selection.main.to).toBe(3);
  });

  it('Vim normal mode: Ctrl-b and Ctrl-i are Vim’s and change no text', async () => {
    const { view, textbox } = await mount({ initialText: 'abc def', keyBindings: 'vim' });
    await textbox.click();
    view.dispatch({ selection: { anchor: 3 } });
    await userEvent.keyboard(BOLD);
    await userEvent.keyboard(ITALIC);
    await frames();
    expect(view.state.doc.toString()).toBe('abc def');
  });

  it('Vim insert mode: Ctrl-b and Ctrl-i format', async () => {
    const { view, textbox } = await mount({ initialText: 'abc def', keyBindings: 'vim' });
    await textbox.click();
    view.dispatch({ selection: { anchor: 3 } });
    await userEvent.keyboard('i');
    await userEvent.keyboard(BOLD);
    expect(view.state.doc.toString()).toBe('abc\\textbf{} def');
    await userEvent.keyboard('x');
    await userEvent.keyboard(ITALIC);
    expect(view.state.doc.toString()).toBe('abc\\textbf{x\\textit{}} def');
  });

  it('Emacs: C-b moves back a character, C-i formats italic', async () => {
    const { view, textbox } = await mount({ initialText: 'abc def', keyBindings: 'emacs' });
    await textbox.click();
    view.dispatch({ selection: { anchor: 3 } });
    await userEvent.keyboard(BOLD);
    await frames();
    expect(view.state.doc.toString()).toBe('abc def');
    expect(view.state.selection.main.head).toBe(2);
    await userEvent.keyboard(ITALIC);
    expect(view.state.doc.toString()).toBe('ab\\textit{}c def');
  });
});
