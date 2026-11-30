import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { listMarker } from '../src/visual/build';
import { frames, mount } from './mount';
import { at, cursor, drawnText } from './visual-helpers';

/*
 * Lists in the visual mode (Task 2, Step 3): markers in place of \item (bullets by level,
 * numbers that count, LaTeX's own labels), and Enter, Tab, Shift-Tab, Backspace and Delete.
 */

async function list(text: string, props: Parameters<typeof mount>[0] = {}) {
  const m = await mount({ initialText: text, mode: 'visual', ...props });
  await m.textbox.click();
  await cursor(m.view, m.view.state.doc.length);
  return m;
}

const markers = (root: HTMLElement) => [...root.querySelectorAll('.cm-ol-visual-itemMarker')].map((e) => e.textContent);

describe('markers', () => {
  it('draws bullets by level and numbers that count, nested, hidden from assistive technology', async () => {
    const text = [
      '\\begin{itemize}',
      '  \\item a',
      '  \\begin{itemize}',
      '    \\item b',
      '    \\begin{enumerate}',
      '      \\item c',
      '      \\item d',
      '      \\begin{enumerate}',
      '        \\item e',
      '      \\end{enumerate}',
      '    \\end{enumerate}',
      '  \\end{itemize}',
      '  \\item f',
      '\\end{itemize}',
      'after',
    ].join('\n');
    const { view } = await list(text);
    expect(markers(view.contentDOM)).toEqual(['•', '–', '1.', '2.', '(a)', '•']);
    for (const m of view.contentDOM.querySelectorAll('.cm-ol-visual-item')) expect(m.getAttribute('aria-hidden')).toBe('true');
    // The \begin and \end lines are hidden while the cursor is off them.
    expect(drawnText(view)).not.toContain('\\begin');
    expect(drawnText(view)).toContain('after');
  });

  it('LaTeX’s labels by depth of each kind', () => {
    expect([1, 2, 3].map((n) => listMarker('enumerate', n, 1))).toEqual(['1.', '2.', '3.']);
    expect(listMarker('enumerate', 4, 3)).toBe('iv.');
    expect(listMarker('enumerate', 27, 2)).toBe('(aa)');
    expect(listMarker('enumerate', 2, 4)).toBe('B.');
    expect([1, 2, 3, 4].map((d) => listMarker('itemize', 1, d))).toEqual(['•', '–', '∗', '·']);
  });

  it('an item’s own label, and a description’s term in bold', async () => {
    const { view } = await list('\\begin{itemize}\n\\item[x] a\n\\end{itemize}\n\\begin{description}\n\\item[Term] text\n\\end{description}\nz');
    expect(markers(view.contentDOM)).toEqual(['x', '']);
    expect(view.contentDOM.querySelector('.cm-ol-visual-term')?.textContent).toBe('Term');
    expect(drawnText(view)).toContain('Term text');
  });

  it('shows the list’s \\begin and \\end lines as source when the cursor is on either, and hides both when it leaves', async () => {
    const { view } = await list('\\begin{itemize}\n\\item a\n\\end{itemize}\nz');
    expect(drawnText(view)).not.toContain('\\begin{itemize}');
    expect(drawnText(view)).not.toContain('\\end{itemize}');
    await cursor(view, 3);
    expect(drawnText(view)).toContain('\\begin{itemize}');
    expect(drawnText(view)).toContain('\\end{itemize}');
    await cursor(view, view.state.doc.length);
    expect(drawnText(view)).not.toContain('\\begin{itemize}');
  });

  it('keeps the cursor after a marker: a click, Home, and Left from the item’s start', async () => {
    const { view } = await list('\\begin{itemize}\n  \\item one\n  \\item two\n\\end{itemize}\nz');
    const two = at(view, 'two');
    await cursor(view, two + 2);
    await userEvent.keyboard('{Home}');
    expect(view.state.selection.main.head).toBe(two);
    await userEvent.keyboard('{ArrowLeft}');
    expect(view.state.selection.main.head).toBe(at(view, 'one') + 3);
    view.dispatch({ selection: { anchor: at(view, '\\item', 1) - 1 } });
    expect(view.state.selection.main.head).toBe(two);
  });
});

