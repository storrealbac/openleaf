import { syntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { visualField, visualStats } from '../src/visual/field';
import { latexSupport } from '../src/visual/groups';
import { frames, mount } from './mount';
import { at, cursor, drawnText, hiddenRanges, isHidden, recordingBinding } from './visual-helpers';
import { EVERYTHING, standInMath } from './visual-docs';

/*
 * The frame of the visual mode (Task 2, Step 1 and 2): the text never changes, the selection
 * shows the source, read-only draws everything, the place is kept, a hidden editor builds
 * nothing, and every shape it does not handle with certainty stays source.
 */

async function visual(text: string, props: Parameters<typeof mount>[0] = {}, size?: Parameters<typeof mount>[1]) {
  const m = await mount({ initialText: text, mode: 'visual', ...props }, size);
  // The cursor at the very end: on `\end{document}` or after the last line, touching nothing drawn.
  await cursor(m.view, m.view.state.doc.length);
  return m;
}

describe('the text never changes', () => {
  it('switching to visual and back, and the arrow keys through every line, make no change to the text', async () => {
    const b = recordingBinding(EVERYTHING);
    const m = standInMath();
    const { view, rerender, textbox } = await mount({ binding: b.extension, math: m.loader });
    await expect.poll(() => view.state.doc.toString()).toBe(EVERYTHING);
    await rerender({ binding: b.extension, math: m.loader, mode: 'visual' });
    await textbox.click();
    view.dispatch({ selection: { anchor: 0 } });
    await frames();
    const seen = new Set<number>();
    for (let i = 0; i < view.state.doc.lines + 3; i++) {
      seen.add(view.state.doc.lineAt(view.state.selection.main.head).number);
      await userEvent.keyboard('{ArrowDown}');
    }
    // Every line holds the cursor once (hidden lines are stepped over: their neighbours touch them, which shows them).
    for (let n = 1; n <= view.state.doc.lines; n++) {
      const line = view.state.doc.line(n);
      if (!isHidden(view, line.from, Math.max(line.to, line.from + 1))) expect(seen.has(n), `line ${n}: ${line.text}`).toBe(true);
    }
    await userEvent.keyboard('{End}');
    for (let i = 0; i < 400; i++) await userEvent.keyboard('{ArrowLeft}');
    for (let i = 0; i < 40; i++) await userEvent.keyboard('{ArrowUp}');
    for (let i = 0; i < 200; i++) await userEvent.keyboard('{ArrowRight}');
    await rerender({ binding: b.extension, math: m.loader, mode: 'source' });
    await frames();
    expect(view.state.doc.toString()).toBe(EVERYTHING);
    expect(b.changes).toHaveLength(0);
  });
});

describe('the selection shows the source', () => {
  it('draws a construct while the cursor is elsewhere, and shows its source when the cursor touches it (either end)', async () => {
    const { view } = await visual('Some \\textbf{bold} text\n\nend');
    const from = at(view, '\\textbf');
    const to = from + '\\textbf{bold}'.length;
    expect(isHidden(view, from, from + 8)).toBe(true);
    expect(drawnText(view)).toContain('Some bold text');
    for (const pos of [from, from + 3, from + 9, to]) {
      await cursor(view, pos);
      expect(isHidden(view, from, to), `cursor at ${pos}`).toBe(false);
      expect(drawnText(view)).toContain('\\textbf{bold}');
    }
    await cursor(view, to + 2);
    expect(isHidden(view, from, from + 8)).toBe(true);
  });

  it('shows the source of a construct a selection starts or ends in, not of one it wholly covers', async () => {
    const { view } = await visual('a \\emph{x} b \\emph{y} c \\emph{z} d');
    const y = at(view, '\\emph{y}');
    // The head is past the space after \emph{z}: a selection end touching a construct's edge shows it too.
    view.dispatch({ selection: { anchor: y + 7, head: at(view, ' d') + 1 } });
    await frames();
    expect(isHidden(view, y, y + 8)).toBe(false);
    const z = at(view, '\\emph{z}');
    expect(isHidden(view, z, z + 8)).toBe(true);
  });

  it('Review Focus 1: typed in source mode, Backspace at the start of the bold word deletes one visible character only', async () => {
    const { view, rerender, textbox } = await mount({ initialText: '' });
    await textbox.click();
    await userEvent.keyboard('Some \\textbf{{bold} text');
    // Bracket closing may have added a brace: the text is whatever was typed, checked below.
    const typed = view.state.doc.toString();
    expect(typed.startsWith('Some \\textbf{bold}')).toBe(true);
    await rerender({ mode: 'visual' });
    await cursor(view, typed.length);
    expect(drawnText(view)).toContain('Some bold');
    const word = at(view, 'bold');
    await cursor(view, word);
    expect(drawnText(view)).toContain('\\textbf{bold}');
    await userEvent.keyboard('{Backspace}');
    const after = view.state.doc.toString();
    expect(after.length).toBe(typed.length - 1);
    expect(after).toBe(typed.slice(0, word - 1) + typed.slice(word));
  });

  it('never leaves a hidden character just left of the cursor (Backspace deletes what is seen)', async () => {
    const text = String.raw`Text \textbf{b} and \emph{e}~tie \cite{k} \ref{r} \label{l} \href{http://x}{link} \url{http://y} note\footnote{n}. $x$ \(y\)\\
\section{Head} after`;
    const { view } = await visual(text, { math: standInMath().loader });
    await expect.poll(() => view.contentDOM.querySelector('.typeset') !== null).toBe(true);
    for (let pos = 1; pos <= view.state.doc.length; pos++) {
      view.dispatch({ selection: { anchor: pos } });
      const hidden = hiddenRanges(view).find((r) => r.from < pos && r.to >= pos);
      expect(hidden, `cursor at ${pos}`).toBeUndefined();
    }
  });

  it('keeps an empty \\textbf{} left after its word is deleted as source, never removing it by itself', async () => {
    const { view, textbox } = await visual('A \\textbf{w} b');
    await textbox.click();
    await cursor(view, at(view, 'w') + 1);
    await userEvent.keyboard('{Backspace}');
    expect(view.state.doc.toString()).toBe('A \\textbf{} b');
    await cursor(view, view.state.doc.length);
    expect(drawnText(view)).toContain('\\textbf{}');
  });
});

describe('while the mouse button is down', () => {
  const DOC = 'Text \\textbf{bold} end.\n\nMore.';

  /** The button goes down in the text, and the page never hears it released (a menu of the system opened). */
  async function pressed() {
    const { view } = await mount({ initialText: DOC, mode: 'visual' });
    await cursor(view, view.state.doc.length);
    const bold = at(view, '\\textbf');
    view.contentDOM.dispatchEvent(new MouseEvent('mousedown', { button: 0, ctrlKey: true, bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    await frames();
    view.focus();
    await cursor(view, at(view, 'bold') + 2);
    expect(isHidden(view, bold, bold + 8)).toBe(true);
    return { view, shown: () => !isHidden(view, bold, bold + 8) };
  }

  it('the next key ends it, when no release was heard; a modifier alone does not', async () => {
    const { view, shown } = await pressed();
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', bubbles: true, cancelable: true }));
    await frames();
    expect(shown()).toBe(false);
    await userEvent.keyboard('{ArrowLeft}');
    await expect.poll(shown).toBe(true);
    expect(view.state.field(visualField).mousedown).toBe(false);
  });

  it('a mouse move with no button ends it, when no release was heard; a drag does not', async () => {
    const { view, shown } = await pressed();
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, bubbles: true }));
    await frames();
    expect(shown()).toBe(false);
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 0, bubbles: true }));
    await expect.poll(shown).toBe(true);
    expect(view.state.field(visualField).mousedown).toBe(false);
  });
});

