import { completionStatus, currentCompletions, startCompletion } from '@codemirror/autocomplete';
import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { CompletionSource, RemoteCursor, RemoteCursorSource, ReviewMark, ReviewMarksSource } from '../src/index';
import { frames, mount } from './mount';
import { marksAre, afterPause, standInSource } from './spelling-source';
import { at, cursor, drawnText, isHidden } from './visual-helpers';
import { standInMath } from './visual-docs';

/*
 * The visual mode beside the editor's other features (Task 2, Step 4): review marks and
 * comments, collaborators' cursors, completion, spell check, diagnostics, the revealed line,
 * and Vim and Emacs motions. The rule: nothing drawn here hides any of them.
 */

function marks(list: readonly ReviewMark[]): ReviewMarksSource {
  return { marks: () => list, onChange: () => () => undefined };
}

function cursors(list: readonly RemoteCursor[]): RemoteCursorSource & { set(next: RemoteCursor[]): void } {
  let current = list;
  const listeners = new Set<() => void>();
  return {
    current: () => current,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    set(next) {
      current = next;
      for (const l of listeners) l();
    },
  };
}

async function visual(text: string, props: Parameters<typeof mount>[0] = {}) {
  const m = await mount({ initialText: text, mode: 'visual', ...props });
  await cursor(m.view, m.view.state.doc.length);
  await frames();
  return m;
}

const HEADING = '\\section{Results and more}\nz';

describe('review marks and comments', () => {
  it('a tracked deletion inside a heading’s title: the heading stays drawn and the deletion shows', async () => {
    const pos = HEADING.indexOf('and');
    const { view } = await visual(HEADING, { reviewMarks: marks([{ kind: 'delete', id: 'd', from: pos, to: pos, text: 'old ', author: 'Ada', color: '#d9480f' }]) });
    await expect.poll(() => view.contentDOM.querySelector('.cm-review-deletion') !== null).toBe(true);
    expect(isHidden(view, 0, 9)).toBe(true);
    // The mark shows a preview of the removed text, without the space at its end.
    expect(view.contentDOM.querySelector('.cm-review-deletion')?.textContent).toBe('old');
  });

  it('a tracked deletion inside the hidden markup of a heading shows the heading as source', async () => {
    const pos = HEADING.indexOf('section');
    const { view } = await visual(HEADING, { reviewMarks: marks([{ kind: 'delete', id: 'd', from: pos, to: pos, text: 'sub', author: 'Ada', color: '#d9480f' }]) });
    await expect.poll(() => view.contentDOM.querySelector('.cm-review-deletion') !== null).toBe(true);
    expect(isHidden(view, 0, 9)).toBe(false);
    // The removed "sub" is drawn inside the command's name, so the source reads \ + sub + section{…}.
    expect(drawnText(view)).toContain('section{Results and more}');
  });

  it('a tracked insertion of markup (\\textbf{ and }) is shown as source until accepted', async () => {
    const text = 'a \\textbf{word} b\nz';
    const from = text.indexOf('\\textbf');
    const { view } = await visual(text, {
      reviewMarks: marks([
        { kind: 'insert', id: 'i1', from, to: from + 8, author: 'Ada', color: '#d9480f' },
        { kind: 'insert', id: 'i2', from: from + 12, to: from + 13, author: 'Ada', color: '#d9480f' },
      ]),
    });
    await expect.poll(() => view.contentDOM.querySelectorAll('.cm-review-insert').length).toBe(2);
    expect(drawnText(view)).toContain('\\textbf{word}');
  });

  it('a comment across a formula shows the formula as source, with the comment on it', async () => {
    const text = 'see $x + y$ here\nz';
    const from = text.indexOf('see');
    const to = text.indexOf('here') + 4;
    const { view } = await visual(text, { math: standInMath().loader, reviewMarks: marks([{ kind: 'comment', id: 'c', from, to, author: 'Ada', color: '#d9480f' }]) });
    await expect.poll(() => view.contentDOM.querySelector('.cm-review-comment') !== null).toBe(true);
    await frames();
    expect(drawnText(view)).toContain('$x + y$');
    expect(view.contentDOM.querySelector('.typeset')).toBeNull();
    expect([...view.contentDOM.querySelectorAll('.cm-review-comment')].map((e) => e.textContent).join('')).toBe('see $x + y$ here');
  });

  it('a comment on the visible words of bold text leaves it drawn, the comment on the words', async () => {
    const text = 'a \\textbf{bold words} b\nz';
    const from = text.indexOf('bold');
    const { view } = await visual(text, { reviewMarks: marks([{ kind: 'comment', id: 'c', from, to: from + 4, author: 'Ada', color: '#d9480f' }]) });
    await expect.poll(() => view.contentDOM.querySelector('.cm-review-comment')?.textContent).toBe('bold');
    expect(isHidden(view, text.indexOf('\\textbf'), from)).toBe(true);
  });

  it('shows source in a read-only editor too, for a mark on hidden markup', async () => {
    const pos = HEADING.indexOf('{');
    const { view } = await visual(HEADING, { readOnly: true, reviewMarks: marks([{ kind: 'comment', id: 'c', from: pos, to: pos + 3, author: 'Ada', color: '#d9480f' }]) });
    await expect.poll(() => drawnText(view)).toContain('\\section{');
  });
});

