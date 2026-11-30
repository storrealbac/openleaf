import { undo, undoDepth } from '@codemirror/commands';
import { Annotation } from '@codemirror/state';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { LatexEditorProps } from '../src/index';
import { MAX_OPEN_TAGS, MAX_PASTE_HTML, nestsTooDeep } from '../src/visual/paste';
import { frames, mount } from './mount';

/*
 * Pasting formatted text in the visual mode (M4h Part 2, Task 6; src/visual/paste.ts): the
 * clipboard's HTML as LaTeX, when the ordinary paste is used instead, the control after a
 * paste, the plain-text key, and what hostile HTML can and cannot do. The LaTeX itself is the
 * domain's converter's (packages/domain/src/rich-paste.ts, tested there); here only enough of
 * it to see that it arrives.
 *
 * Clipboard events are built by hand: a DataTransfer with `text/html` and `text/plain`,
 * dispatched on the editing area as the browser would. Written without being run (see the
 * task's report): the organizer runs them.
 */

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? 'Meta' : 'Control';
const OPTIONS_SHOWN = isMac ? '⌥⌘V' : 'Ctrl+Alt+V';
const CONTROL = 'Pasted with formatting';

type Clip = Readonly<Record<string, string>> | DataTransfer;

/** Dispatches a paste of `clip` on the editing area, as the browser does; returns the event. */
function paste(view: EditorView, clip: Clip): ClipboardEvent {
  let data: DataTransfer;
  if (clip instanceof DataTransfer) data = clip;
  else {
    data = new DataTransfer();
    for (const [type, value] of Object.entries(clip)) data.setData(type, value);
  }
  const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
  view.contentDOM.dispatchEvent(event);
  return event;
}

/** A visual-mode editor holding `marked` without its `|`, the cursor there, focused. */
async function editor(marked: string, props: Partial<LatexEditorProps> = {}) {
  const pos = marked.indexOf('|');
  const text = marked.replace('|', '');
  const m = await mount({ initialText: text, mode: 'visual', ...props }, { height: 300 });
  m.view.focus();
  m.view.dispatch({ selection: { anchor: pos < 0 ? text.length : pos }, userEvent: 'select' });
  await frames();
  return m;
}

const doc = (view: EditorView) => view.state.doc.toString();
const control = (view: EditorView) => view.dom.querySelector<HTMLButtonElement>('.cm-ol-paste-button');
const announced = (view: EditorView) => view.dom.querySelector('.cm-announced')?.textContent ?? '';

describe('formatted paste: what arrives', () => {
  it.each([
    ['bold', '<meta charset="utf-8"><b>bold</b> text', 'bold text', 'Start: |', 'Start: \\textbf{bold} text'],
    ['italic', '<i>it</i> and <em>em</em>', 'it and em', '|', '\\textit{it} and \\textit{em}'],
    ['a heading', '<h2>Results</h2><p>Text</p>', 'Results\nText', '|', '\\subsection{Results}\n\nText'],
    [
      'nested lists',
      '<ul><li>One<ul><li>Inner</li></ul></li><li>Two</li></ul>',
      'One\nInner\nTwo',
      '|',
      '\\begin{itemize}\n    \\item One\n    \\begin{itemize}\n        \\item Inner\n    \\end{itemize}\n    \\item Two\n\\end{itemize}',
    ],
    ['a link', '<a href="https://example.com/a_b?x=1#top">the site</a>', 'the site', '|', '\\href{https://example.com/a_b?x=1\\#top}{the site}'],
    [
      'a table',
      '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>',
      'A\tB\n1\t2',
      '|',
      '\\begin{tabular}{ll}\n\\textbf{A} & \\textbf{B} \\\\\n1 & 2 \\\\\n\\end{tabular}',
    ],
    ['a paragraph break', '<p>One</p><p>Two</p>', 'One\n\nTwo', '|', 'One\n\nTwo'],
    ['LaTeX-looking text, escaped', '<b>\\input{x} $y$ 100%</b>', '\\input{x} $y$ 100%', '|', '\\textbf{\\textbackslash{}input\\{x\\} \\$y\\$ 100\\%}'],
  ])('%s', async (_name, html, plain, marked, expected) => {
    const { view } = await editor(marked);
    const event = paste(view, { 'text/html': html, 'text/plain': plain });
    expect(event.defaultPrevented).toBe(true);
    expect(doc(view)).toBe(expected);
    // The cursor at the end of what was pasted.
    expect(view.state.selection.main.head).toBe(expected.length);
  });

  it('replaces the selection', async () => {
    const { view } = await editor('keep REPLACE keep');
    view.dispatch({ selection: { anchor: 5, head: 12 }, userEvent: 'select' });
    paste(view, { 'text/html': '<b>new</b>', 'text/plain': 'new' });
    expect(doc(view)).toBe('keep \\textbf{new} keep');
  });
});

