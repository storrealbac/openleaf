# M4f Spell Check Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The rest of row 5 of the Overleaf parity list: spell check in English (US and GB), Spanish, German and French, with suggestions and a personal word list, that knows which parts of a LaTeX file are prose.

**Architecture:** As Overleaf does since 2024: Hunspell compiled to WebAssembly, in a Web Worker, with Hunspell dictionaries served as static files and fetched only for the language in use. A pure function in the domain turns LaTeX source into the words of its running text with their positions. A port hides the engine; the session wraps it with a cache, the personal words and a short built-in list. The editor gets a small data-source prop, as it gets completion, and owns the marks, the menu and the keys. The language belongs to the project, the on/off switch and the personal words to the device.

**Tech Stack:** as M4e, plus one Hunspell WebAssembly package and the five `dictionary-*` packages (all pinned exactly, through the lockfile).

**Spec:** `docs/superpowers/specs/2026-11-29-openleaf-design.md` ("Overleaf parity", row 5). **Research:** `docs/superpowers/research/2026-11-30-spell-check.md`.

## Folder tree

```
packages/domain/src/
  spell-text.ts                 spellWords(text): the words of the running text      (Task 1)
packages/application/src/
  ports/spell-check.ts          SpellCheckPort, SpellChecker, SpellLanguage           (Task 1)
  ports/personal-words.ts       PersonalWordsPort                                    (Task 1)
  use-cases/spelling.ts         ProjectSpelling on the session                        (Task 1)
  testing/fake-spell-check.ts, memory-personal-words.ts, spell-check-suite.ts, personal-words-suite.ts
libs/spell-hunspell/            new adapter: worker, engine, dictionaries as files    (Task 2)
  src/index.ts  src/worker.ts  src/assets.ts  test/
  licenses/                     the notice of the engine and of each dictionary, as shipped
libs/storage-local/src/
  personal-words.ts             PersonalWordsPort in IndexedDB                        (Task 2)
libs/editor/src/
  spelling.ts                   marks, what is checked when, the menu, the keys       (Task 3)
apps/web/app/
  composition/spelling.ts       wiring                                                (Task 4)
  features/spelling/            language choice, switch, personal words, notes        (Task 4)
  routes/licenses.tsx           every notice a license asks to be shown               (Task 4)
tests/e2e/110- to 115-                                                                (Task 4)
```

## Global Constraints

Everything in the "Global Constraints" of the M1, M2, M3b, M4a, M4d and M4e plans still holds (agents run the tests of the packages they own, single-run, one at a time; the organizer runs Storybook, Playwright and the corpus). In addition:

- Nothing leaves the browser. Words are checked in a worker on the device; the only requests are for our own static files (the engine and a dictionary). The engine's JavaScript is read before it is pinned: it must make no request and touch no storage.
- Nothing is downloaded until spell check is on and a `.tex` file is open, and then only the engine (once) and the dictionary of the language in use. It happens after the editor is shown, never in its way.
- Typing never waits for the spell checker. Words are found after a pause, checked in the worker, and a result that arrives for text that has since changed is dropped or moved with the text, never drawn in the wrong place.
- Marks are local. They are not written into the document, do not sync, and are not in an export.
- Decided by the user on 2026-11-30: spell check is on by default, and the personal words follow the user between computers through the same Drive settings document as the dashboard's tags (plan `2026-11-30-m4g-dashboard.md`, Task 6). This plan keeps them on the device behind `PersonalWordsPort`; that task adds the sync on top of it.
- A word is never checked in pieces. A word interrupted by a command or a brace (`caf\'e`, `hy\-phen`, `\"{o}`) is skipped.
- Licenses: no dictionary that is non-commercial or GPL-2.0-only. Each dictionary and the engine ship with their notice next to the file, and the app shows every notice on a "Licenses" page.
- If WebAssembly, the engine or a dictionary cannot be loaded, the editor works as before, without marks, and says so once, quietly.

## Review Focus

