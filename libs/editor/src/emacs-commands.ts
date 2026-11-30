import { historyField, selectGroupBackward, selectGroupForward, simplifySelection, undo as codeMirrorUndo } from '@codemirror/commands';
import { EditorSelection, type SelectionRange } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { EmacsHandler, emacsKeys } from '@replit/codemirror-emacs';

/*
 * The key table and the named commands of @replit/codemirror-emacs 6.1.0, set up again.
 *
 * The package sets them up at load time in calls marked `/*@__PURE__*\/`
 * (`EmacsHandler.bindKey(...)` for each entry of emacsKeys, and `EmacsHandler.addCommands({...})`),
 * and declares `"sideEffects": false`. A bundler that honours those annotations (Vite's, both
 * the dependency optimizer and the build) drops the calls, so in this app only plain typing
 * worked: C-f, C-k, C-y and every other key did nothing. The keys are bound again here from the
 * exported emacsKeys, and the named commands are written again after the package's source
 * (MIT, https://github.com/replit/codemirror-emacs, src/index.ts), with its kill ring, so the
 * behaviour is the package's. Differences, on purpose:
 * - exchangePointAndMark selects up to the last mark (the package computes the selection and
 *   drops it);
 * - yankRotate (M-y) needs CodeMirror's own history, as it undoes the last yank with it: with a
 *   binding's history it does nothing, instead of yanking twice;
 * - recenterTopBottom centres the cursor's line (the package cycles centre, top, bottom).
 * The package leaves insertstring, gotoline, findnext, findprevious and replace undefined
 * (their keys fall through to CodeMirror's), and so does this.
 */

/*
 * The commands below are adapted from @replit/codemirror-emacs 6.1.0, whose license asks that
 * this notice stay with them:
 *
 * MIT License
 *
 * Copyright (C) 2018-2021 by Marijn Haverbeke <marijnh@gmail.com> and others
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */

/** The kill ring, as the package keeps it: at most 30 texts. */
const killRing = {
  data: [] as string[],
  add(text: string) {
    if (text) this.data.push(text);
    if (this.data.length > 30) this.data.shift();
  },
  append(text: string) {
    const i = this.data.length - 1;
    const joined = (this.data[i] ?? '') + text;
    if (joined) this.data[Math.max(i, 0)] = joined;
  },
  get(): string {
    return this.data[this.data.length - 1] ?? '';
  },
  rotate(): string {
    const last = this.data.pop();
    if (last !== undefined) this.data.unshift(last);
    return this.get();
  },
};

type Exec = (handler: EmacsHandler, args?: unknown) => unknown;
type Spec = Exec | { exec: Exec; readOnly?: boolean; handlesCount?: boolean; keepLastCommand?: boolean };

const cursors = (ranges: readonly SelectionRange[]) => ranges.map((r) => EditorSelection.cursor(r.head));
const hasCount = (args: unknown): boolean => typeof args === 'object' && args !== null && Boolean((args as { count?: unknown }).count);

