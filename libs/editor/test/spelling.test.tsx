import { Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { spellingStats } from '../src/spelling';
import { frames, mount, viewOf } from './mount';
import { afterPause, marked, marksAre, standInSource, wait } from './spelling-source';

// The spell check's marks and when words are found and sent (spelling.ts), with a stand-in
// source. The counters: spellingStats.finds (spellWords runs) and the source's calls.

const TEXT = 'This is teh text, with a mistkae in it.\nA second line is right.\n';

/** Puts the cursor at the end of `needle` in the text. */
function cursorAfter(view: EditorView, needle: string): void {
  const at = view.state.doc.toString().indexOf(needle);
  if (at < 0) throw new Error(`no ${needle}`);
  view.dispatch({ selection: { anchor: at + needle.length } });
}

/** A text of `lines` lines, each with a word of its own (letters only: a word with a digit is not checked). */
function manyLines(lines: number): { text: string; word: (line: number) => string } {
  const word = (n: number) => `${String.fromCharCode(97 + (n % 26))}${String.fromCharCode(97 + (Math.floor(n / 26) % 26))}${String.fromCharCode(97 + Math.floor(n / 676))}word`;
  const text = Array.from({ length: lines }, (_, n) => `Line ${word(n)} here.`).join('\n');
  return { text, word };
}

describe('spelling: the marks', () => {
  it('marks the misspellings when a file opens, at once, with one call for the visible words', async () => {
    const s = standInSource(['teh', 'mistkae']);
    const finds = spellingStats.finds;
    const { screen } = await mount({ initialText: TEXT, spelling: s.source });
    // Well before the pause: opening a file does not wait for one.
    await marksAre(screen.container, ['teh', 'mistkae'], 600);
    expect(spellingStats.finds - finds).toBe(1);
    expect(s.checks).toHaveLength(1);
    // Each word once, words of one letter and the like never.
    expect([...(s.checks[0] ?? [])].sort()).toEqual(['This', 'in', 'is', 'it', 'line', 'mistkae', 'right', 'second', 'teh', 'text', 'with'].sort());
  });

  it('checks only the running text: commands, labels, keys, math and comments are not sent', async () => {
    const s = standInSource(['teh', 'resultz', 'maxx', 'knuthh']);
    const text = String.raw`\section{Results} teh \cite{knuthh} \label{fig:resultz} $x_{maxx}$ % teh again` + '\n';
    const { screen } = await mount({ initialText: text, spelling: s.source });
    await marksAre(screen.container, ['teh']);
    expect(s.sent()).not.toContain('knuthh');
    expect(s.sent()).not.toContain('resultz');
    expect(s.sent()).not.toContain('maxx');
  });

  it('draws the line wavy, in a colour of its own, and puts nothing in the text', async () => {
    const s = standInSource(['teh']);
    const { screen, view } = await mount({ initialText: TEXT, spelling: s.source });
    await marksAre(screen.container, ['teh']);
    const mark = screen.container.querySelector<HTMLElement>('.cm-spellingError');
    const style = getComputedStyle(mark ?? document.body);
    expect(style.textDecorationLine).toBe('underline');
    expect(style.textDecorationStyle).toBe('wavy');
    expect(style.textDecorationColor).toBe('rgb(185, 28, 28)');
    expect(view.state.doc.toString()).toBe(TEXT);
  });

  it('nothing is found, sent or marked without a source or in a read-only editor; given one, it checks', async () => {
    const s = standInSource(['teh']);
    const finds = spellingStats.finds;
    const { screen, rerender } = await mount({ initialText: TEXT });
    await rerender({ spelling: s.source, readOnly: true });
    await afterPause();
    expect(spellingStats.finds).toBe(finds);
    expect(s.checks).toHaveLength(0);
    expect(marked(screen.container)).toEqual([]);
    await rerender({ spelling: s.source, readOnly: false });
    await marksAre(screen.container, ['teh']);
    // Read-only again: the marks go with the spell check.
    await rerender({ spelling: s.source, readOnly: true });
    expect(marked(screen.container)).toEqual([]);
  });

  it('a new key forgets every answer and checks again at once; the same key keeps them', async () => {
    const s = standInSource(['teh', 'mistkae']);
    const { screen, rerender } = await mount({ initialText: TEXT, spelling: s.source });
    await marksAre(screen.container, ['teh', 'mistkae']);
    await rerender({ spelling: s.source });
    await wait(200);
    expect(s.checks).toHaveLength(1);
    // Another language: "teh" is right there, "mistkae" still wrong.
    s.wrong.delete('teh');
    s.source.key = 'de';
    await rerender({ spelling: s.source });
    // The old marks are void at once, before any answer.
    expect(marked(screen.container)).toEqual([]);
    await marksAre(screen.container, ['mistkae'], 600);
    expect(s.checks).toHaveLength(2);
    expect(s.checks[1]).toContain('teh');
  });

  it('a new source object starts again', async () => {
    const a = standInSource(['teh']);
    const b = standInSource(['mistkae']);
    const { screen, rerender } = await mount({ initialText: TEXT, spelling: a.source });
    await marksAre(screen.container, ['teh']);
    await rerender({ spelling: b.source });
    await marksAre(screen.container, ['mistkae'], 600);
  });

  it('sends a word that appears many times once, and never again for the same key', async () => {
    const s = standInSource(['teh']);
    const { screen, view } = await mount({ initialText: 'teh teh and teh.\n', spelling: s.source });
    await marksAre(screen.container, ['teh', 'teh', 'teh']);
    expect(s.sent().filter((w) => w === 'teh')).toHaveLength(1);
    // A pause later, with another teh typed: nothing new to ask.
    view.dispatch({ changes: { from: view.state.doc.length, insert: 'teh\n' }, userEvent: 'input.type' });
    await afterPause();
    await marksAre(screen.container, ['teh', 'teh', 'teh', 'teh']);
    expect(s.sent().filter((w) => w === 'teh')).toHaveLength(1);
    expect(s.checks).toHaveLength(1);
  });
});

describe('spelling: when words are found and sent', () => {
  it('one spellWords per pause, and nothing sent while typing continuously', async () => {
    const s = standInSource(['teh', 'typedd']);
    const { screen, view, textbox } = await mount({ initialText: TEXT, spelling: s.source });
    await marksAre(screen.container, ['teh']);
    const finds = spellingStats.finds;
    const checks = s.checks.length;
    await textbox.click();
    cursorAfter(view, 'right.');
    // Typing for well over a pause, a key every 150 ms: nothing is found or sent meanwhile.
    for (const key of ' typedd and more'.split('')) {
      await userEvent.keyboard(key === ' ' ? ' ' : key);
      await wait(150);
      expect(spellingStats.finds).toBe(finds);
      expect(s.checks).toHaveLength(checks);
    }
    await afterPause();
    expect(spellingStats.finds).toBe(finds + 1);
    expect(s.checks).toHaveLength(checks + 1);
    expect(s.checks.at(-1)).toEqual(expect.arrayContaining(['typedd', 'more']));
    await marksAre(screen.container, ['teh', 'typedd']);
  });

  it('a collaborator’s edit is checked after the same pause', async () => {
    const s = standInSource(['teh', 'peerr']);
    const { screen, view } = await mount({ initialText: TEXT, spelling: s.source });
    await marksAre(screen.container, ['teh']);
    const finds = spellingStats.finds;
    // A change with no user event, as a binding brings a peer's edit.
    view.dispatch({ changes: { from: 0, insert: 'peerr ' }, annotations: Transaction.addToHistory.of(false) });
    await wait(500);
    expect(spellingStats.finds).toBe(finds);
    await afterPause();
    expect(spellingStats.finds).toBe(finds + 1);
    await marksAre(screen.container, ['peerr', 'teh']);
  });

  it('sends only the visible words; scrolling sends the newly visible ones without finding the words again', async () => {
    const { text, word } = manyLines(600);
    const s = standInSource([word(2), word(590)]);
    const { screen, view } = await mount({ initialText: text, spelling: s.source });
    await marksAre(screen.container, [word(2)]);
    const finds = spellingStats.finds;
    const first = s.checks[0] ?? [];
    expect(first).toContain(word(0));
    expect(first).not.toContain(word(590));
    // Far fewer than the file's words: the visible lines and CodeMirror's margin.
    expect(first.length).toBeLessThan(150);
    view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(595).from, { y: 'center' }) });
    await marksAre(screen.container, [word(590)]);
    expect(spellingStats.finds).toBe(finds);
    expect(s.checks).toHaveLength(2);
    expect(s.checks[1]).toContain(word(590));
    expect(s.checks[1]).not.toContain(word(0));
    // Back to the top: every word there is known; nothing is sent, the mark is drawn again.
    view.dispatch({ effects: EditorView.scrollIntoView(0, { y: 'start' }) });
    await marksAre(screen.container, [word(2)]);
    expect(s.checks).toHaveLength(2);
  });

  it('a hidden editor finds and sends nothing, and checks when shown', async () => {
    const s = standInSource(['teh']);
    const finds = spellingStats.finds;
    const { screen, rerender } = await mount({ initialText: TEXT });
    const box = screen.container.firstElementChild as HTMLElement;
    box.style.display = 'none';
    await rerender({ spelling: s.source });
    await afterPause();
    expect(spellingStats.finds).toBe(finds);
    expect(s.checks).toHaveLength(0);
    box.style.display = '';
    await marksAre(screen.container, ['teh']);
    // Hidden again, while a collaborator edits: nothing until shown.
    const view = viewOf(screen.container);
    box.style.display = 'none';
    await frames();
    view.dispatch({ changes: { from: 0, insert: 'wrng ' } });
    s.wrong.add('wrng');
    await afterPause();
    expect(s.checks).toHaveLength(1);
    box.style.display = '';
    await marksAre(screen.container, ['wrng', 'teh']);
    expect(s.checks).toHaveLength(2);
  });
});

