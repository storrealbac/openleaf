import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { LatexEditor, showInPdfKey, type EditorApi, type LatexEditorProps } from '../src/index';
import { REVEAL_DURATION_MS } from '../src/reveal';

// Compile tools in the editor (M4d): "show in PDF" (a command with a shortcut) and
// EditorApi.reveal (scroll, cursor, a brief mark of the line, focus only when asked).

const LABEL = 'Source of main.tex';
const lines = (count: number) => Array.from({ length: count }, (_, i) => `line ${i + 1}`).join('\n');

const unmounts: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const u of unmounts.splice(0)) await u();
});

async function mount(props: Partial<LatexEditorProps> = {}) {
  let api: EditorApi | undefined;
  const full: LatexEditorProps = {
    diagnostics: [],
    theme: 'light',
    ariaLabel: LABEL,
    initialText: lines(400),
    ...props,
    onReady: (a) => {
      api = a;
      props.onReady?.(a);
    },
  };
  const screen = await render(
    <div style={{ height: 300, width: 600 }}>
      <LatexEditor {...full} />
    </div>,
  );
  unmounts.push(() => screen.unmount());
  await expect.element(page.getByRole('textbox', { name: LABEL })).toBeInTheDocument();
  const dom = screen.container.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view || !api) throw new Error('no editor');
  const ready = api;
  return {
    view,
    api: ready,
    rerender: (next: Partial<LatexEditorProps>) =>
      screen.rerender(
        <div style={{ height: 300, width: 600 }}>
          <LatexEditor {...full} {...next} />
        </div>,
      ),
  };
}

const revealed = (view: EditorView) => [...view.dom.querySelectorAll<HTMLElement>('.cm-revealedLine')];

describe('EditorApi.reveal', () => {
  it('scrolls to the line, puts the cursor at the column and marks the line, without taking the focus', async () => {
    const { view, api } = await mount();
    api.reveal(200, 3);
    const line = view.state.doc.line(200);
    expect(view.state.selection.main.head).toBe(line.from + 3);
    await vi.waitFor(() => {
      const marked = revealed(view);
      expect(marked).toHaveLength(1);
      expect(marked[0]?.textContent).toBe('line 200');
      const scroller = view.scrollDOM.getBoundingClientRect();
      const rect = marked[0]?.getBoundingClientRect();
      expect(rect && rect.top >= scroller.top && rect.bottom <= scroller.bottom).toBe(true);
    });
    expect(view.hasFocus).toBe(false);
  });

  it('scrolls when called as soon as the editor is ready, as a jump that opens a file does', async () => {
    // The editor's own start-up (its size and wrapping settings) must not put the view back at the top.
    const { view } = await mount({ onReady: (api) => api.reveal(250, 0), testRevealDurationMs: Infinity });
    await expect.poll(() => view.scrollDOM.scrollTop).toBeGreaterThan(1000);
    await expect.poll(() => revealed(view).map((el) => el.textContent)).toEqual(['line 250']);
    // And it stays there: nothing scrolls back a moment later.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(view.scrollDOM.scrollTop).toBeGreaterThan(1000);
  });

  it('works in a read-only editor (a viewer’s, or a linked file’s) and changes no text', async () => {
    const { view, api } = await mount({ readOnly: true });
    const before = view.state.doc.toString();
    api.reveal(120, 2, { focus: true });
    expect(view.state.selection.main.head).toBe(view.state.doc.line(120).from + 2);
    await vi.waitFor(() => expect(revealed(view).map((e) => e.textContent)).toEqual(['line 120']));
    expect(view.state.doc.toString()).toBe(before);
  });

  it('takes the focus when asked', async () => {
    const { view, api } = await mount();
    api.reveal(5, undefined, { focus: true });
    expect(view.hasFocus).toBe(true);
    expect(view.state.selection.main.head).toBe(view.state.doc.line(5).from);
  });

  it('clamps a line past the end, before the start, a column past the line and a bad number', async () => {
    const { view, api } = await mount({ initialText: 'one\ntwo\nthree' });
    api.reveal(99, 99);
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
    api.reveal(-4, -2);
    expect(view.state.selection.main.head).toBe(0);
    api.reveal(Number.NaN, Number.NaN);
    expect(view.state.selection.main.head).toBe(0);
    await vi.waitFor(() => expect(revealed(view).map((e) => e.textContent)).toEqual(['one']));
  });

  it('marks with a ring as well as a fill, so the mark is not told by colour alone', async () => {
    const { view, api } = await mount();
    api.reveal(2);
    await vi.waitFor(() => expect(revealed(view)).toHaveLength(1));
    const style = getComputedStyle(revealed(view)[0] as HTMLElement);
    expect(style.outlineStyle).toBe('solid');
    expect(parseFloat(style.outlineWidth)).toBeGreaterThanOrEqual(2);
  });

  it('lets the mark go after about two seconds, at once, and keeps only the latest one', async () => {
    const { view, api } = await mount();
    vi.useFakeTimers();
    api.reveal(3);
    api.reveal(4);
    expect(revealed(view).map((e) => e.textContent)).toEqual(['line 4']);
    vi.advanceTimersByTime(REVEAL_DURATION_MS - 50);
    expect(revealed(view)).toHaveLength(1);
    vi.advanceTimersByTime(100);
    expect(revealed(view)).toHaveLength(0);
  });

  it('holds the mark with testRevealDurationMs Infinity, and moves it with the text', async () => {
    const { view, api } = await mount({ testRevealDurationMs: Number.POSITIVE_INFINITY });
    vi.useFakeTimers();
    api.reveal(3);
    vi.advanceTimersByTime(60_000);
    view.dispatch({ changes: { from: 0, insert: 'new first line\n' } });
    expect(revealed(view).map((e) => e.textContent)).toEqual(['line 3']);
  });

  it('does nothing after the editor is gone', async () => {
    const { view, api } = await mount({ testRevealDurationMs: 10 });
    api.reveal(3);
    for (const u of unmounts.splice(0)) await u();
    await new Promise((r) => setTimeout(r, 30));
    expect(view.dom.isConnected).toBe(false);
  });
});

