import { undo } from '@codemirror/commands';
import { Annotation, type Transaction } from '@codemirror/state';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import { initI18n } from '@lib/i18n/bundled';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { LatexEditor, type LatexEditorProps } from '../src/index';
import { cleanSuggestions, MAX_SUGGESTIONS, shownWord } from '../src/spelling';
import { frames, mount, viewOf } from './mount';
import { announced, marked, marksAre, standInSource, wait } from './spelling-source';

// The menu on a misspelling, the keys, and what assistive technology is told (spelling.ts,
// SpellingMenu.tsx), with a stand-in source.

const TEXT = 'This is teh text, and teh end.\nA second line with a mistkae.\n';
const SUGGESTIONS = { teh: ['the', 'ten', 'tech'], mistkae: ['mistake'] };

async function editor(props: Partial<LatexEditorProps> = {}, opts: Parameters<typeof standInSource>[1] = {}) {
  const s = standInSource(['teh', 'mistkae'], { suggestions: SUGGESTIONS, ...opts });
  const m = await mount({ initialText: TEXT, spelling: s.source, ...props });
  await marksAre(m.screen.container, ['teh', 'teh', 'mistkae']);
  return { ...m, s };
}

/** The n-th mark on `word`. */
function markOn(container: HTMLElement, word: string, n = 0): HTMLElement {
  const el = [...container.querySelectorAll<HTMLElement>('.cm-spellingError')].filter((e) => e.textContent === word)[n];
  if (!el) throw new Error(`no mark on ${word}`);
  return el;
}

/** Puts the cursor `offset` characters into the n-th `needle` (its start by default). */
function cursorIn(view: EditorView, needle: string, offset = 0, n = 0): number {
  let at = -1;
  for (let i = 0; i <= n; i++) at = view.state.doc.toString().indexOf(needle, at + 1);
  if (at < 0) throw new Error(`no ${needle}`);
  view.dispatch({ selection: { anchor: at + offset } });
  return at;
}

const menu = (word: string) => page.getByRole('menu', { name: `Spelling of “${word}”` });
const noMenu = () => document.querySelector('[role="menu"]') === null;

