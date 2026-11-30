import { completionStatus, startCompletion } from '@codemirror/autocomplete';
import { undoDepth } from '@codemirror/commands';
import { StateEffect, Transaction, type ChangeSpec, type Extension } from '@codemirror/state';
import type { EditorView} from '@codemirror/view';
import { keymap, ViewPlugin } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { keyBindingCollisions, type CompletionSource, type KeyBindings, type LatexEditorProps } from '../src/index';
import { frames, mount } from './mount';

/** The text after the keys have been read and drawn. */
async function settled(view: EditorView): Promise<string> {
  await frames();
  return view.state.doc.toString();
}

async function editor(mode: KeyBindings, props: Partial<LatexEditorProps> = {}) {
  const m = await mount({ initialText: 'first line\nsecond line\nthird line', keyBindings: mode, ...props });
  await m.textbox.click();
  m.view.dispatch({ selection: { anchor: 0 } });
  await frames();
  return m;
}

/**
 * A stand-in for a collaboration binding: it brings peers' changes as y-codemirror does (a
 * transaction with no user event, kept out of the history), from outside any key handler.
 */
function peer(): { extension: Extension; send(changes: ChangeSpec): Promise<void> } {
  let target: EditorView | null = null;
  return {
    extension: ViewPlugin.define((view) => {
      target = view;
      return {};
    }),
    send: (changes) =>
      new Promise((resolve) =>
        setTimeout(() => {
          target?.dispatch({ changes, annotations: Transaction.addToHistory.of(false) });
          resolve();
        }),
      ),
  };
}

/** A binding that owns the history (as @lib/collab-yjs's does, on Mod-z and Mod-y / Mod-Shift-z), counting its calls. */
function historyBinding(text: string) {
  const calls = { undo: 0, redo: 0 };
  const fill = ViewPlugin.define((view) => {
    queueMicrotask(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }));
    return {};
  });
  const extension = [
    fill,
    keymap.of([
      { key: 'Mod-z', run: () => (calls.undo++, true), preventDefault: true },
      { key: 'Mod-y', mac: 'Mod-Shift-z', run: () => (calls.redo++, true), preventDefault: true },
      { key: 'Mod-Shift-z', run: () => (calls.redo++, true), preventDefault: true },
    ]),
  ];
  return { extension, calls };
}