describe('read-only', () => {
  it('draws everything wherever the cursor is, and changes nothing', async () => {
    const { view, textbox } = await visual('x \\textbf{bold} \\cite{k} y', { readOnly: true });
    await textbox.click();
    const from = at(view, '\\textbf');
    await cursor(view, from + 9);
    expect(isHidden(view, from, from + 8)).toBe(true);
    await cursor(view, at(view, '\\cite') + 3);
    expect(drawnText(view)).toContain('[k]');
    await userEvent.keyboard('{Backspace}{Enter}x');
    expect(view.state.doc.toString()).toBe('x \\textbf{bold} \\cite{k} y');
  });
});

/** The number of the line at the top of the visible area. */
function topLine(view: EditorView): number {
  const block = view.lineBlockAtHeight(view.scrollDOM.scrollTop - view.documentPadding.top + 1);
  return view.state.doc.lineAt(block.from).number;
}

function longDocument(): string {
  const lines: string[] = [];
  for (let i = 1; i <= 400; i++) lines.push(i % 10 === 0 ? `\\section{Heading ${i}}` : `line ${i} with \\textbf{bold} and $x_${i}$ text`);
  return lines.join('\n');
}

describe('the place in the text', () => {
  it('keeps the line at the top of the view across a switch, both ways', async () => {
    const { view, rerender } = await mount({ initialText: longDocument(), math: standInMath().loader }, { height: 300, width: 500 });
    view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(200).from, { y: 'start' }) });
    await frames();
    const start = topLine(view);
    await rerender({ mode: 'visual', math: standInMath().loader });
    await frames();
    expect(Math.abs(topLine(view) - start)).toBeLessThanOrEqual(1);
    await rerender({ mode: 'source', math: standInMath().loader });
    await frames();
    expect(Math.abs(topLine(view) - start)).toBeLessThanOrEqual(1);
  });

  it('a hidden editor switched to visual builds nothing until it is shown, and keeps its place', async () => {
    const m = standInMath();
    const { view, rerender, screen } = await mount({ initialText: longDocument(), math: m.loader }, { height: 300, width: 500 });
    const box = screen.container.querySelector<HTMLElement>(':scope > div');
    if (!box) throw new Error('no container');
    view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(150).from, { y: 'start' }) });
    await frames();
    const start = topLine(view);
    box.style.display = 'none';
    await frames();
    const builds = visualStats.builds;
    await rerender({ mode: 'visual', math: m.loader });
    await frames();
    expect(view.state.field(visualField).built).toBeNull();
    expect(visualStats.builds).toBe(builds);
    // A collaborator's edit while hidden builds nothing either.
    view.dispatch({ changes: { from: 0, insert: 'x' } });
    expect(visualStats.builds).toBe(builds);
    expect(m.loads()).toBe(0);
    expect(m.calls).toHaveLength(0);
    box.style.display = '';
    await frames();
    await frames();
    expect(view.state.field(visualField).built).not.toBeNull();
    expect(Math.abs(topLine(view) - start)).toBeLessThanOrEqual(1);
  });

  it('says which mode the editor is in when it changes', async () => {
    const { view, rerender } = await mount({ initialText: 'x' });
    await rerender({ mode: 'visual' });
    await expect.poll(() => view.dom.querySelector('.cm-announced')?.textContent).toBe('Visual editing');
    await rerender({ mode: 'source' });
    await expect.poll(() => view.dom.querySelector('.cm-announced')?.textContent).toBe('Code editing');
  });
});

