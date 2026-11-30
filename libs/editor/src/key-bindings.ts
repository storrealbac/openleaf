import { acceptCompletion, closeCompletion, completionStatus, moveCompletionSelection } from '@codemirror/autocomplete';
import { EditorState, Prec, Transaction, type Extension } from '@codemirror/state';
import { EditorView, runScopeHandlers, showPanel, ViewPlugin, type Command, type Panel } from '@codemirror/view';
// Vim: https://github.com/replit/codemirror-vim (README "Usage", "Usage of cm5 vim extension
// api", "Define additional ex commands"); its engine is @replit/codemirror-vim-core.
import { CodeMirror, getCM, Vim, vim } from '@replit/codemirror-vim';
// Emacs: https://github.com/replit/codemirror-emacs (README "Usage").
import { emacs, EmacsHandler } from '@replit/codemirror-emacs';
import { installEmacsCommands } from './emacs-commands';

/*
 * Vim and Emacs key bindings, from @replit/codemirror-vim 6.4.0 and @replit/codemirror-emacs
 * 6.1.0 (both pinned; peers @codemirror/state, view, commands, search, language and
 * autocomplete are the editor's own single copies).
 *
 * What this module adds to the two packages, and why:
 *
 * - Emacs's key table and commands are set up again (emacs-commands.ts): the package sets them
 *   up in calls marked pure, which Vite's bundler drops, leaving only plain typing.
 * - Undo and redo go through the history the editor is given. Both packages call
 *   @codemirror/commands' undo and redo, which only know CodeMirror's own history(); with a
 *   collaboration binding the history is the binding's (a Y.UndoManager on Mod-z, Mod-y and
 *   Mod-Shift-z), so `u`, `Ctrl-r`, `:undo`, `:redo`, `C-/`, `C-x u`, `C-z` and `C-S-z` would
 *   do nothing. They run the editor's own undo and redo keys instead (runScopeHandlers), which
 *   reach CodeMirror's history keymap without a binding and the binding's keymap with one.
 *   Emacs's M-y (rotate the kill ring) undoes the last yank through CodeMirror's history
 *   directly: with a binding it does nothing at all, rather than yank twice.
 * - A collaborator's change (a transaction with no user event, from outside any key) does not
 *   enter Vim's record of the insert-mode typing that `.` repeats, and does not drop Emacs's
 *   mark. Vim's normal-mode state (a pending operator, a count, the registers) is not touched
 *   by such a change; its marks and the cursor move with the text.
 * - In a read-only editor no key of either mode changes the text: both packages check
 *   EditorState.readOnly for some commands only, and Emacs dispatches its edits with no user
 *   event, which the editor's read-only filter lets through when a binding is installed (it
 *   takes such a change for a peer's). Here every change made while one of their keys is being
 *   handled is rejected in a read-only editor.
 * - The completion list keeps its keys: while it is open, Enter, the arrows, Page Up and Down
 *   and Escape act on it as without a mode (Emacs would insert a line break; Escape also
 *   leaves Vim's insert mode).
 * - Inside the editor a mode's own meaning of a key wins: a key Emacs handles goes no further,
 *   so the app's window shortcuts do not fire as well (Vim stops the keys it handles itself).
 *   keyBindingCollisions lists the app's shortcuts each mode takes; they stay reachable from
 *   the command palette.
 * - Vim's mode is shown in a mode line of its own, in the UI language, below the text: a
 *   labelled group that describes the editing area (aria-describedby), and each change is
 *   announced through CodeMirror's live region. Vim's command line (`:`, `/`) is labelled, and
 *   its messages (an unknown command) are announced. Emacs has no minibuffer in this package
 *   (M-x does nothing); its searches open CodeMirror's search panel, which is labelled and
 *   translated through the `phrases` prop.
 */

export type KeyBindings = 'default' | 'vim' | 'emacs';

type VimModeName = 'normal' | 'insert' | 'visual' | 'visualLine' | 'visualBlock' | 'replace';