describe('spelling: marks and edits', () => {
  it('a mark goes at once when its word is edited, and comes back after the pause if still wrong', async () => {
    const s = standInSource(['teh', 'tehx']);
    const { screen, view, textbox } = await mount({ initialText: TEXT, spelling: s.source });
    await marksAre(screen.container, ['teh']);
    await textbox.click();
    cursorAfter(view, 'teh');
    await userEvent.keyboard('x');
    await frames();
    // At once: no underline left on half a word.
    expect(marked(screen.container)).toEqual([]);
    await afterPause();
    await marksAre(screen.container, ['tehx']);
  });

  it('a mark stays when a space is typed against it, and moves with the text', async () => {
    const s = standInSource(['teh']);
    const { screen, view, textbox } = await mount({ initialText: TEXT, spelling: s.source });
    await marksAre(screen.container, ['teh']);
    await textbox.click();
    cursorAfter(view, 'teh');
    await userEvent.keyboard(' ');
    view.dispatch({ changes: { from: 0, insert: 'Well, ' } });
    await frames();
    expect(marked(screen.container)).toEqual(['teh']);
  });

  it('an answer for text that changed meanwhile: moved with the text, and an edited word not marked from it', async () => {
    const s = standInSource(['teh', 'wrng', 'wrngx'], { hold: true });
    const { screen, view, textbox } = await mount({ initialText: 'Here teh and wrng too.\n', spelling: s.source });
    await expect.poll(() => s.held.length).toBe(1);
    // While the answer is on its way: a collaborator inserts before both words, and the user
    // types into one of them.
    view.dispatch({ changes: { from: 0, insert: 'Now ' } });
    await textbox.click();
    cursorAfter(view, 'wrng');
    await userEvent.keyboard('x');
    s.held[0]?.release();
    await wait(200);
    // teh is marked where it is now; wrngx is not marked from the answer about wrng.
    expect(marked(screen.container)).toEqual(['teh']);
    const mark = screen.container.querySelector('.cm-spellingError');
    expect(mark?.textContent).toBe('teh');
    // After the pause, the new word is checked (wrngx: a new question, released here).
    await afterPause();
    await expect.poll(() => s.held.length).toBe(2);
    expect(s.held[1]?.words).toContain('wrngx');
    expect(s.held[1]?.words).not.toContain('teh');
    s.held[1]?.release();
    await marksAre(screen.container, ['teh', 'wrngx']);
  });

  it('a failed or malformed answer marks nothing, and the words are asked again later', async () => {
    let calls = 0;
    const source = {
      key: 'k',
      check: (words: readonly string[]) => {
        calls++;
        if (calls === 1) return Promise.reject(new Error('worker gone'));
        if (calls === 2) return Promise.resolve('nonsense' as unknown as boolean[]);
        return Promise.resolve(words.map((w) => w !== 'teh'));
      },
      suggest: () => Promise.resolve([]),
    };
    const { screen, view } = await mount({ initialText: TEXT, spelling: source });
    await expect.poll(() => calls).toBe(1);
    view.dispatch({ changes: { from: view.state.doc.length, insert: ' ' } });
    await afterPause();
    expect(calls).toBe(2);
    expect(marked(screen.container)).toEqual([]);
    view.dispatch({ changes: { from: view.state.doc.length, insert: ' ' } });
    await afterPause();
    await marksAre(screen.container, ['teh']);
  });
});

describe('spelling: cleaning up', () => {
  it('after the editor is gone, no timer runs and a late answer does nothing', async () => {
    const s = standInSource(['teh'], { hold: true });
    const finds = spellingStats.finds;
    const { screen, view } = await mount({ initialText: TEXT, spelling: s.source });
    await expect.poll(() => s.held.length).toBe(1);
    view.dispatch({ changes: { from: 0, insert: 'x ' } });
    await screen.unmount();
    s.held[0]?.release();
    await afterPause();
    expect(spellingStats.finds).toBe(finds + 1);
    expect(s.checks).toHaveLength(1);
  });

  it('removing the prop removes the marks, the timers and the pending answers', async () => {
    const s = standInSource(['teh'], { hold: true });
    const { screen, view, rerender } = await mount({ initialText: TEXT, spelling: s.source });
    await expect.poll(() => s.held.length).toBe(1);
    s.held[0]?.release();
    await marksAre(screen.container, ['teh']);
    view.dispatch({ changes: { from: 0, insert: 'mistkae ' } });
    await rerender({ spelling: undefined });
    expect(marked(screen.container)).toEqual([]);
    await afterPause();
    expect(s.checks).toHaveLength(1);
    expect(marked(screen.container)).toEqual([]);
  });
});
