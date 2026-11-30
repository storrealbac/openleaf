import { EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import type { FormatCommand } from '../src/index';
import { mount } from './mount';

/*
 * The bold, italic, underline and monospace toggle (src/format-toggle.ts).
 *
 * The cases of Overleaf's own test, services/web/test/frontend/features/source-editor/commands/
 * ranges.test.ts at commit e039ad26c5bf5422eb57b89fc7e57c75055e631d (AGPL-3.0, Copyright (C)
 * Overleaf), are ported first with their documents, then the ones added here. The selection
 * is written into the document: `<` anchor and `>` head, or `|` for a cursor. Where Overleaf's
 * expected line carried no selection, the one this editor leaves is written in.
 */

/** Replaces the document with `marked` without its marks, and selects what they mark. */
function place(view: EditorView, marked: string): void {
  let text = marked;
  let anchor: number;
  let head: number;
  const bar = text.indexOf('|');
  if (bar >= 0) {
    text = text.slice(0, bar) + text.slice(bar + 1);
    anchor = head = bar;
  } else {
    anchor = text.indexOf('<');
    text = text.replace('<', '');
    head = text.indexOf('>');
    text = text.replace('>', '');
  }
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor, head } });
}

/** The document with the main selection marked as `place` reads it (`<` at the start of a selection, whatever its direction). */
function shown(view: EditorView): string {
  const { from, to, empty } = view.state.selection.main;
  const doc = view.state.doc.toString();
  return empty ? `${doc.slice(0, from)}|${doc.slice(from)}` : `${doc.slice(0, from)}<${doc.slice(from, to)}>${doc.slice(to)}`;
}

const BOLD: FormatCommand = { kind: 'bold' };

/** [what, command, before, after] */
type Case = [string, FormatCommand, string, string];

const overleaf: Case[] = [
  ['wraps the selection in a command', BOLD, 'this <is my> range', 'this \\textbf{<is my>} range'],
  ['empty selection: inserts the command with the cursor in its argument', BOLD, 'this is | my range', 'this is \\textbf{|} my range'],
  ['empty selection before a command: inserts a new command', BOLD, 'this is |\\textbf{my range}', 'this is \\textbf{|}\\textbf{my range}'],
  ['the whole argument selected: removes the command', BOLD, 'this \\textbf{<is my>} range', 'this <is my> range'],
  ['an empty command with the cursor in it: removes it', BOLD, '\\textbf{|}', '|'],
  ['at the start of the argument: shifts the start of the command', BOLD, '\\textbf{<this is> my} range', '<this is>\\textbf{ my} range'],
  ['at the end of the argument: shifts the end of the command', BOLD, '\\textbf{this <is my>} range', '\\textbf{this }<is my> range'],
  ['in the middle: splits the command', BOLD, '\\textbf{this <is my> range}', '\\textbf{this }<is my>\\textbf{ range}'],
  ['a cursor in the middle: splits the command', BOLD, '\\textbf{this is | my range}', '\\textbf{this is }|\\textbf{ my range}'],
  ['across two commands: joins them', BOLD, '\\textbf{this <is} my \\textbf{ran>ge}', '\\textbf{this <is my ran>ge}'],
  ['out of a command to the left: extends it', BOLD, '<this \\textbf{is my> range}', '\\textbf{<this is my> range}'],
  ['out of a command to the right: extends it', BOLD, '\\textbf{this is <my} range>', '\\textbf{this is <my range>}'],
  ['the selection holds the command name: still unbolds', BOLD, '<\\textbf{this is my range>}', '<this is my range>'],
  ['the selection holds the opening brace: still unbolds', BOLD, '\\textbf<{this is my range>}', '<this is my range>'],
  ['the selection holds the closing brace: still unbolds', BOLD, '\\textbf{<this is my range}>', '<this is my range>'],
  ['the selection holds both braces: still unbolds', BOLD, '\\textbf<{this is my range}>', '<this is my range>'],
  ['the selection holds the whole command: still unbolds', BOLD, '<\\textbf{this is my range}>', '<this is my range>'],
  ['an outer command is removed around an inner one', BOLD, '\\textbf{\\textit{<this is my range>}}', '<\\textit{this is my range}>'],
  ['does not break commands', BOLD, '\\textbf{\\textit{this <is} my} range>', '\\textbf{\\textit{this <is} my} range>'],
  ['formats a list item', BOLD, '\\begin{itemize}\n    \\item <My item>\n\\end{itemize}', '\\begin{itemize}\n    \\item \\textbf{<My item>}\n\\end{itemize}'],
  ['formats after a command', BOLD, '\\noindent <My paragraph>', '\\noindent \\textbf{<My paragraph>}'],
  ['formats after an unknown command with arguments', BOLD, '\\foo{test}<My paragraph>', '\\foo{test}\\textbf{<My paragraph>}'],
  ['formats after \\cite', BOLD, '\\cite{foo}<text>', '\\cite{foo}\\textbf{<text>}'],
  ['formats after \\href', BOLD, '\\href{url}{title}<text>', '\\href{url}{title}\\textbf{<text>}'],
  ['formats text next to a command', BOLD, '<item>\\foo', '\\textbf{<item>}\\foo'],
  ['formats part of a text next to a command', BOLD, 'hello <world>\\foo', 'hello \\textbf{<world>}\\foo'],
  ['formats a command without arguments', BOLD, '\\item<\\foo>', '\\item\\textbf{<\\foo>}'],
  ['does nothing across the middle of two commands', BOLD, '\\f<oo\\b>ar', '\\f<oo\\b>ar'],
];

