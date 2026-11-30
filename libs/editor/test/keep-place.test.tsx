import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import type { LatexEditorProps } from '../src/index';
import { frames, mount } from './mount';

/*
 * The app keeps every open file's editor mounted and hides the others (display: none). A
 * change of size or wrapping made while hidden must leave the text that was at the top of the
 * view there when the editor is shown again.
 */

function lines(count: number): string {
  return Array.from({ length: count }, (_, i) => `line ${i + 1} with some prose that is long enough to wrap in a narrow editor at a large size`).join('\n');
}

/** The number of the line at the top of the visible area. */
function topLine(view: EditorView): number {
  const block = view.lineBlockAtHeight(view.scrollDOM.scrollTop - view.documentPadding.top + 1);
  return view.state.doc.lineAt(block.from).number;
}

async function scrolledTo(line: number, props: Partial<LatexEditorProps> = {}) {
  const m = await mount({ initialText: lines(400), ...props }, { height: 300, width: 500 });
  const box = m.screen.container.querySelector<HTMLElement>(':scope > div');
  if (!box) throw new Error('no container');
  m.view.dispatch({ effects: EditorView.scrollIntoView(m.view.state.doc.line(line).from, { y: 'start' }) });
  await frames();
  const start = topLine(m.view);
  expect(Math.abs(start - line)).toBeLessThanOrEqual(1);
  const hide = async () => {
    box.style.display = 'none';
    await frames();
  };
  const show = async () => {
    box.style.display = '';
    await frames();
    await frames();
  };
  return { ...m, hide, show, start };
}

describe('the place of a hidden editor', () => {
  it.each([
    ['a larger size', { fontSize: 24 }],
    ['a smaller size', { fontSize: 9 }],
    ['wrapping off', { lineWrapping: false }],
    ['a larger size and wrapping off', { fontSize: 20, lineWrapping: false }],
  ] as const)('keeps the top line after %s while hidden', async (_, change) => {
    const { view, hide, show, rerender, start } = await scrolledTo(150);
    await hide();
    await rerender(change);
    await show();
    expect(Math.abs(topLine(view) - start)).toBeLessThanOrEqual(1);
  });

  it('keeps it when wrapping is turned back on, from a large size, while hidden', async () => {
    const { view, hide, show, rerender, start } = await scrolledTo(200, { fontSize: 22, lineWrapping: false });
    await hide();
    await rerender({ fontSize: 22, lineWrapping: true });
    await show();
    expect(Math.abs(topLine(view) - start)).toBeLessThanOrEqual(1);
  });

  it('keeps it through several changes while hidden', async () => {
    const { view, hide, show, rerender, start } = await scrolledTo(120);
    await hide();
    await rerender({ fontSize: 24 });
    await rerender({ fontSize: 24, lineWrapping: false });
    await rerender({ fontSize: 11, lineWrapping: false });
    await show();
    expect(Math.abs(topLine(view) - start)).toBeLessThanOrEqual(1);
  });

  it('moves the remembered place with the text a collaborator changed while hidden', async () => {
    const { view, hide, show, rerender, start } = await scrolledTo(150);
    await hide();
    // Twenty lines arrive above, as a binding brings a peer's edit (no user event).
    view.dispatch({ changes: { from: 0, insert: 'new\n'.repeat(20) } });
    await rerender({ fontSize: 22 });
    await show();
    expect(Math.abs(topLine(view) - (start + 20))).toBeLessThanOrEqual(1);
  });

  it('keeps it when hidden and shown with no change', async () => {
    const { view, hide, show, start } = await scrolledTo(150);
    await hide();
    await show();
    expect(topLine(view)).toBe(start);
  });

  it('keeps today’s behaviour in a visible editor, and a later scroll is the place remembered', async () => {
    const { view, hide, show, rerender, start } = await scrolledTo(150);
    await rerender({ fontSize: 24 });
    await frames();
    expect(Math.abs(topLine(view) - start)).toBeLessThanOrEqual(1);
    view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(60).from, { y: 'start' }) });
    await frames();
    await hide();
    await rerender({ fontSize: 12 });
    await show();
    expect(Math.abs(topLine(view) - 60)).toBeLessThanOrEqual(1);
  });
});