/** What the modes say, in the UI language. */
export interface KeyBindingTexts {
  /** The accessible name of Vim's mode line. */
  modeLine: string;
  /** The accessible name of Vim's command line. */
  commandLine: string;
  modes: Readonly<Record<VimModeName, string>>;
}

export interface KeyBindingsSettings { mode: KeyBindings; texts: KeyBindingTexts }

/**
 * The app's shortcuts (save and compile Mod-s and Mod-Enter, the palette Mod-k and
 * Mod-Shift-p, show in PDF Mod-Alt-Enter, the review marks Mod-Alt-n, -p, -o and -m) that a
 * mode takes for itself inside the editor, on Linux and Windows where Mod is Ctrl. On macOS
 * Mod is Cmd, which neither mode binds, so none collides there. Measured by
 * test/key-bindings.test.tsx in Vim's normal and insert modes.
 * - Emacs: C-s (search forward: Mod-s, save and compile), C-k (kill to the end of the line:
 *   Mod-k, the palette), C-S-p (select a line up: Mod-Shift-p, the palette).
 * - Vim: none; Ctrl with a letter it does not bind goes on to the app.
 */
export const keyBindingCollisions: Readonly<Record<KeyBindings, readonly string[]>> = {
  default: [],
  vim: [],
  emacs: ['Mod-s', 'Mod-k', 'Mod-Shift-p'],
};

// ---------------------------------------------------------------------------------------
// Undo and redo through the editor's own keys.

const mac = CodeMirror.isMac;

/** Runs the editor's undo (Mod-z) or redo (Mod-y, Cmd-Shift-z on macOS) keys: CodeMirror's history or a binding's. */
function runHistory(view: EditorView, redo: boolean): boolean {
  const event = new KeyboardEvent('keydown', {
    key: redo && !mac ? 'y' : 'z',
    code: redo && !mac ? 'KeyY' : 'KeyZ',
    ctrlKey: !mac,
    metaKey: mac,
    shiftKey: redo && mac,
  });
  return runScopeHandlers(view, event, 'editor');
}

let overridesInstalled = false;

/** Points both packages' undo and redo at runHistory. Their state is global to the page: done once. */
function installOverrides(): void {
  if (overridesInstalled) return;
  overridesInstalled = true;
  // Vim: its `u` and `Ctrl-r` actions call CodeMirror.commands.undo and redo when run; its
  // ex commands :undo and :redo kept the originals, so they are defined again.
  const vimHistory = (redo: boolean) => (cm: CodeMirror) => {
    // As the package's own runHistoryCommand: the cursor goes to the start of the change.
    if (cm.curOp) cm.curOp.$changeStart = undefined;
    runHistory(cm.cm6, redo);
    const start = cm.curOp?.$changeStart;
    if (start !== undefined && start !== null) cm.cm6.dispatch({ selection: { anchor: Math.min(start, cm.cm6.state.doc.length) } });
  };
  CodeMirror.commands.undo = vimHistory(false);
  CodeMirror.commands.redo = vimHistory(true);
  Vim.defineEx('undo', 'u', (cm: CodeMirror) => CodeMirror.commands.undo(cm));
  Vim.defineEx('redo', 'red', (cm: CodeMirror) => CodeMirror.commands.redo(cm));
  // Emacs: its key table and commands (lost to the bundler, see emacs-commands.ts), then the
  // undo and redo chords bound again to the editor's history.
  installEmacsCommands();
  const undo: Command = (view) => runHistory(view, false);
  const redo: Command = (view) => runHistory(view, true);
  EmacsHandler.bindKey('C-/|C-x u|S-C--|C-z', undo);
  EmacsHandler.bindKey('S-C-/|S-C-x u|C--|S-C-z', redo);
  // Emacs's handler for each view, for keeping its mark through a peer's change.
  const handleKeyboard = EmacsHandler.prototype.handleKeyboard;
  EmacsHandler.prototype.handleKeyboard = function (this: EmacsHandler, e: KeyboardEvent) {
    emacsHandlers.set(this.view, this);
    return handleKeyboard.call(this, e);
  };
}

// ---------------------------------------------------------------------------------------
// Keys: the completion list first, the read-only guard, and the mode's keys kept inside.

