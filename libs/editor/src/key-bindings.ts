import { EditorState, Prec, Transaction, type Extension } from '@codemirror/state';
import { EditorView, runScopeHandlers, showPanel, ViewPlugin, type Command, type Panel } from '@codemirror/view';
import { CodeMirror, getCM, Vim, vim } from '@replit/codemirror-vim';
import { emacs, EmacsHandler } from '@replit/codemirror-emacs';
import { installEmacsCommands } from './emacs-commands';

export type KeyBindings = 'default' | 'vim' | 'emacs';

type VimModeName = 'normal' | 'insert' | 'visual' | 'visualLine' | 'visualBlock' | 'replace';

export interface KeyBindingTexts {
  modeLine: string;
  commandLine: string;
  modes: Readonly<Record<VimModeName, string>>;
}

export interface KeyBindingsSettings { mode: KeyBindings; texts: KeyBindingTexts }

export const keyBindingCollisions: Readonly<Record<KeyBindings, readonly string[]>> = {
  default: [],
  vim: [],
  emacs: ['Mod-s', 'Mod-k', 'Mod-Shift-p'],
};

const mac = CodeMirror.isMac;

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

function installOverrides(): void {
  if (overridesInstalled) return;
  overridesInstalled = true;
  const vimHistory = (redo: boolean) => (cm: CodeMirror) => {
    if (cm.curOp) cm.curOp.$changeStart = undefined;
    runHistory(cm.cm6, redo);
    const start = cm.curOp?.$changeStart;
    if (start !== undefined && start !== null) cm.cm6.dispatch({ selection: { anchor: Math.min(start, cm.cm6.state.doc.length) } });
  };
  CodeMirror.commands.undo = vimHistory(false);
  CodeMirror.commands.redo = vimHistory(true);
  Vim.defineEx('undo', 'u', (cm: CodeMirror) => CodeMirror.commands.undo(cm));
  Vim.defineEx('redo', 'red', (cm: CodeMirror) => CodeMirror.commands.redo(cm));
  installEmacsCommands();
  const undo: Command = (view) => runHistory(view, false);
  const redo: Command = (view) => runHistory(view, true);
  EmacsHandler.bindKey('C-/|C-x u|S-C--|C-z', undo);
  EmacsHandler.bindKey('S-C-/|S-C-x u|C--|S-C-z', redo);
  const handleKeyboard = EmacsHandler.prototype.handleKeyboard;
  EmacsHandler.prototype.handleKeyboard = function (this: EmacsHandler, e: KeyboardEvent) {
    emacsHandlers.set(this.view, this);
    return handleKeyboard.call(this, e);
  };
}

let handlingKey = false;
const pastTheMode = new WeakSet<Event>();

const beforeMode = Prec.highest(
  EditorView.domEventHandlers({
    keydown() {
      handlingKey = true;
      queueMicrotask(() => {
        handlingKey = false;
      });
      return false;
    },
  }),
);

const afterMode = EditorView.domEventHandlers({
  keydown(event) {
    pastTheMode.add(event);
    return false;
  },
});

const keepTakenKeys = ViewPlugin.define((view) => {
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented && !pastTheMode.has(event)) event.stopPropagation();
  };
  view.dom.addEventListener('keydown', onKey);
  return { destroy: () => view.dom.removeEventListener('keydown', onKey) };
});

const readOnlyGuard = EditorState.transactionFilter.of((tr) => (handlingKey && tr.docChanged && tr.startState.readOnly ? [] : tr));

function fromOutside(transactions: readonly Transaction[]): boolean {
  return transactions.every((tr) => !tr.docChanged || tr.annotation(Transaction.userEvent) === undefined);
}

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
  '.cm-vim-panel': { fontSize: '13px', lineHeight: '20px' },
  '.cm-vim-panel input': { color: 'inherit', font: 'inherit' },
  '.cm-vim-message': { color: 'inherit !important' },
});

const emacsHandlers = new WeakMap<EditorView, EmacsHandler>();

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

export function keyBindingsExtension(settings: KeyBindingsSettings): Extension {
  if (settings.mode !== 'vim' && settings.mode !== 'emacs') return [];
  installOverrides();
  const mode = settings.mode === 'vim' ? [vim({ status: false }), afterMode, vimModeLine(settings.texts)] : emacsExtension();
  return [beforeMode, mode, keepTakenKeys, readOnlyGuard];
}