describe('formatted paste: word processors', () => {
  it('Google Docs: the `<b style="font-weight:normal">` around everything is not bold; styles decide', async () => {
    const html =
      '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-0a1b2c3d">' +
      '<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;">' +
      '<span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;font-weight:700;vertical-align:baseline;white-space:pre-wrap;">Bold</span>' +
      '<span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;font-weight:400;font-style:italic;vertical-align:baseline;white-space:pre-wrap;"> and italic</span></p>' +
      '<p dir="ltr" style="line-height:1.38;"><span style="font-size:11pt;font-weight:400;vertical-align:baseline;">Second</span></p>' +
      '</b><br class="Apple-interchange-newline">';
    const { view } = await editor('|');
    paste(view, { 'text/html': html, 'text/plain': 'Bold and italic\nSecond' });
    expect(doc(view)).toBe('\\textbf{Bold} \\textit{and italic}\n\nSecond');
  });

  it('Word: only what lies between StartFragment and EndFragment; meta, style, comments and o:p leave nothing', async () => {
    const html =
      '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">' +
      '<head><meta http-equiv=Content-Type content="text/html; charset=utf-8"><meta name=ProgId content=Word.Document>' +
      '<!--[if gte mso 9]><xml><w:WordDocument><w:View>Normal</w:View></w:WordDocument></xml><![endif]-->' +
      '<style><!-- p.MsoNormal {margin:0cm; font-size:11.0pt;} --></style></head>' +
      "<body lang=EN-GB style='tab-interval:36.0pt'><p>Not selected</p><!--StartFragment-->" +
      "<p class=MsoNormal><b><span style='font-size:12.0pt;mso-bidi-font-size:11.0pt'>Hello</span></b>" +
      "<span style='font-size:12.0pt;mso-bidi-font-size:11.0pt'> world<o:p></o:p></span></p>" +
      "<p class=MsoNormal><i><span style='mso-fareast-language:EN-GB'>Second</span></i><o:p>&nbsp;</o:p></p>" +
      '<!--EndFragment--><p>Also not selected</p></body></html>';
    const { view } = await editor('|');
    paste(view, { 'text/html': html, 'text/plain': 'Hello world\r\nSecond' });
    expect(doc(view)).toBe('\\textbf{Hello} world\n\n\\textit{Second}');
    // Comments are not content: nothing is said about them.
    expect(announced(view)).not.toContain('Comments');
  });

  it('a span soup from a web page: only the styles that mean something', async () => {
    const html =
      '<div style="font-family: Georgia"><span style="color: rgb(0, 0, 0)"><span style="font-weight: 600">Heavy</span> ' +
      '<span style="font-style: oblique 10deg">slanted</span> <span style="font-weight: 400">light</span></span></div>';
    const { view } = await editor('|');
    paste(view, { 'text/html': html, 'text/plain': 'Heavy slanted light' });
    expect(doc(view)).toBe('\\textbf{Heavy} \\textit{slanted} light');
  });
});

