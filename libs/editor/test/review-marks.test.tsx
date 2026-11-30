import { openSearchPanel, setSearchQuery, SearchQuery } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import { initI18n } from '@lib/i18n/bundled';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { LatexEditor, type LatexEditorProps, type RemoteCursorSource, type ReviewMark, type ReviewMarksSource } from '../src/index';
import { DELETION_PREVIEW_LENGTH, MAX_AUTHOR_LENGTH } from '../src/review-marks';

const i18n = initI18n('en', { document: null });
const LABEL = 'Source of main.tex';
// Line 1 is 0-27 ("first" 4-9), line 2 28-53 ("second" 30-36, "follows" 42-49), line 3 54-83.
const TEXT = 'The first sentence is here.\nA second line follows it.\nThe third line ends the file.';

/** A marks source the test drives by hand. */
function source(initial: readonly ReviewMark[]): ReviewMarksSource & { set(next: readonly ReviewMark[]): void; listeners: number; reads: number } {
  let marks = initial;
  let reads = 0;
  const listeners = new Set<() => void>();
  return {
    marks: () => {
      reads++;
      return marks;
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      marks = next;
      for (const l of [...listeners]) l();
    },
    get listeners() {
      return listeners.size;
    },
    get reads() {
      return reads;
    },
  };
}

const ADA = { author: 'Ada', color: '#d9480f' };
const BOB = { author: 'Bob', color: '#1c7ed6' };
const COMMENT: ReviewMark = { kind: 'comment', id: 'c1', from: 4, to: 9, ...ADA }; // "first"
const INSERT: ReviewMark = { kind: 'insert', id: 'i1', from: 30, to: 36, ...BOB }; // "second"
const DELETE: ReviewMark = { kind: 'delete', id: 'd1', from: 42, to: 42, text: 'quickly ', ...ADA }; // before "follows"

const unmounts: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const u of unmounts.splice(0)) await u();
});

type Props = Partial<LatexEditorProps>;

async function mount(props: Props = {}, size: { height: number } = { height: 300 }) {
  const full = (next: Props): LatexEditorProps => ({ diagnostics: [], theme: 'light', ariaLabel: LABEL, initialText: TEXT, ...props, ...next });
  const tree = (next: Props) => (
    <I18nextProvider i18n={i18n}>
      <div style={{ height: size.height, width: 600 }}>
        <LatexEditor {...full(next)} />
      </div>
    </I18nextProvider>
  );
  const screen = await render(tree({}));
  unmounts.push(() => screen.unmount());
  const dom = screen.container.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('no EditorView');
  return { screen, view, rerender: (next: Props) => screen.rerender(tree(next)) };
}

const all = (root: ParentNode, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)];
const comments = (root: ParentNode) => all(root, '.cm-review-comment');
const inserts = (root: ParentNode) => all(root, '.cm-review-insert');
const deletions = (root: ParentNode) => all(root, '.cm-review-deletion');
const addButton = (root: ParentNode) => root.querySelector<HTMLButtonElement>('.cm-review-addComment');
const announced = (view: EditorView) => view.dom.querySelector('.cm-announced')?.textContent ?? '';

async function press(keys: string) {
  await userEvent.keyboard(keys);
}
const NEXT = '{Control>}{Alt>}n{/Alt}{/Control}';
const PREVIOUS = '{Control>}{Alt>}p{/Alt}{/Control}';
const OPEN = '{Control>}{Alt>}o{/Alt}{/Control}';
const ADD = '{Control>}{Alt>}m{/Alt}{/Control}';

