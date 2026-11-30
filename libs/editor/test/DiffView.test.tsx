import { EditorView } from '@codemirror/view';
import { initI18n } from '@lib/i18n/bundled';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { DiffView, LatexEditor, type DiffViewProps } from '../src/index';

const i18n = initI18n('en', { document: null });

function lines(count: number, word = 'line'): string[] {
  return Array.from({ length: count }, (_, i) => `${word} ${i + 1}`);
}

/** `count` lines; the 1-based lines in `edits` replaced by `edited N`. Ends with a newline. */
function edited(count: number, edits: readonly number[]): string {
  return lines(count).map((l, i) => (edits.includes(i + 1) ? `edited ${i + 1}` : l)).join('\n') + '\n';
}

const BASE: DiffViewProps = {
  before: 'one\ntwo\nthree\n',
  after: 'one\n2\nthree\nfour\n',
  beforeLabel: 'Version 1',
  afterLabel: 'Version 2',
  mode: 'unified',
};

function tree(props: DiffViewProps, dark = false) {
  return (
    <I18nextProvider i18n={i18n}>
      <div className={dark ? 'dark' : undefined} style={{ height: 400, width: 800, display: 'flex' }}>
        <DiffView {...props} />
      </div>
    </I18nextProvider>
  );
}

async function mount(props: Partial<DiffViewProps> = {}, dark = false) {
  const full: DiffViewProps = { ...BASE, ...props };
  const screen = await render(tree(full, dark));
  return {
    screen,
    full,
    rerender: (next: Partial<DiffViewProps>) => screen.rerender(tree({ ...full, ...next }, dark)),
  };
}

function editors(container: HTMLElement): EditorView[] {
  return [...container.querySelectorAll<HTMLElement>('.cm-editor')].map((dom) => {
    const view = EditorView.findFromDOM(dom);
    if (!view) throw new Error('no EditorView');
    return view;
  });
}

async function waitForEditors(container: HTMLElement, count: number): Promise<EditorView[]> {
  await expect.poll(() => container.querySelectorAll('.cm-editor').length).toBe(count);
  return editors(container);
}

const signs = (container: HTMLElement, sign: 'added' | 'removed') =>
  container.querySelectorAll(`.cm-diffSigns [data-sign="${sign}"]`).length;

const srTexts = (container: HTMLElement) =>
  [...container.querySelectorAll('.cm-content .cm-diffSr')].map((e) => e.textContent?.trim());

