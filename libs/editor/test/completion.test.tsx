import { CompletionContext, completionStatus, startCompletion } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { CompletionItem, CompletionSource } from '../src/index';
import { argumentCompletion, completionSourceFacet, MAX_DETAIL_LENGTH } from '../src/completion';
import { cursorAt, frames, mount } from './mount';

const LABELS: CompletionItem[] = [
  { label: 'sec:intro', detail: 'Introduction' },
  { label: 'sec:result', detail: 'Result' },
  { label: 'eq:euler', detail: 'e^{i\\pi} + 1 = 0' },
];
const CITATIONS: CompletionItem[] = [
  { label: 'k84', detail: 'Knuth, 1984. The TeXbook' },
  { label: 'lamport94', detail: 'Lamport, 1994. LaTeX: A Document Preparation System' },
  { label: 'g04', detail: 'Goossens, 2004. The LaTeX Companion', info: 'Second edition, Addison-Wesley.' },
];
const FILES: Record<'graphics' | 'tex' | 'bib', CompletionItem[]> = {
  graphics: [{ label: 'figures/plot.png' }, { label: 'figures/photo.jpg' }],
  tex: [{ label: 'chapters/intro.tex' }, { label: 'chapters/method' }],
  bib: [{ label: 'refs.bib' }, { label: 'more/extra.bib' }],
};

/** A source the test reads back: how often each list was asked for, and with which kind. */
function source(overrides: Partial<{ labels: CompletionItem[]; citations: CompletionItem[] }> = {}) {
  const calls = { labels: 0, citations: 0, files: [] as string[] };
  const s: CompletionSource = {
    labels: () => (calls.labels++, overrides.labels ?? LABELS),
    citations: () => (calls.citations++, overrides.citations ?? CITATIONS),
    files: (kind) => (calls.files.push(kind), FILES[kind]),
  };
  return { source: s, calls };
}

const listbox = () => page.getByRole('listbox');
const options = () => [...document.querySelectorAll('.cm-tooltip-autocomplete [role=option]')].map((o) => o.textContent ?? '');
/** CodeMirror ignores Enter and the arrows for 75 ms after a list opens or changes (interactionDelay). */
const settle = () => new Promise((r) => setTimeout(r, 120));
const inserted = (view: { state: { doc: { toString(): string } } }) => view.state.doc.toString();

async function typeIn(text: string, props: Parameters<typeof mount>[0] = {}) {
  const m = await mount({ initialText: '', ...props });
  await m.textbox.click();
  cursorAt(m.view, text);
  return m;
}

describe('completion of labels', () => {
  it('opens after \\ref{ with each label and its context, and inserts the chosen key', async () => {
    const { view } = await typeIn('See |', { completion: source().source });
    await userEvent.keyboard('\\ref{{');
    await expect.element(listbox()).toBeInTheDocument();
    await expect.element(listbox().getByRole('option', { name: /sec:intro\s*Introduction/ })).toBeInTheDocument();
    expect(options()).toHaveLength(3);
    await userEvent.keyboard('res');
    await vi.waitFor(() => expect(options()).toEqual([expect.stringMatching(/^sec:result/)]));
    await settle();
    await userEvent.keyboard('{Enter}');
    expect(inserted(view)).toBe('See \\ref{sec:result}');
  });

  it.each(['\\eqref{', '\\pageref{', '\\autoref{', '\\cref{', '\\Cref{', '\\ref*{', '\\Cref*{'])('opens after %s', async (command) => {
    const { view } = await typeIn('|', { completion: source().source });
    view.dispatch({ changes: { from: 0, insert: `${command}}` }, selection: { anchor: command.length } });
    startCompletion(view);
    await expect.element(listbox()).toBeInTheDocument();
    expect(options()[0]).toMatch(/^eq:euler|^sec:/);
  });

  it('replaces the whole label under the cursor', async () => {
    // Filtered on what is before the cursor ("sec:i"); the rest of the old key goes too.
    const { view } = await typeIn('\\ref{sec:i|xyz} and more', { completion: source().source });
    startCompletion(view);
    await vi.waitFor(() => expect(options()[0]).toMatch(/^sec:intro/));
    await settle();
    await userEvent.keyboard('{Enter}');
    expect(inserted(view)).toBe('\\ref{sec:intro} and more');
    expect(view.state.selection.main.head).toBe('\\ref{sec:intro'.length);
  });

  it('does not open in a comment', async () => {
    const { view } = await typeIn('% see |', { completion: source().source });
    await userEvent.keyboard('\\ref{{');
    await frames();
    startCompletion(view);
    await new Promise((r) => setTimeout(r, 200));
    expect(document.querySelector('.cm-tooltip-autocomplete')).toBeNull();
  });

  it('closes when the brace is closed or the cursor leaves the argument', async () => {
    const { view } = await typeIn('|', { completion: source().source });
    await userEvent.keyboard('\\ref{{');
    await expect.element(listbox()).toBeInTheDocument();
    await userEvent.keyboard('}');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBeNull());
    expect(inserted(view)).toBe('\\ref{}');
    view.dispatch({ selection: { anchor: 5 } });
    startCompletion(view);
    await expect.element(listbox()).toBeInTheDocument();
    await userEvent.keyboard('{ArrowRight}');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBeNull());
  });
});