1. German. `Lebenslauf`, `Muttersprache`, `Berufserfahrung`, `Vorschau`, `finden`, `gehen` pass and `Lebenslaauf` fails, with the real engine and the real dictionary (Task 2, Step 1). This is the test the plain-JavaScript readers fail.
2. A paragraph with `\cite{knuth84}`, `\ref{sec:intro}`, `\label{fig:setup}`, `\includegraphics{plots/resultz}`, `$x_{maxx}$`, `% teh comment` and `\begin{verbatim} teh \end{verbatim}`. Expected: none of them is marked; `teh` in the sentence beside them is (Task 1, Step 1; Task 4, e2e 110).
3. A 1 MB file and a 300-page project. Expected: finding the words takes under 50 ms for 1 MB, a keystroke never waits, and only the visible lines are sent to the worker (Task 1, Step 1; Task 3, Step 1).
4. A collaborator typing while a check is under way. Expected: no mark lands on the wrong word, and their text is checked after the same pause (Task 3, Step 1).
5. Track changes on, a suggestion chosen. Expected: one tracked replacement by this user (Task 3, Step 2; Task 4, e2e 111).
6. The first load on a slow connection, and a load that fails. Expected: the editor is usable at once, a small note shows the load, and a failure leaves no marks and one quiet message (Task 2; Task 4, e2e 115).
7. Bytes. The engine and each dictionary, raw and compressed, measured and recorded (Task 2, Step 2).

## Contracts

`packages/domain/src/spell-text.ts`

```ts
export interface SpellWord { from: number; to: number; word: string }     // offsets in the text (UTF-16); word: as written, with ’ made '
export function spellWords(text: string): SpellWord[];                    // in order. Tolerant, never throws, linear time
// Checked: the running text, and the text arguments of headings, captions, footnotes, \emph, \textbf and the like, and \text{} inside math.
// Skipped: command and environment names; the arguments of \ref and its family, \cite and its family, \label, \input, \include,
//   \includegraphics, \usepackage, \documentclass, \bibliography, \bibliographystyle, \addbibresource, \url, the first argument of \href,
//   \begin and \end; optional arguments of those; math; comments; verbatim-like environments and \verb; lengths and numbers;
//   words with a digit; words of one letter; a word interrupted by a command or a brace.
```

`packages/application/src/ports/spell-check.ts`

```ts
export type SpellLanguage = 'en-US' | 'en-GB' | 'es' | 'de' | 'fr';
export const SPELL_LANGUAGES: readonly SpellLanguage[];
export class SpellUnavailableError extends Error {}                        // no WebAssembly, or the engine or the dictionary could not be loaded
export interface SpellChecker {                                            // one language, loaded
  readonly language: SpellLanguage;
  check(words: readonly string[], opts?: { signal?: AbortSignal }): Promise<readonly boolean[]>;   // true: spelled right. Same order as given
  suggest(word: string, opts?: { signal?: AbortSignal }): Promise<readonly string[]>;              // best first, at most 8
  close(): void;                                                           // frees the worker; later calls reject
}
export interface SpellCheckPort {
  open(language: SpellLanguage, opts?: { signal?: AbortSignal; onProgress?(p: { loaded: number; total: number | null }): void }): Promise<SpellChecker>;
}
```

`packages/application/src/ports/personal-words.ts`

```ts
export interface PersonalWordsPort {                                       // this person's own words, on this device, for every project and language
  words(): Promise<readonly string[]>;                                     // sorted
  add(word: string): Promise<void>;
  remove(word: string): Promise<void>;
  onChange(listener: () => void): () => void;                              // also for a change made in another tab
}
```

`packages/application/src/index.ts`

