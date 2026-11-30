import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { argumentAt } from '../src/completion';

/** The argument at `|` in `text`: its kind, its command and the key it would replace. */
function at(text: string) {
  const pos = text.indexOf('|');
  if (pos < 0) throw new Error('no cursor in the text');
  const doc = text.slice(0, pos) + text.slice(pos + 1);
  const state = EditorState.create({ doc });
  const found = argumentAt(state, pos);
  if (!found) return null;
  return { kind: found.kind, command: found.command, key: doc.slice(found.from, found.to), typed: doc.slice(found.from, pos) };
}

describe('argumentAt: labels', () => {
  it.each([
    ['\\ref{|}', 'ref'],
    ['\\eqref{|}', 'eqref'],
    ['\\pageref{|}', 'pageref'],
    ['\\autoref{|}', 'autoref'],
    ['\\cref{|}', 'cref'],
    ['\\Cref{|}', 'Cref'],
    ['\\ref*{|}', 'ref'],
    ['\\autoref*{|}', 'autoref'],
    ['\\Cref*{|}', 'Cref'],
  ])('%s is a label argument', (text, command) => {
    expect(at(text)).toEqual({ kind: 'label', command, key: '', typed: '' });
  });

  it('covers the whole key under the cursor, typed part and the rest', () => {
    expect(at('See \\ref{sec:in|tro} now')).toEqual({ kind: 'label', command: 'ref', key: 'sec:intro', typed: 'sec:in' });
  });

  it('takes one label for \\ref, and a list for cleveref', () => {
    expect(at('\\ref{a,|}')).toBeNull();
    expect(at('\\cref{a,|}')).toMatchObject({ kind: 'label', key: '' });
    expect(at('\\cref{a, b|}')).toMatchObject({ key: 'b' });
  });
});

describe('argumentAt: citations', () => {
  it.each(['cite', 'citet', 'citep', 'citealt', 'citealp', 'citeauthor', 'citeyear', 'Citet', 'nocite', 'parencite', 'textcite', 'footcite', 'autocite', 'Autocite', 'smartcite', 'supercite', 'fullcite', 'citetitle'])(
    '\\%s{ is a citation argument',
    (command) => {
      expect(at(`\\${command}{|}`)).toMatchObject({ kind: 'citation', command });
    },
  );

  it('completes each key of a list on its own', () => {
    expect(at('\\cite{a,b,|}')).toMatchObject({ kind: 'citation', key: '', typed: '' });
    expect(at('\\cite{a, b, kn|}')).toMatchObject({ key: 'kn', typed: 'kn' });
    expect(at('\\cite{a,|b,c}')).toMatchObject({ key: 'b', typed: '' });
    expect(at('\\cite{a,b|,c}')).toMatchObject({ key: 'b', typed: 'b' });
  });

  it('allows optional arguments before the keys, with braces inside them', () => {
    expect(at('\\cite[p.~3]{|}')).toMatchObject({ kind: 'citation', command: 'cite' });
    expect(at('\\cite[see][p.~3]{|}')).toMatchObject({ kind: 'citation' });
    expect(at('\\citep*[e.g.][]{|}')).toMatchObject({ kind: 'citation', command: 'citep' });
    expect(at('\\parencite[{see} also][chap.~{2}]{|}')).toMatchObject({ kind: 'citation' });
  });

  it('allows white space and one line break where TeX does, not a blank line', () => {
    expect(at('\\cite [p.~3] {|}')).toMatchObject({ kind: 'citation' });
    expect(at('\\cite\n  [p.~3]\n  {|}')).toMatchObject({ kind: 'citation' });
    expect(at('\\cite{a,\n  |}')).toMatchObject({ kind: 'citation', key: '' });
    expect(at('\\cite\n\n{|}')).toBeNull();
  });

  it('reads biblatex multicite commands, and only those take several groups', () => {
    expect(at('\\textcites(pre)(post)[a][b]{k1}[c][d]{|}')).toMatchObject({ kind: 'citation', command: 'textcites' });
    expect(at('\\cites{k1}{|}')).toMatchObject({ kind: 'citation', command: 'cites' });
    expect(at('\\cite{k1}{|}')).toBeNull();
    expect(at('\\cite(pre){|}')).toBeNull();
  });
});

describe('argumentAt: files', () => {
  it.each([
    ['\\includegraphics{|}', 'graphics', 'includegraphics'],
    ['\\includegraphics[width=0.5\\textwidth]{|}', 'graphics', 'includegraphics'],
    ['\\input{|}', 'tex', 'input'],
    ['\\include{|}', 'tex', 'include'],
    ['\\subfile{|}', 'tex', 'subfile'],
    ['\\bibliography{|}', 'bib', 'bibliography'],
    ['\\addbibresource[location=local]{|}', 'bib', 'addbibresource'],
  ])('%s is a %s file argument', (text, kind, command) => {
    expect(at(text)).toMatchObject({ kind, command });
  });

  it('takes a list of databases in \\bibliography, one file elsewhere', () => {
    expect(at('\\bibliography{refs,|}')).toMatchObject({ kind: 'bib', key: '' });
    expect(at('\\input{a,|}')).toBeNull();
  });

  it('keeps the folders of a path in the key', () => {
    expect(at('\\includegraphics{figures/pl|ot.png}')).toMatchObject({ key: 'figures/plot.png', typed: 'figures/pl' });
  });
});

describe('argumentAt: nothing to complete', () => {
  it.each([
    ['% \\ref{|}', 'a comment'],
    ['text % see \\cite{|}', 'a comment after text'],
    ['\\ref{a} % \\cite{|}', 'a comment after a command'],
    ['\\\\cite{|}', 'a line break followed by the word cite'],
    ['\\ref{a}|', 'after the closing brace'],
    ['\\ref{a} and |', 'outside the argument'],
    ['\\section{|}', 'an argument of another command'],
    ['\\cite{\\foo|}', 'a command inside the argument'],
    ['\\cite{{a}|}', 'a group inside the argument'],
    ['\\cite|', 'the command name'],
    ['\\citex{|}', 'a command whose name only starts like one'],
    ['{|}', 'a bare group'],
    ['|', 'an empty text'],
  ])('%s (%s)', (text) => {
    expect(at(text)).toBeNull();
  });

  it('completes after an escaped percent sign', () => {
    expect(at('50\\% \\cite{|}')).toMatchObject({ kind: 'citation' });
  });

  it('gives up quickly on hostile input', () => {
    const hostile = `\\cite${'['.repeat(200_000)}{|}`;
    const t0 = performance.now();
    expect(at(hostile)).toBeNull();
    const nested = `\\cite${'[x]'.repeat(100_000)}{|}`;
    expect(at(nested)).toBeNull();
    expect(performance.now() - t0).toBeLessThan(200);
  });
});