describe('the ordinary paste (the plain text, unchanged)', () => {
  it('when the HTML holds nothing but plain text in one block', async () => {
    const { view } = await editor('a |b');
    paste(view, { 'text/html': '<meta charset="utf-8"><span style="color: rgb(32, 33, 36); font-family: Arial">just text</span>', 'text/plain': 'just text' });
    expect(doc(view)).toBe('a just textb');
    await frames();
    expect(control(view)).toBeNull();
  });

  it('when escaping is all the conversion would add (a decision: as a plain-text clipboard would)', async () => {
    const { view } = await editor('|');
    paste(view, { 'text/html': '<p>50% of $x</p>', 'text/plain': '50% of $x' });
    expect(doc(view)).toBe('50% of $x');
  });

  it('when there is no HTML', async () => {
    const { view } = await editor('|');
    paste(view, { 'text/plain': '\\textbf{a} & b' });
    expect(doc(view)).toBe('\\textbf{a} & b');
    expect(control(view)).toBeNull();
  });

  it('when the HTML is an editor’s drawing (copied out of CodeMirror)', async () => {
    const { view } = await editor('|');
    paste(view, { 'text/html': '<div class="cm-content"><div class="cm-line">Some <span class="cm-ol-visual-bold">bold</span></div></div>', 'text/plain': 'Some \\textbf{bold}' });
    expect(doc(view)).toBe('Some \\textbf{bold}');
  });

  it('when the HTML is VS Code’s', async () => {
    const { view } = await editor('|');
    paste(view, { 'text/html': '<div><span style="color: #569cd6;">\\section</span>{A}</div>', 'text/plain': '\\section{A}', 'vscode-editor-data': '{"mode":"latex"}' });
    expect(doc(view)).toBe('\\section{A}');
  });

  it('when everything is one code block (LaTeX copied from a web page)', async () => {
    const { view } = await editor('|');
    paste(view, { 'text/html': '<pre><code class="language-latex">\\begin{equation}\n  x^2\n\\end{equation}</code></pre>', 'text/plain': '\\begin{equation}\n  x^2\n\\end{equation}' });
    expect(doc(view)).toBe('\\begin{equation}\n  x^2\n\\end{equation}');
  });

  it(`when the HTML is longer than ${MAX_PASTE_HTML} characters`, async () => {
    const { view } = await editor('|');
    const html = '<b>x</b>'.repeat(Math.ceil(MAX_PASTE_HTML / 8) + 1);
    paste(view, { 'text/html': html, 'text/plain': 'plain instead' });
    expect(doc(view)).toBe('plain instead');
  });

  it('copying out of the visual mode and pasting back gives the same source', async () => {
    const source = 'Some \\textbf{bold} and \\section{A} $x^2$ text';
    const { view } = await editor(`${source}|`);
    view.dispatch({ selection: { anchor: 0, head: source.length }, userEvent: 'select' });
    await frames();
    const clip = new DataTransfer();
    view.contentDOM.dispatchEvent(new ClipboardEvent('copy', { clipboardData: clip, bubbles: true, cancelable: true }));
    // CodeMirror puts only plain text on the clipboard: no HTML of its decorations.
    expect([...clip.types]).toEqual(['text/plain']);
    view.dispatch({ selection: { anchor: source.length }, userEvent: 'select' });
    paste(view, clip);
    expect(doc(view)).toBe(source + source);
  });

  it('in source mode: CodeMirror’s own paste, the plain text', async () => {
    const m = await mount({ initialText: '' });
    m.view.focus();
    paste(m.view, { 'text/html': '<b>bold</b> <i>it</i>', 'text/plain': 'bold it' });
    expect(doc(m.view)).toBe('bold it');
    expect(control(m.view)).toBeNull();
  });

  it('back in source mode after visual: the plain text again', async () => {
    const m = await editor('|');
    await m.rerender({ mode: 'source' });
    paste(m.view, { 'text/html': '<b>bold</b>', 'text/plain': 'bold' });
    expect(doc(m.view)).toBe('bold');
  });
});

