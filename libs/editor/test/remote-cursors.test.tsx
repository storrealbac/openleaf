import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { LatexEditor, type RemoteCursor, type RemoteCursorSource } from '../src/index';
import { MAX_LABEL_LENGTH, labelTextColor } from '../src/remote-cursors';

const LABEL = 'Source of main.tex';
const TEXT = 'first line\nsecond line\nthird line';

/** A cursor source the test drives by hand. */
function source(initial: RemoteCursor[]): RemoteCursorSource & { set(next: RemoteCursor[]): void; listeners: number } {
  let cursors = initial;
  const listeners = new Set<() => void>();
  return {
    current: () => cursors,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      cursors = next;
      for (const l of [...listeners]) l();
    },
    get listeners() {
      return listeners.size;
    },
  };
}

const ADA: RemoteCursor = { id: '1', name: 'Ada', color: '#d9480f', anchor: 6, head: 6 };
const BOB: RemoteCursor = { id: '2', name: 'Bob', color: '#1c7ed6', anchor: 11, head: 17 };

let unmounts: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const u of unmounts.splice(0)) await u();
  unmounts = [];
});

async function mount(remoteCursors: RemoteCursorSource | undefined, extra: { readOnly?: boolean; theme?: 'light' | 'dark' } = {}) {
  const screen = await render(
    <div style={{ height: 300, width: 600 }}>
      <LatexEditor diagnostics={[]} theme={extra.theme ?? 'light'} ariaLabel={LABEL} initialText={TEXT} readOnly={extra.readOnly} remoteCursors={remoteCursors} />
    </div>,
  );
  unmounts.push(() => screen.unmount());
  const dom = screen.container.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('no EditorView');
  return { screen, view };
}

const carets = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('.cm-remoteCaret')];
const selections = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('.cm-remoteSelection')];

describe('other people’s cursors', () => {
  it('draws a caret with the person’s name and color, and their selection', async () => {
    const { view } = await mount(source([ADA, BOB]));
    await vi.waitFor(() => expect(carets(view.dom)).toHaveLength(2));
    const [ada, bob] = carets(view.dom);
    expect(ada?.textContent).toBe('Ada');
    expect(bob?.textContent).toBe('Bob');
    expect(ada?.style.borderLeftColor).toBe('rgb(217, 72, 15)');
    const label = ada?.querySelector<HTMLElement>('.cm-remoteCaretLabel');
    expect(label?.style.backgroundColor).toBe('rgb(217, 72, 15)');
    const marked = selections(view.dom);
    expect(marked.map((m) => m.textContent).join('')).toBe('second');
    expect(marked[0]?.style.backgroundColor).toMatch(/^rgba\(28, 126, 214, 0\.\d+\)$/);
    // The caret sits where the cursor is: just before "line" on the first line.
    const line = view.dom.querySelectorAll('.cm-line')[0];
    expect(line?.textContent).toBe('first Adaline');
  });

  it('hides the cursors from assistive technology and announces nothing', async () => {
    const { view } = await mount(source([ADA, BOB]));
    await vi.waitFor(() => expect(carets(view.dom)).toHaveLength(2));
    for (const c of carets(view.dom)) expect(c.getAttribute('aria-hidden')).toBe('true');
    // CodeMirror's own live region (search results) says nothing about them.
    for (const live of view.dom.querySelectorAll('[aria-live]')) expect(live.textContent).not.toMatch(/Ada|Bob/);
    expect(view.contentDOM.getAttribute('aria-label')).toBe(LABEL);
    // The document text is unchanged: the names are not part of it.
    expect(view.state.doc.toString()).toBe(TEXT);
  });

  it('follows the source: moves, appears and goes', async () => {
    const s = source([ADA]);
    const { view } = await mount(s);
    await vi.waitFor(() => expect(carets(view.dom)).toHaveLength(1));
    s.set([{ ...ADA, anchor: 0, head: 0 }, BOB]);
    await vi.waitFor(() => expect(carets(view.dom)).toHaveLength(2));
    expect(view.dom.querySelectorAll('.cm-line')[0]?.textContent).toBe('Adafirst line');
    s.set([]);
    await vi.waitFor(() => expect(carets(view.dom)).toHaveLength(0));
    expect(selections(view.dom)).toHaveLength(0);
  });

  it('keeps a cursor on its character while the text changes, until the source says otherwise', async () => {
    const { view } = await mount(source([ADA]));
    await vi.waitFor(() => expect(carets(view.dom)).toHaveLength(1));
    view.dispatch({ changes: { from: 0, insert: '>> ' } });
    expect(view.dom.querySelectorAll('.cm-line')[0]?.textContent).toBe('>> first Adaline');
  });

  it('cleans what it is given: a long name is cut, a color that is not hex is replaced, a position past the end is dropped', async () => {
    const { view } = await mount(
      source([
        { id: '1', name: 'N'.repeat(500), color: 'red; background: url(x)', anchor: 0, head: 0 },
        { id: '2', name: 'Far', color: '#000000', anchor: 0, head: 10_000 },
        { id: '3', name: 'Neg', color: '#000000', anchor: -1, head: 2 },
      ]),
    );
    await vi.waitFor(() => expect(carets(view.dom)).toHaveLength(1));
    const [caret] = carets(view.dom);
    expect(caret?.textContent).toBe('N'.repeat(MAX_LABEL_LENGTH));
    expect(caret?.style.borderLeftColor).not.toContain('url');
    expect(caret?.getAttribute('style')).not.toContain('url');
  });

  it('chooses a label text color that reads on the person’s color', () => {
    expect(labelTextColor('#ffd43b')).toBe('#000000');
    expect(labelTextColor('#1864ab')).toBe('#ffffff');
    expect(labelTextColor('#1c7ed6')).toBe('#000000');
    expect(labelTextColor('#000000')).toBe('#ffffff');
  });

  it('puts the name below the caret on the first line, where there is no room above', async () => {
    const { view } = await mount(source([ADA, { ...BOB, anchor: 12, head: 12 }]));
    await vi.waitFor(() => expect(carets(view.dom)).toHaveLength(2));
    const [first, second] = carets(view.dom);
    expect(first?.classList.contains('cm-remoteCaret-below')).toBe(true);
    expect(second?.classList.contains('cm-remoteCaret-below')).toBe(false);
  });

  it('draws cursors in a read-only editor too, and in the dark theme', async () => {
    const { view } = await mount(source([ADA, BOB]), { readOnly: true, theme: 'dark' });
    await vi.waitFor(() => expect(carets(view.dom)).toHaveLength(2));
    expect(selections(view.dom).length).toBeGreaterThan(0);
  });

  it('unsubscribes when the editor goes, and when the source is replaced', async () => {
    const first = source([ADA]);
    const second = source([BOB]);
    const screen = await render(<LatexEditor diagnostics={[]} theme="light" ariaLabel={LABEL} initialText={TEXT} remoteCursors={first} />);
    await vi.waitFor(() => expect(first.listeners).toBe(1));
    await screen.rerender(<LatexEditor diagnostics={[]} theme="light" ariaLabel={LABEL} initialText={TEXT} remoteCursors={second} />);
    await vi.waitFor(() => expect(second.listeners).toBe(1));
    expect(first.listeners).toBe(0);
    await vi.waitFor(() => expect(carets(screen.container).map((c) => c.textContent)).toEqual(['Bob']));
    await screen.unmount();
    expect(second.listeners).toBe(0);
  });
});