const added: Case[] = [
  // The cursor at the edge of an argument leaves the command, with no edit.
  ['a cursor at the start of an argument moves before the command', BOLD, 'a \\textbf{|bold} b', 'a |\\textbf{bold} b'],
  ['a cursor at the end of an argument moves after the command', BOLD, 'a \\textbf{bold|} b', 'a \\textbf{bold}| b'],
  ['a cursor in the command name: a new command before it', BOLD, 'a \\tex|tbf{bold} b', 'a \\textbf{|}\\textbf{bold} b'],
  // Italic, with \emph counted as italic.
  ['italic wraps', { kind: 'italic' }, 'x <y> z', 'x \\textit{<y>} z'],
  ['italic removes \\textit', { kind: 'italic' }, 'x \\textit{<y>} z', 'x <y> z'],
  ['italic removes \\emph', { kind: 'italic' }, 'see \\emph{<word>} here', 'see <word> here'],
  ['italic splits \\emph, keeping its name', { kind: 'italic' }, '\\emph{a <b> c}', '\\emph{a }<b>\\emph{ c}'],
  ['italic shrinks \\emph from the end', { kind: 'italic' }, '\\emph{a <b>}', '\\emph{a }<b>'],
  ['bold leaves \\emph alone and wraps inside it', BOLD, '\\emph{a <b> c}', '\\emph{a \\textbf{<b>} c}'],
  // Underline and monospace.
  ['underline wraps', { kind: 'underline' }, 'x <y> z', 'x \\underline{<y>} z'],
  ['underline removes', { kind: 'underline' }, 'x \\underline{<y>} z', 'x <y> z'],
  ['underline with a cursor', { kind: 'underline' }, 'x |', 'x \\underline{|}'],
  ['monospace wraps', { kind: 'monospace' }, 'run <make> now', 'run \\texttt{<make>} now'],
  ['monospace removes', { kind: 'monospace' }, 'run <\\texttt{make}> now', 'run <make> now'],
  ['monospace splits', { kind: 'monospace' }, '\\texttt{a <b> c}', '\\texttt{a }<b>\\texttt{ c}'],
  // A bold inside an underline: the outer underline is removed around it.
  ['underline removed around a bold that fills it', { kind: 'underline' }, '\\underline{\\textbf{<x>}}', '<\\textbf{x}>'],
  // Across paragraphs: per paragraph, in one direction.
  ['across paragraphs: each paragraph wrapped', BOLD, 'a <b\n\nc> d', 'a \\textbf{<b}\n\n\\textbf{c>} d'],
  ['across paragraphs: removed when all are bold', BOLD, '\\textbf{<a}\n\n\\textbf{b>}', '<a\n\nb>'],
  ['across paragraphs: added only where missing', BOLD, '<\\textbf{a}\n\nb>', '<\\textbf{a}\n\n\\textbf{b>}'],
  ['across paragraphs with several blank lines', BOLD, '<a\n\n\n\nb>', '\\textbf{<a}\n\n\n\n\\textbf{b>}'],
  // Never a broken document: nothing happens instead.
  ['does nothing when the selection cuts a group', BOLD, 'a <b {c> d}', 'a <b {c> d}'],
  ['does nothing when the closing brace would land in a comment', BOLD, 'a <b % c>\nd', 'a <b % c>\nd'],
  ['does nothing when the selection runs into another command', BOLD, 'a <b \\textit{c> d}', 'a <b \\textit{c> d}'],
  ['does nothing when the selection holds a heading', BOLD, '<a\n\\section{B}>', '<a\n\\section{B}>'],
  ['does nothing on a command written with a space before its brace', BOLD, '\\textbf {<a>}', '\\textbf {<a>}'],
];

describe('format: bold and the other toggles', () => {
  it.each([...overleaf, ...added])('%s', async (_what, command, before, after) => {
    const { view, api } = await mount({ initialText: '' });
    place(view, before);
    api().format(command);
    expect(shown(view)).toBe(after);
  });

  it('keeps the direction of a backward selection', async () => {
    const { view, api } = await mount({ initialText: 'a b c d' });
    view.dispatch({ selection: { anchor: 5, head: 2 } });
    api().format(BOLD);
    expect(view.state.doc.toString()).toBe('a \\textbf{b c} d');
    expect(view.state.selection.main.anchor).toBe(13);
    expect(view.state.selection.main.head).toBe(10);
  });

  it('toggles back: bold twice gives the text back', async () => {
    const { view, api } = await mount({ initialText: '' });
    place(view, 'this <is my> range');
    api().format(BOLD);
    api().format(BOLD);
    expect(shown(view)).toBe('this <is my> range');
  });

  it('toggles every selection range in one go', async () => {
    const { view, api } = await mount({ initialText: 'one two three' });
    view.dispatch({ selection: EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.range(8, 13)]) });
    api().format(BOLD);
    expect(view.state.doc.toString()).toBe('\\textbf{one} two \\textbf{three}');
  });
});