const commands: Record<string, Spec> = {
  unsetTransientMark(handler) {
    handler.setEmacsMark(null);
    return false;
  },
  markWord() {
    return undefined;
  },
  selectParagraph(handler) {
    const { view } = handler;
    const doc = view.state.doc;
    const startLine = doc.lineAt(view.state.selection.main.head);
    let start = -1;
    let end = -1;
    let line = startLine;
    while (/\S/.test(line.text) && line.from > 0) {
      start = line.from;
      line = doc.lineAt(line.from - 1);
    }
    if (start === -1) {
      while (!/\S/.test(line.text) && line.to < doc.length) {
        start = line.from;
        line = doc.lineAt(line.to + 1);
      }
    } else line = startLine;
    while (/\S/.test(line.text) && line.to < doc.length) {
      end = line.to;
      line = doc.lineAt(line.to + 1);
    }
    if (end === -1) end = startLine.to;
    view.dispatch({ selection: EditorSelection.create([EditorSelection.range(Math.max(start, 0), end)]) });
  },
  goOrSelect: {
    exec(handler, args) {
      if (!Array.isArray(args)) return;
      const command: unknown = handler.emacsMark() ? args[1] : args[0];
      if (typeof command === 'function') (command as (view: EditorView) => boolean)(handler.view);
    },
  },
  changeCase(handler, args) {
    const { view } = handler;
    const { dir, region } = (args ?? {}) as { dir?: number; region?: boolean };
    if (!region) {
      handler.clearSelection();
      selectGroupForward(view);
    }
    view.dispatch(
      view.state.changeByRange((range) => {
        const text = view.state.sliceDoc(range.from, range.to);
        const insert = dir === 1 ? text.toUpperCase() : text.toLowerCase();
        return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.cursor(range.from + insert.length) };
      }),
    );
  },
  centerSelection(handler) {
    handler.view.dispatch({ scrollIntoView: true });
  },
  recenterTopBottom(handler) {
    const { view } = handler;
    view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'center' }) });
  },
  selectRectangularRegion(handler) {
    const { view } = handler;
    const { ranges } = view.state.selection;
    const out: SelectionRange[] = [];
    const first = ranges[0];
    const last = ranges[ranges.length - 1];
    if (!first || !last) return;
    if (ranges.length > 1) out.push(EditorSelection.range(first.from, last.to));
    else {
      const doc = view.state.doc;
      let line = doc.lineAt(first.from);
      const endLine = doc.lineAt(first.to);
      const startColumn = first.from - line.from;
      const endColumn = first.to - endLine.from;
      while (line.from < endLine.to) {
        out.push(EditorSelection.range(Math.min(line.from + startColumn, line.to), Math.min(line.from + endColumn, line.to)));
        if (line.to + 1 >= doc.length) break;
        line = doc.lineAt(line.to + 1);
      }
    }
    if (out.length > 0) view.dispatch({ selection: EditorSelection.create(out) });
  },
  setMark: {
    exec(handler, args) {
      const { view } = handler;
      const { ranges } = view.state.selection;
      if (hasCount(args)) {
        const newMark = handler.selectionToEmacsMark();
        const mark = handler.popEmacsMark();
        if (mark) {
          view.dispatch({ selection: EditorSelection.create(mark.map((p) => EditorSelection.cursor(p))) });
          handler.$emacsMarkRing.unshift(newMark);
        }
        return;
      }
      const mark = handler.emacsMark();
      const empty = ranges.every((r) => r.empty);
      if (mark || !empty) {
        handler.clearSelection();
        if (mark) handler.pushEmacsMark(null);
        return;
      }
      const heads = ranges.map((r) => r.head);
      handler.pushEmacsMark(heads);
      handler.setEmacsMark(heads);
    },
    readOnly: true,
    handlesCount: true,
  },
  exchangePointAndMark: {
    exec(handler, args) {
      const { view } = handler;
      const { selection } = view.state;
      const empty = selection.ranges.every((r) => r.empty);
      if (!hasCount(args) && !empty) {
        view.dispatch({ selection: EditorSelection.create(selection.ranges.map((r) => EditorSelection.range(r.head, r.anchor)), selection.mainIndex) });
        return;
      }
      const ring = handler.$emacsMarkRing;
      const lastMark = ring[ring.length - 1];
      if (!lastMark) return;
      if (hasCount(args)) {
        ring[ring.length - 1] = handler.selectionToEmacsMark();
        handler.clearSelection();
        view.dispatch({ selection: EditorSelection.create(lastMark.map((p) => EditorSelection.cursor(p)), 0) });
        return;
      }
      const n = Math.min(lastMark.length, selection.ranges.length);
      const out: SelectionRange[] = [];
      for (let i = 0; i < n; i++) out.push(EditorSelection.range(selection.ranges[i]?.head ?? 0, lastMark[i] ?? 0));
      if (out.length > 0) view.dispatch({ selection: EditorSelection.create(out) });
    },
    readOnly: true,
    handlesCount: true,
  },
  killWord: {
    exec(handler, dir) {
      const { view } = handler;
      view.dispatch({ selection: EditorSelection.create(cursors(view.state.selection.ranges), view.state.selection.mainIndex) });
      if (dir === 'left') selectGroupBackward(view);
      else selectGroupForward(view);
      for (const r of view.state.selection.ranges) killRing.add(view.state.sliceDoc(r.from, r.to));
      view.dispatch(view.state.replaceSelection(''));
    },
  },
  killLine: {
    exec(handler) {
      handler.pushEmacsMark(null);
      handler.clearSelection();
      const { view } = handler;
      const { state } = view;
      const text: string[] = [];
      const changes = state.selection.ranges.map((range) => {
        const from = range.head;
        let to = state.doc.lineAt(from).to;
        const rest = state.sliceDoc(from, to);
        // Only white space after the cursor: the line break goes too.
        if (/^\s*$/.test(rest) && to < state.doc.length) {
          to += 1;
          text.push(`${rest}\n`);
        } else text.push(rest);
        return { from, to, insert: '' };
      });
      if (handler.$data.lastCommand === 'killLine') killRing.append(text.join('\n'));
      else killRing.add(text.join('\n'));
      handler.$data.lastCommand = 'killLine';
      view.dispatch({ changes });
    },
    keepLastCommand: true,
  },
  yank: {
    exec(handler) {
      handler.onPaste(killRing.get());
      handler.$data.lastCommand = 'yank';
    },
    keepLastCommand: true,
  },
  yankRotate: {
    exec(handler) {
      if (handler.$data.lastCommand !== 'yank') return;
      if (handler.view.state.field(historyField, false) === undefined) return;
      codeMirrorUndo(handler.view);
      handler.$emacsMarkRing.pop();
      handler.onPaste(killRing.rotate());
      handler.$data.lastCommand = 'yank';
    },
    keepLastCommand: true,
  },
  killRegion: {
    exec(handler) {
      killRing.add(handler.getCopyText());
      handler.view.dispatch(handler.view.state.replaceSelection(''));
      handler.setEmacsMark(null);
    },
  },
  killRingSave: {
    exec(handler) {
      const text = handler.getCopyText();
      killRing.add(text);
      handler.clearSelection();
      void navigator.clipboard?.writeText(text).catch(() => undefined);
    },
    readOnly: true,
  },
  keyboardQuit(handler) {
    const { view } = handler;
    const { selection } = view.state;
    if (selection.ranges.length > 1 && selection.ranges.some((r) => !r.empty)) {
      view.dispatch({ selection: EditorSelection.create(cursors(selection.ranges), selection.mainIndex) });
    } else simplifySelection(view);
    handler.setEmacsMark(null);
    handler.$data.count = null;
  },
  focusCommandLine() {
    // The package has no minibuffer (its showCommandLine is a stub): M-x does nothing.
    return undefined;
  },
};

let installed = false;

/** Binds the package's keys and defines its named commands, once per page. */
export function installEmacsCommands(): void {
  if (installed) return;
  installed = true;
  for (const [keys, command] of Object.entries(emacsKeys)) EmacsHandler.bindKey(keys, command);
  EmacsHandler.addCommands(commands);
}