describe('Vim', () => {
  it('moves and edits as Vim does, and letters typed in normal mode never reach the text', async () => {
    const { view } = await editor('vim');
    await userEvent.keyboard('jjkhl');
    expect(await settled(view)).toBe('first line\nsecond line\nthird line');
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(2);
    await userEvent.keyboard('wbyQZgm');
    expect(await settled(view)).toBe('first line\nsecond line\nthird line');
    await userEvent.keyboard('{Escape}0iNew {Escape}');
    expect(await settled(view)).toBe('first line\nNew second line\nthird line');
    await userEvent.keyboard('dd');
    expect(await settled(view)).toBe('first line\nthird line');
    await userEvent.keyboard('x.');
    expect(await settled(view)).toBe('first line\nird line');
    await userEvent.keyboard('uuu');
    expect(await settled(view)).toBe('first line\nNew second line\nthird line');
    await userEvent.keyboard('{Control>}r{/Control}');
    expect(await settled(view)).toBe('first line\nthird line');
  });

  it('runs ex commands from its command line, which is labelled', async () => {
    const { view } = await editor('vim');
    await userEvent.keyboard(':');
    const commandLine = page.getByRole('textbox', { name: 'Vim command line' });
    await expect.element(commandLine).toHaveFocus();
    await userEvent.keyboard('%s/line/row/g{Enter}');
    expect(await settled(view)).toBe('first row\nsecond row\nthird row');
    await expect.element(commandLine).not.toBeInTheDocument();
    expect(view.hasFocus).toBe(true);
  });

  it('shows its mode in the mode line, describes the editing area with it, and announces each change', async () => {
    const { view } = await editor('vim');
    const modeLine = page.getByRole('group', { name: 'Vim mode' });
    await expect.element(modeLine).toHaveTextContent('Normal mode');
    const described = view.contentDOM.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(described)?.textContent).toBe('Normal mode');
    const announced = () => view.dom.querySelector('.cm-announced')?.textContent ?? '';
    await userEvent.keyboard('i');
    await expect.element(modeLine).toHaveTextContent('Insert mode');
    await vi.waitFor(() => expect(announced()).toContain('Insert mode'));
    await userEvent.keyboard('{Escape}V');
    await expect.element(modeLine).toHaveTextContent('Visual line mode');
    await vi.waitFor(() => expect(announced()).toContain('Visual line mode'));
    await userEvent.keyboard('{Escape}');
    await expect.element(modeLine).toHaveTextContent('Normal mode');
    expect(document.getElementById(view.contentDOM.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Normal mode');
  });

  it('is chosen in place, keeping the text, the selection and the undo history', async () => {
    const { view, rerender, textbox } = await mount({ initialText: 'abc' });
    await textbox.click();
    view.dispatch({ selection: { anchor: 3 } });
    await userEvent.keyboard('d');
    expect(await settled(view)).toBe('abcd');
    view.dispatch({ selection: { anchor: 1, head: 2 } });
    const depth = undoDepth(view.state);
    await rerender({ keyBindings: 'vim' });
    expect(view.state.doc.toString()).toBe('abcd');
    expect(view.state.selection.main).toMatchObject({ anchor: 1, head: 2 });
    expect(undoDepth(view.state)).toBe(depth);
    view.dispatch({ selection: { anchor: 0 } });
    await userEvent.keyboard('u');
    expect(await settled(view)).toBe('abc');
    await rerender({ keyBindings: 'emacs' });
    await userEvent.keyboard('{Control>}e{/Control}z');
    expect(await settled(view)).toBe('abcz');
    await rerender({ keyBindings: 'default' });
    expect(page.getByRole('group', { name: 'Vim mode' }).query()).toBeNull();
    await userEvent.keyboard('q');
    expect(await settled(view)).toBe('abczq');
  });

  it('undoes and redoes through the history the editor is given (u, Ctrl-r, :u, :red)', async () => {
    const binding = historyBinding('one two');
    const { view, textbox } = await mount({ binding: binding.extension, keyBindings: 'vim' });
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe('one two'));
    await textbox.click();
    await userEvent.keyboard('u');
    await vi.waitFor(() => expect(binding.calls.undo).toBe(1));
    await userEvent.keyboard('{Control>}r{/Control}');
    await vi.waitFor(() => expect(binding.calls.redo).toBe(1));
    await userEvent.keyboard(':u{Enter}');
    await vi.waitFor(() => expect(binding.calls.undo).toBe(2));
    await userEvent.keyboard(':red{Enter}');
    await vi.waitFor(() => expect(binding.calls.redo).toBe(2));
    await userEvent.keyboard('3u');
    await vi.waitFor(() => expect(binding.calls.undo).toBe(5));
  });

  it('keeps its state when a collaborator’s change arrives in normal mode', async () => {
    const p = peer();
    const { view } = await editor('vim');
    view.dispatch({ effects: StateEffect.appendConfig.of(p.extension) });
    await userEvent.keyboard('j');
    // An operator waits for its motion while the collaborator types above.
    await userEvent.keyboard('d');
    await p.send({ from: 0, insert: 'Peer: ' });
    await userEvent.keyboard('d');
    expect(await settled(view)).toBe('Peer: first line\nthird line');
    // Still in normal mode: letters do not reach the text.
    await userEvent.keyboard('hjkl');
    expect(await settled(view)).toBe('Peer: first line\nthird line');
    expect(page.getByRole('group', { name: 'Vim mode' }).element().textContent).toContain('Normal mode');
    // Undo reverts the user's edit, not the collaborator's.
    await userEvent.keyboard('u');
    expect(await settled(view)).toBe('Peer: first line\nsecond line\nthird line');
  });

  it('repeats only the user’s typing when a collaborator types during insert mode', async () => {
    const p = peer();
    const { view } = await editor('vim');
    view.dispatch({ effects: StateEffect.appendConfig.of(p.extension) });
    await userEvent.keyboard('jiab');
    await p.send({ from: view.state.doc.length, insert: ' (peer)' });
    await userEvent.keyboard('c{Escape}');
    expect(await settled(view)).toBe('first line\nabcsecond line\nthird line (peer)');
    await userEvent.keyboard('gg0.');
    expect(await settled(view)).toBe('abcfirst line\nabcsecond line\nthird line (peer)');
    await userEvent.keyboard('u');
    expect(await settled(view)).toBe('first line\nabcsecond line\nthird line (peer)');
  });

  it('accepts a completion with Enter in insert mode', async () => {
    const completion: CompletionSource = { labels: () => [{ label: 'sec:intro' }], citations: () => [], files: () => [] };
    const { view } = await editor('vim', { completion, initialText: '' });
    await userEvent.keyboard('i\\ref{{');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    await new Promise((r) => setTimeout(r, 120));
    await userEvent.keyboard('{Enter}');
    expect(await settled(view)).toBe('\\ref{sec:intro}');
  });
});