describe('Enter', () => {
  it('continues the list with a new item at the same indent, splitting the text', async () => {
    const { view } = await list('\\begin{itemize}\n  \\item onetwo\n\\end{itemize}\nz');
    await cursor(view, at(view, 'two'));
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.toString()).toBe('\\begin{itemize}\n  \\item one\n  \\item two\n\\end{itemize}\nz');
    expect(view.state.selection.main.head).toBe(at(view, 'two'));
    expect(markers(view.contentDOM)).toEqual(['•', '•']);
  });

  it('numbers the new item', async () => {
    const { view } = await list('\\begin{enumerate}\n\\item a\n\\end{enumerate}\nz');
    await cursor(view, at(view, 'item a') + 6);
    await userEvent.keyboard('{Enter}b');
    expect(view.state.doc.toString()).toBe('\\begin{enumerate}\n\\item a\n\\item b\n\\end{enumerate}\nz');
    await cursor(view, view.state.doc.length);
    expect(markers(view.contentDOM)).toEqual(['1.', '2.']);
  });

  it('on an empty last item leaves the list onto a new line', async () => {
    const { view } = await list('\\begin{itemize}\n\\item a\n\\end{itemize}\nz');
    await cursor(view, at(view, 'a') + 1);
    await userEvent.keyboard('{Enter}{Enter}b');
    expect(view.state.doc.toString()).toBe('\\begin{itemize}\n\\item a\n\\end{itemize}\nb\nz');
  });

  it('on an empty last item of a nested list continues the list around it', async () => {
    const text = '\\begin{itemize}\n  \\item a\n  \\begin{itemize}\n    \\item b\n  \\end{itemize}\n\\end{itemize}\nz';
    const { view } = await list(text);
    await cursor(view, at(view, 'item b') + 6);
    await userEvent.keyboard('{Enter}{Enter}c');
    expect(view.state.doc.toString()).toBe('\\begin{itemize}\n  \\item a\n  \\begin{itemize}\n    \\item b\n  \\end{itemize}\n  \\item c\n\\end{itemize}\nz');
  });

  it('in a description puts the cursor in the new term’s brackets', async () => {
    const { view } = await list('\\begin{description}\n\\item[A] a\n\\end{description}\nz');
    await cursor(view, at(view, ' a') + 2);
    await userEvent.keyboard('{Enter}B');
    expect(view.state.doc.toString()).toBe('\\begin{description}\n\\item[A] a\n\\item[B] \n\\end{description}\nz');
  });

  it('outside a list, inside an argument in an item, or in source mode, is a plain line break', async () => {
    const { view, rerender } = await list('x\n\\begin{itemize}\n\\item \\textbf{ab}\n\\end{itemize}\nz');
    await cursor(view, 1);
    await userEvent.keyboard('{Enter}');
    expect(view.state.doc.toString().startsWith('x\n\n\\begin')).toBe(true);
    await cursor(view, at(view, 'ab') + 1);
    await userEvent.keyboard('{Enter}');
    const items = () => view.state.doc.toString().split('\\item').length - 1;
    expect(view.state.doc.toString()).toMatch(/\\textbf\{a\n\s*b\}/);
    expect(items()).toBe(1);
    await rerender({ mode: 'source' });
    await cursor(view, view.state.doc.toString().indexOf('\\item') + 6);
    await userEvent.keyboard('{Enter}');
    expect(items()).toBe(1);
  });

  it('is one undo step', async () => {
    const { view } = await list('\\begin{itemize}\n\\item a\n\\end{itemize}\nz');
    await cursor(view, at(view, 'a') + 1);
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(view.state.doc.toString()).toBe('\\begin{itemize}\n\\item a\n\\end{itemize}\nz');
  });
});

