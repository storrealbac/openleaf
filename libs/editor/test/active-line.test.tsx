import { EditorView } from '@codemirror/view';
import { initI18n } from '@lib/i18n/bundled';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { DiffView, LatexEditor } from '../src/index';

// CodeMirror draws the selection in a layer under the text. An opaque background on the
// cursor's line (the active-line band) is painted over that layer, so the selected part of
// that line would not be seen. These tests check what is stacked on the cursor's line.

const i18n = initI18n('en', { document: null });
const TEXT = 'first line of text\nsecond line of text\nthird line of text';

const unmounts: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const u of unmounts.splice(0)) await u();
});

async function mount(theme: 'light' | 'dark') {
  const screen = await render(
    <div style={{ height: 300, width: 600 }}>
      <LatexEditor diagnostics={[]} theme={theme} ariaLabel="Source" initialText={TEXT} />
    </div>,
  );
  unmounts.push(() => screen.unmount());
  const dom = screen.container.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('no EditorView');
  return view;
}

const transparent = (colour: string) => colour === 'transparent' || /^rgba\(.*,\s*0\)$/.test(colour);
const lineElement = (view: EditorView, n: number) => view.dom.querySelectorAll<HTMLElement>('.cm-line')[n - 1];

/** Selection rectangles that cover part of line `n`'s box. */
function selectionOn(view: EditorView, n: number): DOMRect[] {
  const line = lineElement(view, n)?.getBoundingClientRect();
  if (!line) return [];
  return [...view.dom.querySelectorAll('.cm-selectionBackground')]
    .map((e) => e.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.top < line.bottom - 1 && r.bottom > line.top + 1);
}

describe('the cursor’s line', () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const focused of [true, false]) {
      it(`shows a selection that ends on it (${theme}, ${focused ? 'focused' : 'not focused'})`, async () => {
        const view = await mount(theme);
        if (focused) view.focus();
        // From the middle of line 2 to the middle of line 3: the cursor (head) is on line 3.
        view.dispatch({ selection: { anchor: view.state.doc.line(2).from + 7, head: view.state.doc.line(3).from + 5 } });
        await vi.waitFor(() => expect(selectionOn(view, 3).length).toBeGreaterThan(0));
        expect(view.hasFocus).toBe(focused);
        // Nothing opaque is painted between the selection layer and the text of line 3.
        const line = lineElement(view, 3);
        expect(transparent(getComputedStyle(line ?? document.body).backgroundColor)).toBe(true);
        expect(selectionOn(view, 2).length).toBeGreaterThan(0);
      });
    }

    it(`keeps the band for a caret with no selection (${theme})`, async () => {
      const view = await mount(theme);
      view.focus();
      view.dispatch({ selection: { anchor: view.state.doc.line(2).from + 3 } });
      await vi.waitFor(() => expect(lineElement(view, 2)?.classList.contains('cm-activeLine')).toBe(true));
      expect(transparent(getComputedStyle(lineElement(view, 2) ?? document.body).backgroundColor)).toBe(false);
      expect(lineElement(view, 1)?.classList.contains('cm-activeLine')).toBe(false);
    });
  }

  it('has no band in a diff, so the diff backgrounds never sit on it', async () => {
    const screen = await render(
      <I18nextProvider i18n={i18n}>
        <div style={{ height: 400, width: 800, display: 'flex' }}>
          <DiffView before={'a\nb\n'} after={'a\nc\n'} beforeLabel="1" afterLabel="2" mode="unified" />
        </div>
      </I18nextProvider>,
    );
    unmounts.push(() => screen.unmount());
    await expect.poll(() => screen.container.querySelectorAll('.cm-editor').length).toBe(1);
    const dom = screen.container.querySelector<HTMLElement>('.cm-editor');
    const view = dom ? EditorView.findFromDOM(dom) : null;
    view?.focus();
    view?.dispatch({ selection: { anchor: 2 } });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.container.querySelector('.cm-activeLine')).toBeNull();
  });
});