describe('read-only', () => {
  it('refuses a formatted paste, as every paste', async () => {
    const { view } = await editor('fixed|', { readOnly: true });
    paste(view, { 'text/html': '<b>bold</b>', 'text/plain': 'bold' });
    expect(doc(view)).toBe('fixed');
    expect(control(view)).toBeNull();
  });

  it('refuses it with a binding too, whose peers’ changes still arrive', async () => {
    const { view } = await mount({ binding: ViewPlugin.define(() => ({})), readOnly: true, mode: 'visual' });
    view.dispatch({ changes: { from: 0, insert: 'peer text' } });
    paste(view, { 'text/html': '<b>bold</b>', 'text/plain': 'bold' });
    expect(doc(view)).toBe('peer text');
  });
});

describe('undo', () => {
  it('a formatted paste is one undo step', async () => {
    const { view } = await editor('before |after');
    const depth = undoDepth(view.state);
    paste(view, { 'text/html': '<p>One <b>two</b></p><p>Three</p>', 'text/plain': 'One two\nThree' });
    expect(doc(view)).toBe('before One \\textbf{two}\n\nThreeafter');
    expect(undoDepth(view.state)).toBe(depth + 1);
    undo(view);
    expect(doc(view)).toBe('before after');
  });

  it('is not joined with the typing before or after it', async () => {
    const { view, textbox } = await editor('|');
    await textbox.click();
    await userEvent.keyboard('ab');
    paste(view, { 'text/html': '<b>x</b>', 'text/plain': 'x' });
    await userEvent.keyboard('c');
    expect(doc(view)).toBe('ab\\textbf{x}c');
    undo(view);
    expect(doc(view)).toBe('ab\\textbf{x}');
    undo(view);
    expect(doc(view)).toBe('ab');
  });

  it('"Paste as plain text" is a second step: undo gives back the formatted paste, then the text before', async () => {
    const { view } = await editor('A |B');
    paste(view, { 'text/html': '<b>bold</b> <i>it</i>', 'text/plain': 'bold it' });
    const depth = undoDepth(view.state);
    await page.getByRole('button', { name: CONTROL }).click();
    await page.getByRole('menuitem', { name: 'Paste as plain text' }).click();
    expect(doc(view)).toBe('A bold itB');
    expect(view.state.selection.main.head).toBe('A bold it'.length);
    expect(undoDepth(view.state)).toBe(depth + 1);
    undo(view);
    expect(doc(view)).toBe('A \\textbf{bold} \\textit{it}B');
    undo(view);
    expect(doc(view)).toBe('A B');
  });
});

describe('the user’s edit for a collaboration binding', () => {
  /** As @lib/collab-yjs's binding: every change not from the shared text is the user's, written and (with track changes) suggested. */
  function trackingBinding(text: string) {
    const fromShared = Annotation.define<true>();
    const written: { inserted: string; deleted: number; user: boolean }[] = [];
    const extension = ViewPlugin.define((view) => {
      queueMicrotask(() => view.dispatch({ changes: { from: 0, insert: text }, annotations: fromShared.of(true) }));
      return {
        update(u: ViewUpdate) {
          if (!u.docChanged || u.transactions[0]?.annotation(fromShared)) return;
          const user = u.transactions.every((tr) => tr.isUserEvent('input.paste'));
          u.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => written.push({ inserted: inserted.toString(), deleted: toA - fromA, user }));
        },
      };
    });
    return { extension, written };
  }

  it('the formatted paste and the plain-text choice are written as the user’s (tracked when track changes is on)', async () => {
    const binding = trackingBinding('x ');
    const { view } = await mount({ binding: binding.extension, mode: 'visual' });
    await vi.waitFor(() => expect(doc(view)).toBe('x '));
    view.focus();
    view.dispatch({ selection: { anchor: 2 }, userEvent: 'select' });
    paste(view, { 'text/html': '<b>bold</b>', 'text/plain': 'bold' });
    expect(binding.written).toEqual([{ inserted: '\\textbf{bold}', deleted: 0, user: true }]);
    await page.getByRole('button', { name: CONTROL }).click();
    await page.getByRole('menuitem', { name: 'Paste as plain text' }).click();
    expect(doc(view)).toBe('x bold');
    expect(binding.written.at(-1)).toEqual({ inserted: 'bold', deleted: '\\textbf{bold}'.length, user: true });
  });
});

