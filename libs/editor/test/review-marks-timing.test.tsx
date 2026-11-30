import type { Extension } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { LatexEditor, type LatexEditorProps, type ReviewMark, type ReviewMarksSource } from '../src/index';

// The order in which a binding's text and the first read of the marks arrive must not
// matter: a mark is drawn once the text it belongs to is there, and never on other text.

const TEXT = 'Alpha beta gamma.\nDelta epsilon zeta.\nEta theta iota.';
const at = (needle: string, text = TEXT) => {
  const i = text.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle}`);
  return { from: i, to: i + needle.length };
};
const WHO = { author: 'Ada', color: '#d9480f' };
const MARKS: readonly ReviewMark[] = [
  { kind: 'comment', id: 'c-beta', ...at('beta'), ...WHO },
  { kind: 'insert', id: 'i-zeta', ...at('zeta'), ...WHO },
  { kind: 'comment', id: 'c-theta', ...at('theta'), ...WHO },
  { kind: 'delete', id: 'd-iota', from: at('iota').from, to: at('iota').from, text: 'old ', ...WHO },
];

/** A source that is ready at once and never reports a change. */
function readySource(marks: readonly ReviewMark[]): ReviewMarksSource & { reads: number } {
  const s = {
    reads: 0,
    marks: () => {
      s.reads++;
      return marks;
    },
    onChange: () => () => undefined,
  };
  return s;
}

type Step = { text: string; replace?: boolean; wait?: 'microtask' | 'task' };

/**
 * A stand-in for a Yjs binding: fills the document after the view is created, on a microtask
 * (as y-codemirror does), in one or more steps, each appending or replacing everything.
 */
function fakeBinding(steps: readonly Step[]): Extension {
  return ViewPlugin.define((view) => {
    let destroyed = false;
    const run = (i: number) => {
      const step = steps[i];
      if (!step || destroyed) return;
      const next = () => {
        if (destroyed) return;
        const doc = view.state.doc;
        view.dispatch({ changes: step.replace ? { from: 0, to: doc.length, insert: step.text } : { from: doc.length, insert: step.text } });
        run(i + 1);
      };
      if (step.wait === 'task') setTimeout(next, 20);
      else queueMicrotask(next);
    };
    run(0);
    return {
      destroy() {
        destroyed = true;
      },
    };
  });
}

/**
 * What is drawn, as `id:text`, at every frame (sampled just before the browser paints), from
 * the moment this is called until `stop`.
 */
function watchDrawn(root: HTMLElement): { seen: string[][]; stop(): void } {
  const seen: string[][] = [];
  let on = true;
  const sample = () => {
    if (!on) return;
    seen.push(
      [...root.querySelectorAll<HTMLElement>('[data-review-id], [data-review-ids]')].map(
        (e) => `${e.getAttribute('data-review-id') ?? e.getAttribute('data-review-ids') ?? ''}:${e.textContent ?? ''}`,
      ),
    );
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  return {
    seen,
    stop: () => {
      on = false;
    },
  };
}

const unmounts: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const u of unmounts.splice(0)) await u();
});

async function mount(props: Partial<LatexEditorProps>) {
  const tree = (p: Partial<LatexEditorProps>) => (
    <div style={{ height: 300, width: 600 }}>
      <LatexEditor diagnostics={[]} theme="light" ariaLabel="Source" {...p} />
    </div>
  );
  const screen = await render(tree(props));
  unmounts.push(() => screen.unmount());
  const view = () => {
    const dom = screen.container.querySelector<HTMLElement>('.cm-editor');
    const v = dom ? EditorView.findFromDOM(dom) : null;
    if (!v) throw new Error('no EditorView');
    return v;
  };
  return { screen, view, rerender: (p: Partial<LatexEditorProps>) => screen.rerender(tree({ ...props, ...p })) };
}

const drawnIds = (view: EditorView) =>
  [...view.dom.querySelectorAll<HTMLElement>('[data-review-id], [data-review-ids]')].map((e) => e.getAttribute('data-review-id') ?? e.getAttribute('data-review-ids'));

/** Every snapshot shows each mark on its own text only. */
function expectNeverMisplaced(seen: readonly string[][]) {
  const right: Record<string, string> = { 'c-beta': 'beta', 'i-zeta': 'zeta', 'c-theta': 'theta', 'd-iota': 'old' };
  for (const snap of seen) {
    for (const entry of snap) {
      const [id, text] = entry.split(':');
      expect(right[id ?? ''], entry).toBe(text);
    }
  }
}

describe('review marks and the arrival of the text', () => {
  it('draws the marks when the binding fills the text after the first read, with no change from the source', async () => {
    const source = readySource(MARKS);
    const { view } = await mount({ binding: fakeBinding([{ text: TEXT }]), reviewMarks: source });
    await vi.waitFor(() => expect(view().state.doc.toString()).toBe(TEXT));
    await vi.waitFor(() => expect(drawnIds(view()).sort()).toEqual(['c-beta', 'c-theta', 'd-iota', 'i-zeta']));
    expect(view().dom.querySelector('.cm-review-insert')?.textContent).toBe('zeta');
  });

  it('draws the marks when the text is there before the marks', async () => {
    const binding = fakeBinding([{ text: TEXT }]);
    const { view, rerender } = await mount({ binding });
    await vi.waitFor(() => expect(view().state.doc.toString()).toBe(TEXT));
    await rerender({ binding, reviewMarks: readySource(MARKS) });
    await vi.waitFor(() => expect(drawnIds(view()).sort()).toEqual(['c-beta', 'c-theta', 'd-iota', 'i-zeta']));
  });

  for (const wait of ['microtask', 'task'] as const) {
    it(`draws nothing on a partial text and the marks once it is whole (two steps, a ${wait} apart)`, async () => {
      const half = TEXT.indexOf('Eta');
      // The first part holds "beta" and "zeta": those two would fit it, the others not.
      const binding = fakeBinding([{ text: TEXT.slice(0, half) }, { text: TEXT.slice(half), wait }]);
      const source = readySource(MARKS);
      const { view, screen } = await mount({ binding, reviewMarks: source });
      const watch = watchDrawn(screen.container);
      await vi.waitFor(() => expect(view().state.doc.toString()).toBe(TEXT));
      await vi.waitFor(() => expect(drawnIds(view()).sort()).toEqual(['c-beta', 'c-theta', 'd-iota', 'i-zeta']));
      watch.stop();
      expectNeverMisplaced(watch.seen);
    });
  }

  it('does not draw a mark that fits a shorter text at a wrong place while the text changes in front of it', async () => {
    // The first step is a different, shorter text where every mark's range fits; the
    // binding then replaces it with the real text in the same task.
    const other = 'x'.repeat(TEXT.length);
    const binding = fakeBinding([{ text: other }, { text: TEXT, replace: true }]);
    const { view, screen } = await mount({ binding, reviewMarks: readySource(MARKS) });
    const watch = watchDrawn(screen.container);
    await vi.waitFor(() => expect(drawnIds(view()).sort()).toEqual(['c-beta', 'c-theta', 'd-iota', 'i-zeta']));
    watch.stop();
    expectNeverMisplaced(watch.seen);
  });

  it('when the document is replaced as a whole, does not draw the old file’s marks on the new text', async () => {
    const NEW = 'Une autre phrase, sans rapport.\nEt une deuxième ligne.';
    const source = readySource(MARKS);
    const { view, rerender, screen } = await mount({ binding: fakeBinding([{ text: TEXT }]), reviewMarks: source });
    await vi.waitFor(() => expect(drawnIds(view())).toHaveLength(4));
    // Another file: its binding and its source come in together.
    const watch = watchDrawn(screen.container);
    const newMarks: readonly ReviewMark[] = [{ kind: 'comment', id: 'c-autre', ...at('autre', NEW), ...WHO }];
    await rerender({ binding: fakeBinding([{ text: NEW }]), reviewMarks: readySource(newMarks) });
    await vi.waitFor(() => expect(view().state.doc.toString()).toBe(NEW));
    await vi.waitFor(() => expect(drawnIds(view())).toEqual(['c-autre']));
    watch.stop();
    // Once the new text is there, only the new file's mark, on its own word.
    const after = watch.seen.filter((snap) => !snap.some((e) => e.startsWith('c-beta:beta')));
    for (const snap of after) for (const entry of snap) expect(entry).toBe('c-autre:autre');
  });

  it('when a binding replaces the whole text in the same editor, drops the marks instead of squeezing them onto the new text', async () => {
    const NEW = 'Completely different words here.';
    const source = readySource(MARKS);
    const { view, screen } = await mount({ binding: fakeBinding([{ text: TEXT }]), reviewMarks: source });
    await vi.waitFor(() => expect(drawnIds(view())).toHaveLength(4));
    const watch = watchDrawn(screen.container);
    // A change from outside (no user event), as a binding replacing the document does.
    view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: NEW } });
    expect(drawnIds(view())).toEqual([]);
    await new Promise((r) => setTimeout(r, 400));
    watch.stop();
    // The source still describes the old text, which no longer fits: nothing is drawn.
    expect(drawnIds(view())).toEqual([]);
    expect(watch.seen.flat()).toEqual([]);
  });
});