describe('the node groups Overleaf adds', () => {
  it('are on our tree, beside the grammar’s own groups', () => {
    const state = EditorState.create({
      doc: '\\section{A} \\textbf{b} \\emph{c} \\href{u}{d} $x$\n\\begin{itemize}\\item a\\end{itemize}',
      extensions: latexSupport({ enableLinting: false, enableTooltips: false, enableAutocomplete: false }),
    });
    const tree = syntaxTree(state);
    const groups = new Map<string, string[]>();
    tree.iterate({
      enter(n) {
        groups.set(n.name, ['$SectioningCtrlSeq', '$ToggleTextFormattingCommand', '$OtherTextFormattingCommand', '$CommandTooltipCommand', '$CtrlSeq', '$Environment', '$MathContainer', '$Section'].filter((g) => n.type.is(g)));
      },
    });
    expect(groups.get('SectionCtrlSeq')).toEqual(expect.arrayContaining(['$SectioningCtrlSeq', '$CtrlSeq']));
    expect(groups.get('TextBoldCommand')).toContain('$ToggleTextFormattingCommand');
    expect(groups.get('EmphasisCommand')).toContain('$OtherTextFormattingCommand');
    expect(groups.get('HrefCommand')).toContain('$CommandTooltipCommand');
    expect(groups.get('TextBoldCtrlSeq')).toContain('$CtrlSeq');
    // Kept from the grammar:
    expect(groups.get('ListEnvironment')).toContain('$Environment');
    expect(groups.get('DollarMath')).toContain('$MathContainer');
    expect(groups.get('Section')).toContain('$Section');
  });
});