describe('review marks: drawing', () => {
  it('draws a comment, an insertion and a deletion, each told apart without color', async () => {
    // Every mark in the same color: the kinds must still differ.
    const same = { color: '#d9480f' };
    const { view } = await mount({ reviewMarks: source([{ ...COMMENT, ...same }, { ...INSERT, ...same }, { ...DELETE, ...same }]) });
    await vi.waitFor(() => expect(deletions(view.dom)).toHaveLength(1));
    const [comment] = comments(view.dom);
    const [insert] = inserts(view.dom);
    const [deletion] = deletions(view.dom);
    expect(comment?.textContent).toBe('first');
    expect(insert?.textContent).toBe('second');
    expect(deletion?.textContent).toBe('quickly');
    if (!comment || !insert || !deletion) return;
    const c = getComputedStyle(comment);
    const i = getComputedStyle(insert);
    const d = getComputedStyle(deletion.querySelector<HTMLElement>('.cm-review-deletionText') ?? deletion);
    expect(c.borderBottomStyle).toBe('dotted');
    expect(i.textDecorationLine).toContain('underline');
    expect(i.textDecorationStyle).toBe('solid');
    expect(d.textDecorationLine).toContain('line-through');
    // The comment has no underline of its own, the insertion no dotted line, the deletion neither.
    expect(c.textDecorationLine).not.toContain('underline');
    expect(i.borderBottomStyle).not.toBe('dotted');
  });

  it('keeps a deletion out of the document: not text, not selectable, hidden from assistive technology, the caret moves past it', async () => {
    const { view } = await mount({ reviewMarks: source([DELETE]) });
    await vi.waitFor(() => expect(deletions(view.dom)).toHaveLength(1));
    const [deletion] = deletions(view.dom);
    expect(view.state.doc.toString()).toBe(TEXT);
    expect(deletion?.getAttribute('contenteditable')).toBe('false');
    expect(deletion?.getAttribute('aria-hidden')).toBe('true');
    expect(getComputedStyle(deletion ?? document.body).userSelect).toBe('none');
    view.focus();
    view.dispatch({ selection: { anchor: 41 } });
    await press('{ArrowRight}{ArrowRight}');
    expect(view.state.selection.main.head).toBe(43);
    // Copying a range across it copies the document's text only.
    expect(view.state.sliceDoc(40, 50)).toBe(TEXT.slice(40, 50));
  });

  it('shows several deletions at one position in their order', async () => {
    const { view } = await mount({
      reviewMarks: source([
        { ...DELETE, id: 'd1', text: 'one ' },
        { ...DELETE, id: 'd2', text: 'two ', ...BOB },
        { ...DELETE, id: 'd3', text: 'three ' },
      ]),
    });
    await vi.waitFor(() => expect(deletions(view.dom)).toHaveLength(3));
    expect(deletions(view.dom).map((d) => d.textContent)).toEqual(['one', 'two', 'three']);
  });

  it('shows a deletion of only spaces or a line break', async () => {
    const { view } = await mount({ reviewMarks: source([{ ...DELETE, id: 'sp', text: ' ' }, { ...DELETE, id: 'nl', text: '\n' }]) });
    await vi.waitFor(() => expect(deletions(view.dom)).toHaveLength(2));
    expect(deletions(view.dom).map((d) => d.textContent)).toEqual(['␣', '↵']);
  });

  it('cuts a long deletion, and draws line breaks in it on the same line', async () => {
    const long = `${'a'.repeat(30)}\n${'b'.repeat(100)}`;
    const { view } = await mount({ reviewMarks: source([{ ...DELETE, text: long }]) });
    await vi.waitFor(() => expect(deletions(view.dom)).toHaveLength(1));
    const [deletion] = deletions(view.dom);
    const shown = deletion?.querySelector('.cm-review-deletionText')?.textContent ?? '';
    expect(Array.from(shown).length).toBeLessThanOrEqual(DELETION_PREVIEW_LENGTH + 1);
    expect(shown.endsWith('…')).toBe(true);
    expect(shown).not.toContain('\n');
    expect(shown).toContain('↵');
    expect(view.dom.querySelectorAll('.cm-line')).toHaveLength(3);
    // The widget is one line: its line breaks do not break the line it sits in.
    expect(deletion?.getClientRects()).toHaveLength(1);
    expect(deletion?.getBoundingClientRect().height ?? 0).toBeLessThan(view.defaultLineHeight * 1.5);
  });

  it('treats names and removed text as untrusted: text only, cut, hidden characters dropped', async () => {
    const { view } = await mount({
      reviewMarks: source([
        { ...DELETE, text: '<img src=x onerror="alert(1)">‮evil', author: `‮${'N'.repeat(500)}\u0007` },
        { kind: 'comment', id: 'bad-range', from: 70, to: 9999, ...ADA },
        { kind: 'comment', id: 'negative', from: -3, to: 2, ...ADA },
        { kind: 'unknown' as ReviewMark['kind'], id: 'x', from: 1, to: 3, ...ADA },
        { ...INSERT, color: 'red; background: url(x)' },
      ]),
    });
    await vi.waitFor(() => expect(deletions(view.dom)).toHaveLength(1));
    const [deletion] = deletions(view.dom);
    expect(deletion?.querySelector('img')).toBeNull();
    expect(deletion?.textContent).toContain('<img');
    expect(deletion?.textContent).not.toContain('‮');
    expect(comments(view.dom)).toHaveLength(0);
    const [insert] = inserts(view.dom);
    expect(insert?.getAttribute('style') ?? '').not.toContain('url');
    // The author, read out when the mark is reached, is cut and cleaned.
    view.focus();
    await press(NEXT);
    await press(NEXT);
    await vi.waitFor(() => expect(announced(view)).toContain('NNN'));
    expect(announced(view)).not.toContain('‮');
    expect(announced(view)).not.toContain('N'.repeat(MAX_AUTHOR_LENGTH + 1));
  });

  it('shows overlapping comments: the part two cover is drawn stronger', async () => {
    const { view } = await mount({
      reviewMarks: source([
        { kind: 'comment', id: 'a', from: 0, to: 15, ...ADA }, // "The first sente"
        { kind: 'comment', id: 'b', from: 10, to: 26, ...BOB }, // "sentence is here"
      ]),
    });
    await vi.waitFor(() => expect(comments(view.dom).length).toBeGreaterThanOrEqual(3));
    const overlap = all(view.dom, '.cm-review-comment-overlap');
    expect(overlap.map((o) => o.textContent).join('')).toBe('sente');
    expect(getComputedStyle(overlap[0] ?? document.body).backgroundColor).not.toBe(getComputedStyle(comments(view.dom)[0] ?? document.body).backgroundColor);
  });

  it('keeps the selection visible over a comment’s fill', async () => {
    const { view } = await mount({ reviewMarks: source([COMMENT, { ...INSERT, active: true }]) });
    await vi.waitFor(() => expect(comments(view.dom)).toHaveLength(1));
    view.dispatch({ selection: { anchor: 6, head: 33 } });
    await vi.waitFor(() => expect(all(view.dom, '.cm-review-selected').map((s) => s.textContent)).toEqual(['rst', 'sec']));
    const selected = all(view.dom, '.cm-review-selected')[0];
    expect(selected?.closest('.cm-review-comment')).not.toBeNull();
    expect(getComputedStyle(selected ?? document.body).backgroundColor).not.toBe(getComputedStyle(comments(view.dom)[0] ?? document.body).backgroundColor);
    view.dispatch({ selection: { anchor: 0 } });
    await vi.waitFor(() => expect(all(view.dom, '.cm-review-selected')).toHaveLength(0));
  });

  it('draws marks on right-to-left text', async () => {
    const rtl = 'שלום עולם וגם מרחב\nمرحبا بالعالم';
    const { view } = await mount({
      initialText: rtl,
      reviewMarks: source([
        { kind: 'comment', id: 'c', from: 0, to: 4, ...ADA },
        { kind: 'insert', id: 'i', from: 5, to: 9, ...BOB },
        { kind: 'delete', id: 'd', from: 22, to: 22, text: 'نص محذوف', ...ADA },
      ]),
    });
    await vi.waitFor(() => expect(deletions(view.dom)).toHaveLength(1));
    expect(comments(view.dom)[0]?.textContent).toBe('שלום');
    expect(inserts(view.dom)[0]?.textContent).toBe('עולם');
    expect(deletions(view.dom)[0]?.getAttribute('dir')).toBe('auto');
  });

  it('draws marks in a read-only editor and in the dark theme', async () => {
    const { view } = await mount({ readOnly: true, theme: 'dark', reviewMarks: source([COMMENT, INSERT, DELETE]) });
    await vi.waitFor(() => expect(deletions(view.dom)).toHaveLength(1));
    expect(comments(view.dom)).toHaveLength(1);
    expect(inserts(view.dom)).toHaveLength(1);
  });
});

