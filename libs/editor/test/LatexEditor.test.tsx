import { historyField, undoDepth } from '@codemirror/commands';
import { EditorView, keymap, ViewPlugin } from '@codemirror/view';
import { StateEffect, type Extension } from '@codemirror/state';
import { describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { LatexEditor, type EditorApi, type EditorDiagnostic, type LatexEditorProps } from '../src/index';

const LABEL = 'Source of main.tex';

function lines(count: number): string {
  return Array.from({ length: count }, (_, i) => `line ${i + 1}`).join('\n');
}

async function mount(props: Partial<LatexEditorProps> = {}) {
  let api: EditorApi | undefined;
  const full: LatexEditorProps = {
    diagnostics: [],
    theme: 'light',
    ariaLabel: LABEL,
    onReady: (a) => {
      api = a;
    },
    ...props,
  };
  const screen = await render(
    <div style={{ height: 300, width: 600 }}>
      <LatexEditor {...full} />
    </div>,
  );
  const textbox = page.getByRole('textbox', { name: LABEL });
  await expect.element(textbox).toBeInTheDocument();
  const view = viewOf(screen.container);
  return {
    screen,
    textbox,
    view,
    api: () => {
      if (!api) throw new Error('onReady was not called');
      return api;
    },
    rerender: (next: Partial<LatexEditorProps>) =>
      screen.rerender(
        <div style={{ height: 300, width: 600 }}>
          <LatexEditor {...full} {...next} />
        </div>,
      ),
  };
}

function viewOf(container: HTMLElement): EditorView {
  const dom = container.querySelector<HTMLElement>('.cm-editor');
  if (!dom) throw new Error('no .cm-editor');
  const view = EditorView.findFromDOM(dom);
  if (!view) throw new Error('no EditorView');
  return view;
}

/** A stand-in for a Yjs binding: fills the document after mount, as y-codemirror does on sync. */
function fakeBinding(text: string): Extension {
  return ViewPlugin.define((view) => {
    queueMicrotask(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }));
    return {};
  });
}