describe('spelling menu: the pointer', () => {
  it('a right click on a misspelling opens the menu, fetching the suggestions then, and says what it holds', async () => {
    const { screen, view, s } = await editor();
    expect(s.suggests).toEqual([]);
    await userEvent.click(page.elementLocator(markOn(screen.container, 'teh')), { button: 'right' });
    await expect.element(menu('teh')).toBeVisible();
    expect(s.suggests).toEqual(['teh']);
    await expect.element(page.getByRole('menuitem', { name: 'the', exact: true })).toBeVisible();
    const items = [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent);
    expect(items).toEqual(['the', 'ten', 'tech', 'Add to my words']);
    await expect.poll(() => announced(view)).toBe('“teh” may be misspelled. 3 suggestions.');
  });

  it('choosing a suggestion replaces the word as one undo step, with the cursor after it and the focus in the text', async () => {
    const { screen, view, textbox } = await editor();
    await textbox.click();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    await userEvent.keyboard('Z');
    await userEvent.click(page.elementLocator(markOn(screen.container, 'teh')), { button: 'right' });
    await page.getByRole('menuitem', { name: 'the', exact: true }).click();
    expect(view.state.doc.toString()).toBe(TEXT.replace('teh', 'the') + 'Z');
    const at = TEXT.indexOf('teh');
    expect(view.state.selection.main.head).toBe(at + 3);
    await expect.poll(() => document.activeElement === view.contentDOM).toBe(true);
    await expect.poll(noMenu).toBe(true);
    expect(announced(view)).toBe('Replaced with “the”.');
    // The second teh keeps its mark; the replaced one has none.
    expect(marked(screen.container)).toEqual(['teh', 'mistkae']);
    undo(view);
    expect(view.state.doc.toString()).toBe(TEXT + 'Z');
    undo(view);
    expect(view.state.doc.toString()).toBe(TEXT);
  });

  it('with a collaboration binding, the replacement is the user’s edit: one change, tracked as typing is', async () => {
    // As @lib/collab-yjs's binding decides: every change that does not come from the shared text
    // is the user's, written to the shared text and, while track changes is on, one tracked edit
    // (its deleted text and its inserted text).
    const fromShared = Annotation.define<true>();
    const written: { deleted: string; inserted: string; event: string | undefined }[] = [];
    const binding = ViewPlugin.define((view) => {
      queueMicrotask(() => view.dispatch({ changes: { from: 0, insert: TEXT }, annotations: fromShared.of(true) }));
      return {
        update(u: ViewUpdate) {
          const tr: Transaction | undefined = u.transactions[0];
          if (!u.docChanged || tr?.annotation(fromShared)) return;
          u.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) =>
            written.push({ deleted: u.startState.sliceDoc(fromA, toA), inserted: inserted.toString(), event: tr?.isUserEvent('input.type') ? 'type' : tr?.isUserEvent('input') ? 'input' : undefined }),
          );
        },
      };
    });
    const s = standInSource(['teh', 'mistkae'], { suggestions: SUGGESTIONS });
    const { screen } = await mount({ binding, spelling: s.source });
    // The text a binding brings into an empty editor is checked at once, as a file opened.
    await marksAre(screen.container, ['teh', 'teh', 'mistkae'], 700);
    await userEvent.click(page.elementLocator(markOn(screen.container, 'mistkae')), { button: 'right' });
    await page.getByRole('menuitem', { name: 'mistake', exact: true }).click();
    expect(written).toEqual([{ deleted: 'mistkae', inserted: 'mistake', event: 'input' }]);
  });

  it('elsewhere the browser’s context menu is left alone; on a misspelling it is prevented', async () => {
    const { screen, view } = await editor();
    const line = view.contentDOM.querySelectorAll('.cm-line')[1];
    if (!line) throw new Error('no second line');
    const box = line.getBoundingClientRect();
    const plain = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 5, clientY: box.top + 5 });
    expect(line.dispatchEvent(plain)).toBe(true);
    await wait(100);
    expect(noMenu()).toBe(true);
    const mark = markOn(screen.container, 'teh');
    const at = mark.getBoundingClientRect();
    const onMark = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: at.left + 2, clientY: at.top + 2 });
    expect(mark.dispatchEvent(onMark)).toBe(false);
    await expect.element(menu('teh')).toBeVisible();
  });

  it('a right click inside a selection keeps it; outside it, the cursor goes to the word', async () => {
    const { screen, view, textbox } = await editor();
    await textbox.click();
    const from = TEXT.indexOf('is teh');
    view.dispatch({ selection: { anchor: from, head: from + 'is teh text'.length } });
    await userEvent.click(page.elementLocator(markOn(screen.container, 'teh')), { button: 'right' });
    await expect.element(menu('teh')).toBeVisible();
    expect(view.state.selection.main.from).toBe(from);
    expect(view.state.selection.main.to).toBe(from + 'is teh text'.length);
    await userEvent.keyboard('{Escape}');
    await expect.poll(noMenu).toBe(true);
    view.dispatch({ selection: { anchor: 0, head: 4 } });
    await userEvent.click(page.elementLocator(markOn(screen.container, 'mistkae')), { button: 'right' });
    await expect.element(menu('mistkae')).toBeVisible();
    const word = TEXT.indexOf('mistkae');
    expect(view.state.selection.main.empty).toBe(true);
    expect(view.state.selection.main.head).toBeGreaterThanOrEqual(word);
    expect(view.state.selection.main.head).toBeLessThanOrEqual(word + 7);
  });

  it('closes when the text scrolls under it, and when the spell check goes', async () => {
    const long = `${TEXT}${'more lines\n'.repeat(80)}`;
    const s = standInSource(['teh', 'mistkae'], { suggestions: SUGGESTIONS });
    const { screen, view, rerender } = await mount({ initialText: long, spelling: s.source });
    await marksAre(screen.container, ['teh', 'teh', 'mistkae']);
    await userEvent.click(page.elementLocator(markOn(screen.container, 'teh')), { button: 'right' });
    await expect.element(menu('teh')).toBeVisible();
    view.scrollDOM.scrollTop = 200;
    await expect.poll(noMenu).toBe(true);
    view.scrollDOM.scrollTop = 0;
    await frames();
    await userEvent.click(page.elementLocator(markOn(screen.container, 'teh')), { button: 'right' });
    await expect.element(menu('teh')).toBeVisible();
    await rerender({ spelling: undefined });
    await expect.poll(noMenu).toBe(true);
    expect(marked(screen.container)).toEqual([]);
  });

  it('a long press on a touch screen is left to the browser', async () => {
    const { screen } = await editor();
    const mark = markOn(screen.container, 'teh');
    const at = mark.getBoundingClientRect();
    mark.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: at.left + 2, clientY: at.top + 2 }));
    const press = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: at.left + 2, clientY: at.top + 2 });
    expect(mark.dispatchEvent(press)).toBe(true);
    await wait(100);
    expect(noMenu()).toBe(true);
  });
});

