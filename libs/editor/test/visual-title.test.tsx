import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { RemoteCursor, RemoteCursorSource, ReviewMark, ReviewMarksSource } from '../src/index';
import { reveal } from '../src/reveal';
import { frames, mount } from './mount';
import { at, cursor, drawnText, hiddenRanges, isHidden, recordingBinding } from './visual-helpers';

/*
 * The preamble folded into one line, the title block where `\maketitle` stands, and the
 * abstract's heading (M4h Part 2, Task 6). The rules are at the top of src/visual/title.ts.
 * Written without being run (see the task's report): the organizer runs them.
 */

const DOC = String.raw`% !TEX program = pdflatex
\documentclass{article}
\usepackage{graphicx}
\newcommand{\R}{\mathbb{R}}
\title{A \textbf{Long}
Title\thanks{Funded by nobody}}
\author{Ann Smith \and Bob Jones \\ University}
\date{\today}
\begin{document}
\maketitle
\begin{abstract}
We study things.
\end{abstract}
Body text.
\end{document}
`;

/** The folded range of DOC: the \documentclass line to the line before \begin{document}. */
const FOLD = { from: DOC.indexOf('\\documentclass'), to: DOC.indexOf('\\begin{document}') - 1 };

function marks(list: readonly ReviewMark[]): ReviewMarksSource {
  return { marks: () => list, onChange: () => () => undefined };
}

function cursors(list: readonly RemoteCursor[]): RemoteCursorSource {
  return { current: () => list, subscribe: () => () => undefined };
}

async function visual(text: string, props: Parameters<typeof mount>[0] = {}) {
  const m = await mount({ initialText: text, mode: 'visual', ...props }, { height: 400 });
  await cursor(m.view, m.view.state.doc.length);
  await frames();
  return m;
}

/** The preamble's own fold is drawn. (An open preamble still draws what is inside it, such as a bold word of the title, so "nothing hidden in it" is not the question.) */
const folded = (view: Parameters<typeof hiddenRanges>[0], fold = FOLD) => hiddenRanges(view).some((r) => r.from === fold.from && r.to === fold.to);