/** True while a key of a mode is being handled (set at the start of the keydown, cleared after it). */
let handlingKey = false;
/** The keydowns that got past the mode's handler (it did not take them). */
const pastTheMode = new WeakSet<Event>();

/** Before the mode's handler: the completion list's keys, and the start of the read-only guard. */
const beforeMode = Prec.highest(
  EditorView.domEventHandlers({
    keydown(event, view) {
      handlingKey = true;
      queueMicrotask(() => {
        handlingKey = false;
      });
      if (completionStatus(view.state) !== 'active' || event.ctrlKey || event.altKey || event.metaKey) return false;
      switch (event.key) {
        case 'Enter':
          return acceptCompletion(view);
        case 'ArrowDown':
          return moveCompletionSelection(true)(view);
        case 'ArrowUp':
          return moveCompletionSelection(false)(view);
        case 'PageDown':
          return moveCompletionSelection(true, 'page')(view);
        case 'PageUp':
          return moveCompletionSelection(false, 'page')(view);
        case 'Escape':
          closeCompletion(view);
          // Vim also leaves insert mode on the same key.
          return getCM(view) === null;
        default:
          return false;
      }
    },
  }),
);

/** Right after the mode's handler: a keydown that gets here was not taken by the mode. */
const afterMode = EditorView.domEventHandlers({
  keydown(event) {
    pastTheMode.add(event);
    return false;
  },
});

/** A key the mode took goes no further than the editor (Emacs; Vim stops its own). */
const keepTakenKeys = ViewPlugin.define((view) => {
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented && !pastTheMode.has(event)) event.stopPropagation();
  };
  view.dom.addEventListener('keydown', onKey);
  return { destroy: () => view.dom.removeEventListener('keydown', onKey) };
});

/** In a read-only editor, no change while a mode's key is handled. */
const readOnlyGuard = EditorState.transactionFilter.of((tr) => (handlingKey && tr.docChanged && tr.startState.readOnly ? [] : tr));

/** A change from outside: no user event, as a binding brings a peer's edit. */
function fromOutside(transactions: readonly Transaction[]): boolean {
  return transactions.every((tr) => !tr.docChanged || tr.annotation(Transaction.userEvent) === undefined);
}

// ---------------------------------------------------------------------------------------
// Vim: the mode line, the command line and a peer's changes.

interface ModeLineParts { mode: HTMLElement; pending: HTMLElement }
const modeLines = new WeakMap<EditorView, ModeLineParts>();
let modeLineIds = 0;

function modeName(e: { mode?: string; subMode?: string }): VimModeName {
  if (e.mode === 'insert') return 'insert';
  if (e.mode === 'replace') return 'replace';
  if (e.mode === 'visual') return e.subMode === 'linewise' ? 'visualLine' : e.subMode === 'blockwise' ? 'visualBlock' : 'visual';
  return 'normal';
}