describe('Tab and Shift-Tab', () => {
  it('Tab at an item’s start nests it under the item before; Shift-Tab brings it back', async () => {
    const text = '\\begin{itemize}\n  \\item a\n  \\item b\n\\end{itemize}\nz';
    const { view } = await list(text);
    await cursor(view, at(view, 'item b') + 5);
    await userEvent.keyboard('{Tab}');
    expect(view.state.doc.toString()).toBe('\\begin{itemize}\n  \\item a\n  \\begin{itemize}\n    \\item b\n  \\end{itemize}\n\\end{itemize}\nz');
    expect(view.state.selection.main.head).toBe(at(view, 'item b') + 5);
    await cursor(view, view.state.doc.length);
    expect(markers(view.contentDOM)).toEqual(['•', '–']);
    await cursor(view, at(view, 'item b') + 5);
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
    expect(view.state.doc.toString()).toBe(text);
  });

  it('Tab in a new, empty item nests it and keeps the cursor in it: what is typed next is the item’s text', async () => {
    const { view } = await list('\\begin{itemize}\n  \\item a\n\\end{itemize}\nz');
    await cursor(view, at(view, 'item a') + 6);
    await userEvent.keyboard('{Enter}{Tab}b');
    expect(view.state.doc.toString()).toBe('\\begin{itemize}\n  \\item a\n  \\begin{itemize}\n    \\item b\n  \\end{itemize}\n\\end{itemize}\nz');
  });

  it('Tab after a nested list of the same kind moves the item into it', async () => {
    const { view } = await list('\\begin{itemize}\n  \\item a\n  \\begin{itemize}\n    \\item b\n  \\end{itemize}\n  \\item c\n\\end{itemize}\nz');
    await cursor(view, at(view, 'c'));
    await userEvent.keyboard('{Tab}');
    expect(view.state.doc.toString()).toBe('\\begin{itemize}\n  \\item a\n  \\begin{itemize}\n    \\item b\n    \\item c\n  \\end{itemize}\n\\end{itemize}\nz');
  });

  it('Shift-Tab on a middle item splits the nested list around it', async () => {
    const { view } = await list('\\begin{itemize}\n\\item a\n\\begin{itemize}\n  \\item b\n  \\item c\n  \\item d\n\\end{itemize}\n\\end{itemize}\nz');
    await cursor(view, at(view, 'c'));
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
    expect(view.state.doc.toString()).toBe('\\begin{itemize}\n\\item a\n\\begin{itemize}\n  \\item b\n\\end{itemize}\n\\item c\n\\begin{itemize}\n  \\item d\n\\end{itemize}\n\\end{itemize}\nz');
  });

  it('Tab on the first item, or Shift-Tab in a top-level list, changes nothing; Tab elsewhere is CodeMirror’s', async () => {
    const text = '\\begin{itemize}\n\\item a\n\\end{itemize}\nz';
    const { view } = await list(text);
    await cursor(view, at(view, 'a'));
    await userEvent.keyboard('{Tab}{Shift>}{Tab}{/Shift}');
    expect(view.state.doc.toString()).toBe(text);
    await cursor(view, view.state.doc.length);
    await userEvent.keyboard('{Tab}');
    expect(view.state.doc.toString()).not.toBe(text);
  });
});

describe('Backspace and Delete beside a marker', () => {
  it('Backspace at an item’s start joins it to the item before; at the first item it does nothing', async () => {
    const { view } = await list('\\begin{itemize}\n  \\item one\n  \\item two\n\\end{itemize}\nz');
    await cursor(view, at(view, 'one'));
    await userEvent.keyboard('{Backspace}');
    expect(view.state.doc.toString()).toBe('\\begin{itemize}\n  \\item one\n  \\item two\n\\end{itemize}\nz');
    await cursor(view, at(view, 'two'));
    await userEvent.keyboard('{Backspace}');
    expect(view.state.doc.toString()).toBe('\\begin{itemize}\n  \\item onetwo\n\\end{itemize}\nz');
    expect(view.state.selection.main.head).toBe(at(view, 'two'));
  });

  it('Delete at the end of an item joins the next one to it', async () => {
    const { view } = await list('\\begin{itemize}\n  \\item one\n  \\item two\n\\end{itemize}\nz');
    await cursor(view, at(view, 'one') + 3);
    await userEvent.keyboard('{Delete}');
    expect(view.state.doc.toString()).toBe('\\begin{itemize}\n  \\item onetwo\n\\end{itemize}\nz');
  });

  it('Backspace after a description’s term deletes the term’s last letter, never a hidden bracket', async () => {
    const { view } = await list('\\begin{description}\n\\item[AB] text\n\\end{description}\nz');
    // Right after the hidden `]`.
    await cursor(view, at(view, 'AB') + 3);
    await userEvent.keyboard('{Backspace}');
    expect(view.state.doc.toString()).toBe('\\begin{description}\n\\item[A] text\n\\end{description}\nz');
  });

  it('Backspace under a hidden line puts the cursor on it (its source shows) and deletes nothing', async () => {
    const text = '\\begin{figure}\nInside\n\\end{figure}\nz';
    const { view } = await list(text);
    await cursor(view, at(view, 'Inside'));
    await userEvent.keyboard('{Backspace}');
    await frames();
    expect(view.state.doc.toString()).toBe(text);
    expect(drawnText(view)).toContain('\\begin{figure}');
  });
});

describe('in a read-only editor', () => {
  it('Enter, Tab and Backspace change nothing', async () => {
    const text = '\\begin{itemize}\n\\item a\n\\item b\n\\end{itemize}\nz';
    const { view } = await list(text, { readOnly: true });
    await cursor(view, at(view, 'item b') + 5);
    await userEvent.keyboard('{Enter}{Tab}{Backspace}{Shift>}{Tab}{/Shift}');
    expect(view.state.doc.toString()).toBe(text);
  });
});