describe('spelling menu: the keyboard and assistive technology', () => {
  it('Shift-F10 on a misspelling opens it; the arrows and Enter choose; the focus returns to the text', async () => {
    const { view, textbox } = await editor();
    await textbox.click();
    const at = cursorIn(view, 'teh', 1);
    await userEvent.keyboard('{Shift>}{F10}{/Shift}');
    await expect.element(menu('teh')).toBeVisible();
    await expect.element(page.getByRole('menuitem', { name: 'the', exact: true })).toBeVisible();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(view.state.doc.toString()).toBe(TEXT.replace('teh', 'ten'));
    expect(view.state.selection.main.head).toBe(at + 3);
    await expect.poll(() => document.activeElement === view.contentDOM).toBe(true);
  });

  it('the context menu key and Mod-. open it too; Escape closes it and gives the focus back, changing nothing', async () => {
    const { view, textbox } = await editor();
    await textbox.click();
    cursorIn(view, 'mistkae', 7);
    for (const key of ['{ContextMenu}', '{Control>}.{/Control}']) {
      await userEvent.keyboard(key);
      await expect.element(menu('mistkae')).toBeVisible();
      await expect.poll(() => view.dom.contains(document.activeElement)).toBe(false);
      await userEvent.keyboard('{Escape}');
      await expect.poll(noMenu).toBe(true);
      await expect.poll(() => document.activeElement === view.contentDOM).toBe(true);
    }
    expect(view.state.doc.toString()).toBe(TEXT);
  });

  it('elsewhere the context menu key is left to the browser, and Mod-. says there is no misspelling', async () => {
    const { view, textbox } = await editor();
    await textbox.click();
    cursorIn(view, 'second', 2);
    const seen: boolean[] = [];
    const record = (e: KeyboardEvent) => {
      if (e.key === 'ContextMenu' || e.key === 'F10') seen.push(e.defaultPrevented);
    };
    window.addEventListener('keydown', record);
    try {
      await userEvent.keyboard('{ContextMenu}{Shift>}{F10}{/Shift}');
    } finally {
      window.removeEventListener('keydown', record);
    }
    expect(seen).toEqual([false, false]);
    expect(noMenu()).toBe(true);
    await userEvent.keyboard('{Control>}.{/Control}');
    expect(announced(view)).toBe('No misspelling at the cursor.');
    expect(noMenu()).toBe(true);
  });

  it('says "loading" while the suggestions are fetched and "no suggestions" when there are none', async () => {
    let release: (list: string[]) => void = () => undefined;
    const s = standInSource(['teh', 'mistkae'], { suggestions: SUGGESTIONS });
    s.source.suggest = (word) => {
      s.suggests.push(word);
      return new Promise((resolve) => (release = resolve));
    };
    const { view, textbox, screen } = await mount({ initialText: TEXT, spelling: s.source });
    await marksAre(screen.container, ['teh', 'teh', 'mistkae']);
    await textbox.click();
    cursorIn(view, 'teh');
    await userEvent.keyboard('{Control>}.{/Control}');
    await expect.element(page.getByRole('menuitem', { name: 'Loading suggestions…' })).toBeVisible();
    expect(page.getByRole('menuitem', { name: 'Loading suggestions…' }).element().getAttribute('aria-disabled')).toBe('true');
    expect(announced(view)).toBe('“teh” may be misspelled. Loading suggestions.');
    release([]);
    await expect.element(page.getByRole('menuitem', { name: 'No suggestions' })).toBeVisible();
    await expect.poll(() => announced(view)).toBe('“teh” may be misspelled. No suggestions.');
    // The note is reached by the arrows (so a screen reader reads it, dimmed) but does nothing;
    // only "Add to my words" can be chosen.
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(s.learned).toEqual([]);
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(s.learned).toEqual(['teh']);
  });

  it('"Add to my words" learns the word and clears all its marks at once; not offered without learn', async () => {
    const { screen, view, s, textbox } = await editor();
    await textbox.click();
    cursorIn(view, 'teh');
    await userEvent.keyboard('{Control>}.{/Control}');
    await page.getByRole('menuitem', { name: 'Add to my words' }).click();
    expect(s.learned).toEqual(['teh']);
    expect(marked(screen.container)).toEqual(['mistkae']);
    expect(announced(view)).toBe('“teh” added to your words.');
  });

  it('"Add to my words" is not offered without learn: nothing else of ours is in the menu', async () => {
    const { view, textbox } = await editor({}, { learn: false, suggestions: {} });
    await textbox.click();
    cursorIn(view, 'teh');
    await userEvent.keyboard('{Control>}.{/Control}');
    await expect.element(page.getByRole('menuitem', { name: 'No suggestions' })).toBeVisible();
    expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(1);
  });

  it('learning a word clears its marks in every editor of the same source', async () => {
    const s = standInSource(['teh'], { suggestions: SUGGESTIONS });
    const first = await mount({ initialText: TEXT, spelling: s.source });
    const i18n = initI18n('en', { document: null });
    const second = await render(
      <I18nextProvider i18n={i18n}>
        <div style={{ height: 200, width: 600 }}>
          <LatexEditor initialText={'teh again\n'} diagnostics={[]} theme="light" ariaLabel="Second file" spelling={s.source} />
        </div>
      </I18nextProvider>,
    );
    try {
      await marksAre(first.screen.container, ['teh', 'teh']);
      await marksAre(second.container, ['teh']);
      // Answered once for both: the second editor found "teh" already known.
      expect(s.sent().filter((w) => w === 'teh')).toHaveLength(1);
      await first.textbox.click();
      cursorIn(first.view, 'teh');
      await userEvent.keyboard('{Control>}.{/Control}');
      await page.getByRole('menuitem', { name: 'Add to my words' }).click();
      expect(marked(first.screen.container)).toEqual([]);
      await marksAre(second.container, [], 300);
      expect(viewOf(second.container).state.doc.toString()).toBe('teh again\n');
    } finally {
      await second.unmount();
    }
  });

  it('next and previous misspelling wrap round the words checked, and say which and where', async () => {
    const { view, textbox } = await editor();
    await textbox.click();
    view.dispatch({ selection: { anchor: 0 } });
    const next = '{Control>}{Alt>}.{/Alt}{/Control}';
    const previous = '{Control>}{Alt>},{/Alt}{/Control}';
    const first = TEXT.indexOf('teh');
    const second = TEXT.indexOf('teh', first + 1);
    const third = TEXT.indexOf('mistkae');
    await userEvent.keyboard(next);
    expect(view.state.selection.main.head).toBe(first);
    expect(announced(view)).toBe('Misspelling “teh”, 1 of 3');
    await userEvent.keyboard(next);
    expect(view.state.selection.main.head).toBe(second);
    await userEvent.keyboard(next);
    expect(view.state.selection.main.head).toBe(third);
    expect(announced(view)).toBe('Misspelling “mistkae”, 3 of 3');
    await userEvent.keyboard(next);
    expect(view.state.selection.main.head).toBe(first);
    await userEvent.keyboard(previous);
    expect(view.state.selection.main.head).toBe(third);
    await userEvent.keyboard(previous);
    expect(view.state.selection.main.head).toBe(second);
    expect(view.state.doc.toString()).toBe(TEXT);
  });

  it('with no misspelling checked, next says so', async () => {
    const s = standInSource([]);
    const { view, textbox } = await mount({ initialText: TEXT, spelling: s.source });
    await expect.poll(() => s.checks.length).toBe(1);
    await textbox.click();
    await userEvent.keyboard('{Control>}{Alt>}.{/Alt}{/Control}');
    expect(announced(view)).toBe('No misspellings in the text checked so far.');
  });
});