```ts
export type SpellingStatus = 'off' | 'loading' | 'ready' | 'unavailable';
export interface ProjectSpelling {
  state(): { status: SpellingStatus; language: SpellLanguage; progress: { loaded: number; total: number | null } | null };
  onChange(listener: () => void): () => void;                              // state, language, or the personal words changed
  setEnabled(on: boolean): void;                                           // the device's switch. Off: nothing is loaded and the checker is closed
  setLanguage(language: SpellLanguage): void;                              // editors only: written into the project's settings, so collaborators get it
  check(words: readonly string[]): Promise<readonly boolean[]>;            // right if the engine, the personal words or the built-in list says so. All true while not ready
  suggest(word: string): Promise<readonly string[]>;
  learn(word: string): Promise<void>;  unlearn(word: string): Promise<void>;  learned(): readonly string[];
}
// ProjectSession gains:      readonly spelling: ProjectSpelling
// ProjectSettings gains:     spellLanguage: SpellLanguage | null          // null: the language the app was opened in. A project saved before this loads with null
// createApp's ports gain:    spellCheck: SpellCheckPort;  personalWords: PersonalWordsPort;  and the language to use while a project has none
```

`libs/editor`

```ts
export interface SpellingSource {
  readonly key: string;                                                    // changes when every result is void: another language, a learned word, on or off
  check(words: readonly string[]): Promise<readonly boolean[]>;
  suggest(word: string): Promise<readonly string[]>;
  learn?(word: string): void;                                              // absent: "add to my words" is not offered
}
// LatexEditorProps gains:  spelling?: SpellingSource                      // absent: nothing is checked. Only LaTeX files are given one
```

---

### Task 1: The pure parts and the session (one agent; `packages/` only)

- [ ] **Step 1:** `spellWords` with a test for every rule in the contract and for Review Focus 2, in the four languages (accents, `ß`, `ñ`, elisions such as `l'homme` and `qu'il`, hyphenated words, typographic apostrophes). It reuses what `word-count.ts` and `latex-index.ts` already know about LaTeX instead of a third reading of the language, without changing their results. A megabyte of hostile input in linear time; 1 MB of ordinary prose measured.
- [ ] **Step 2:** The two ports, `FakeSpellCheck` (a word list per language, with a delay and a failure that tests can set), `MemoryPersonalWords`, and a contract suite for each.
- [ ] **Step 3:** `ProjectSpelling`: opens the checker only when enabled, closes it when disabled, when the language changes and on `close()`; a cache per language and word, emptied when a word is learned or unlearned; the built-in list (`LaTeX`, `BibTeX`, `TeX`, `XeLaTeX`, `LuaLaTeX`, `pdfLaTeX`, `biblatex`, `Overleaf` and the like); a personal word matches as written and with its first letter in capitals; the language from the project's settings, changed by an editor, seen by a collaborator; a failed load gives `unavailable` and can be tried again by switching off and on. `spellLanguage` in `ProjectSettings` with the document fakes updated.
- [ ] **Step 4:** Tests, `tsc`, ESLint, `pnpm exec turbo run typecheck`. Commit.

### Task 2: The engine, the dictionaries and the personal words (one agent, after Task 1)