describe('onShowInPdf', () => {
  it(`calls back with the cursor's line and column on ${showInPdfKey}, also when read-only`, async () => {
    const calls: { line: number; column: number }[] = [];
    const { view } = await mount({ initialText: 'alpha\nbeta gamma\n', readOnly: true, onShowInPdf: (p) => calls.push(p) });
    view.focus();
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from + 5 } });
    await userEvent.keyboard('{Control>}{Alt>}{Enter}{/Alt}{/Control}');
    expect(calls).toEqual([{ line: 2, column: 5 }]);
    expect(view.state.doc.toString()).toBe('alpha\nbeta gamma\n');
  });

  it('runs from EditorApi.showInPdf for the app’s own control, without the focus', async () => {
    const calls: { line: number; column: number }[] = [];
    const { view, api, rerender } = await mount({ initialText: 'alpha\nbeta\n' });
    api.showInPdf();
    expect(calls).toEqual([]);
    await rerender({ initialText: 'alpha\nbeta\n', onShowInPdf: (p) => calls.push(p) });
    view.dispatch({ selection: { anchor: 8 } });
    api.showInPdf();
    expect(calls).toEqual([{ line: 2, column: 2 }]);
    expect(view.hasFocus).toBe(false);
  });

  it('is not offered without the prop, and follows the latest callback', async () => {
    const first: number[] = [];
    const second: number[] = [];
    const { view, rerender } = await mount({ initialText: 'alpha\nbeta\n' });
    view.focus();
    await userEvent.keyboard('{Control>}{Alt>}{Enter}{/Alt}{/Control}');
    expect(first).toEqual([]);
    await rerender({ initialText: 'alpha\nbeta\n', onShowInPdf: (p) => first.push(p.line) });
    view.focus();
    await userEvent.keyboard('{Control>}{Alt>}{Enter}{/Alt}{/Control}');
    await rerender({ initialText: 'alpha\nbeta\n', onShowInPdf: (p) => second.push(p.line) });
    view.focus();
    await userEvent.keyboard('{Control>}{Alt>}{Enter}{/Alt}{/Control}');
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
  });
});