describe('what is drawn, in every form', () => {
  it.each([
    ['\\section{T}', 'T', 'section'],
    ['\\section*{T}', 'T', 'section'],
    ['\\subsection[S]{Long}', 'Long', 'subsection'],
    ['\\chapter{C}', 'C', 'chapter'],
    ['\\subsubsection{X}', 'X', 'subsubsection'],
    ['\\paragraph{P}', 'P', 'paragraph'],
  ])('%s: a heading whose title is real text', async (source, title, level) => {
    const { view } = await visual(`${source}\nafter`);
    expect(drawnText(view).split('\n')[0]).toBe(title);
    const heading = view.contentDOM.querySelector(`.cm-ol-visual-${level}`);
    expect(heading?.textContent).toBe(title);
    // The title is document text: the cursor can stand in it and typing changes it.
    expect(heading?.closest('[contenteditable=false]')).toBeNull();
  });

  it.each([
    ['\\textbf{w}', 'bold'],
    ['\\textit{w}', 'italic'],
    ['\\emph{w}', 'emph'],
    ['\\underline{w}', 'underline'],
    ['\\texttt{w}', 'tt'],
    ['\\textsc{w}', 'sc'],
    ['\\textsuperscript{w}', 'sup'],
    ['\\textsubscript{w}', 'sub'],
  ])('%s: styled text', async (source, cls) => {
    const { view } = await visual(`a ${source} b\nz`);
    expect(drawnText(view)).toContain('a w b');
    expect(view.contentDOM.querySelector(`.cm-ol-visual-${cls}`)?.textContent).toBe('w');
  });

  it.each([
    ['\\cite{a,b}', '[a, b]', 'Citation: a, b'],
    ['\\cite[p.~3]{k}', '[k, p. 3]', 'Citation: k, p. 3'],
    ['\\cite[see][p.~3]{k}', '[k, see, p. 3]', 'Citation: k, see, p. 3'],
    ['\\citep{k}', '[k]', 'Citation: k'],
    ['\\citet*{k}', '[k]', 'Citation: k'],
    ['\\ref{s}', '→ s', 'Reference: s'],
    ['\\cref{s}', '→ s', 'Reference: s'],
    ['\\autoref{s}', '→ s', 'Reference: s'],
    ['\\pageref{s}', '→ s', 'Reference: s'],
    ['\\eqref{e}', '(e)', 'Reference: e'],
    ['\\label{l}', '#l', 'Label: l'],
    ['\\footnote{A note}', 'A note', 'Footnote: A note'],
  ])('%s: a chip with its key or text and a name', async (source, shown, name) => {
    const { view } = await visual(`a ${source} b\nz`);
    const chip = view.contentDOM.querySelector('.cm-ol-visual-chip');
    expect(chip?.textContent).toBe(shown);
    expect(chip?.getAttribute('role')).toBe('img');
    expect(chip?.getAttribute('aria-label')).toBe(name);
  });

  it('\\href and \\url: the link text, underlined, never a live link', async () => {
    const { view } = await visual('a \\href{https://example.org}{the site} and \\url{https://x.org} b\nz');
    expect(drawnText(view)).toContain('a the site and https://x.org b');
    expect(view.contentDOM.querySelector('a')).toBeNull();
    expect(view.contentDOM.querySelector('.cm-ol-visual-link')?.getAttribute('title')).toBe('https://example.org');
  });

  it('~ and \\\\: a space and a hidden line-break sign', async () => {
    const { view } = await visual('a~b\\\\\nz');
    expect(drawnText(view)).toContain('a\u00a0b↵');
    expect(view.contentDOM.querySelector('.cm-ol-visual-lineBreak')?.getAttribute('aria-hidden')).toBe('true');
  });

  it.each(['figure', 'figure*', 'table', 'quote', 'center', 'abstract', 'verbatim'])('%s: quiet labels on its begin and end lines', async (env) => {
    const { view } = await visual(`\\begin{${env}}\nInside\n\\end{${env}}\nz`);
    const labels = [...view.contentDOM.querySelectorAll('.cm-ol-visual-envLabel')].map((e) => e.textContent);
    const name = env.replace('*', '');
    const english: Record<string, [string, string]> = {
      figure: ['Figure', 'End of figure'],
      table: ['Table', 'End of table'],
      quote: ['Quotation', 'End of quotation'],
      center: ['Centered', 'End of centered text'],
      abstract: ['Abstract', 'End of abstract'],
      verbatim: ['Verbatim text', 'End of verbatim text'],
    };
    expect(labels).toEqual(english[name]);
    expect(drawnText(view)).toContain('Inside');
  });

  it('cuts keys and notes from the document to a sane length, as plain text', async () => {
    const long = 'k'.repeat(500);
    const { view } = await visual(`\\cite{${long}} \\footnote{<b>${'n'.repeat(300)}</b>}\nz`);
    const chips = [...view.contentDOM.querySelectorAll('.cm-ol-visual-chip')];
    expect(chips[0]?.textContent?.length).toBeLessThanOrEqual(63);
    expect(chips[1]?.textContent?.startsWith('<b>')).toBe(true);
    expect(chips[1]?.querySelector('b')).toBeNull();
    expect(chips[1]?.textContent?.length).toBeLessThanOrEqual(41);
  });
});