describe('completion of citations', () => {
  it('offers keys after the last comma, and a choice replaces only the key under the cursor', async () => {
    const { view } = await typeIn('\\cite{a,b,|}', { completion: source().source });
    await userEvent.keyboard('k8');
    await vi.waitFor(() => expect(options()[0]).toMatch(/^k84/));
    await settle();
    await userEvent.keyboard('{Enter}');
    expect(inserted(view)).toBe('\\cite{a,b,k84}');
    cursorAt(view, '\\cite{a,|b,c}');
    startCompletion(view);
    await expect.element(listbox()).toBeInTheDocument();
    await settle();
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(inserted(view)).toMatch(/^\\cite\{a,[a-z0-9]+,c\}$/));
  });

  it('opens after optional arguments', async () => {
    const { view } = await typeIn('\\cite[see][p.~3]|', { completion: source().source });
    await userEvent.keyboard('{{');
    await expect.element(listbox()).toBeInTheDocument();
    await settle();
    await userEvent.keyboard('{Enter}');
    expect(inserted(view)).toMatch(/^\\cite\[see\]\[p\.~3\]\{[a-z0-9]+\}$/);
  });

  it('shows the author, year and title beside the key, and matches their words', async () => {
    const { view } = await typeIn('\\cite{|}', { completion: source().source });
    startCompletion(view);
    await expect.element(listbox().getByRole('option', { name: /k84\s*Knuth, 1984\. The TeXbook/ })).toBeInTheDocument();
    await userEvent.keyboard('knuth');
    await vi.waitFor(() => expect(options()).toEqual([expect.stringMatching(/^k84/)]));
    await userEvent.keyboard('{Control>}a{/Control}');
    cursorAt(view, '\\cite{|}');
    startCompletion(view);
    await expect.element(listbox()).toBeInTheDocument();
    await userEvent.keyboard('companion');
    await vi.waitFor(() => expect(options()[0]).toMatch(/^g04/));
    // The shown label is the key alone; the words matched are in the detail.
    const label = document.querySelector('.cm-tooltip-autocomplete [aria-selected] .cm-completionLabel');
    expect(label?.textContent).toBe('g04');
    await settle();
    await userEvent.keyboard('{Enter}');
    expect(inserted(view)).toBe('\\cite{g04}');
  });

  it('shows the longer information of the selected item as text', async () => {
    const { view } = await typeIn('\\cite{g0|}', { completion: source().source });
    startCompletion(view);
    await expect.element(page.getByText('Second edition, Addison-Wesley.')).toBeInTheDocument();
  });

  it('shows untrusted items as plain text, cut, and drops keys that cannot be typed', async () => {
    const hostile: CompletionItem[] = [
      { label: 'x1', detail: `<img src=x onerror="window.__pwned=1">‮${'long '.repeat(100)}`, info: '<b>bold</b>' },
      { label: 'bad}key' },
      { label: 'with space' },
      { label: 'ok\u0000key' },
    ];
    const { view } = await typeIn('\\cite{|}', { completion: source({ citations: hostile }).source });
    startCompletion(view);
    await expect.element(listbox()).toBeInTheDocument();
    expect(options()).toHaveLength(2);
    expect(document.querySelector('.cm-tooltip-autocomplete img')).toBeNull();
    const detail = document.querySelector('.cm-tooltip-autocomplete .cm-completionDetail')?.textContent ?? '';
    expect(Array.from(detail).length).toBeLessThanOrEqual(MAX_DETAIL_LENGTH);
    expect(detail).not.toMatch(/‮/);
    expect(detail.startsWith('<img src=x')).toBe(true);
    expect(options().some((o) => o.startsWith('okkey'))).toBe(true);
  });

  it('opens the list when \\cite is chosen from the command list', async () => {
    const { view } = await typeIn('|', { completion: source().source });
    await userEvent.keyboard('\\citep');
    await vi.waitFor(() => expect(options().some((o) => o.startsWith('\\citep'))).toBe(true));
    const index = options().findIndex((o) => o.startsWith('\\citep'));
    await settle();
    for (let i = 0; i < index; i++) await userEvent.keyboard('{ArrowDown}');
    await settle();
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(inserted(view)).toMatch(/^\\citep\{/));
    await vi.waitFor(() => expect(options()[0]).toMatch(/^(k84|lamport94|g04)/));
  });
});