describe('collaborators’ cursors', () => {
  it('never shows a construct’s source, and are drawn at the nearer visible edge of hidden markup', async () => {
    const text = 'start \\textbf{bold} end\nz';
    const inside = text.indexOf('textbf') + 2; // inside the hidden `\textbf{`
    const source = cursors([{ id: '1', name: 'Ada', color: '#d9480f', anchor: inside, head: inside }]);
    const { view } = await visual(text, { remoteCursors: source });
    await expect.poll(() => view.contentDOM.querySelector('.cm-remoteCaret') !== null).toBe(true);
    expect(isHidden(view, text.indexOf('\\textbf'), text.indexOf('bold'))).toBe(true);
    // Drawn just before the hidden markup (the nearer edge), so it is seen.
    const caret = view.contentDOM.querySelector('.cm-remoteCaret');
    expect(view.posAtDOM(caret as Node)).toBe(text.indexOf('\\textbf'));
    // A caret in visible text stays where it is; a move does not move this user's cursor.
    source.set([{ id: '1', name: 'Ada', color: '#d9480f', anchor: text.indexOf('end'), head: text.indexOf('end') }]);
    await expect.poll(() => view.posAtDOM(view.contentDOM.querySelector('.cm-remoteCaret') as Node)).toBe(text.indexOf('end'));
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
  });

  it('a caret inside a formula is drawn beside it, and the formula stays typeset', async () => {
    const text = 'a $x+y$ b\nz';
    const math = standInMath();
    const source = cursors([{ id: '1', name: 'Ada', color: '#d9480f', anchor: 4, head: 4 }]);
    const { view } = await visual(text, { remoteCursors: source, math: math.loader });
    await expect.poll(() => view.contentDOM.querySelector('.typeset') !== null).toBe(true);
    expect(view.contentDOM.querySelector('.cm-remoteCaret')).not.toBeNull();
  });
});

describe('completion', () => {
  const completion: CompletionSource = {
    labels: () => [{ label: 'sec:intro' }],
    citations: () => [{ label: 'knuth84' }],
    files: () => [],
  };

  it('opens inside \\cite{} and \\ref{} (the cursor there shows the source)', async () => {
    const { view, textbox } = await visual('See \\cite{} and \\ref{x}.\nz', { completion });
    await textbox.click();
    await cursor(view, at(view, '\\cite{') + 6);
    expect(drawnText(view)).toContain('\\cite{}');
    startCompletion(view);
    await expect.poll(() => completionStatus(view.state)).toBe('active');
    expect(currentCompletions(view.state).map((c) => c.label)).toContain('knuth84');
    // CodeMirror ignores Enter for 75 ms after a list opens (interactionDelay).
    await new Promise((r) => setTimeout(r, 120));
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.toString()).toContain('\\cite{knuth84}');
    await cursor(view, at(view, '\\ref{') + 5);
    startCompletion(view);
    await expect.poll(() => currentCompletions(view.state).map((c) => c.label)).toContain('sec:intro');
  });

  it('opens while typing \\cite{ in visual mode', async () => {
    const { view, textbox } = await visual('Text \nz', { completion });
    await textbox.click();
    await cursor(view, 5);
    await userEvent.keyboard('\\cite{{');
    await expect.poll(() => currentCompletions(view.state).map((c) => c.label)).toContain('knuth84');
  });
});