describe('the preamble', () => {
  it('is folded into one quiet line, from \\documentclass to the line before \\begin{document}', async () => {
    const { view } = await visual(DOC);
    expect(folded(view)).toBe(true);
    expect(drawnText(view)).toContain('Preamble: 7 lines');
    expect(drawnText(view)).not.toContain('\\usepackage');
    // What comes before \documentclass is not part of it.
    expect(drawnText(view)).toContain('% !TEX program = pdflatex');
    const button = view.contentDOM.querySelector('.cm-ol-visual-preamble button');
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(button?.textContent).toContain('Preamble: 7 lines');
    // \begin{document} and \end{document} are quiet labels like the other environments' lines.
    const labels = [...view.contentDOM.querySelectorAll('.cm-ol-visual-envLabel')].map((e) => e.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Document', 'End of document']));
    expect(view.state.doc.toString()).toBe(DOC);
  });

  it('says "1 line" for a one-line preamble', async () => {
    const { view } = await visual('\\documentclass{article}\n\\begin{document}\nx\n\\end{document}');
    expect(drawnText(view)).toContain('Preamble: 1 line');
    expect(drawnText(view)).not.toContain('1 lines');
  });

  it('stays folded when a document opens with the cursor at its start (placed by no one)', async () => {
    const text = DOC.slice(DOC.indexOf('\\documentclass'));
    const { view } = await mount({ initialText: text, mode: 'visual' }, { height: 400 });
    await frames();
    expect(view.state.selection.main.head).toBe(0);
    expect(folded(view, { from: 0, to: text.indexOf('\\begin{document}') - 1 })).toBe(true);
  });

  it('opens when the user puts the cursor in it (either end too), and folds again when the cursor leaves', async () => {
    const { view } = await visual(DOC);
    for (const pos of [FOLD.from, at(view, '\\usepackage') + 3, FOLD.to]) {
      await cursor(view, pos);
      expect(folded(view), `cursor at ${pos}`).toBe(false);
      expect(drawnText(view)).toContain('\\usepackage{graphicx}');
    }
    await cursor(view, at(view, 'Body text'));
    expect(folded(view)).toBe(true);
  });

  it('opens on a click on its line, with the cursor at its start', async () => {
    const { view } = await visual(DOC);
    const button = view.contentDOM.querySelector<HTMLElement>('.cm-ol-visual-preamble button');
    if (!button) throw new Error('no preamble button');
    await userEvent.click(button);
    await frames();
    expect(folded(view)).toBe(false);
    expect(view.state.selection.main.head).toBe(FOLD.from);
    expect(view.state.doc.toString()).toBe(DOC);
  });

  it('opens on Enter when its button has the focus', async () => {
    const { view } = await visual(DOC);
    const button = view.contentDOM.querySelector<HTMLElement>('.cm-ol-visual-preamble button');
    if (!button) throw new Error('no preamble button');
    button.focus();
    await userEvent.keyboard('{Enter}');
    await frames();
    expect(folded(view)).toBe(false);
    // Enter opened it; it inserted no line break.
    expect(view.state.doc.toString()).toBe(DOC);
  });

  it('is one atomic range: an arrow key steps over it in one move, and Backspace below it opens it and deletes nothing', async () => {
    const { view, textbox } = await visual(DOC);
    await textbox.click();
    const below = at(view, '\\begin{document}');
    await cursor(view, below);
    expect(folded(view)).toBe(true);
    await userEvent.keyboard('{ArrowUp}');
    await frames();
    // One move takes the cursor over the folded line to the line above it, never onto a line
    // inside it, and the preamble stays folded (it opens on a click, on Enter on its line, or
    // when the cursor is put in it; see the tests above).
    expect(view.state.selection.main.head).toBeLessThan(FOLD.from);
    expect(folded(view)).toBe(true);
    await userEvent.keyboard('{ArrowDown}');
    await frames();
    expect(view.state.selection.main.head).toBeGreaterThan(FOLD.to);
    expect(folded(view)).toBe(true);
    await cursor(view, below);
    expect(folded(view)).toBe(true);
    await userEvent.keyboard('{Backspace}');
    await frames();
    expect(view.state.doc.toString()).toBe(DOC);
    expect(view.state.selection.main.head).toBe(FOLD.to);
    expect(folded(view)).toBe(false);
  });

  it('opens for a comment, a tracked change, a diagnostic or the revealed line inside it (read-only too)', async () => {
    const pos = DOC.indexOf('graphicx');
    const comment = await visual(DOC, { readOnly: true, reviewMarks: marks([{ kind: 'comment', id: 'c', from: pos, to: pos + 8, author: 'Ada', color: '#d9480f' }]) });
    await expect.poll(() => folded(comment.view)).toBe(false);
    const insertion = await visual(DOC, { reviewMarks: marks([{ kind: 'insert', id: 'i', from: pos, to: pos + 8, author: 'Ada', color: '#d9480f' }]) });
    await expect.poll(() => folded(insertion.view)).toBe(false);
    // Line 3 is \usepackage.
    const diagnostic = await visual(DOC, { diagnostics: [{ line: 3, severity: 'error', message: 'File not found' }] });
    await expect.poll(() => folded(diagnostic.view)).toBe(false);
    const revealed = await visual(DOC, { readOnly: true });
    expect(folded(revealed.view)).toBe(true);
    reveal(revealed.view, 4, undefined, { durationMs: Infinity });
    await expect.poll(() => folded(revealed.view)).toBe(false);
  });

  it('a collaborator’s cursor in it does not open it', async () => {
    const pos = DOC.indexOf('graphicx');
    const { view } = await visual(DOC, { remoteCursors: cursors([{ id: '1', name: 'Ada', color: '#d9480f', anchor: pos, head: pos }]) });
    await frames();
    expect(folded(view)).toBe(true);
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
  });

  it('read-only: stays folded wherever the cursor is; a click opens it, and moving away folds it again', async () => {
    const { view } = await visual(DOC, { readOnly: true });
    await cursor(view, at(view, '\\usepackage') + 2);
    expect(folded(view)).toBe(true);
    await cursor(view, view.state.doc.length);
    const button = view.contentDOM.querySelector<HTMLElement>('.cm-ol-visual-preamble button');
    if (!button) throw new Error('no preamble button');
    await userEvent.click(button);
    await frames();
    expect(folded(view)).toBe(false);
    await cursor(view, at(view, 'Body text'));
    expect(folded(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(DOC);
  });

  it.each([
    ['no \\begin{document}', '\\documentclass{article}\n\\usepackage{x}\ntext'],
    ['no \\documentclass', '\\usepackage{x}\n\\begin{document}\nx\n\\end{document}'],
    ['\\documentclass not first on its line', 'x \\documentclass{article}\n\\begin{document}\nx\n\\end{document}'],
    ['\\begin{document} not first on its line', '\\documentclass{article}\n\\usepackage{x}\\begin{document}\nx\n\\end{document}'],
    ['\\documentclass inside an environment', '\\begin{filecontents}\n\\documentclass{article}\n\\end{filecontents}\n\\begin{document}\nx\n\\end{document}'],
  ])('is not folded with %s', async (_, text) => {
    const { view } = await visual(text);
    expect(view.contentDOM.querySelector('.cm-ol-visual-preamble')).toBeNull();
    expect(drawnText(view)).not.toContain('Preamble:');
  });

  it('switching modes, opening and folding it, and the arrow keys make no change to the text', async () => {
    const b = recordingBinding(DOC);
    const { view, rerender, textbox } = await mount({ binding: b.extension }, { height: 400 });
    await expect.poll(() => view.state.doc.toString()).toBe(DOC);
    await rerender({ binding: b.extension, mode: 'visual' });
    await textbox.click();
    const button = view.contentDOM.querySelector<HTMLElement>('.cm-ol-visual-preamble button');
    if (button) await userEvent.click(button);
    for (let i = 0; i < 20; i++) await userEvent.keyboard('{ArrowDown}');
    for (let i = 0; i < 20; i++) await userEvent.keyboard('{ArrowUp}');
    const title = view.contentDOM.querySelector<HTMLElement>('.cm-ol-visual-title');
    if (title) await userEvent.click(title);
    await rerender({ binding: b.extension, mode: 'source' });
    await frames();
    expect(view.state.doc.toString()).toBe(DOC);
    expect(b.changes).toHaveLength(0);
  });
});

describe('the title block', () => {
  it('shows the title, the authors and the date where \\maketitle stands, as plain text', async () => {
    const { view } = await visual(DOC);
    const block = view.contentDOM.querySelector('.cm-ol-visual-titleBlock');
    expect(block).not.toBeNull();
    expect(block?.getAttribute('role')).toBe('group');
    expect(block?.getAttribute('aria-label')).toBe('Title block');
    expect(isHidden(view, at(view, '\\maketitle'), at(view, '\\maketitle') + 10)).toBe(true);
    // A title over two lines is one line of text; \textbf's text is kept, plain; \thanks is a mark.
    const title = block?.querySelector('.cm-ol-visual-title');
    expect(title?.textContent).toBe('A Long Title*');
    const thanks = title?.querySelector('.cm-ol-visual-thanks');
    expect(thanks?.getAttribute('aria-label')).toBe('A note (\\thanks) is left out here');
    expect(title?.textContent).not.toContain('Funded');
    // \and separates authors; \\ separates lines within one.
    const authors = [...(block?.querySelectorAll('.cm-ol-visual-author') ?? [])];
    expect(authors.map((a) => a.textContent)).toEqual(['Ann Smith', 'Bob JonesUniversity']);
    expect(authors[1]?.querySelector('br')).not.toBeNull();
    // \today is said in words.
    expect(block?.querySelector('.cm-ol-visual-date')?.textContent).toBe('today’s date');
    expect(view.state.doc.toString()).toBe(DOC);
  });

  it('is drawn only while the selection does not touch \\maketitle', async () => {
    const { view } = await visual(DOC);
    const pos = at(view, '\\maketitle');
    for (const p of [pos, pos + 4, pos + 10]) {
      await cursor(view, p);
      expect(view.contentDOM.querySelector('.cm-ol-visual-titleBlock'), `cursor at ${p}`).toBeNull();
      expect(drawnText(view)).toContain('\\maketitle');
    }
    await cursor(view, at(view, 'Body text'));
    expect(view.contentDOM.querySelector('.cm-ol-visual-titleBlock')).not.toBeNull();
  });

  it.each([
    ['title', '.cm-ol-visual-title', '\\title{'],
    ['authors', '.cm-ol-visual-authors', '\\author{'],
    ['date', '.cm-ol-visual-date', '\\date{'],
  ])('a click on the %s puts the cursor at the start of its argument, which opens the preamble', async (_, selector, command) => {
    const { view } = await visual(DOC);
    const part = view.contentDOM.querySelector<HTMLElement>(`.cm-ol-visual-titleBlock ${selector}`);
    if (!part) throw new Error(`no ${selector}`);
    await userEvent.click(part);
    await frames();
    expect(view.state.selection.main.head).toBe(DOC.indexOf(command) + command.length);
    expect(folded(view)).toBe(false);
    expect(view.state.doc.toString()).toBe(DOC);
  });

  it('read-only: drawn, and a click on the authors opens the preamble at their argument', async () => {
    const { view } = await visual(DOC, { readOnly: true });
    await cursor(view, at(view, '\\maketitle') + 2);
    expect(view.contentDOM.querySelector('.cm-ol-visual-titleBlock')).not.toBeNull();
    const authors = view.contentDOM.querySelector<HTMLElement>('.cm-ol-visual-authors');
    if (!authors) throw new Error('no authors');
    await userEvent.click(authors);
    await frames();
    expect(view.state.selection.main.head).toBe(DOC.indexOf('\\author{') + 8);
    expect(folded(view)).toBe(false);
  });

  it('no \\date is today’s date, as in LaTeX; an empty \\date is no date', async () => {
    const none = await visual('\\title{T}\n\\maketitle\nz');
    expect(none.view.contentDOM.querySelector('.cm-ol-visual-date .cm-ol-visual-today')?.textContent).toBe('today’s date');
    // Not clickable: there is no argument to go to.
    expect(none.view.contentDOM.querySelector('.cm-ol-visual-date')?.hasAttribute('data-part')).toBe(false);
    const empty = await visual('\\title{T}\n\\date{}\n\\maketitle\nz');
    expect(empty.view.contentDOM.querySelector('.cm-ol-visual-titleBlock')).not.toBeNull();
    expect(empty.view.contentDOM.querySelector('.cm-ol-visual-date')).toBeNull();
    const plain = await visual('\\title{T}\n\\date{1 May 2026}\n\\maketitle\nz');
    expect(plain.view.contentDOM.querySelector('.cm-ol-visual-date')?.textContent).toBe('1 May 2026');
  });

  it('shows an argument holding a command it does not know as its source, as text', async () => {
    const { view } = await visual('\\title{On \\foo{x} and $y$}\n\\author{<b>Ann</b> \\and Bob}\n\\maketitle\nz');
    const source = view.contentDOM.querySelector('.cm-ol-visual-title .cm-ol-visual-titleSource');
    expect(source?.textContent).toBe('On \\foo{x} and $y$');
    // Authors are text: markup in them is shown as written, never made into elements.
    const authors = [...view.contentDOM.querySelectorAll('.cm-ol-visual-author')].map((a) => a.textContent);
    expect(authors).toEqual(['<b>Ann</b>', 'Bob']);
    expect(view.contentDOM.querySelector('.cm-ol-visual-titleBlock b')).toBeNull();
  });

  it('turns escapes, ties and dashes into the characters LaTeX prints', async () => {
    const { view } = await visual('\\title{R\\&D --- a~study}\n\\maketitle\nz');
    expect(view.contentDOM.querySelector('.cm-ol-visual-title')?.textContent).toBe('R&D — a\u00a0study');
  });

  it('draws only the first of two \\maketitle; the second stays source (LaTeX prints nothing for it)', async () => {
    const { view } = await visual('\\title{T}\n\\maketitle\n\\maketitle\nz');
    expect(view.contentDOM.querySelectorAll('.cm-ol-visual-titleBlock')).toHaveLength(1);
    expect(drawnText(view).match(/\\maketitle/g)).toHaveLength(1);
  });

  it.each([
    ['\\title with an option', '\\title[Short]{Long}\n\\maketitle'],
    ['\\author with an option', '\\title{T}\n\\author[1]{Ann}\n\\maketitle'],
    ['two \\author (authblk joins them, the classes keep the last)', '\\title{T}\n\\author{Ann}\n\\author{Bob}\n\\maketitle'],
    ['\\affil', '\\title{T}\n\\author{Ann}\n\\affil{Uni}\n\\maketitle'],
    ['\\maketitle before \\title', '\\maketitle\n\\title{T}'],
    ['no \\title', '\\author{Ann}\n\\maketitle'],
    ['\\maketitle not alone on its line', '\\title{T}\nx \\maketitle'],
    ['\\maketitle in the preamble', '\\documentclass{article}\n\\title{T}\n\\maketitle\n\\begin{document}\nx\n\\end{document}'],
    ['an unbraced \\title', '\\title T\n\\maketitle'],
  ])('is left as source with %s', async (_, text) => {
    const { view } = await visual(`${text}\n\nend`);
    expect(view.contentDOM.querySelector('.cm-ol-visual-titleBlock')).toBeNull();
  });

  it('reads \\title, \\author and \\date wherever they are before \\maketitle, the last \\title winning', async () => {
    const { view } = await visual('\\title{First}\n\\title{Second}\nSome text.\n\\author{Ann}\n\\maketitle\nz');
    expect(view.contentDOM.querySelector('.cm-ol-visual-title')?.textContent).toBe('Second');
  });
});

describe('the abstract', () => {
  it('gets a heading label; its end line a quiet one', async () => {
    const { view } = await visual(DOC);
    const heading = view.contentDOM.querySelector('.cm-ol-visual-envHeading');
    expect(heading?.textContent).toBe('Abstract');
    expect(drawnText(view)).toContain('We study things.');
    const labels = [...view.contentDOM.querySelectorAll('.cm-ol-visual-envLabel')].map((e) => e.textContent);
    expect(labels).toContain('End of abstract');
  });
});