describe('inside a formula', () => {
  it('converts in math mode: no command, blocks become spaces', async () => {
    const { view } = await editor('$x + |$');
    paste(view, { 'text/html': '<p>a</p><p>b</p>', 'text/plain': 'a\nb' });
    expect(doc(view)).toBe('$x + a b$');
  });

  it('takes the plain text when math mode adds nothing (bold has no meaning there)', async () => {
    const { view } = await editor('$y + |$');
    paste(view, { 'text/html': '<b>x_1</b>', 'text/plain': 'x_1' });
    expect(doc(view)).toBe('$y + x_1$');
  });

  it('in a display formula as well', async () => {
    const { view } = await editor('\\[\n  |\n\\]');
    paste(view, { 'text/html': '<div>p</div><div>q</div>', 'text/plain': 'p\nq' });
    expect(doc(view)).toBe('\\[\n  p q\n\\]');
  });
});

describe('the control after a formatted paste', () => {
  it('appears at the end of the pasted text, named, with its key, out of the tab order', async () => {
    const { view } = await editor('Text |');
    paste(view, { 'text/html': '<b>bold</b>', 'text/plain': 'bold' });
    const button = page.getByRole('button', { name: CONTROL });
    await expect.element(button).toBeVisible();
    const el = control(view);
    expect(el?.getAttribute('aria-haspopup')).toBe('menu');
    expect(el?.getAttribute('aria-expanded')).toBe('false');
    expect(el?.getAttribute('aria-keyshortcuts')).toBe(isMac ? 'Meta+Alt+V' : 'Control+Alt+V');
    expect(el?.tabIndex).toBe(-1);
    // Below the end of the pasted text.
    const end = view.coordsAtPos(view.state.doc.length);
    const box = el?.getBoundingClientRect();
    expect(end).not.toBeNull();
    expect(box && end ? box.top >= end.top : false).toBe(true);
  });

  it('is reached with Mod-Alt-v: the menu opens on "Keep formatting"; arrows move; Enter chooses; the focus comes back', async () => {
    const { view } = await editor('|');
    paste(view, { 'text/html': '<i>it</i> here', 'text/plain': 'it here' });
    await frames();
    await userEvent.keyboard(`{${MOD}>}{Alt>}v{/Alt}{/${MOD}}`);
    await expect.element(page.getByRole('menu', { name: 'Paste options' })).toBeVisible();
    expect(control(view)?.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement?.textContent).toBe('Keep formatting');
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement?.textContent).toBe('Paste as plain text');
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement?.textContent).toBe('Keep formatting');
    await userEvent.keyboard('{End}{Enter}');
    expect(doc(view)).toBe('it here');
    expect(view.hasFocus).toBe(true);
    expect(control(view)).toBeNull();
    expect(announced(view)).toBe('Pasted as plain text.');
  });

  it('"Keep formatting" dismisses it and leaves the text', async () => {
    const { view } = await editor('|');
    paste(view, { 'text/html': '<b>b</b>', 'text/plain': 'b' });
    await page.getByRole('button', { name: CONTROL }).click();
    await page.getByRole('menuitem', { name: 'Keep formatting' }).click();
    expect(doc(view)).toBe('\\textbf{b}');
    expect(control(view)).toBeNull();
    expect(view.hasFocus).toBe(true);
  });

  it('Escape in the menu dismisses it and gives the focus back; Tab only closes the menu', async () => {
    const { view } = await editor('|');
    paste(view, { 'text/html': '<b>b</b>', 'text/plain': 'b' });
    await frames();
    await userEvent.keyboard(`{${MOD}>}{Alt>}v{/Alt}{/${MOD}}`);
    await userEvent.keyboard('{Tab}');
    expect(view.hasFocus).toBe(true);
    expect(control(view)).not.toBeNull();
    expect(control(view)?.getAttribute('aria-expanded')).toBe('false');
    await userEvent.keyboard(`{${MOD}>}{Alt>}v{/Alt}{/${MOD}}`);
    await userEvent.keyboard('{Escape}');
    expect(view.hasFocus).toBe(true);
    expect(control(view)).toBeNull();
    expect(doc(view)).toBe('\\textbf{b}');
  });

  it('goes away on Escape in the text', async () => {
    const { view } = await editor('|');
    paste(view, { 'text/html': '<b>b</b>', 'text/plain': 'b' });
    await frames();
    expect(control(view)).not.toBeNull();
    await userEvent.keyboard('{Escape}');
    await frames();
    expect(control(view)).toBeNull();
    expect(doc(view)).toBe('\\textbf{b}');
  });

  it('goes away on the next edit', async () => {
    const { view } = await editor('|');
    paste(view, { 'text/html': '<b>b</b>', 'text/plain': 'b' });
    await userEvent.keyboard('x');
    expect(doc(view)).toBe('\\textbf{b}x');
    await frames();
    expect(control(view)).toBeNull();
  });

  it('goes away when the cursor leaves the pasted range, not while it moves inside it', async () => {
    const { view } = await editor('Before |');
    paste(view, { 'text/html': '<b>bold</b>', 'text/plain': 'bold' });
    view.dispatch({ selection: { anchor: 'Before \\text'.length }, userEvent: 'select' });
    await frames();
    expect(control(view)).not.toBeNull();
    view.dispatch({ selection: { anchor: 2 }, userEvent: 'select' });
    await frames();
    expect(control(view)).toBeNull();
  });

  it('goes away on undo', async () => {
    const { view } = await editor('|');
    paste(view, { 'text/html': '<b>b</b>', 'text/plain': 'b' });
    await frames();
    expect(control(view)).not.toBeNull();
    undo(view);
    await frames();
    expect(control(view)).toBeNull();
  });

  it('stays through a collaborator’s change elsewhere, and "plain text" still replaces the right range', async () => {
    const { view } = await editor('end|');
    paste(view, { 'text/html': '<b>b</b>', 'text/plain': 'b' });
    // A change with no user event, as a binding brings a peer's.
    view.dispatch({ changes: { from: 0, insert: 'peer ' } });
    await frames();
    expect(control(view)).not.toBeNull();
    await page.getByRole('button', { name: CONTROL }).click();
    await page.getByRole('menuitem', { name: 'Paste as plain text' }).click();
    expect(doc(view)).toBe('peer endb');
  });

  it('goes away when a collaborator changes the pasted text itself', async () => {
    const { view } = await editor('|');
    paste(view, { 'text/html': '<b>bold</b>', 'text/plain': 'bold' });
    view.dispatch({ changes: { from: 9, insert: 'X' } });
    await frames();
    expect(control(view)).toBeNull();
  });

  it('goes away when the editor becomes read-only, and with the visual mode', async () => {
    const m = await editor('|');
    paste(m.view, { 'text/html': '<b>b</b>', 'text/plain': 'b' });
    await m.rerender({ readOnly: true });
    await frames();
    expect(control(m.view)).toBeNull();
    await m.rerender({ readOnly: false });
    m.view.dispatch({ selection: { anchor: m.view.state.doc.length }, userEvent: 'select' });
    paste(m.view, { 'text/html': '<i>i</i>', 'text/plain': 'i' });
    await frames();
    expect(control(m.view)).not.toBeNull();
    await m.rerender({ mode: 'source' });
    await frames();
    expect(control(m.view)).toBeNull();
  });

  it('offers only "Keep formatting" when the clipboard had no plain text', async () => {
    const { view } = await editor('|');
    paste(view, { 'text/html': '<b>b</b>' });
    await page.getByRole('button', { name: CONTROL }).click();
    await expect.element(page.getByRole('menuitem', { name: 'Keep formatting' })).toBeVisible();
    expect(view.dom.querySelectorAll('.cm-ol-paste-item')).toHaveLength(1);
  });
});