describe('Emacs', () => {
  it('moves, kills and yanks as Emacs does', async () => {
    const { view } = await editor('emacs');
    await userEvent.keyboard('{Control>}n{/Control}{Control>}f{/Control}{Control>}f{/Control}');
    expect(view.state.selection.main.head).toBe('first line\nse'.length);
    await userEvent.keyboard('{Control>}a{/Control}{Control>}k{/Control}');
    expect(await settled(view)).toBe('first line\n\nthird line');
    await userEvent.keyboard('{Control>}e{/Control}');
    await userEvent.keyboard('{Control>}y{/Control}');
    expect(await settled(view)).toBe('first line\nsecond line\nthird line');
    await userEvent.keyboard('{Control>}d{/Control}X');
    expect(await settled(view)).toBe('first line\nsecond lineXthird line');
    await userEvent.keyboard('{Control>}/{/Control}');
    await vi.waitFor(() => expect(view.state.doc.toString()).not.toContain('X'));
  });

  it('undoes and redoes through the history the editor is given (C-/, C-x u, C-z, C-S-z)', async () => {
    const binding = historyBinding('one two');
    const { view, textbox } = await mount({ binding: binding.extension, keyBindings: 'emacs' });
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe('one two'));
    await textbox.click();
    await userEvent.keyboard('{Control>}/{/Control}');
    await vi.waitFor(() => expect(binding.calls.undo).toBe(1));
    await userEvent.keyboard('{Control>}x{/Control}u');
    await vi.waitFor(() => expect(binding.calls.undo).toBe(2));
    await userEvent.keyboard('{Control>}z{/Control}');
    await vi.waitFor(() => expect(binding.calls.undo).toBe(3));
    await userEvent.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
    await vi.waitFor(() => expect(binding.calls.redo).toBe(1));
    // M-y rotates the kill ring by undoing the last yank: with no history of its own it does nothing.
    await userEvent.keyboard('{Control>}y{/Control}{Alt>}y{/Alt}');
    await frames();
    expect(binding.calls.undo).toBe(3);
  });

  it('keeps the mark when a collaborator’s change arrives', async () => {
    const p = peer();
    const { view } = await editor('emacs');
    view.dispatch({ effects: StateEffect.appendConfig.of(p.extension) });
    await userEvent.keyboard('{Control>}n{/Control}{Control>} {/Control}{Control>}f{/Control}');
    await p.send({ from: 0, insert: 'Peer: ' });
    await userEvent.keyboard('{Control>}f{/Control}');
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe('se');
  });

  it('leaves the completion list its keys: Page Down, the arrows and Enter', async () => {
    const labels = Array.from({ length: 30 }, (_, i) => ({ label: `sec:${String(i).padStart(2, '0')}` }));
    const completion: CompletionSource = { labels: () => labels, citations: () => [], files: () => [] };
    const { view } = await editor('emacs', { completion, initialText: '' });
    await userEvent.keyboard('\\ref{{');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    await new Promise((r) => setTimeout(r, 120));
    // Emacs binds Page Down (and C-v) to a page of text down.
    await userEvent.keyboard('{PageDown}{ArrowDown}{ArrowUp}');
    const selected = document.querySelector('.cm-tooltip-autocomplete [aria-selected]')?.textContent ?? '';
    expect(selected).not.toBe('sec:00');
    await userEvent.keyboard('{Enter}');
    expect(await settled(view)).toBe(`\\ref{${selected}}`);
  });
});

describe('a read-only editor in each mode', () => {
  const attempts: Record<'vim' | 'emacs', string[]> = {
    vim: ['dd', 'x', 'p', 'P', 'iabc{Escape}', 'oabc{Escape}', 'Aabc{Escape}', 'cwabc{Escape}', 'rX', '~', 'J', '>>', ':s/line/row/{Enter}', ':%d{Enter}', 'u', '{Control>}r{/Control}', '.'],
    emacs: ['abc', '{Control>}d{/Control}', '{Control>}k{/Control}', '{Control>}y{/Control}', '{Alt>}d{/Alt}', '{Control>}t{/Control}', '{Control>}o{/Control}', '{Backspace}', '{Enter}', '{Control>}w{/Control}', '{Alt>}u{/Alt}', '{Control>}/{/Control}', '{Alt>};{/Alt}'],
  };

  it.each(['vim', 'emacs'] as const)('%s cannot change the text by any command, with or without a binding', async (mode) => {
    // A binding that does not guard its text, so that only the editor stands in the way.
    const p = peer();
    for (const binding of [undefined, p.extension]) {
      const { view, textbox, screen } = await mount({ initialText: 'first line\nsecond line', binding, keyBindings: mode, readOnly: true });
      if (binding) {
        await p.send({ from: 0, insert: 'first line\nsecond line' });
        expect(view.state.doc.toString()).toBe('first line\nsecond line');
      }
      await textbox.click();
      view.dispatch({ selection: { anchor: 3 } });
      // Something to paste and yank, copied before the editor turned read-only is not needed:
      // Vim's registers and Emacs's kill ring are filled by the attempts themselves.
      for (const keys of attempts[mode]) {
        await userEvent.keyboard(keys);
        expect(await settled(view), `${mode}: ${keys}`).toBe('first line\nsecond line');
      }
      await screen.unmount();
    }
  });

  it.each(['vim', 'emacs'] as const)('%s opens no completion list in a read-only editor', async (mode) => {
    const completion: CompletionSource = { labels: () => [{ label: 'a' }], citations: () => [], files: () => [] };
    const { view } = await editor(mode, { completion, readOnly: true, initialText: '\\ref{}' });
    view.dispatch({ selection: { anchor: 5 } });
    startCompletion(view);
    await new Promise((r) => setTimeout(r, 150));
    expect(completionStatus(view.state)).toBeNull();
  });
});

