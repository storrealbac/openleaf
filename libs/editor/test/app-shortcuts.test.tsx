import { undoDepth } from '@codemirror/commands';
import { ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { KeyBindings } from '../src/index';
import { frames, mount } from './mount';

/*
 * The app's compile shortcut (Mod-Enter, bound by apps/web on `window`) must not edit the
 * text: CodeMirror's default keymap binds it to insertBlankLine.
 */

const TEXT = 'first line\nsecond line';
const COMPILE = '{Control>}{Enter}{/Control}';

let compiles = 0;
// As the app's listener: Ctrl or Cmd with Enter and no Alt, whatever the editor did.
const onWindowKey = (e: KeyboardEvent) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.altKey) compiles++;
};
afterEach(() => {
  window.removeEventListener('keydown', onWindowKey);
  compiles = 0;
});

/** A stand-in for the collaboration binding: every change it would write (and track) is recorded. */
function trackingBinding() {
  const written: ViewUpdate[] = [];
  const extension = ViewPlugin.define((view) => {
    queueMicrotask(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: TEXT } }));
    return {
      update(u: ViewUpdate) {
        // The fill above is the binding's own; anything after it is a change the user made.
        if (u.docChanged && u.startState.doc.length > 0) written.push(u);
      },
    };
  });
  return { extension, written };
}

const cases: [KeyBindings, 'normal' | 'insert'][] = [
  ['default', 'normal'],
  ['vim', 'normal'],
  ['vim', 'insert'],
  ['emacs', 'normal'],
];

describe('Mod-Enter (compile) in the editor', () => {
  it.each(cases.flatMap(([mode, state]) => [false, true].map((readOnly) => [mode, state, readOnly] as const)))(
    '%s (%s, read-only %s): leaves the text and the undo history, and reaches the window',
    async (keyBindings, state, readOnly) => {
      const { view, textbox } = await mount({ initialText: TEXT, keyBindings, readOnly });
      await textbox.click();
      view.dispatch({ selection: { anchor: 3 } });
      if (state === 'insert') await userEvent.keyboard('i');
      const depth = undoDepth(view.state);
      const head = view.state.selection.main.head;
      window.addEventListener('keydown', onWindowKey);
      await userEvent.keyboard(COMPILE);
      await frames();
      expect(view.state.doc.toString()).toBe(TEXT);
      expect(undoDepth(view.state)).toBe(depth);
      expect(view.state.selection.main.head).toBe(head);
      expect(compiles).toBe(1);
    },
  );

  it.each(cases)('%s (%s) with a tracking binding: nothing is written or tracked', async (keyBindings, state) => {
    const binding = trackingBinding();
    const { view, textbox } = await mount({ binding: binding.extension, keyBindings });
    await expect.poll(() => view.state.doc.toString()).toBe(TEXT);
    await textbox.click();
    view.dispatch({ selection: { anchor: 3 } });
    if (state === 'insert') await userEvent.keyboard('i');
    window.addEventListener('keydown', onWindowKey);
    await userEvent.keyboard(COMPILE);
    await frames();
    expect(binding.written).toHaveLength(0);
    expect(view.state.doc.toString()).toBe(TEXT);
    expect(compiles).toBe(1);
  });

  it('typing still inserts line breaks with Enter alone', async () => {
    const { view, textbox } = await mount({ initialText: TEXT });
    await textbox.click();
    view.dispatch({ selection: { anchor: 5 } });
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.toString()).toBe('first\nline\nsecond line');
  });
});