describe('spelling menu: untrusted text', () => {
  it('suggestions are plain strings without hidden characters, of a sane length, at most eight', () => {
    const long = 'x'.repeat(101);
    const list = ['the‮', long, 42, null, 'the', '  ten ', '', 'a\u0000b', ...'abcdefghij'.split('').map((c) => `w${c}`)];
    const clean = cleanSuggestions(list);
    expect(clean).toEqual(['the', 'ten', 'ab', 'wa', 'wb', 'wc', 'wd', 'we']);
    expect(clean).toHaveLength(MAX_SUGGESTIONS);
    expect(cleanSuggestions('the')).toEqual([]);
    expect(cleanSuggestions(undefined)).toEqual([]);
  });

  it('shows the suggestions as text, never markup, and a long word cut', async () => {
    const word = 'Abc'.repeat(30);
    const s = standInSource([word], { suggestions: { [word]: ['<img src=x onerror=alert(1)>', 'fine'] } });
    const { view, textbox, screen } = await mount({ initialText: `${word} end\n`, spelling: s.source });
    await marksAre(screen.container, [word]);
    await textbox.click();
    view.dispatch({ selection: { anchor: 2 } });
    await userEvent.keyboard('{Control>}.{/Control}');
    await expect.element(page.getByRole('menuitem', { name: 'fine' })).toBeVisible();
    expect(document.querySelector('[role="menu"] img')).toBeNull();
    expect(page.getByRole('menuitem', { name: '<img src=x onerror=alert(1)>' }).element().textContent).toBe('<img src=x onerror=alert(1)>');
    const label = document.querySelector('[role="menu"]')?.getAttribute('aria-label') ?? '';
    expect(label).toBe(`Spelling of “${shownWord(word)}”`);
    expect(Array.from(shownWord(word))).toHaveLength(61);
  });
});