- [ ] **Step 1: Choose the engine by measuring.** Candidates on npm: `hunspell-wasm` 0.3.0 and `hunspell-asm` 4.0.2. For each: read its shipped JavaScript (no request, no storage, no `eval`), load it in a module worker in headless Chromium, load the German dictionary, and run Review Focus 1. Measure, per language: time to ready, memory after loading, words per second for `check`, and the time of one `suggest`. Pin the one that passes; record the figures at the top of the adapter. If neither runs in a browser worker, stop and report: the fallback (Overleaf's own build, which is AGPL-3.0 as this project is) needs files fetched by hand and is the organizer's call.
- [ ] **Step 2:** `libs/spell-hunspell`: `SpellCheckPort` over a worker created on first use, one per language, closed when asked. The `.aff` and `.dic` of `dictionary-en`, `dictionary-en-gb`, `dictionary-es`, `dictionary-de` and `dictionary-fr` reach the build as static, content-hashed files (those packages' own `index.js` reads them with Node's `fs` and must not be imported in the browser). Progress while a dictionary downloads; `signal` cancels; a failed fetch or a browser without WebAssembly rejects with `SpellUnavailableError`. It passes the contract suite with the real engine. Record the bytes of the engine and of each dictionary, raw, gzip and Brotli.
- [ ] **Step 3:** `licenses/`: the notice of the engine and of each dictionary exactly as its package ships it, plus one data file that lists them (name, version, license, where the source is) for the app's page. German is taken under GPL-3.0; Spanish under GPL-3.0-or-later.
- [ ] **Step 4:** `libs/storage-local`: `PersonalWordsPort` in IndexedDB, a database of its own, two tabs consistent (as the Zotero key store does it). It passes the contract suite.
- [ ] **Step 5:** Tests, `tsc`, ESLint. Commit.

### Task 3: The editor (one agent, in parallel with Task 2)

- [ ] **Step 1:** `spelling` prop: after a one-second pause in the edits (local or a collaborator's), the words of the file are found once with `spellWords`; the ones on the visible lines that are not already known are sent to `check`; misspellings are marked with a wavy underline that is not told by colour alone and reaches 3:1 in both themes. Scrolling checks the newly visible lines without finding the words again. Marks move with the text, and a result for text that changed since it was asked is not drawn. A new `key` clears everything and checks again. Nothing is checked in a read-only editor. With a counter in tests: one `spellWords` per pause, and only visible, unknown words sent.
- [ ] **Step 2:** On a misspelling, the context menu and a key open a menu with the suggestions (fetched then, not before), "Add to my words" when `learn` is given, and nothing else of ours; elsewhere the browser's own menu is untouched. Choosing a suggestion replaces the word as a typed replacement, so it is one undo step and a tracked edit when tracking is on. Keys for "next misspelling" and "previous misspelling". None of the keys collides with the app's shortcuts, CodeMirror's or the Vim and Emacs modes (list them). The menu is reachable and operable by keyboard, announces the word and how many suggestions it has, and gives the focus back to the text.
- [ ] **Step 3:** Stories (marks in both themes, the menu with suggestions, with none, loading, in a large font, with review marks on the same word). Tests, `tsc`, ESLint, translation check. Commit.

### Task 4: The screens and end-to-end tests (one agent, after Tasks 2 and 3 and after the screens of M4e)

- [ ] **Step 1:** Wiring: the ports in the composition root; the session's `spelling` as the editors' `SpellingSource`, one object for all open LaTeX editors. In the editor settings of M4e: the switch (device, on by default), the project's language (editors change it; a viewer sees it), the personal words with a way to remove each. A small note while a dictionary loads and when spell check is unavailable. Command palette entries.
- [ ] **Step 2:** A "Licenses" page, linked from the landing page's footer and from the settings, generated from the adapter's data file plus the notices of the other bundled third-party code that asks for one.
- [ ] **Step 3:** Stories for every state, four languages, light and dark.
- [ ] **Step 4: End-to-end tests** (with the real engine and dictionaries):
  110. Review Focus 2: `teh` in a sentence is marked; the same letters in a command, a label, a key, a path, math, a comment and verbatim are not.
  111. The menu on a misspelling offers the right word; choosing it fixes the text and the PDF; with track changes on it is one suggestion by this user.
  112. "Add to my words" clears the mark, survives a reload, and a second account in the same project still sees the mark.
  113. A project set to German: `Lebenslauf` passes and an English word is marked; the language reaches a collaborator.
  114. With the switch off, no engine and no dictionary is requested and nothing is marked; switching on marks the words.
  115. The dictionary request fails: the editor works, one note says spell check is unavailable, nothing is marked.
- [ ] **Step 5:** `tsc`, ESLint, translation check. Commit. The organizer runs the story and end-to-end layers.

### Task 5: Integrate and report (organizer)

- [ ] **Step 1:** Launch Task 1; then Tasks 2 and 3 together; then Task 4. As each reports: review, rerun its tests, break a rule on purpose, merge into `m4-parity`.
- [ ] **Step 2:** The story and end-to-end layers, alone; reference screenshots; look at them. Record the feature in the design with the measured bytes and times, and move on to row 6.
