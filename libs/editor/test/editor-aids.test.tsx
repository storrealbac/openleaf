import { undo } from '@codemirror/commands';
import { completionStatus, startCompletion } from '@codemirror/autocomplete';
import type { Transaction } from '@codemirror/state';
import { Annotation, EditorSelection, EditorState, StateEffect, type Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { CompletionSource, RemoteCursorSource, ReviewMarksSource } from '../src/index';
import { frames, mount, viewOf } from './mount';

function lines(count: number, long = false): string {
  const tail = long ? ' and a long tail of prose that goes on well past the right edge of a narrow editor, as source paragraphs do' : '';
  return Array.from({ length: count }, (_, i) => `line ${i + 1}${tail}`).join('\n');
}

/** The number of the first line whose top is at or below the top of the visible area. */
function topLine(view: EditorView): number {
  const block = view.lineBlockAtHeight(view.scrollDOM.scrollTop - view.documentPadding.top + 1);
  return view.state.doc.lineAt(block.from).number;
}

const fontSizeOf = (view: EditorView) => getComputedStyle(view.dom).fontSize;

describe('fontSize', () => {
  it('changes the text size in place, keeping the text at the top of the view', async () => {
    const { view, rerender, screen } = await mount({ initialText: lines(400) });
    expect(fontSizeOf(view)).toBe('14px');
    view.dispatch({ selection: { anchor: view.state.doc.line(200).from }, effects: EditorView.scrollIntoView(view.state.doc.line(150).from, { y: 'start' }) });
    await frames();
    const before = topLine(view);
    expect(before).toBeGreaterThan(100);
    await rerender({ fontSize: 28 });
    await frames();
    expect(viewOf(screen.container)).toBe(view);
    expect(fontSizeOf(view)).toBe('28px');
    expect(Math.abs(topLine(view) - before)).toBeLessThanOrEqual(1);
    expect(view.state.selection.main.head).toBe(view.state.doc.line(200).from);
    await rerender({ fontSize: 10 });
    await frames();
    expect(fontSizeOf(view)).toBe('10px');
    expect(Math.abs(topLine(view) - before)).toBeLessThanOrEqual(1);
  });

  it.each([
    [2, '8px'],
    [100, '48px'],
    [Number.NaN, '14px'],
    [Number.POSITIVE_INFINITY, '14px'],
    [16.5, '16.5px'],
  ])('fontSize %s gives %s', async (size, expected) => {
    const { view } = await mount({ initialText: 'x', fontSize: size });
    expect(fontSizeOf(view)).toBe(expected);
  });
});

describe('lineWrapping', () => {
  it('wraps long lines by default, and scrolls sideways without it, in place', async () => {
    const { view, rerender, screen } = await mount({ initialText: lines(300, true) }, { height: 300, width: 400 });
    expect(view.contentDOM.classList.contains('cm-lineWrapping')).toBe(true);
    expect(view.scrollDOM.scrollWidth).toBeLessThanOrEqual(view.scrollDOM.clientWidth);
    view.dispatch({ selection: { anchor: view.state.doc.line(120).from + 3 }, effects: EditorView.scrollIntoView(view.state.doc.line(100).from, { y: 'start' }) });
    await frames();
    const before = topLine(view);
    await rerender({ lineWrapping: false });
    await frames();
    expect(viewOf(screen.container)).toBe(view);
    expect(view.contentDOM.classList.contains('cm-lineWrapping')).toBe(false);
    expect(view.scrollDOM.scrollWidth).toBeGreaterThan(view.scrollDOM.clientWidth);
    expect(Math.abs(topLine(view) - before)).toBeLessThanOrEqual(1);
    expect(view.state.selection.main.head).toBe(view.state.doc.line(120).from + 3);
    await rerender({ lineWrapping: true });
    await frames();
    expect(view.contentDOM.classList.contains('cm-lineWrapping')).toBe(true);
    expect(Math.abs(topLine(view) - before)).toBeLessThanOrEqual(1);
  });
});

describe('a large size with everything drawn', () => {
  const cursors: RemoteCursorSource = {
    current: () => [{ id: 'ada', name: 'Ada Lovelace', color: '#d9480f', anchor: 20, head: 20 }],
    subscribe: () => () => undefined,
  };
  const marks: ReviewMarksSource = {
    marks: () => [{ kind: 'comment', id: 'c1', from: 14, to: 20, author: 'Bob', color: '#1c7ed6' }],
    onChange: () => () => undefined,
  };

  it.each([true, false])('keeps the gutter, the review strip, the labels and the reveal ring in line (wrapping %s)', async (lineWrapping) => {
    const { view, api, screen } = await mount(
      { initialText: lines(40, true), fontSize: 32, lineWrapping, remoteCursors: cursors, reviewMarks: marks, onAddComment: () => undefined, testRevealDurationMs: Number.POSITIVE_INFINITY },
      { height: 400, width: 500 },
    );
    await vi.waitFor(() => expect(screen.container.querySelector('.cm-remoteCaretLabel')).not.toBeNull());
    api().reveal(2);
    await frames();
    // The gutter: each line number level with its line.
    for (const n of [1, 2, 3]) {
      const line = view.lineBlockAt(view.state.doc.line(n).from);
      const number = [...screen.container.querySelectorAll<HTMLElement>('.cm-lineNumbers .cm-gutterElement')].find((e) => e.textContent === String(n));
      expect(number).toBeDefined();
      const top = (number?.getBoundingClientRect().top ?? 0) - view.documentTop;
      expect(Math.abs(top - line.top)).toBeLessThan(2);
      expect(Math.abs((number?.getBoundingClientRect().height ?? 0) - line.height)).toBeLessThan(2);
    }
    // The review strip stays free at the end of the lines.
    expect(getComputedStyle(view.contentDOM).paddingRight).toBe('32px');
    // The remote caret is as tall as the text; its label keeps its own small size.
    const caret = screen.container.querySelector<HTMLElement>('.cm-remoteCaret');
    expect(caret?.getBoundingClientRect().height ?? 0).toBeGreaterThan(32);
    const label = screen.container.querySelector<HTMLElement>('.cm-remoteCaretLabel');
    expect(getComputedStyle(label ?? document.body).fontSize).toBe('11px');
    // The reveal ring covers the whole revealed line.
    const ring = screen.container.querySelector<HTMLElement>('.cm-revealedLine');
    const line2 = view.lineBlockAt(view.state.doc.line(2).from);
    expect(Math.abs((ring?.getBoundingClientRect().height ?? 0) - line2.height)).toBeLessThan(2);
    expect(getComputedStyle(ring ?? document.body).outlineStyle).toBe('solid');
  });
});

/** Records the transactions that change the text, as a binding sees them. */
function recorder(): { extension: Extension; seen: Transaction[] } {
  const seen: Transaction[] = [];
  return { seen, extension: EditorState.transactionExtender.of((tr) => (tr.docChanged && seen.push(tr), null)) };
}

describe('EditorApi.insert', () => {
  it('inserts at the cursor, replacing the selection, as the user’s input but not as typing', async () => {
    const r = recorder();
    const { view, api } = await mount({ initialText: 'a b c' });
    view.dispatch({ selection: { anchor: 2, head: 3 } });
    view.dispatch({ effects: StateEffect.appendConfig.of(r.extension) });
    api().insert('\\alpha');
    expect(view.state.doc.toString()).toBe('a \\alpha c');
    expect(view.state.selection.main.head).toBe(8);
    expect(r.seen).toHaveLength(1);
    // The user's input, but not typing: typing would open the completion list.
    expect(r.seen[0]?.isUserEvent('input')).toBe(true);
    expect(r.seen[0]?.isUserEvent('input.type')).toBe(false);
  });

  it('never opens a completion list, and closes one that is open', async () => {
    const completion: CompletionSource = { labels: () => [{ label: 'sec:intro' }], citations: () => [], files: () => [] };
    const { view, api } = await mount({ initialText: 'x ', completion });
    view.dispatch({ selection: { anchor: 2 } });
    view.focus();
    api().insert('\\alpha');
    await new Promise((r) => setTimeout(r, 200));
    expect(completionStatus(view.state)).toBeNull();
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '\\ref{}' }, selection: { anchor: 5 } });
    startCompletion(view);
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    api().insert('\\beta');
    await new Promise((r) => setTimeout(r, 200));
    expect(completionStatus(view.state)).toBeNull();
  });

  it('is the user’s edit for a collaboration binding, recorded and tracked as typing is', async () => {
    // As @lib/collab-yjs's binding decides: every change that does not come from the shared
    // text (its own annotation) is the user's, written to the shared text and, while track
    // changes is on, recorded as a suggestion.
    const fromShared = Annotation.define<true>();
    const written: { text: string; tracked: boolean }[] = [];
    const binding = ViewPlugin.define((view) => {
      queueMicrotask(() => view.dispatch({ changes: { from: 0, insert: 'x = ' }, annotations: fromShared.of(true) }));
      return {
        update(u: ViewUpdate) {
          if (!u.docChanged || u.transactions[0]?.annotation(fromShared)) return;
          u.changes.iterChanges((_a, _b, _c, _d, inserted) => written.push({ text: inserted.toString(), tracked: !u.startState.readOnly }));
        },
      };
    });
    const { view, api, textbox } = await mount({ binding });
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe('x = '));
    await textbox.click();
    view.dispatch({ selection: { anchor: 4 } });
    await userEvent.keyboard('y');
    api().insert('\\frac{}{}', { cursorOffset: 6 });
    expect(written).toEqual([
      { text: 'y', tracked: true },
      { text: '\\frac{}{}', tracked: true },
    ]);
  });

  it('places the cursor cursorOffset characters into the text, clamped', async () => {
    const { view, api } = await mount({ initialText: 'x = ' });
    view.dispatch({ selection: { anchor: 4 } });
    api().insert('\\frac{}{}', { cursorOffset: 6 });
    expect(view.state.doc.toString()).toBe('x = \\frac{}{}');
    expect(view.state.selection.main.head).toBe(10);
    api().insert('[]', { cursorOffset: -5 });
    expect(view.state.selection.main.head).toBe(10);
    api().insert('()', { cursorOffset: 99 });
    expect(view.state.selection.main.head).toBe(12);
    api().insert('|', { cursorOffset: Number.NaN });
    expect(view.state.selection.main.head).toBe(13);
  });

  it('is one undo step of its own', async () => {
    const { view, api, textbox } = await mount({ initialText: '' });
    await textbox.click();
    await userEvent.keyboard('ab');
    api().insert('\\beta');
    await userEvent.keyboard('c');
    expect(view.state.doc.toString()).toBe('ab\\betac');
    undo(view);
    undo(view);
    expect(view.state.doc.toString()).toBe('ab');
    undo(view);
    expect(view.state.doc.toString()).toBe('');
  });

  it('inserts at every cursor', async () => {
    const { view, api } = await mount({ initialText: 'a\nb' });
    view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(3)]) });
    api().insert('{}', { cursorOffset: 1 });
    expect(view.state.doc.toString()).toBe('a{}\nb{}');
    expect(view.state.selection.ranges.map((r) => r.head)).toEqual([2, 6]);
  });

  it('does nothing in a read-only editor', async () => {
    const { view, api, rerender } = await mount({ initialText: 'fixed', readOnly: true });
    api().insert('X');
    expect(view.state.doc.toString()).toBe('fixed');
    await rerender({ readOnly: false });
    api().insert('X');
    expect(view.state.doc.toString()).toBe('Xfixed');
  });

  it('does nothing in a read-only editor with a binding, whose peers’ changes still arrive', async () => {
    const bound = await mount({ binding: ViewPlugin.define(() => ({})), readOnly: true });
    bound.view.dispatch({ changes: { from: 0, insert: 'peer' } });
    bound.api().insert('X');
    expect(bound.view.state.doc.toString()).toBe('peer');
  });
});