describe('completion of files', () => {
  it('offers images with their extension after \\includegraphics', async () => {
    const { view, } = await typeIn('\\includegraphics[width=3cm]{|}', { completion: source().source });
    startCompletion(view);
    await expect.element(listbox()).toBeInTheDocument();
    expect(options()).toEqual(['figures/plot.png', 'figures/photo.jpg'].sort());
  });

  it.each([
    ['\\input{|}', 'tex', ['chapters/intro', 'chapters/method']],
    ['\\include{|}', 'tex', ['chapters/intro', 'chapters/method']],
    ['\\subfile{|}', 'tex', ['chapters/intro', 'chapters/method']],
    ['\\bibliography{refs,|}', 'bib', ['more/extra', 'refs']],
    ['\\addbibresource{|}', 'bib', ['more/extra.bib', 'refs.bib']],
  ])('%s offers %s files as the command wants them', async (text, kind, expected) => {
    const s = source();
    const { view } = await typeIn(text, { completion: s.source });
    startCompletion(view);
    await expect.element(listbox()).toBeInTheDocument();
    expect(options()).toEqual(expected);
    expect(s.calls.files).toEqual([kind]);
  });
});

describe('completeWhileTyping', () => {
  const noList = async () => {
    await new Promise((r) => setTimeout(r, 200));
    expect(document.querySelector('.cm-tooltip-autocomplete')).toBeNull();
  };

  // How each mode asks for the list: Ctrl-Space, and M-/ in Emacs (where C-Space sets the mark).
  it.each([
    ['default', '', '{Control>} {/Control}'],
    ['vim', 'i', '{Control>} {/Control}'],
    ['emacs', '', '{Alt>}/{/Alt}'],
  ] as const)('false: no list opens by itself in %s, and one opens on request with the project’s items', async (keyBindings, enter, ask) => {
    const { view } = await typeIn('|', { completion: source().source, completeWhileTyping: false, keyBindings });
    if (enter) await userEvent.keyboard(enter);
    await userEvent.keyboard('\\sec');
    await noList();
    await userEvent.keyboard(' \\ref{{');
    await noList();
    expect(view.state.doc.toString()).toBe('\\sec \\ref{}');
    await userEvent.keyboard(ask);
    await vi.waitFor(() => expect(options()[0]).toMatch(/^(eq:euler|sec:)/));
    // Typing in a list asked for filters it, as usual.
    // (A list asked for closes when nothing matches and does not come back by itself, so the
    // filter starts with the key's first letters.)
    await userEvent.keyboard('sec:res');
    await vi.waitFor(() => expect(options()).toEqual([expect.stringMatching(/^sec:result/)]));
  });

  it('false: choosing \\cite from a list asked for does not open the next one by itself', async () => {
    const { view } = await typeIn('\\citep|', { completion: source().source, completeWhileTyping: false });
    startCompletion(view);
    await vi.waitFor(() => expect(options().some((o) => o.startsWith('\\citep'))).toBe(true));
    const index = options().findIndex((o) => o.startsWith('\\citep'));
    await settle();
    for (let i = 0; i < index; i++) await userEvent.keyboard('{ArrowDown}');
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(inserted(view)).toMatch(/^\\citep\{/));
    await noList();
  });

  it('changes in place', async () => {
    const { view, rerender } = await typeIn('|', { completion: source().source, completeWhileTyping: false });
    await userEvent.keyboard('\\sec');
    await noList();
    await rerender({ completion: source().source, completeWhileTyping: true });
    await userEvent.keyboard('t');
    await expect.element(listbox()).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await rerender({ completion: source().source, completeWhileTyping: false });
    await vi.waitFor(() => expect(completionStatus(view.state)).toBeNull());
    cursorAt(view, '|');
    await userEvent.keyboard('\\ref{{');
    await noList();
  });
});