describe('spelling menu: other decorations on the same word', () => {
  it('a misspelling inside a tracked insertion, across a comment and under a collaborator’s selection keeps them all', async () => {
    const text = 'This is teh text here.\n';
    const at = text.indexOf('teh');
    const s = standInSource(['teh']);
    const { screen } = await mount({
      initialText: text,
      spelling: s.source,
      reviewMarks: {
        marks: () => [
          { kind: 'insert', id: 'i1', from: at - 3, to: at + 3, author: 'Ada', color: '#d9480f' },
          { kind: 'comment', id: 'c1', from: at + 1, to: at + 8, author: 'Bob', color: '#1c7ed6' },
        ],
        onChange: () => () => undefined,
      },
      remoteCursors: { current: () => [{ id: 'p', name: 'Cy', color: '#2f9e44', anchor: at, head: at + 2 }], subscribe: () => () => undefined },
    });
    await expect.poll(() => screen.container.querySelectorAll('.cm-spellingError').length).toBeGreaterThan(0);
    await frames();
    // Every piece of "teh" is under the misspelling and the insertion; parts under the comment and the selection.
    const classes = new Set<string>();
    const pieces = [...screen.container.querySelectorAll<HTMLElement>('.cm-spellingError')];
    expect(pieces.map((p) => p.textContent).join('')).toBe('teh');
    for (const piece of pieces) {
      for (let el: HTMLElement | null = piece; el && !el.classList.contains('cm-line'); el = el.parentElement) el.classList.forEach((c) => classes.add(c));
      piece.querySelectorAll('*').forEach((el) => el.classList.forEach((c) => classes.add(c)));
    }
    expect([...classes]).toEqual(expect.arrayContaining(['cm-spellingError', 'cm-review-insert', 'cm-review-comment', 'cm-remoteSelection']));
    // Both lines are drawn: the insertion's solid one and the misspelling's wavy one.
    const insert = screen.container.querySelector<HTMLElement>('.cm-review-insert');
    expect(getComputedStyle(insert ?? document.body).textDecorationStyle).toBe('solid');
    expect(getComputedStyle(pieces[0] ?? document.body).textDecorationStyle).toBe('wavy');
  });
});
