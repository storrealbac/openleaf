import { EditorView } from '@codemirror/view';
import { initI18n } from '@lib/i18n/bundled';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { LatexEditor, type EditorApi, type LatexEditorProps } from '../src/index';

/** Shared by the tests of the editor aids: mounts one editor, with the English catalog. */
export const LABEL = 'Source of main.tex';
const i18n = initI18n('en', { document: null });

const unmounts: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const u of unmounts.splice(0)) await u();
});

export function viewOf(container: HTMLElement): EditorView {
  const dom = container.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('no EditorView');
  return view;
}

export async function mount(props: Partial<LatexEditorProps> = {}, size: { height: number; width?: number } = { height: 300 }) {
  let api: EditorApi | undefined;
  const full = (next: Partial<LatexEditorProps>): LatexEditorProps => ({
    diagnostics: [],
    theme: 'light',
    ariaLabel: LABEL,
    onReady: (a) => {
      api = a;
    },
    ...props,
    ...next,
  });
  const tree = (next: Partial<LatexEditorProps>) => (
    <I18nextProvider i18n={i18n}>
      <div style={{ height: size.height, width: size.width ?? 600 }}>
        <LatexEditor {...full(next)} />
      </div>
    </I18nextProvider>
  );
  const screen = await render(tree({}));
  unmounts.push(() => screen.unmount());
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
    rerender: (next: Partial<LatexEditorProps>) => screen.rerender(tree(next)),
  };
}

/** Two frames: CodeMirror has read the DOM and drawn. */
export const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

/** Puts the cursor at the `|` of `text` (removed from the text). */
export function cursorAt(view: EditorView, text: string): void {
  const pos = text.indexOf('|');
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text.replace('|', '') }, selection: { anchor: pos } });
}