describe('spell check', () => {
  it('marks a misspelling in drawn text (a heading, bold text) where it is seen', async () => {
    const s = standInSource(['teh', 'wrod']);
    const { view } = await visual('\\section{About teh results}\nSome \\textbf{wrod} here.\nz', { spelling: s.source });
    await afterPause();
    await marksAre(view.contentDOM, ['teh', 'wrod']);
    expect(isHidden(view, 0, 9)).toBe(true);
  });
});

describe('diagnostics and the revealed line', () => {
  it('a diagnostic on a line with hidden markup shows that markup, so its underline is whole', async () => {
    const { view } = await visual('a\n\\section{Title}\nz', { diagnostics: [{ line: 2, severity: 'error', message: 'Bad' }] });
    await expect.poll(() => drawnText(view)).toContain('\\section{Title}');
    expect(view.contentDOM.querySelector('.cm-lintRange')).not.toBeNull();
  });

  it('a diagnostic next to drawn markup leaves it drawn', async () => {
    const { view } = await visual('a \\textbf{b}\nplain\nz', { diagnostics: [{ line: 2, severity: 'warning', message: 'W' }] });
    await expect.poll(() => view.contentDOM.querySelector('.cm-lintRange') !== null).toBe(true);
    expect(isHidden(view, 2, 10)).toBe(true);
  });

  it('the revealed line’s ring is drawn on a line whose markup would be a hidden block', async () => {
    const { view, api } = await visual('\\begin{figure}\nInside\n\\end{figure}\nz', { readOnly: true, testRevealDurationMs: Infinity });
    api().reveal(1);
    await frames();
    expect(view.contentDOM.querySelector('.cm-revealedLine')?.textContent).toBe('\\begin{figure}');
  });
});

describe('Vim and Emacs', () => {
  const TEXT = 'one \\textbf{two} \\cite{k} three $x$ four\n\\section{Five}\n\\begin{itemize}\n  \\item six\n  \\item seven\n\\end{itemize}\nend';

  it.each(['vim', 'emacs'] as const)('%s: word and line motions cross hidden ranges without getting stuck, and change nothing', async (mode) => {
    const { view, textbox } = await visual(TEXT, { keyBindings: mode, math: standInMath().loader });
    await textbox.click();
    view.dispatch({ selection: { anchor: 0 } });
    await frames();
    const forward = mode === 'vim' ? 'w' : '{Alt>}f{/Alt}';
    const down = mode === 'vim' ? 'j' : '{Control>}n{/Control}';
    const back = mode === 'vim' ? 'b' : '{Alt>}b{/Alt}';
    const heads: number[] = [];
    for (let i = 0; i < 60 && view.state.selection.main.head < at(view, 'end'); i++) {
      await userEvent.keyboard(forward);
      heads.push(view.state.selection.main.head);
    }
    expect(view.state.selection.main.head).toBeGreaterThanOrEqual(at(view, 'end'));
    // Never back, never the same place twice in a row (stuck).
    for (let i = 1; i < heads.length; i++) expect(heads[i], `step ${i}`).toBeGreaterThan(heads[i - 1] ?? -1);
    for (let i = 0; i < 60 && view.state.selection.main.head > 0; i++) await userEvent.keyboard(back);
    expect(view.state.selection.main.head).toBe(0);
    for (let i = 0; i < 10; i++) await userEvent.keyboard(down);
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(view.state.doc.lines);
    expect(view.state.doc.toString()).toBe(TEXT);
  });

  it('vim: Enter in normal mode is Vim’s, not a new list item', async () => {
    const { view, textbox } = await visual(TEXT, { keyBindings: 'vim' });
    await textbox.click();
    await cursor(view, at(view, 'six') + 1);
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.toString()).toBe(TEXT);
    // Vim's Enter moved the cursor down to the next line, "seven"; A appends there.
    expect(view.state.doc.lineAt(view.state.selection.main.head).text).toContain('seven');
    await userEvent.keyboard('A{Enter}new{Escape}');
    expect(view.state.doc.toString()).toContain('\\item seven\n  \\item new');
  });
});