describe('completion in general', () => {
  it('without a source, offers no labels and keeps the command completion', async () => {
    const { view } = await typeIn('|');
    await userEvent.keyboard('\\ref{{');
    await new Promise((r) => setTimeout(r, 200));
    expect(document.querySelector('.cm-tooltip-autocomplete')).toBeNull();
    cursorAt(view, '|');
    await userEvent.keyboard('\\sec');
    await expect.element(listbox().getByRole('option', { name: /^\\section/ }).first()).toBeInTheDocument();
  });

  it('never shows commands and keys in one list', async () => {
    const { view } = await typeIn('|', { completion: source().source });
    await userEvent.keyboard('\\ci');
    await expect.element(listbox()).toBeInTheDocument();
    expect(options().every((o) => o.startsWith('\\'))).toBe(true);
    cursorAt(view, '\\cite{|}');
    startCompletion(view);
    await vi.waitFor(() => expect(options()[0]).toMatch(/^(k84|g04|lamport94)/));
    expect(options().some((o) => o.startsWith('\\'))).toBe(false);
  });

  it('takes a new source in place, and reads the source again when a list opens', async () => {
    const first = source();
    const { view, rerender } = await typeIn('\\ref{|}', { completion: first.source });
    startCompletion(view);
    await expect.element(listbox()).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    const second = source({ labels: [{ label: 'fig:new', detail: 'A figure added a moment ago' }] });
    await rerender({ completion: second.source });
    startCompletion(view);
    await vi.waitFor(() => expect(options()).toEqual([expect.stringMatching(/^fig:new/)]));
    await rerender({ completion: undefined });
    await userEvent.keyboard('{Escape}');
    startCompletion(view);
    await new Promise((r) => setTimeout(r, 200));
    expect(document.querySelector('.cm-tooltip-autocomplete')).toBeNull();
  });

  it('opens no list in a read-only editor, neither keys nor commands', async () => {
    const { view } = await typeIn('\\ref{|}', { completion: source().source, readOnly: true });
    startCompletion(view);
    await new Promise((r) => setTimeout(r, 200));
    expect(document.querySelector('.cm-tooltip-autocomplete')).toBeNull();
    cursorAt(view, '\\se|');
    startCompletion(view);
    await new Promise((r) => setTimeout(r, 200));
    expect(document.querySelector('.cm-tooltip-autocomplete')).toBeNull();
  });

  it('keeps CodeMirror’s ARIA wiring: a listbox the editing area controls, the selected option active', async () => {
    const { view } = await typeIn('\\cite{|}', { completion: source().source });
    startCompletion(view);
    await expect.element(listbox()).toBeInTheDocument();
    const list = listbox().element();
    expect(view.contentDOM.getAttribute('aria-autocomplete')).toBe('list');
    expect(view.contentDOM.getAttribute('aria-controls')).toBe(list.id);
    await vi.waitFor(() => expect(view.contentDOM.getAttribute('aria-activedescendant')).toBe(list.querySelector('[aria-selected]')?.id));
    await settle();
    await userEvent.keyboard('{ArrowDown}');
    await vi.waitFor(() => expect(view.contentDOM.getAttribute('aria-activedescendant')).toBe(list.querySelector('[aria-selected]')?.id));
  });
});

