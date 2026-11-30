import { Transaction } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { visualField } from '../src/visual/field';
import { frames, mount } from './mount';
import { at, cursor, drawnText, isHidden } from './visual-helpers';
import { standInMath } from './visual-docs';

/*
 * Formulas through the `math` prop (Task 2, Step 3), with a stand-in renderer: source while it
 * loads, typeset when ready, source with a quiet mark when it rejects one; the preamble's
 * definitions passed as macros; an edit inside one formula redraws that formula only.
 */

const settle = async () => {
  await new Promise((r) => setTimeout(r, 60));
  await frames();
};

async function formulas(text: string, math = standInMath(), props: Parameters<typeof mount>[0] = {}) {
  const m = await mount({ initialText: text, mode: 'visual', math: math.loader, ...props });
  await cursor(m.view, m.view.state.doc.length);
  return { ...m, math };
}

describe('formulas', () => {
  it('stay source while the renderer loads, and are typeset when it arrives', async () => {
    const math = standInMath({ delayMs: Infinity });
    const { view } = await formulas('Inline $x^2$ here.\n\\[\ny\n\\]\nend', math);
    await settle();
    expect(math.loads()).toBe(1);
    expect(drawnText(view)).toContain('$x^2$');
    math.release();
    await expect.poll(() => drawnText(view)).toContain('⟦x^2⟧');
    expect(drawnText(view)).toContain('⟦y⟧');
    expect(drawnText(view)).not.toContain('$x^2$');
  });

  it('typesets inline and display forms with the right mode, and names each formula by its source', async () => {
    const { view, math } = await formulas('a $i$ b \\(p\\) c\n$$d$$\n\\[e\\]\n\\begin{equation}\nf\n\\end{equation}\n\\begin{align*}\ng\n\\end{align*}\nend');
    await expect.poll(() => view.contentDOM.querySelectorAll('.typeset').length).toBe(6);
    const modes = Object.fromEntries(math.calls.map((c) => [c.tex.trim(), c.display]));
    expect(modes).toMatchObject({ i: false, p: false, d: true, e: true });
    // An environment is typeset whole, as MathJax takes it.
    expect(math.calls.some((c) => c.tex.startsWith('\\begin{equation}') && c.display)).toBe(true);
    const inline = view.contentDOM.querySelector('.cm-ol-visual-math');
    expect(inline?.getAttribute('role')).toBe('img');
    expect(inline?.getAttribute('aria-label')).toBe('Formula: $i$');
    // A display formula alone on its lines is a block of its own.
    expect(view.contentDOM.querySelectorAll('.cm-ol-visual-mathBlock').length).toBe(4);
  });

  it('a formula the renderer rejects is source again, with a quiet mark that says why', async () => {
    const { view } = await formulas('ok $a$ and $\\bad{b}$ end\nz');
    await expect.poll(() => view.contentDOM.querySelector('.cm-ol-visual-mathRejected') !== null).toBe(true);
    const mark = view.contentDOM.querySelector('.cm-ol-visual-mathRejected');
    expect(mark?.textContent).toBe('$\\bad{b}$');
    expect(mark?.getAttribute('title')).toBe('This formula could not be typeset; its source is shown.');
    expect(drawnText(view)).toContain('⟦a⟧');
    expect(isHidden(view, at(view, '$\\bad'), at(view, '$\\bad') + 3)).toBe(false);
  });

  it('passes the preamble’s definitions as macros, in order, with every formula', async () => {
    const text = [
      '\\documentclass{article}',
      '\\newcommand{\\R}{\\mathbb{R}}',
      '\\renewcommand{\\vec}[1]{\\mathbf{#1}}',
      '\\def\\eps{\\varepsilon}',
      '\\DeclareMathOperator{\\Tr}{Tr}',
      '\\DeclareMathOperator*{\\argmax}{arg\\,max}',
      '\\newenvironment{proofx}{P}{Q}',
      '\\begin{document}',
      '$x \\in \\R$',
      '\\end{document}',
    ].join('\n');
    const { view, math } = await formulas(text);
    await expect.poll(() => math.calls.length).toBeGreaterThan(0);
    const macros = math.calls[0]?.macros ?? '';
    for (const d of ['\\newcommand{\\R}{\\mathbb{R}}', '\\renewcommand{\\vec}[1]{\\mathbf{#1}}', '\\def\\eps{\\varepsilon}', '\\DeclareMathOperator{\\Tr}{Tr}', '\\DeclareMathOperator*{\\argmax}{arg\\,max}', '\\newenvironment{proofx}{P}{Q}']) {
      expect(macros).toContain(d);
    }
    expect(macros.indexOf('\\R')).toBeLessThan(macros.indexOf('\\Tr'));
    expect(view.state.field(visualField).built?.macros).toBe(macros);
  });

  it('the cursor in a formula shows its source; out of it, the typeset one again from the cache', async () => {
    const { view, math } = await formulas('a $x$ b\nz');
    await expect.poll(() => drawnText(view)).toContain('⟦x⟧');
    await cursor(view, at(view, 'x'));
    expect(drawnText(view)).toContain('$x$');
    const calls = math.calls.length;
    await cursor(view, view.state.doc.length);
    await settle();
    expect(drawnText(view)).toContain('⟦x⟧');
    expect(math.calls.length).toBe(calls);
  });

  it('a collaborator’s edit inside one formula redraws that formula only; typing elsewhere typesets nothing', async () => {
    const { view, math } = await formulas('$a$ $b$ $c$ text\nz');
    await expect.poll(() => view.contentDOM.querySelectorAll('.typeset').length).toBe(3);
    const drawn = [...view.contentDOM.querySelectorAll('.cm-ol-visual-math')];
    const before = math.calls.length;
    view.dispatch({ changes: { from: at(view, 'text'), insert: 'more ' }, userEvent: 'input.type' });
    await settle();
    expect(math.calls.length).toBe(before);
    view.dispatch({ changes: { from: at(view, 'b'), insert: 'B' }, annotations: Transaction.addToHistory.of(false) });
    await expect.poll(() => drawnText(view)).toContain('⟦Bb⟧');
    expect(math.calls.slice(before).map((c) => c.tex)).toEqual(['Bb']);
    // The other two kept their elements; the cursor did not move.
    const after = [...view.contentDOM.querySelectorAll('.cm-ol-visual-math')];
    expect(after[0]).toBe(drawn[0]);
    expect(after[2]).toBe(drawn[2]);
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
  });

  it('a redrawn formula keeps its old drawing until the new one is ready (nothing jumps to source)', async () => {
    const { view } = await formulas('$a$ end\nz');
    await expect.poll(() => drawnText(view)).toContain('⟦a⟧');
    const el = view.contentDOM.querySelector('.cm-ol-visual-math');
    view.dispatch({ changes: { from: 1, insert: 'q' } });
    // Synchronously after the change: still the old drawing, never the source text.
    expect(el?.isConnected).toBe(true);
    expect(el?.textContent).toBe('⟦a⟧');
    await expect.poll(() => drawnText(view)).toContain('⟦qa⟧');
  });

  it('is never requested in source mode, nor without formulas, nor without the prop', async () => {
    const math = standInMath();
    const { rerender, view } = await mount({ initialText: 'no formula here', mode: 'visual', math: math.loader });
    await settle();
    expect(math.loads()).toBe(0);
    await rerender({ mode: 'source', math: math.loader });
    // The cursor goes to the end: at the start it would touch the formula, which is then shown as source.
    view.dispatch({ changes: { from: 0, insert: '$x$ ' }, selection: { anchor: 'no formula here'.length + 4 } });
    await settle();
    expect(math.loads()).toBe(0);
    await rerender({ mode: 'visual', math: undefined });
    await settle();
    expect(math.loads()).toBe(0);
    expect(drawnText(view)).toContain('$x$');
    await rerender({ mode: 'visual', math: math.loader });
    await expect.poll(() => drawnText(view)).toContain('⟦x⟧');
    expect(math.loads()).toBe(1);
  });

  it('a formula whose element is still pending is drawn as loading, then from a fresh clone when it settles', async () => {
    const math = standInMath({ pending: 'fill' });
    const { view } = await formulas('a $x$ b\n\\[\ny\n\\]\nz', math);
    await expect.poll(() => math.waiting().length).toBe(2);
    await settle();
    // Loading: the source, quietly; nothing typeset, no reserved height.
    const loading = [...view.contentDOM.querySelectorAll('.cm-ol-visual-math')];
    expect(loading).toHaveLength(2);
    for (const el of loading) {
      expect(el.classList.contains('cm-ol-visual-mathPending')).toBe(true);
      expect((el as HTMLElement).style.minHeight).toBe('');
    }
    expect(view.contentDOM.querySelectorAll('.typeset')).toHaveLength(0);
    expect(math.listeners()).toBe(2);
    const calls = math.calls.length;
    const pending = math.waiting();
    math.settle();
    await expect.poll(() => view.contentDOM.querySelectorAll('.typeset').length).toBe(2);
    expect(drawnText(view)).toContain('⟦x⟧');
    expect(drawnText(view)).toContain('⟦y⟧');
    expect(view.contentDOM.querySelectorAll('.cm-ol-visual-mathPending')).toHaveLength(0);
    // Clones of the filled elements, not the elements themselves; the renderer was not asked again.
    for (const el of pending) expect(el.isConnected).toBe(false);
    expect(math.calls.length).toBe(calls);
    expect(math.listeners()).toBe(0);
    // Drawn again later (the cursor through it and out): from the cache, typeset at once.
    await cursor(view, at(view, 'x'));
    await cursor(view, view.state.doc.length);
    await settle();
    expect(drawnText(view)).toContain('⟦x⟧');
    expect(math.calls.length).toBe(calls);
  });

  it('a pending formula that fails later is source again, with the quiet mark', async () => {
    const math = standInMath({ pending: 'fail' });
    const { view } = await formulas('ok $a$ end\nz', math);
    await expect.poll(() => math.waiting().length).toBe(1);
    await settle();
    expect(view.contentDOM.querySelector('.cm-ol-visual-mathPending')).not.toBeNull();
    math.settle();
    await expect.poll(() => view.contentDOM.querySelector('.cm-ol-visual-mathRejected') !== null).toBe(true);
    const mark = view.contentDOM.querySelector('.cm-ol-visual-mathRejected');
    expect(mark?.textContent).toBe('$a$');
    expect(mark?.getAttribute('title')).toBe('This formula could not be typeset; its source is shown.');
    expect(view.contentDOM.querySelector('.cm-ol-visual-math')).toBeNull();
    expect(math.listeners()).toBe(0);
  });

  it('no settle listener is left when the widget goes (cursor in it) or the editor goes', async () => {
    const math = standInMath({ pending: 'fill' });
    const first = await formulas('a $x$ b\nz', math);
    await expect.poll(() => math.listeners()).toBe(1);
    // The cursor in the formula shows its source: the widget is gone, and so is its listener.
    await cursor(first.view, at(first.view, 'x'));
    await settle();
    expect(math.listeners()).toBe(0);
    await cursor(first.view, first.view.state.doc.length);
    await expect.poll(() => math.listeners()).toBe(1);
    first.screen.unmount();
    expect(math.listeners()).toBe(0);
    // Settling after the editor has gone does nothing (no error, no dispatch to a destroyed view).
    math.settle();
    await settle();
  });

  it('a renderer that throws, or never loads, leaves formulas as source', async () => {
    const throwing = { loader: () => Promise.resolve({ render: () => { throw new Error('boom'); } }) };
    const { view } = await mount({ initialText: 'a $x$ b\nz', mode: 'visual', math: throwing.loader });
    await cursor(view, view.state.doc.length);
    await expect.poll(() => view.contentDOM.querySelector('.cm-ol-visual-mathRejected') !== null).toBe(true);
    const failing = await mount({ initialText: 'c $y$ d\nz', mode: 'visual', math: () => Promise.reject(new Error('offline')) });
    await settle();
    expect(drawnText(failing.view)).toContain('$y$');
  });
});