describe('review marks: active mark', () => {
  it('draws the active mark stronger, with a ring', async () => {
    const { view } = await mount({ reviewMarks: source([COMMENT, { ...INSERT, active: true }]) });
    await vi.waitFor(() => expect(all(view.dom, '.cm-review-active')).toHaveLength(1));
    const [active] = all(view.dom, '.cm-review-active');
    expect(active?.textContent).toBe('second');
    const style = getComputedStyle(active ?? document.body);
    expect(style.outlineStyle).toBe('solid');
    expect(getComputedStyle(comments(view.dom)[0] ?? document.body).outlineStyle).toBe('none');
  });

  it('scrolls a newly active mark into view only when it is not visible, and never takes focus', async () => {
    const text = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\n');
    const at = (line: number) => text.split('\n').slice(0, line - 1).join('\n').length + 1;
    const far: ReviewMark = { kind: 'comment', id: 'far', from: at(250), to: at(250) + 4, ...ADA };
    const near: ReviewMark = { kind: 'comment', id: 'near', from: at(3), to: at(3) + 4, ...BOB };
    const s = source([far, near]);
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    const { view } = await mount({ initialText: text, reviewMarks: s });
    await vi.waitFor(() => expect(s.reads).toBeGreaterThan(0));
    expect(view.scrollDOM.scrollTop).toBe(0);
    s.set([far, { ...near, active: true }]);
    await vi.waitFor(() => expect(all(view.dom, '.cm-review-active')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(view.scrollDOM.scrollTop).toBe(0);
    s.set([{ ...far, active: true }, near]);
    await vi.waitFor(() => expect(view.scrollDOM.scrollTop).toBeGreaterThan(0));
    await vi.waitFor(() => expect(all(view.dom, '.cm-review-active')[0]?.textContent).toBe('line'));
    expect(document.activeElement).toBe(outside);
    // The same mark staying active does not scroll back after the user scrolled away.
    view.scrollDOM.scrollTop = 0;
    await new Promise((r) => setTimeout(r, 30));
    s.set([{ ...far, active: true }, near]);
    await new Promise((r) => setTimeout(r, 50));
    expect(view.scrollDOM.scrollTop).toBe(0);
    outside.remove();
  });
});

describe('review marks: keyboard and pointer', () => {
  it('goes to the next and the previous mark, says what it is, and selects it in the panel', async () => {
    const onSelectMark = vi.fn();
    const { view } = await mount({ reviewMarks: source([INSERT, COMMENT, DELETE]), onSelectMark });
    await vi.waitFor(() => expect(deletions(view.dom)).toHaveLength(1));
    view.focus();
    await press(NEXT);
    expect(view.state.selection.main.head).toBe(4);
    expect(onSelectMark).toHaveBeenLastCalledWith('c1');
    await vi.waitFor(() => expect(announced(view)).toBe('Comment by Ada, 1 of 3'));
    await press(NEXT);
    expect(view.state.selection.main.head).toBe(30);
    expect(onSelectMark).toHaveBeenLastCalledWith('i1');
    await vi.waitFor(() => expect(announced(view)).toBe('Suggested insertion by Bob, 2 of 3'));
    await press(NEXT);
    expect(view.state.selection.main.head).toBe(42);
    await vi.waitFor(() => expect(announced(view)).toBe('Suggested deletion by Ada. Removed text: quickly, 3 of 3'));
    // Wraps around.
    await press(NEXT);
    expect(onSelectMark).toHaveBeenLastCalledWith('c1');
    await press(PREVIOUS);
    expect(onSelectMark).toHaveBeenLastCalledWith('d1');
    await press(PREVIOUS);
    expect(onSelectMark).toHaveBeenLastCalledWith('i1');
    // Navigation is not an edit.
    expect(view.state.doc.toString()).toBe(TEXT);
  });

  it('says in words what a deletion of only spaces or line breaks removed', async () => {
    const { view } = await mount({
      reviewMarks: source([
        { ...DELETE, id: 'a', text: ' ' },
        { ...DELETE, id: 'b', text: '\n\n' },
        { ...DELETE, id: 'c', text: ' \t \n' },
      ]),
    });
    await vi.waitFor(() => expect(deletions(view.dom)).toHaveLength(3));
    view.focus();
    await press(NEXT);
    await vi.waitFor(() => expect(announced(view)).toBe('Suggested deletion by Ada. Removed text: a space, 1 of 3'));
    await press(NEXT);
    await vi.waitFor(() => expect(announced(view)).toBe('Suggested deletion by Ada. Removed text: 2 line breaks, 2 of 3'));
    await press(NEXT);
    await vi.waitFor(() => expect(announced(view)).toBe('Suggested deletion by Ada. Removed text: 3 spaces and a line break, 3 of 3'));
  });

  it('visits several deletions at one position one after another', async () => {
    const onSelectMark = vi.fn();
    const { view } = await mount({
      reviewMarks: source([
        { ...DELETE, id: 'd1', text: 'one ' },
        { ...DELETE, id: 'd2', text: 'two ' },
      ]),
      onSelectMark,
    });
    await vi.waitFor(() => expect(deletions(view.dom)).toHaveLength(2));
    view.focus();
    await press(NEXT);
    await press(NEXT);
    await press(PREVIOUS);
    expect(onSelectMark.mock.calls.map((c) => c[0])).toEqual(['d1', 'd2', 'd1']);
  });

  it('opens the mark at the cursor, and reveals a deletion’s full text', async () => {
    const onSelectMark = vi.fn();
    const long = `start ${'x'.repeat(200)} end`;
    const { view } = await mount({ reviewMarks: source([COMMENT, { ...DELETE, text: long }]), onSelectMark });
    await vi.waitFor(() => expect(deletions(view.dom)).toHaveLength(1));
    view.focus();
    view.dispatch({ selection: { anchor: 6 } });
    await press(OPEN);
    expect(onSelectMark).toHaveBeenLastCalledWith('c1');
    await vi.waitFor(() => expect(announced(view)).toBe('Comment by Ada, 1 of 2'));
    view.dispatch({ selection: { anchor: 42 } });
    await press(OPEN);
    expect(onSelectMark).toHaveBeenLastCalledWith('d1');
    const tip = await vi.waitFor(() => {
      const t = view.dom.querySelector<HTMLElement>('.cm-review-reveal');
      expect(t).not.toBeNull();
      return t;
    });
    expect(tip?.textContent).toContain(long);
    expect(tip?.textContent).toContain('Suggested deletion by Ada');
    // Moving on hides it.
    await press('{ArrowRight}');
    await vi.waitFor(() => expect(view.dom.querySelector('.cm-review-reveal')).toBeNull());
    view.dispatch({ selection: { anchor: 20 } });
    await press(OPEN);
    await vi.waitFor(() => expect(announced(view)).toBe('No comment or suggestion at the cursor.'));
  });

  it('says so when there are no marks', async () => {
    const { view } = await mount({ reviewMarks: source([]) });
    view.focus();
    await press(NEXT);
    await vi.waitFor(() => expect(announced(view)).toBe('No comments or suggestions in this file.'));
  });

  it('selects a mark when it is clicked, the innermost one when several cover the spot', async () => {
    const onSelectMark = vi.fn();
    const { view } = await mount({
      reviewMarks: source([{ kind: 'comment', id: 'outer', from: 28, to: 53, ...ADA }, INSERT, DELETE]),
      onSelectMark,
    });
    await vi.waitFor(() => expect(deletions(view.dom)).toHaveLength(1));
    const [insert] = inserts(view.dom);
    if (!insert) throw new Error('no insert');
    await userEvent.click(insert);
    expect(onSelectMark).toHaveBeenLastCalledWith('i1');
    const [deletion] = deletions(view.dom);
    if (!deletion) throw new Error('no deletion');
    await userEvent.click(deletion);
    expect(onSelectMark).toHaveBeenLastCalledWith('d1');
    expect(view.state.selection.main.head).toBe(42);
    const outerOnly = comments(view.dom).find((c) => c.textContent?.includes('follows'));
    if (!outerOnly) throw new Error('no outer comment segment');
    await userEvent.click(outerOnly);
    expect(onSelectMark).toHaveBeenLastCalledWith('outer');
  });

  it('works in a read-only editor: keyboard and pointer select marks', async () => {
    const onSelectMark = vi.fn();
    const { view } = await mount({ readOnly: true, reviewMarks: source([COMMENT]), onSelectMark });
    await vi.waitFor(() => expect(comments(view.dom)).toHaveLength(1));
    view.focus();
    await press(NEXT);
    expect(onSelectMark).toHaveBeenLastCalledWith('c1');
  });
});

describe('review marks: add a comment', () => {
  it('shows a control beside a non-empty selection, which does not cover it or move while it grows', async () => {
    const onAddComment = vi.fn();
    const { view } = await mount({ reviewMarks: source([]), onAddComment });
    view.focus();
    expect(addButton(view.dom)).toBeNull();
    view.dispatch({ selection: { anchor: 30, head: 36 } });
    const button = await vi.waitFor(() => {
      const b = addButton(view.dom);
      expect(b).not.toBeNull();
      return b;
    });
    if (!button) return;
    await vi.waitFor(() => expect(button.style.top).not.toBe(''));
    expect(button.getAttribute('aria-label')).toBe('Comment on the selection');
    expect(button.getAttribute('aria-keyshortcuts')).toBe('Control+Alt+M');
    const top = button.getBoundingClientRect().top;
    const rect = button.getBoundingClientRect();
    for (const r of view.dom.querySelectorAll('.cm-selectionBackground')) {
      const s = r.getBoundingClientRect();
      const overlaps = s.left < rect.right && rect.left < s.right && s.top < rect.bottom && rect.top < s.bottom;
      expect(overlaps).toBe(false);
    }
    // Extending the selection onto the next line keeps the control where it was.
    view.dispatch({ selection: { anchor: 30, head: 70 } });
    await new Promise((r) => setTimeout(r, 50));
    expect(addButton(view.dom)?.getBoundingClientRect().top).toBe(top);
    await userEvent.click(button);
    expect(onAddComment).toHaveBeenCalledWith({ from: 30, to: 70 });
    expect(view.state.selection.main.from).toBe(30);
    expect(view.state.selection.main.to).toBe(70);
    // An empty selection hides it.
    view.dispatch({ selection: { anchor: 5 } });
    await vi.waitFor(() => expect(addButton(view.dom)).toBeNull());
  });

  it('can be reached with the keyboard: Tab after turning off Tab indentation (Ctrl-m)', async () => {
    const onAddComment = vi.fn();
    const { view } = await mount({ reviewMarks: source([]), onAddComment });
    view.focus();
    view.dispatch({ selection: { anchor: 4, head: 9 } });
    await vi.waitFor(() => expect(addButton(view.dom)).not.toBeNull());
    await press('{Control>}m{/Control}');
    await press('{Tab}');
    expect(document.activeElement).toBe(addButton(view.dom));
    await press('{Enter}');
    expect(onAddComment).toHaveBeenCalledWith({ from: 4, to: 9 });
  });

  it('adds a comment from the keyboard shortcut, from a backwards selection too', async () => {
    const onAddComment = vi.fn();
    const { view } = await mount({ reviewMarks: source([]), onAddComment });
    view.focus();
    await press(ADD);
    expect(onAddComment).not.toHaveBeenCalled();
    view.dispatch({ selection: { anchor: 9, head: 4 } });
    await press(ADD);
    expect(onAddComment).toHaveBeenCalledWith({ from: 4, to: 9 });
    expect(view.state.doc.toString()).toBe(TEXT);
  });

  it('offers neither without onAddComment, nor in a read-only editor', async () => {
    const onAddComment = vi.fn();
    const a = await mount({ reviewMarks: source([COMMENT]) });
    a.view.focus();
    a.view.dispatch({ selection: { anchor: 0, head: 10 } });
    await press(ADD);
    await new Promise((r) => setTimeout(r, 30));
    expect(addButton(a.view.dom)).toBeNull();
    expect(a.view.state.doc.toString()).toBe(TEXT);
    await a.screen.unmount();

    const b = await mount({ reviewMarks: source([COMMENT]), onAddComment, readOnly: true });
    b.view.focus();
    b.view.dispatch({ selection: { anchor: 0, head: 10 } });
    await press(ADD);
    await new Promise((r) => setTimeout(r, 30));
    expect(addButton(b.view.dom)).toBeNull();
    expect(onAddComment).not.toHaveBeenCalled();
    // Marks are still drawn.
    expect(comments(b.view.dom)).toHaveLength(1);
    // And it comes back when the editor becomes editable.
    await b.rerender({ readOnly: false });
    b.view.dispatch({ selection: { anchor: 0, head: 10 } });
    await vi.waitFor(() => expect(addButton(b.view.dom)).not.toBeNull());
  });

  it('works without a marks source', async () => {
    const onAddComment = vi.fn();
    const { view } = await mount({ onAddComment });
    view.focus();
    view.dispatch({ selection: { anchor: 0, head: 3 } });
    await press(ADD);
    expect(onAddComment).toHaveBeenCalledWith({ from: 0, to: 3 });
  });
});

describe('review marks: updates', () => {
  it('redraws when the source changes, keeping the selection, scroll position and focus', async () => {
    const text = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\n');
    const s = source([]);
    const { view } = await mount({ initialText: text, reviewMarks: s });
    view.focus();
    const line = view.state.doc.line(150);
    view.dispatch({ selection: { anchor: line.from, head: line.from + 3 }, scrollIntoView: true });
    await vi.waitFor(() => expect(view.scrollDOM.scrollTop).toBeGreaterThan(0));
    const scrollTop = view.scrollDOM.scrollTop;
    s.set([{ kind: 'comment', id: 'c', from: line.from, to: line.to, ...ADA }]);
    await vi.waitFor(() => expect(comments(view.dom)).toHaveLength(1));
    s.set([{ kind: 'insert', id: 'i', from: line.from, to: line.to, ...ADA }]);
    await vi.waitFor(() => expect(inserts(view.dom)).toHaveLength(1));
    expect(comments(view.dom)).toHaveLength(0);
    expect(view.state.selection.main.from).toBe(line.from);
    expect(view.state.selection.main.to).toBe(line.from + 3);
    expect(view.scrollDOM.scrollTop).toBe(scrollTop);
    expect(view.hasFocus).toBe(true);
  });

  it('moves marks with the text until the source says otherwise', async () => {
    const { view } = await mount({ reviewMarks: source([COMMENT, DELETE]) });
    await vi.waitFor(() => expect(deletions(view.dom)).toHaveLength(1));
    view.dispatch({ changes: { from: 0, insert: '>> ' } });
    expect(comments(view.dom)[0]?.textContent).toBe('first');
    expect(view.state.doc.sliceString(45, 52)).toBe('follows');
    expect(view.state.doc.lineAt(45).text.indexOf('follows')).toBe(14);
    const line = deletions(view.dom)[0]?.closest('.cm-line');
    expect(line?.textContent).toBe('A second line quicklyfollows it.');
  });

  it('waits for an IME composition to end before redrawing', async () => {
    const s = source([]);
    const { view } = await mount({ reviewMarks: s });
    view.focus();
    // Chromium edits through an EditContext, which receives the composition events.
    const editContext: unknown = Reflect.get(view.contentDOM, 'editContext');
    const target = editContext instanceof EventTarget ? editContext : view.contentDOM;
    target.dispatchEvent(new Event('compositionstart'));
    await vi.waitFor(() => expect(view.compositionStarted).toBe(true));
    s.set([COMMENT]);
    await new Promise((r) => setTimeout(r, 50));
    expect(comments(view.dom)).toHaveLength(0);
    target.dispatchEvent(new Event('compositionend'));
    await vi.waitFor(() => expect(comments(view.dom)).toHaveLength(1));
  });

  it('unsubscribes when the editor goes, and when the source is replaced', async () => {
    const first = source([COMMENT]);
    const second = source([INSERT]);
    const { screen, view, rerender } = await mount({ reviewMarks: first });
    await vi.waitFor(() => expect(first.listeners).toBe(1));
    await rerender({ reviewMarks: second });
    await vi.waitFor(() => expect(second.listeners).toBe(1));
    expect(first.listeners).toBe(0);
    await vi.waitFor(() => expect(inserts(view.dom)).toHaveLength(1));
    expect(comments(view.dom)).toHaveLength(0);
    await screen.unmount();
    expect(second.listeners).toBe(0);
  });

  it('subscribes once across re-renders with new callbacks', async () => {
    const s = source([COMMENT]);
    const { rerender } = await mount({ reviewMarks: s, onSelectMark: () => undefined });
    await vi.waitFor(() => expect(s.reads).toBe(1));
    await rerender({ onSelectMark: () => undefined, onAddComment: () => undefined });
    await rerender({ onSelectMark: () => undefined, theme: 'dark' });
    await new Promise((r) => setTimeout(r, 30));
    expect(s.listeners).toBe(1);
  });

  it('stays fast with 2,000 marks: draws only what is in view', async () => {
    const lines = Array.from({ length: 4000 }, (_, i) => `Line ${i + 1} has a few words in it.`);
    const text = lines.join('\n');
    const marks: ReviewMark[] = [];
    let pos = 0;
    for (let i = 0; i < 4000; i += 2) {
      const kind = (['comment', 'insert', 'delete'] as const)[i % 3] ?? 'comment';
      const from = pos + 5;
      marks.push({ kind, id: `m${i}`, from, to: kind === 'delete' ? from : from + 4, text: kind === 'delete' ? 'gone ' : undefined, ...(i % 4 ? ADA : BOB) });
      pos += (lines[i]?.length ?? 0) + 1 + (lines[i + 1]?.length ?? 0) + 1;
    }
    const s = source(marks);
    const { view } = await mount({ initialText: text, reviewMarks: s }, { height: 400 });
    await vi.waitFor(() => expect(view.dom.querySelectorAll('[data-review-id], [data-review-ids]').length).toBeGreaterThan(0));
    const drawn = view.dom.querySelectorAll('[data-review-id], [data-review-ids]').length;
    expect(drawn).toBeLessThan(200);

    // One redraw: the source reports a change; time from the read to the decorations drawn.
    const times: number[] = [];
    for (let round = 0; round < 10; round++) {
      const next = marks.map((m, i) => (i === round ? { ...m, active: true } : m));
      const t0 = performance.now();
      s.set(next);
      await Promise.resolve();
      await Promise.resolve();
      times.push(performance.now() - t0);
    }
    // One keystroke with 2,000 marks to map.
    view.focus();
    const typing: number[] = [];
    for (let k = 0; k < 20; k++) {
      const t0 = performance.now();
      view.dispatch({ changes: { from: 3, insert: 'x' }, userEvent: 'input.type' });
      typing.push(performance.now() - t0);
    }
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
    console.info(`review marks, 2,000 marks: redraw median ${median(times).toFixed(2)} ms (max ${Math.max(...times).toFixed(2)}), keystroke median ${median(typing).toFixed(2)} ms (max ${Math.max(...typing).toFixed(2)})`);
    expect(median(times)).toBeLessThan(16);
    expect(median(typing)).toBeLessThan(16);
  });
});

describe('review marks: together with the rest', () => {
  it('coexists with remote cursors, diagnostics, search highlights and read-only mode', async () => {
    const cursors: RemoteCursorSource = {
      current: () => [{ id: 'r', name: 'Carol', color: '#2b8a3e', anchor: 31, head: 34 }],
      subscribe: () => () => undefined,
    };
    const { view } = await mount({
      readOnly: true,
      remoteCursors: cursors,
      diagnostics: [{ line: 2, severity: 'error', message: 'Undefined control sequence.' }],
      reviewMarks: source([COMMENT, INSERT, DELETE, { ...COMMENT, id: 'c2', from: 0, to: 3, active: true }]),
      onSelectMark: () => undefined,
      onAddComment: () => undefined,
    });
    openSearchPanel(view);
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'line' })) });
    await vi.waitFor(() => {
      expect(view.dom.querySelectorAll('.cm-searchMatch').length).toBeGreaterThan(0);
      expect(view.dom.querySelectorAll('.cm-remoteCaret')).toHaveLength(1);
      expect(view.dom.querySelectorAll('.cm-lintRange-error').length).toBeGreaterThan(0);
      expect(deletions(view.dom)).toHaveLength(1);
      expect(inserts(view.dom)).toHaveLength(1);
      expect(comments(view.dom)).toHaveLength(2);
      expect(all(view.dom, '.cm-review-active')).toHaveLength(1);
    });
    // The marks are drawn outside the others, so a comment's fill never hides the lint
    // underline, a search match or another person's selection.
    expect(inserts(view.dom)[0]?.querySelector('.cm-remoteSelection')).not.toBeNull();
    expect(inserts(view.dom)[0]?.querySelector('.cm-lintRange-error')).not.toBeNull();
    expect(view.state.doc.toString()).toBe(TEXT);
    // Read-only: no add-comment control even with a selection.
    view.dispatch({ selection: { anchor: 0, head: 9 } });
    await new Promise((r) => setTimeout(r, 30));
    expect(addButton(view.dom)).toBeNull();
  });
});