describe('what is left as source', () => {
  it.each([
    ['an unbraced argument', '\\textbf x'],
    ['an empty argument', '\\textbf{}'],
    ['an empty heading', '\\section{}'],
    ['an unknown command', '\\foo{bar}'],
    ['\\sout (not supported)', '\\sout{s}'],
    ['a comment', '% \\textbf{c} \\section{x}'],
    ['a key over two lines', '\\cite{a,\nb}'],
    ['\\footnote with an option', '\\footnote[3]{n}'],
    ['\\\\ with a length', '\\\\[2pt]'],
    ['an unclosed formula', '$x'],
    ['a list with options', '\\begin{enumerate}[label=(\\roman*)]\n\\item a\n\\end{enumerate}'],
    ['a labelled environment on one line', '\\begin{quote}q\\end{quote}'],
    ['a \\begin line with more on it', '\\begin{figure} % here\nx\n\\end{figure}'],
    ['an unknown environment', '\\begin{theorem}\nT\n\\end{theorem}'],
    ['verbatim content', '\\begin{verbatim}\n\\textbf{v}\n\\end{verbatim}'],
    ['an \\item outside a list', '\\item x'],
  ])('%s', async (_, source) => {
    const { view } = await visual(`${source}\n\nend`, { math: standInMath().loader });
    await new Promise((r) => setTimeout(r, 50));
    const v = view.state.field(visualField);
    const drawn = (v.built?.constructs ?? []).filter((c) => c.hidden.length > 0 && !c.zones);
    expect(drawn.map((c) => view.state.sliceDoc(c.from, c.to))).toEqual([]);
    if (source.startsWith('\\begin{verbatim}')) expect(drawnText(view)).toContain('\\textbf{v}');
  });
});