describe('the announcement', () => {
  it('says once what was pasted, what was left out, what the result needs and the key', async () => {
    const { view } = await editor('|');
    paste(view, {
      'text/html': '<p>See <a href="https://example.org">the site</a></p><img src="/paste-probe-announce-1.png"><img src="/paste-probe-announce-2.png"><input value="x">',
      'text/plain': 'See the site',
    });
    expect(doc(view)).toBe('See \\href{https://example.org}{the site}');
    expect(announced(view)).toBe(
      `Pasted with formatting. Images were left out. Form fields were left out. It needs \\usepackage{hyperref} in the preamble. Paste options: ${OPTIONS_SHOWN}.`,
    );
    // Said, never inserted: the document has no preamble line added.
    expect(doc(view)).not.toContain('\\usepackage');
  });

  it('says only that it was pasted with formatting when nothing was left out or needed', async () => {
    const { view } = await editor('|');
    paste(view, { 'text/html': '<b>b</b>', 'text/plain': 'b' });
    expect(announced(view)).toBe(`Pasted with formatting. Paste options: ${OPTIONS_SHOWN}.`);
  });
});

describe('Mod-Shift-v: paste as plain text', () => {
  /** The key as the browser sends it, without its default action (which would read the real clipboard). */
  function plainKey(view: EditorView, key = 'V') {
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, code: 'KeyV', ctrlKey: !isMac, metaKey: isMac, shiftKey: true, bubbles: true, cancelable: true }));
  }

  it('marks the paste that follows as plain: the clipboard’s plain text, no control', async () => {
    const { view } = await editor('|');
    plainKey(view);
    paste(view, { 'text/html': '<b>bold</b>', 'text/plain': 'bold' });
    expect(doc(view)).toBe('bold');
    expect(control(view)).toBeNull();
  });

  it('does not take the key: the browser’s own plain-text paste goes on', async () => {
    const { view } = await editor('|');
    const event = new KeyboardEvent('keydown', { key: 'V', code: 'KeyV', ctrlKey: !isMac, metaKey: isMac, shiftKey: true, bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it('marks only the next paste', async () => {
    const { view } = await editor('|');
    plainKey(view);
    paste(view, { 'text/html': '<b>a</b>', 'text/plain': 'a' });
    paste(view, { 'text/html': '<b>b</b>', 'text/plain': 'b' });
    expect(doc(view)).toBe('a\\textbf{b}');
  });

  it('lapses on another key, and after a second', async () => {
    const { view } = await editor('|');
    plainKey(view);
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    paste(view, { 'text/html': '<b>a</b>', 'text/plain': 'a' });
    expect(doc(view)).toBe('\\textbf{a}');
    plainKey(view);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 1500);
    try {
      paste(view, { 'text/html': '<b>b</b>', 'text/plain': 'b' });
    } finally {
      clock.mockRestore();
    }
    expect(doc(view)).toBe('\\textbf{a}\\textbf{b}');
  });
});

describe('the keys with Vim and Emacs', () => {
  it.each(['vim', 'emacs'] as const)('%s: Mod-Alt-v reaches the control', async (keyBindings) => {
    const { view } = await editor('|', { keyBindings });
    paste(view, { 'text/html': '<b>b</b>', 'text/plain': 'b' });
    await frames();
    await userEvent.keyboard(`{${MOD}>}{Alt>}v{/Alt}{/${MOD}}`);
    await expect.element(page.getByRole('menu', { name: 'Paste options' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    expect(control(view)).toBeNull();
    expect(doc(view)).toBe('\\textbf{b}');
  });
});

describe('hostile content', () => {
  const probe = () => (window as unknown as { __pasteProbe?: string }).__pasteProbe;
  const requests = () => performance.getEntriesByType('resource').filter((e) => e.name.includes('paste-probe'));
  // CodeMirror's own empty <img class="cm-widgetBuffer"> beside an inline widget is not content.
  const active = () => document.querySelectorAll('script, img:not(.cm-widgetBuffer), iframe, object, embed, link, video, audio, [onerror], [onload], [href^="javascript:"]').length;

  afterEach(() => {
    delete (window as unknown as { __pasteProbe?: string }).__pasteProbe;
  });

  it('runs nothing, loads nothing, puts no element in the page; a javascript: link is its text', async () => {
    const { view } = await editor('|');
    const before = active();
    const html =
      '<p><b>Hi</b> <script>window.__pasteProbe = "script"</script>' +
      '<img src="https://paste-probe.invalid/a.png" onerror="window.__pasteProbe = \'onerror\'">' +
      '<a href="javascript:window.__pasteProbe=\'link\'">click</a>' +
      '<iframe src="/paste-probe-frame.html" onload="window.__pasteProbe = \'iframe\'"></iframe>' +
      '<link rel="stylesheet" href="/paste-probe.css"><img src="/paste-probe.png">' +
      '<svg onload="window.__pasteProbe = \'svg\'"><image href="/paste-probe.svg"></image></svg>' +
      '<style>@import url(/paste-probe-import.css); body { background: url(/paste-probe-bg.png) }</style>' +
      '<video src="/paste-probe.mp4" autoplay></video><object data="/paste-probe.swf"></object></p>' +
      '<body onload="window.__pasteProbe = \'body\'" background="/paste-probe-body.png">';
    paste(view, { 'text/html': html, 'text/plain': 'Hi click' });
    // The bold word makes it a formatted paste, so what was left out is announced.
    expect(doc(view)).toBe('\\textbf{Hi} click');
    // Read at once: CodeMirror empties its announcement 200 ms after making it.
    const said = announced(view);
    await new Promise((r) => setTimeout(r, 300));
    await frames();
    expect(probe()).toBeUndefined();
    expect(requests()).toEqual([]);
    expect(active()).toBe(before);
    expect(view.contentDOM.querySelector('script, iframe, object, embed, link, video, audio, a, [onerror], [onload]')).toBeNull();
    expect(said).toContain('Images were left out.');
    expect(said).toContain('Scripts were left out.');
  });

  it('a megabyte of nested <div>s is never given to the parser (it would freeze the page): the plain text is pasted, at once', async () => {
    const { view } = await editor('|');
    const html = `${'<div>'.repeat(200_000)}<p>deep</p><p>& done {}</p>`;
    expect(html.length).toBeGreaterThan(1_000_000);
    expect(nestsTooDeep(html)).toBe(true);
    const before = active();
    const start = performance.now();
    paste(view, { 'text/html': html, 'text/plain': 'deep\n& done {}' });
    expect(performance.now() - start).toBeLessThan(2_000);
    // CodeMirror's ordinary paste: the clipboard's plain text, as it is.
    expect(doc(view)).toBe('deep\n& done {}');
    expect(control(view)).toBeNull();
    expect(active()).toBe(before);
  });

  it('nesting under the limit is converted: bounded, only escaped text', async () => {
    const { view } = await editor('|');
    const html = `${'<div>'.repeat(MAX_OPEN_TAGS - 10)}<p>deep</p><p>& done {}</p>`;
    expect(nestsTooDeep(html)).toBe(false);
    const before = active();
    paste(view, { 'text/html': html, 'text/plain': 'deep\n& done {}' });
    expect(doc(view)).toBe('deep\n\n\\& done \\{\\}');
    expect(active()).toBe(before);
  });

  it('counts open tags in one pass: closed tags, void elements and text do not add up; unclosed ones do', () => {
    expect(nestsTooDeep('<p>a</p>'.repeat(50_000))).toBe(false);
    expect(nestsTooDeep('<br><img src="x"><hr>'.repeat(50_000))).toBe(false);
    expect(nestsTooDeep('a < b and c > d '.repeat(50_000))).toBe(false);
    expect(nestsTooDeep('<b>'.repeat(MAX_OPEN_TAGS))).toBe(false);
    expect(nestsTooDeep('<b>'.repeat(MAX_OPEN_TAGS + 1))).toBe(true);
    expect(nestsTooDeep('<'.repeat(500_000))).toBe(false);
  });

  it('an href with braces, a backslash or a percent cannot write a command', async () => {
    const { view } = await editor('|');
    paste(view, { 'text/html': '<a href="https://x.org/}{\\input{a}}%0A#f">t</a>', 'text/plain': 't' });
    const text = doc(view);
    expect(text.startsWith('\\href{https://x.org/')).toBe(true);
    expect(text).not.toContain('\\input');
    expect(text).toMatch(/\}\{t\}$/);
  });
});