describe('LatexEditor', () => {
  it('names the editing area from ariaLabel and shows initialText', async () => {
    const { view } = await mount({ initialText: '\\section{Intro}' });
    expect(view.state.doc.toString()).toBe('\\section{Intro}');
    expect(view.contentDOM.getAttribute('aria-label')).toBe(LABEL);
  });

  it('offers environment completions after \\begin{', async () => {
    const { textbox } = await mount({ initialText: '' });
    await textbox.click();
    await userEvent.keyboard('\\begin{{');
    const listbox = page.getByRole('listbox');
    await expect.element(listbox).toBeInTheDocument();
    await expect.element(listbox.getByRole('option', { name: /^itemize/ })).toBeInTheDocument();
  });

  it('offers command completions after a backslash', async () => {
    const { textbox } = await mount({ initialText: '' });
    await textbox.click();
    await userEvent.keyboard('\\sec');
    await expect.element(page.getByRole('listbox').getByRole('option', { name: /^\\section/ }).first()).toBeInTheDocument();
  });

  it('shows a gutter marker on the diagnostic line, with its message', async () => {
    const diagnostics: EditorDiagnostic[] = [{ line: 12, severity: 'error', message: 'Undefined control sequence.' }];
    const { view, screen } = await mount({ initialText: lines(20), diagnostics });
    const marker = screen.container.querySelector<HTMLElement>('.cm-gutter-lint .cm-lint-marker-error');
    expect(marker).not.toBeNull();
    if (!marker) return;
    const line12 = view.lineBlockAt(view.state.doc.line(12).from);
    const gutterElement = marker.closest<HTMLElement>('.cm-gutterElement');
    expect(gutterElement).not.toBeNull();
    const editorTop = view.documentTop;
    const markerTop = (gutterElement?.getBoundingClientRect().top ?? 0) - editorTop;
    expect(Math.abs(markerTop - line12.top)).toBeLessThan(2);
    await userEvent.hover(marker);
    await expect.element(page.getByText('Undefined control sequence.')).toBeInTheDocument();
  });

  it('maps severities and clamps lines past the end of the document', async () => {
    const { view, screen } = await mount({
      initialText: lines(5),
      diagnostics: [
        { line: 2, severity: 'warning', message: 'Overfull \\hbox' },
        { line: 3, severity: 'info', message: 'Note' },
        { line: 99, severity: 'error', message: 'Emergency stop' },
      ],
    });
    expect(screen.container.querySelector('.cm-lint-marker-warning')).not.toBeNull();
    expect(screen.container.querySelector('.cm-lint-marker-info')).not.toBeNull();
    const errorLine = screen.container.querySelector<HTMLElement>('.cm-lintRange-error');
    expect(errorLine?.closest('.cm-line')?.textContent).toBe('line 5');
    expect(view.state.doc.lines).toBe(5);
  });

  it('updates diagnostics without moving the cursor, losing focus or resetting scroll', async () => {
    const { view, rerender } = await mount({ initialText: lines(300) });
    view.focus();
    view.dispatch({ selection: { anchor: view.state.doc.line(150).from + 2 }, scrollIntoView: true });
    await vi.waitFor(() => expect(view.scrollDOM.scrollTop).toBeGreaterThan(0));
    const scrollTop = view.scrollDOM.scrollTop;
    const head = view.state.selection.main.head;
    await rerender({ diagnostics: [{ line: 150, severity: 'error', message: 'Missing $ inserted.' }] });
    await vi.waitFor(() => expect(view.dom.querySelector('.cm-lintRange-error')).not.toBeNull());
    await rerender({ diagnostics: [{ line: 3, severity: 'warning', message: 'Underfull' }] });
    await vi.waitFor(() => expect(view.dom.querySelector('.cm-lintRange-error')).toBeNull());
    expect(view.state.selection.main.head).toBe(head);
    expect(view.hasFocus).toBe(true);
    expect(view.scrollDOM.scrollTop).toBe(scrollTop);
  });

  it('revealLine(200) scrolls line 200 into view', async () => {
    const { view, api } = await mount({ initialText: lines(400) });
    expect(view.scrollDOM.scrollTop).toBe(0);
    api().revealLine(200);
    const target = page.getByText('line 200', { exact: true });
    await expect.element(target).toBeInTheDocument();
    await vi.waitFor(() => {
      const scroller = view.scrollDOM.getBoundingClientRect();
      const rect = target.element().getBoundingClientRect();
      expect(rect.top).toBeGreaterThanOrEqual(scroller.top);
      expect(rect.bottom).toBeLessThanOrEqual(scroller.bottom);
    });
  });

  it('focus() focuses the editing area', async () => {
    const { view, api } = await mount({ initialText: 'x' });
    api().focus();
    expect(view.hasFocus).toBe(true);
  });

  it('rejects input when readOnly', async () => {
    const { view, textbox, rerender } = await mount({ initialText: 'fixed', readOnly: true });
    await expect.element(textbox).toHaveAttribute('aria-readonly', 'true');
    await textbox.click();
    view.dispatch({ selection: { anchor: 5 } });
    await userEvent.keyboard('abc');
    // Let CodeMirror read any DOM mutation the keystrokes caused.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(view.state.doc.toString()).toBe('fixed');
    // The same keystrokes go through once readOnly is lifted, in place.
    await rerender({ readOnly: false });
    await expect.element(textbox).not.toHaveAttribute('aria-readonly', 'true');
    await userEvent.keyboard('!');
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe('fixed!'));
  });

  it('when readOnly, rejects paste, drop, cut, keymap commands, undo and redo', async () => {
    const { view, textbox, rerender } = await mount({ initialText: 'line one\nline two' });
    await textbox.click();
    view.dispatch({ selection: { anchor: 8 } });
    await userEvent.keyboard('!');
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe('line one!\nline two'));
    await rerender({ readOnly: true });
    await expect.element(textbox).toHaveAttribute('aria-readonly', 'true');
    view.focus();
    view.dispatch({ selection: { anchor: 0, head: 4 } });
    const data = () => {
      const d = new DataTransfer();
      d.setData('text/plain', 'pasted');
      return d;
    };
    view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data(), bubbles: true, cancelable: true }));
    view.contentDOM.dispatchEvent(new ClipboardEvent('cut', { clipboardData: data(), bubbles: true, cancelable: true }));
    view.contentDOM.dispatchEvent(new DragEvent('drop', { dataTransfer: data(), clientX: 5, clientY: 5, bubbles: true, cancelable: true }));
    await userEvent.keyboard('{Enter}{Backspace}{Delete}{Tab}{Alt>}{ArrowDown}{/Alt}{Control>}/{/Control}{Control>}d{/Control}');
    await userEvent.keyboard('{Control>}z{/Control}{Control>}y{/Control}{Control>}{Shift>}z{/Shift}{/Control}{Control>}x{/Control}');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(view.state.doc.toString()).toBe('line one!\nline two');
    // Undo was refused, not lost: once writable again it reverts the edit.
    await rerender({ readOnly: false });
    view.focus();
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(view.state.doc.toString()).toBe('line one\nline two');
  });

  it('when readOnly with no binding, rejects even a command that ignores readOnly', async () => {
    const careless = keymap.of([{ key: 'F2', run: (v) => (v.dispatch({ changes: { from: 0, insert: 'X' } }), true) }]);
    const { view, textbox } = await mount({ initialText: 'fixed', readOnly: true });
    view.dispatch({ effects: StateEffect.appendConfig.of(careless) });
    await textbox.click();
    await userEvent.keyboard('{F2}');
    expect(view.state.doc.toString()).toBe('fixed');
  });

  it('when readOnly, still shows the changes a binding brings and rejects the user’s', async () => {
    const userEdit = keymap.of([{ key: 'F2', run: (v) => (v.dispatch({ changes: { from: 0, insert: 'X' }, userEvent: 'input.type' }), true) }]);
    const { view, textbox } = await mount({ binding: [fakeBinding('from a peer'), userEdit], readOnly: true });
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe('from a peer'));
    view.dispatch({ changes: { from: 0, insert: '> ' } });
    expect(view.state.doc.toString()).toBe('> from a peer');
    await textbox.click();
    await userEvent.keyboard('{F2}abc');
    expect(view.state.doc.toString()).toBe('> from a peer');
  });

  it('undoes its own edits when there is no binding', async () => {
    const { view, textbox } = await mount({ initialText: 'a' });
    await textbox.click();
    view.dispatch({ selection: { anchor: 1 } });
    await userEvent.keyboard('b');
    expect(view.state.doc.toString()).toBe('ab');
    expect(undoDepth(view.state)).toBe(1);
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(view.state.doc.toString()).toBe('a');
  });

  it('with a binding, ignores initialText and installs no history of its own', async () => {
    let bindingUndos = 0;
    const binding = [
      fakeBinding('bound'),
      // The binding brings its own undo (y-codemirror's Y.UndoManager keymap).
      keymap.of([{ key: 'Mod-z', run: () => ++bindingUndos > 0 }]),
    ];
    const { view, textbox } = await mount({ initialText: 'ignored', binding });
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe('bound'));
    await textbox.click();
    view.dispatch({ selection: { anchor: 5 } });
    await userEvent.keyboard('x');
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe('boundx'));
    expect(view.state.field(historyField, false)).toBeUndefined();
    await userEvent.keyboard('{Control>}z{/Control}');
    expect(bindingUndos).toBe(1);
    expect(view.state.doc.toString()).toBe('boundx');
  });

  it('applies diagnostics that arrived before the binding filled the document', async () => {
    const { view } = await mount({
      binding: fakeBinding(lines(20)),
      diagnostics: [{ line: 12, severity: 'error', message: 'Late' }],
    });
    await vi.waitFor(() => expect(view.state.doc.lines).toBe(20));
    await vi.waitFor(() =>
      expect(view.dom.querySelector('.cm-lintRange-error')?.closest('.cm-line')?.textContent).toBe('line 12'),
    );
  });

  it('switches theme and phrases without recreating the view', async () => {
    const { view, rerender } = await mount({ initialText: 'x' });
    expect(view.state.phrase('Find')).toBe('Find');
    await rerender({ theme: 'dark', phrases: { Find: 'Buscar' } });
    expect(viewOf(document.body)).toBe(view);
    expect(view.state.phrase('Find')).toBe('Buscar');
    expect(view.dom.closest('[data-theme]')?.getAttribute('data-theme')).toBe('dark');
  });

  it('opens a translated search panel', async () => {
    const { textbox } = await mount({ initialText: 'hello', phrases: { Find: 'Buscar' } });
    await textbox.click();
    await userEvent.keyboard('{Control>}f{/Control}');
    await expect.element(page.getByRole('textbox', { name: 'Buscar' })).toBeInTheDocument();
  });

  it('destroys the view on unmount', async () => {
    const { view, screen } = await mount({ initialText: 'x' });
    const destroy = vi.spyOn(view, 'destroy');
    await screen.unmount();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.cm-editor')).toBeNull();
  });
});