describe('the app’s shortcuts in each mode', () => {
  // The app binds these on the window (apps/web Workspace), the editor beside its keymaps.
  const shortcuts = {
    'Mod-s': '{Control>}s{/Control}',
    'Mod-Enter': '{Control>}{Enter}{/Control}',
    'Mod-k': '{Control>}k{/Control}',
    'Mod-Shift-p': '{Control>}{Shift>}p{/Shift}{/Control}',
    'Mod-Alt-Enter': '{Control>}{Alt>}{Enter}{/Alt}{/Control}',
    'Mod-Alt-n': '{Control>}{Alt>}n{/Alt}{/Control}',
    'Mod-Alt-p': '{Control>}{Alt>}p{/Alt}{/Control}',
    'Mod-Alt-o': '{Control>}{Alt>}o{/Alt}{/Control}',
    'Mod-Alt-m': '{Control>}{Alt>}m{/Alt}{/Control}',
  } as const;
  type Shortcut = keyof typeof shortcuts;
  const editorShortcut: Partial<Record<Shortcut, 'showInPdf' | 'selectMark' | 'addComment'>> = {
    'Mod-Alt-Enter': 'showInPdf',
    'Mod-Alt-n': 'selectMark',
    'Mod-Alt-p': 'selectMark',
    'Mod-Alt-o': 'selectMark',
    'Mod-Alt-m': 'addComment',
  };

  let seen: string[] = [];
  // The app's listener: the key itself, not the modifiers pressed before it.
  const onWindowKey = (e: KeyboardEvent) => {
    if (!['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) seen.push(`${e.ctrlKey ? 'C-' : ''}${e.altKey ? 'A-' : ''}${e.shiftKey ? 'S-' : ''}${e.key.toLowerCase()}`);
  };
  afterEach(() => window.removeEventListener('keydown', onWindowKey));

  /** Which shortcuts reach their handler, in each state of the mode. */
  async function reached(mode: KeyBindings, state: 'normal' | 'insert'): Promise<Shortcut[]> {
    const calls = { showInPdf: 0, selectMark: 0, addComment: 0 };
    const { view, screen } = await editor(mode, {
      initialText: 'a comment here\nsecond line',
      reviewMarks: { marks: () => [{ kind: 'comment', id: 'c', from: 2, to: 9, author: 'Ada', color: '#d9480f' }], onChange: () => () => undefined },
      onSelectMark: () => calls.selectMark++,
      onAddComment: () => calls.addComment++,
      onShowInPdf: () => calls.showInPdf++,
    });
    window.addEventListener('keydown', onWindowKey);
    if (state === 'insert') await userEvent.keyboard('i');
    const out: Shortcut[] = [];
    for (const [name, keys] of Object.entries(shortcuts) as [Shortcut, string][]) {
      const before = { ...calls };
      seen = [];
      view.dispatch({ selection: name === 'Mod-Alt-m' ? { anchor: 2, head: 9 } : { anchor: 3 } });
      await userEvent.keyboard(keys);
      await frames();
      const own = editorShortcut[name];
      const ok = own ? calls[own] > before[own] : seen.length > 0;
      if (ok) out.push(name);
      // Close whatever the mode opened (search, command line) before the next key.
      if (document.activeElement !== view.contentDOM) view.focus();
      await userEvent.keyboard('{Escape}');
      if (state === 'insert' && mode === 'vim') await userEvent.keyboard('i');
    }
    await screen.unmount();
    return out;
  }

  it.each([
    ['default', 'normal'],
    ['vim', 'normal'],
    ['vim', 'insert'],
    ['emacs', 'normal'],
  ] as const)('%s (%s): every shortcut reaches its handler except the documented collisions', async (mode, state) => {
    const ok = await reached(mode, state);
    const all = Object.keys(shortcuts) as Shortcut[];
    const missed = all.filter((s) => !ok.includes(s));
    expect(missed).toEqual(all.filter((s) => keyBindingCollisions[mode].includes(s)));
  });
});