function vimModeLine(texts: KeyBindingTexts): Extension {
  const id = `cm-ol-vimMode-${++modeLineIds}`;
  const panel = (view: EditorView): Panel => {
    const dom = document.createElement('div');
    dom.className = 'cm-ol-modeLine';
    dom.setAttribute('role', 'group');
    dom.setAttribute('aria-label', texts.modeLine);
    const mode = document.createElement('span');
    mode.id = id;
    mode.className = 'cm-ol-modeLine-mode';
    mode.textContent = texts.modes.normal;
    // The keys of a command being typed (`2d`): shown, not read out on every key.
    const pending = document.createElement('span');
    pending.className = 'cm-ol-modeLine-pending';
    pending.setAttribute('aria-hidden', 'true');
    dom.append(mode, pending);
    modeLines.set(view, { mode, pending });
    return { dom, top: false };
  };

  const plugin = ViewPlugin.define((view) => {
    const cm = getCM(view);
    if (!cm) return {};
    const announce = (text: string) =>
      queueMicrotask(() => {
        if (view.dom.isConnected) view.dispatch({ effects: EditorView.announce.of(text) });
      });
    const onMode = (e: { mode?: string; subMode?: string }) => {
      const text = texts.modes[modeName(e)];
      const parts = modeLines.get(view);
      if (parts && parts.mode.textContent !== text) {
        parts.mode.textContent = text;
        announce(text);
      }
    };
    const onKey = () => {
      const parts = modeLines.get(view);
      if (parts) parts.pending.textContent = cm.state.vim?.status ?? '';
    };
    const onDone = () => {
      const parts = modeLines.get(view);
      if (parts) parts.pending.textContent = '';
    };
    const onDialog = () => {
      const dialog = cm.state.dialog;
      if (!dialog) return;
      const input = dialog.querySelector('input');
      if (input) input.setAttribute('aria-label', texts.commandLine);
      else if (dialog.textContent) announce(dialog.textContent);
    };
    // A peer's change while in insert mode must not become part of what `.` repeats: the
    // package hands every change to its insert-mode recorder, so a change from outside, made
    // while no Vim command runs, reaches no change listener.
    const onChange = cm.onChange.bind(cm);
    cm.onChange = (update) => {
      const own = cm.curOp !== null && cm.curOp !== undefined;
      onChange(update);
      if (!own && fromOutside(update.transactions) && cm.curOp) cm.curOp.changeHandlers = [];
    };
    cm.on('vim-mode-change', onMode);
    cm.on('vim-keypress', onKey);
    cm.on('vim-command-done', onDone);
    cm.on('dialog', onDialog);
    return {
      destroy() {
        cm.off('vim-mode-change', onMode);
        cm.off('vim-keypress', onKey);
        cm.off('vim-command-done', onDone);
        cm.off('dialog', onDialog);
        cm.onChange = onChange;
      },
    };
  });

  return [
    showPanel.of(panel),
    plugin,
    EditorView.contentAttributes.of({ 'aria-describedby': id }),
    modeLineTheme,
  ];
}

const modeLineTheme = EditorView.baseTheme({
  '.cm-ol-modeLine': { display: 'flex', gap: '1em', padding: '0 10px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace', fontSize: '12px', lineHeight: '20px' },
  '.cm-ol-modeLine-mode': { fontWeight: '600' },
  // Vim's own panel (command line, messages): the editor's colours instead of its yellow and red.
  '.cm-vim-panel': { fontSize: '13px', lineHeight: '20px' },
  '.cm-vim-panel input': { color: 'inherit', font: 'inherit' },
  '.cm-vim-message': { color: 'inherit !important' },
});

// ---------------------------------------------------------------------------------------
// Emacs: the mark through a peer's change.

const emacsHandlers = new WeakMap<EditorView, EmacsHandler>();

/**
 * Emacs, with its mark kept through a peer's change: the package forgets the mark on every
 * change (emacsPlugin.update). It is read before the package's plugin updates, moved with the
 * text, and put back after it. The handler of each view is known from its first key.
 */
function emacsExtension(): Extension {
  const saved = new WeakMap<EditorView, number[]>();
  const before = ViewPlugin.define(() => ({
    update(u) {
      const handler = emacsHandlers.get(u.view);
      const mark = handler?.emacsMark();
      if (handler && mark && u.docChanged && fromOutside(u.transactions)) {
        const moved = handler.updateMark(mark, u.changes);
        if (moved) saved.set(u.view, moved);
      }
    },
  }));
  const after = ViewPlugin.define(() => ({
    update(u) {
      const mark = saved.get(u.view);
      if (!mark) return;
      saved.delete(u.view);
      emacsHandlers.get(u.view)?.setEmacsMark(mark);
    },
  }));
  return [before, emacs(), afterMode, after];
}

/**
 * The extension of the chosen mode, for the editor's key-bindings compartment, which comes
 * before every keymap (as both packages ask). Nothing for 'default'.
 */
export function keyBindingsExtension(settings: KeyBindingsSettings): Extension {
  if (settings.mode !== 'vim' && settings.mode !== 'emacs') return [];
  installOverrides();
  const mode = settings.mode === 'vim' ? [vim({ status: false }), afterMode, vimModeLine(settings.texts)] : emacsExtension();
  return [beforeMode, mode, keepTakenKeys, readOnlyGuard];
}