describe('completion of 5,000 citations', () => {
  const thesis = (): CompletionItem[] =>
    Array.from({ length: 5_000 }, (_, i) => ({
      label: `author${i}:${1950 + (i % 70)}`,
      detail: `Author${i} and Other, ${1950 + (i % 70)}. On the subject number ${i}`,
      info: `Journal of Things ${i % 40}`,
    }));

  /** Resolves when the list is in the page, with the time it took since `t0`. */
  const listShown = (t0: number) =>
    new Promise<number>((resolve) => {
      const done = () => resolve(performance.now() - t0);
      if (document.querySelector('.cm-tooltip-autocomplete [role=option]')) return done();
      const observer = new MutationObserver(() => {
        if (!document.querySelector('.cm-tooltip-autocomplete [role=option]')) return;
        observer.disconnect();
        done();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });

  it('opens and filters without lag, reading the source once per list', async () => {
    const s = source({ citations: thesis() });
    const { view } = await typeIn('\\cite{|}', { completion: s.source });
    // Opening: the first list builds the 5,000 completions; later lists reuse them.
    const open = await listShown((startCompletion(view), performance.now()));
    expect(s.calls.citations).toBe(1);
    // Filtering: each keystroke is one synchronous update, with no new read of the source.
    const times: number[] = [];
    for (const ch of 'author42') {
      const from = view.state.selection.main.head;
      const t = performance.now();
      view.dispatch({ changes: { from, insert: ch }, selection: { anchor: from + 1 }, userEvent: 'input.type' });
      times.push(performance.now() - t);
    }
    await vi.waitFor(() => expect(options()[0]).toMatch(/^author42:/));
    expect(s.calls.citations).toBe(1);
    await userEvent.keyboard('{Escape}');
    cursorAt(view, '\\cite{|}');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBeNull());
    const reopen = await listShown((startCompletion(view), performance.now()));
    await userEvent.keyboard('{Escape}');
    // Typing the brace, as a keystroke does (closeBrackets adds the closing one).
    cursorAt(view, '\\cite|');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBeNull());
    const typed = await listShown(
      (view.dispatch({ changes: { from: 5, insert: '{}' }, selection: { anchor: 6 }, userEvent: 'input.type' }), performance.now()),
    );
    const slowest = Math.max(...times);
    const mean = times.reduce((a, b) => a + b, 0) / times.length;
    console.info(
      `5,000 citations: list shown ${typed.toFixed(1)} ms after typing the brace, ${open.toFixed(1)} ms after Ctrl-Space (first list), ${reopen.toFixed(1)} ms (again); filtering per keystroke ${mean.toFixed(1)} ms on average, ${slowest.toFixed(1)} ms at most`,
    );
    expect(typed).toBeLessThan(50);
    expect(slowest).toBeLessThan(16);
  });

  it('builds the completions once per array the source returns', () => {
    const s = source({ citations: thesis() });
    const state = EditorState.create({ doc: '\\cite{}', extensions: completionSourceFacet.of(s.source) });
    const run = () => {
      const t = performance.now();
      const result = argumentCompletion(new CompletionContext(state, 6, true));
      if (!result || result instanceof Promise) throw new Error('no result');
      return { ms: performance.now() - t, result };
    };
    const cold = run();
    const warm = run();
    expect(warm.result.options).toBe(cold.result.options);
    expect(cold.result.options).toHaveLength(5_000);
    console.info(`5,000 citations: the source read and turned into completions in ${cold.ms.toFixed(1)} ms the first time, ${warm.ms.toFixed(2)} ms after`);
    expect(cold.ms).toBeLessThan(50);
  });
});