describe('DiffView', () => {
  it('in unified mode marks added and removed lines with a sign and text, and counts them', async () => {
    const { screen } = await mount();
    const [view] = await waitForEditors(screen.container, 1);
    expect(view?.state.doc.toString()).toBe('one\n2\nthree\nfour\n');
    // "two" removed; "2" and "four" added.
    await expect.poll(() => signs(screen.container, 'removed')).toBe(1);
    expect(signs(screen.container, 'added')).toBe(2);
    // Signs are characters, not only colours.
    expect(screen.container.querySelector('.cm-diffSigns [data-sign="added"]')?.textContent).toBe('+');
    expect(screen.container.querySelector('.cm-diffSigns [data-sign="removed"]')?.textContent).toBe('−');
    // Text for assistive technology on each changed line.
    await expect.poll(() => srTexts(screen.container).filter((t) => t === 'Removed line').length).toBe(1);
    expect(srTexts(screen.container).filter((t) => t === 'Added line').length).toBe(2);
    await expect.element(page.getByText('2 lines added')).toBeInTheDocument();
    await expect.element(page.getByText('1 line removed')).toBeInTheDocument();
    await expect.element(page.getByText('2 changes')).toBeInTheDocument();
    // Legend: the two labels.
    await expect.element(page.getByText('Version 1')).toBeInTheDocument();
    await expect.element(page.getByText('Version 2')).toBeInTheDocument();
    expect(view?.contentDOM.getAttribute('aria-label')).toBe('Changes from Version 1 to Version 2');
  });

  it('in side-by-side mode shows two columns headed by the labels, signs on each side', async () => {
    const { screen } = await mount({ mode: 'side-by-side' });
    const [a, b] = await waitForEditors(screen.container, 2);
    expect(a?.state.doc.toString()).toBe('one\ntwo\nthree\n');
    expect(b?.state.doc.toString()).toBe('one\n2\nthree\nfour\n');
    expect(a?.contentDOM.getAttribute('aria-label')).toBe('Version 1');
    expect(b?.contentDOM.getAttribute('aria-label')).toBe('Version 2');
    await expect.poll(() => signs(screen.container, 'removed')).toBe(1);
    expect(signs(screen.container, 'added')).toBe(2);
    expect(srTexts(screen.container).filter((t) => t === 'Removed line').length).toBe(1);
    expect(srTexts(screen.container).filter((t) => t === 'Added line').length).toBe(2);
    // The headings sit above the columns: before on the left, after on the right.
    const before = page.getByText('Version 1').element().getBoundingClientRect();
    const after = page.getByText('Version 2').element().getBoundingClientRect();
    expect(before.left).toBeLessThan(after.left);
    const group = screen.container.querySelector<HTMLElement>('.cm-mergeView');
    expect(group?.getAttribute('aria-label')).toBe('Changes from Version 1 to Version 2, side by side');
    expect(group?.tabIndex).toBe(0);
  });

  it('shows an empty before as a new file, everything added', async () => {
    const { screen } = await mount({ before: '', after: 'a\nb\nc\n' });
    await waitForEditors(screen.container, 1);
    await expect.element(page.getByText('New file')).toBeInTheDocument();
    await expect.element(page.getByText('3 lines added')).toBeInTheDocument();
    await expect.poll(() => signs(screen.container, 'added')).toBe(3);
    expect(signs(screen.container, 'removed')).toBe(0);
  });

  it('shows an empty after as a removed file, everything removed', async () => {
    const { screen } = await mount({ before: 'a\nb\nc\n', after: '' });
    await waitForEditors(screen.container, 1);
    await expect.element(page.getByText('Removed file')).toBeInTheDocument();
    await expect.element(page.getByText('3 lines removed')).toBeInTheDocument();
    await expect.poll(() => signs(screen.container, 'removed')).toBe(3);
    expect(signs(screen.container, 'added')).toBe(0);
  });

  it('says there is no change for identical texts, with no empty editor', async () => {
    const { screen, rerender } = await mount({ before: 'same\n', after: 'same\n' });
    await expect.element(page.getByText('No changes between Version 1 and Version 2.')).toBeInTheDocument();
    expect(screen.container.querySelectorAll('.cm-editor')).toHaveLength(0);
    expect(page.getByRole('button', { name: 'Next change' }).query()).toBeNull();
    await rerender({ mode: 'side-by-side' });
    await expect.element(page.getByText('No changes between Version 1 and Version 2.')).toBeInTheDocument();
    expect(screen.container.querySelectorAll('.cm-editor')).toHaveLength(0);
    // Both empty is no change too.
    await rerender({ before: '', after: '' });
    await expect.element(page.getByText('No changes between Version 1 and Version 2.')).toBeInTheDocument();
  });

  it('treats Windows line endings on one side as the same text, and says the endings differ', async () => {
    const { screen, rerender } = await mount({ before: 'a\r\nb\r\nc\r\n', after: 'a\nb\nc\n' });
    await expect
      .element(page.getByText('The text is the same. Only the line endings differ (Windows and Unix).'))
      .toBeInTheDocument();
    expect(screen.container.querySelectorAll('.cm-editor')).toHaveLength(0);
    // With a real change as well: only that line is marked, and a note says the endings differ.
    await rerender({ before: 'a\r\nb\r\nc\r\n', after: 'a\nB\nc\n' });
    await waitForEditors(screen.container, 1);
    await expect.element(page.getByText('1 change', { exact: true })).toBeInTheDocument();
    await expect
      .element(page.getByText('The line endings also differ (Windows and Unix). They are not shown as changes.'))
      .toBeInTheDocument();
    await expect.poll(() => signs(screen.container, 'added')).toBe(1);
    expect(signs(screen.container, 'removed')).toBe(1);
  });

  it('shows a final newline added or removed as a change of the last line', async () => {
    const { screen } = await mount({ before: 'a\nb', after: 'a\nb\n' });
    await waitForEditors(screen.container, 1);
    await expect.element(page.getByText('1 change', { exact: true })).toBeInTheDocument();
    expect(screen.container.querySelector('[data-slot="diff-no-changes"]')).toBeNull();
  });

  it('renders 20,000 lines with three changes quickly, collapsed, and only the viewport in the DOM', async () => {
    const before = edited(20_000, []);
    const after = edited(20_000, [3000, 10_000, 17_000]);
    const started = performance.now();
    const { screen } = await mount({ before, after });
    await waitForEditors(screen.container, 1);
    await expect.poll(() => screen.container.querySelectorAll('.cm-collapsedLines').length).toBe(4);
    const elapsed = performance.now() - started;
    console.info(`DiffView: 20,000 lines, 3 changes, unified, first render in ${elapsed.toFixed(0)} ms`);
    expect(elapsed).toBeLessThan(2000);
    await expect.element(page.getByText('3 changes')).toBeInTheDocument();
    expect(screen.container.querySelectorAll('.cm-line').length).toBeLessThan(200);
    expect(screen.container.querySelector('.cm-collapsedLines')?.textContent).toBe('2996 unchanged lines');

    const startedSide = performance.now();
    const second = await render(tree({ ...BASE, before, after, mode: 'side-by-side' }));
    await waitForEditors(second.container, 2);
    await expect.poll(() => second.container.querySelectorAll('.cm-collapsedLines').length).toBe(8);
    const elapsedSide = performance.now() - startedSide;
    console.info(`DiffView: 20,000 lines, 3 changes, side by side, first render in ${elapsedSide.toFixed(0)} ms`);
    expect(elapsedSide).toBeLessThan(2000);
  });

  it('expands every unchanged stretch with a toggle and collapses them again', async () => {
    const { screen } = await mount({ before: edited(100, []), after: edited(100, [50]) });
    await waitForEditors(screen.container, 1);
    await expect.poll(() => screen.container.querySelectorAll('.cm-collapsedLines').length).toBe(2);
    const toggle = page.getByRole('button', { name: 'Show unchanged lines' });
    await expect.element(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await expect.poll(() => screen.container.querySelectorAll('.cm-collapsedLines').length).toBe(0);
    await expect.element(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await expect.poll(() => screen.container.querySelectorAll('.cm-collapsedLines').length).toBe(2);
  });

  it('expands one collapsed stretch on click', async () => {
    const { screen } = await mount({ before: edited(100, []), after: edited(100, [50]) });
    await waitForEditors(screen.container, 1);
    await expect.poll(() => screen.container.querySelectorAll('.cm-collapsedLines').length).toBe(2);
    screen.container.querySelector<HTMLElement>('.cm-collapsedLines')?.click();
    await expect.poll(() => screen.container.querySelectorAll('.cm-collapsedLines').length).toBe(1);
  });

  it('moves to the next and previous change with named buttons and announces the position', async () => {
    const { screen } = await mount({ before: edited(300, []), after: edited(300, [50, 150, 250]) });
    const [view] = await waitForEditors(screen.container, 1);
    const next = page.getByRole('button', { name: 'Next change' });
    const previous = page.getByRole('button', { name: 'Previous change' });
    await expect.element(next).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowDown');
    await expect.element(previous).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowUp');
    await next.click();
    await next.click();
    const status = page.getByRole('status');
    await expect.element(status).toHaveTextContent('Change 2 of 3 1 line removed 1 line added');
    const lineOf = (v: EditorView | undefined) => v?.state.doc.lineAt(v.state.selection.main.head).number;
    expect(lineOf(view)).toBe(150);
    await previous.click();
    await expect.element(status).toHaveTextContent('Change 1 of 3 1 line removed 1 line added');
    expect(lineOf(view)).toBe(50);
    // From the keyboard inside the text.
    view?.focus();
    await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
    await expect.element(status).toHaveTextContent('Change 2 of 3 1 line removed 1 line added');
    expect(lineOf(view)).toBe(150);
    await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}');
    await expect.element(status).toHaveTextContent('Change 1 of 3 1 line removed 1 line added');
  });

  it('switching mode keeps the reader near the same change', async () => {
    const { screen, rerender } = await mount({ before: edited(300, []), after: edited(300, [50, 150, 250]) });
    await waitForEditors(screen.container, 1);
    const next = page.getByRole('button', { name: 'Next change' });
    await next.click();
    await next.click();
    await expect.element(page.getByRole('status')).toHaveTextContent('Change 2 of 3 1 line removed 1 line added');

    const visible = (text: string) => {
      const line = [...screen.container.querySelectorAll<HTMLElement>('.cm-line')].find((l) => l.textContent?.endsWith(text));
      const scroller = screen.container.querySelector<HTMLElement>('.cm-mergeView') ?? screen.container.querySelector<HTMLElement>('.cm-scroller');
      if (!line || !scroller) return false;
      const l = line.getBoundingClientRect();
      const s = scroller.getBoundingClientRect();
      return l.top >= s.top && l.bottom <= s.bottom;
    };
    await expect.poll(() => visible('edited 150')).toBe(true);
    await rerender({ mode: 'side-by-side' });
    await waitForEditors(screen.container, 2);
    await expect.poll(() => visible('edited 150')).toBe(true);
    await rerender({ mode: 'unified' });
    await waitForEditors(screen.container, 1);
    await expect.poll(() => visible('edited 150')).toBe(true);
  });

  for (const mode of ['unified', 'side-by-side'] as const) {
    it(`accepts no edit from any input (${mode})`, async () => {
      const { screen } = await mount({ mode });
      const views = await waitForEditors(screen.container, mode === 'unified' ? 1 : 2);
      const texts = views.map((v) => v.state.doc.toString());
      for (const view of views) {
        expect(view.contentDOM.getAttribute('aria-readonly')).toBe('true');
        view.focus();
        view.dispatch({ selection: { anchor: 1 } });
        await userEvent.keyboard('abc{Enter}{Backspace}{Delete}{Tab}{Control>}x{/Control}{Control>}z{/Control}');
        const data = () => {
          const d = new DataTransfer();
          d.setData('text/plain', 'pasted');
          return d;
        };
        view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data(), bubbles: true, cancelable: true }));
        view.contentDOM.dispatchEvent(new ClipboardEvent('cut', { clipboardData: data(), bubbles: true, cancelable: true }));
        view.contentDOM.dispatchEvent(new DragEvent('drop', { dataTransfer: data(), clientX: 5, clientY: 5, bubbles: true, cancelable: true }));
        view.dispatch({ changes: { from: 0, insert: 'programmatic' } });
      }
      expect(views.map((v) => v.state.doc.toString())).toEqual(texts);
      // No accept, reject or revert controls.
      expect(screen.container.querySelectorAll('.cm-editor button, .cm-merge-revert')).toHaveLength(0);
    });
  }

  it('updates in place when the texts change and leaves no view behind after 50 changes and unmount', async () => {
    const { screen, rerender } = await mount();
    await waitForEditors(screen.container, 1);
    for (let i = 0; i < 50; i++) {
      await rerender({
        before: `start\n${i}\nend\n`,
        after: `start\n${i + 1}\nend\n`,
        mode: i % 10 < 5 ? 'unified' : 'side-by-side',
      });
    }
    const views = await waitForEditors(screen.container, 2);
    expect(views.map((v) => v.state.doc.toString())).toEqual(['start\n49\nend\n', 'start\n50\nend\n']);
    expect(document.querySelectorAll('.cm-editor')).toHaveLength(2);
    screen.unmount();
    expect(document.querySelectorAll('.cm-editor, .cm-mergeView, [data-slot="diff-view"]')).toHaveLength(0);
  });

  it('keeps the same editor when only the texts change in unified mode', async () => {
    const { screen, rerender } = await mount();
    const [first] = await waitForEditors(screen.container, 1);
    await rerender({ after: 'one\nTWO\nthree\n' });
    await expect.poll(() => editors(screen.container)[0]?.state.doc.toString()).toBe('one\nTWO\nthree\n');
    expect(editors(screen.container)[0]).toBe(first);
  });

  it('renders the texts and the labels as text only', async () => {
    const evil = '<img src=x onerror="window.__diffPwned=1"><script>window.__diffPwned=1</script>';
    const { screen } = await mount({ before: 'safe\n', after: `safe\n${evil}\n`, afterLabel: evil, beforeLabel: '<b>bold</b>' });
    await waitForEditors(screen.container, 1);
    await expect.poll(() => screen.container.querySelector('.cm-content')?.textContent).toContain(evil);
    // CodeMirror's own cursor helpers beside widgets are empty <img class="cm-widgetBuffer">.
    expect(screen.container.querySelectorAll('img:not(.cm-widgetBuffer), script, b')).toHaveLength(0);
    expect((window as { __diffPwned?: number }).__diffPwned).toBeUndefined();
    await expect.element(page.getByText(evil, { exact: true }).first()).toBeInTheDocument();
  });

  it('lays out right-to-left lines right to left', async () => {
    const { screen } = await mount({ before: 'latin\nשלום עולם\nسطر ثانٍ\n', after: 'latin\nשלום עולם\nسطر ثالث\n' });
    const [view] = await waitForEditors(screen.container, 1);
    const direction = (text: string, selector: string) => {
      const line = [...screen.container.querySelectorAll<HTMLElement>(selector)].find((l) => l.textContent?.includes(text));
      return line ? getComputedStyle(line).direction : null;
    };
    await expect.poll(() => direction('שלום', '.cm-line')).toBe('rtl');
    expect(direction('ثالث', '.cm-line')).toBe('rtl');
    expect(direction('latin', '.cm-line')).toBe('ltr');
    await expect.poll(() => direction('ثانٍ', '.cm-deletedLine')).toBe('rtl');
    // CodeMirror sees it too, so the caret moves the right way.
    expect(view?.textDirectionAt(view.state.doc.line(2).from)).toBe(1); // Direction.RTL
  });

  it('scrolls a very long line sideways instead of wrapping it', async () => {
    const long = 'x'.repeat(5000);
    const { screen } = await mount({ before: `${long}\n`, after: `${long}y\n` });
    const [view] = await waitForEditors(screen.container, 1);
    await expect.poll(() => (view ? view.scrollDOM.scrollWidth > view.scrollDOM.clientWidth : false)).toBe(true);
    await expect.element(page.getByText('1 change', { exact: true })).toBeInTheDocument();
  });

  it('highlights LaTeX with the editor colours, light and dark, and BibTeX', async () => {
    const colourIn = async (screen: { container: HTMLElement; unmount(): void }, token: string) => {
      let colour = '';
      await expect
        .poll(() => {
          const span = [...screen.container.querySelectorAll<HTMLElement>('.cm-line span')].find((s) => s.textContent === token);
          colour = span ? getComputedStyle(span).color : '';
          return colour;
        })
        .not.toBe('');
      screen.unmount();
      return colour;
    };
    const diffColour = async (dark: boolean, language: DiffViewProps['language'], text: string, token: string) => {
      const screen = await render(tree({ ...BASE, before: 'x\n', after: `${text}\n`, language }, dark));
      await waitForEditors(screen.container, 1);
      return colourIn(screen, token);
    };
    const editorColour = async (theme: 'light' | 'dark', text: string, token: string) =>
      colourIn(
        await render(
          <div style={{ height: 200, width: 600 }}>
            <LatexEditor diagnostics={[]} theme={theme} ariaLabel="editor" initialText={text} />
          </div>,
        ),
        token,
      );
    const sample = '\\section{A} \\textbf{b} $x$ % note';
    for (const token of ['\\section', '\\textbf', '% note']) {
      const light = await editorColour('light', sample, token);
      const dark = await editorColour('dark', sample, token);
      expect(light).not.toBe(dark);
      expect(await diffColour(false, 'latex', sample, token)).toBe(light);
      expect(await diffColour(true, 'latex', sample, token)).toBe(dark);
    }
    // BibTeX: the entry type in the keyword colour (Tailwind blue-700), the key as a label (pink-700).
    expect(await diffColour(false, 'bibtex', '@article{knuth84,', '@article')).toBe('rgb(29, 78, 216)');
    expect(await diffColour(false, 'bibtex', '@article{knuth84,', 'knuth84')).toBe('rgb(190, 24, 93)');
    // Plain text: no highlighting spans.
    const screen = await render(tree({ ...BASE, before: 'x\n', after: '\\section{A}\n', language: 'plain' }));
    await waitForEditors(screen.container, 1);
    expect([...screen.container.querySelectorAll('.cm-line span')].some((s) => s.textContent === '\\section')).toBe(false);
  });
});
