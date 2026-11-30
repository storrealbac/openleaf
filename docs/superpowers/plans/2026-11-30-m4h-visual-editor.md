# M4h Visual Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Row 7 of the Overleaf parity list: a visual mode over the same LaTeX source, where headings look like headings, bold is bold, lists are lists and formulas are typeset, with a formatting toolbar, and where placing the cursor in anything shows its source.

**Architecture:** As Overleaf builds it, and partly from Overleaf's own code, which has this project's licence (AGPL-3.0): the text never changes; one state field turns the syntax tree into decorations that hide markup and draw widgets wherever the selection is not, and gives the same ranges to the cursor as atomic. The editor's parser is already Overleaf's grammar (through `codemirror-lang-latex`), so the node names match. Formulas are typeset by MathJax in a library of its own that is fetched the first time it is needed; the editor receives it as a function, as it receives completion. The mode is a prop of the editor and a preference of the device. The toolbar's commands are editor commands that work in both modes.

**Tech Stack:** as M4e, plus MathJax 4 (Apache-2.0), self-hosted, pinned exactly.

**Spec:** `docs/superpowers/specs/2026-11-29-openleaf-design.md` ("Overleaf parity", row 7). **Research:** `docs/superpowers/research/2026-11-30-visual-editor.md`.

## Folder tree

```
libs/math/                       new: typesetting a formula, loaded on demand           (Task 1)
  src/index.ts  src/mathjax.ts  test/
libs/editor/src/visual/          the visual mode                                         (Tasks 2 and 3)
  field.ts                       the state field: tree to decorations and atomic ranges
  marks.ts  widgets.ts           styled text; the small things drawn in place of markup
  lists.ts  keymap.ts            list markers; Enter, Tab and Backspace in a list
  format.ts                      the toolbar's commands: bold, italic, headings, lists, math
  NOTICE.md                      what was adapted from Overleaf, file by file
apps/web/app/features/visual/    the mode switch, the toolbar, the setting               (Task 4)
tests/e2e/130- to 137-                                                                   (Task 4)
Part 2 (after Part 1 is merged): libs/editor/src/visual/ title.ts, figures.ts, paste.ts, table/   (Tasks 6 to 8)
```

## Global Constraints

Everything in the "Global Constraints" of the M1, M2, M3b, M4a, M4d and M4e plans still holds (agents run the tests of the packages they own, single-run, one at a time; the organizer runs Storybook, Playwright and the corpus). In addition:

- The document's text is the same in both modes, character for character. Switching modes, moving the cursor and drawing never change it, and a file opened and closed in visual mode has no edit in its history.
- Anything the visual mode cannot draw with certainty is left as source: an unknown command, a construct that does not parse, a formula MathJax rejects. It never guesses and never hides text it did not understand.
- The selection touching a construct shows that construct's source. A collaborator's cursor does not.
- Code adapted from Overleaf keeps its notice: `NOTICE.md` lists each adapted file with its origin and commit, and each such file says so at its top.
- MathJax is fetched only when a formula is first drawn. Its files are ours to serve (no third-party host), and formulas are typeset with its safe settings: no `\href`, no `\includegraphics`, no HTML.
- Review marks, comments, a collaborator's cursor, completion, spell check marks, and the Vim and Emacs modes keep working in visual mode. Where a pending suggestion or a comment's anchor lies inside markup that would be hidden, that construct is shown as source.
- A cursor move in a 5,000-line file costs under 16 ms in visual mode.

## Review Focus

1. Type `\textbf{bold}` in source mode, switch to visual, put the cursor in the word, press Backspace at its start. Expected: the source of that construct is visible while the cursor is in it, and nothing but the one character is deleted (Task 2, Step 1).
2. A 5,000-line thesis chapter with 300 formulas. Expected: switching modes takes under a second after the first time, a cursor move under 16 ms, and scrolling stays smooth while formulas are typeset in the background (Task 2, Step 1; Task 1).
3. A collaborator typing inside a formula that this user sees typeset. Expected: the formula is drawn again after their pause, nothing jumps, and this user's cursor does not move (Task 2; Task 4, e2e 135).
4. Track changes on, bold applied from the toolbar. Expected: tracked insertions of `\textbf{` and `}` by this user, shown as source until accepted (Task 3; e2e 134).
5. `\newcommand{\R}{\mathbb{R}}` in the preamble and `$x \in \R$` in the text. Expected: typeset with the user's macro; a formula with an unknown macro is shown as source with a quiet mark, never as an error box (Task 1; Task 2, Step 3).
6. Bold on a selection that is half bold already. Expected: what Overleaf does (its ten cases are ported with their tests) (Task 3).
7. A screen reader on a heading, a list item and a formula. Expected: the heading's text is real text, a list marker is not read as content, and a formula has a name (its source, or MathJax's own description) (Task 2, Step 4).

## Contracts

`libs/math`

```ts
export interface MathRenderer {
  render(tex: string, opts: { display: boolean; macros: string }): HTMLElement | null;   // null: MathJax rejected it. The element carries an accessible name
  version(): string;
}
export function loadMath(opts?: { signal?: AbortSignal }): Promise<MathRenderer>;         // fetches MathJax on first call; later calls resolve at once
```

`libs/editor`

```ts
export type EditorMode = 'source' | 'visual';
export type FormatCommand =
  | { kind: 'bold' } | { kind: 'italic' } | { kind: 'underline' } | { kind: 'monospace' }
  | { kind: 'heading'; level: 'text' | 'section' | 'subsection' | 'subsubsection' | 'paragraph' }
  | { kind: 'list'; list: 'itemize' | 'enumerate' } | { kind: 'indent' } | { kind: 'outdent' }
  | { kind: 'math'; display: boolean } | { kind: 'link' } | { kind: 'cite' } | { kind: 'ref' };
export interface FormatState { bold: boolean; italic: boolean; heading: 'text' | 'section' | 'subsection' | 'subsubsection' | 'paragraph' | null; list: 'itemize' | 'enumerate' | null }
// LatexEditorProps gains:
//   mode?: EditorMode                                   // default 'source'. Changed in place, with the place in the text kept
//   math?: () => Promise<{ render(tex: string, opts: { display: boolean; macros: string }): HTMLElement | null }>
//                                                       // asked for when a formula is first drawn; absent: formulas stay source. The editor does not import libs/math
//   onFormatState?(state: FormatState): void            // what the toolbar shows as pressed, at the cursor
// EditorApi gains:
//   format(command: FormatCommand): void                // in both modes; nothing in a read-only editor; one undo step; the user's edit for tracking
```

---

## Part 1

### Task 1: Formulas (one agent; `libs/math` only)

- [ ] **Step 1:** Read MathJax 4's current documentation and pin it. Decide by measuring between its CHTML and SVG outputs (bytes on the wire with what a thesis needs: `amsmath`, `amssymb`, `newcommand`, `mathtools` if cheap; time for 300 formulas), and record the figures at the top of the adapter. Fonts are served by us.
- [ ] **Step 2:** `loadMath` and `render`: synchronous once loaded; the preamble's `\newcommand`, `\renewcommand`, `\def`, `\DeclareMathOperator` and `\newenvironment` definitions passed as `macros` and applied without leaking from one project to another; `\label` and `\eqref` accepted; safe settings; an accessible name on the element; `null` for a formula MathJax rejects or that names an unknown macro. Tests in a real browser, with the bytes fetched counted.
- [ ] **Step 3:** Tests, `tsc`, ESLint. Commit.

### Task 2: The visual mode (one agent, in parallel with Task 1; `libs/editor` only)

- [ ] **Step 1:** The frame: the `mode` prop in a compartment, the state field (decorations and atomic ranges from the syntax tree), "the selection shows the source", the place in the text kept across a switch (also for a hidden editor), and the five node groups Overleaf adds to its grammar in code. Read the Overleaf files the research names before writing; adapt, and record each in `NOTICE.md`. Measure Review Focus 2 with a generated file; if a full rebuild per cursor move cannot stay under 16 ms, rebuild only what the change and the selection touch.
- [ ] **Step 2:** Text: sectioning commands as headings (the title stays real, editable text); `\textbf`, `\textit`, `\emph`, `\underline`, `\texttt`, `\textsc`, `\textsuperscript`, `\textsubscript`; `\cite`, `\ref` and their families, `\label`, `\href`, `\url`, `\footnote` as small labelled marks; `~` and `\\`; the begin and end lines of `figure`, `table`, `quote`, `center`, `abstract` and `verbatim` as quiet labels; comments and everything unknown untouched.
- [ ] **Step 3:** Lists (`itemize`, `enumerate`, `description`, nested): markers drawn in place of `\item`, Enter continues the list, Enter on an empty item leaves it, Tab and Shift-Tab change the level, Backspace at an item's start joins it to the one before. Formulas, inline and display, through the `math` prop: source while loading, typeset when ready, source again when rejected; a collaborator's edit redraws only that formula.
- [ ] **Step 4:** With everything else: review marks and comments (the rule in Global Constraints, with a browser test of a tracked deletion inside a heading and a comment across a formula); a collaborator's cursor at the edge of hidden markup; completion inside `\cite{}`; Vim and Emacs motions across hidden ranges; read-only (everything drawn, nothing revealed); accessible names and what is hidden from assistive technology.
- [ ] **Step 5:** Stories for each construct in both themes, cursor inside and outside. Tests, `tsc`, ESLint, translation check. Commit.

### Task 3: The commands (same agent as Task 2, after it, or a second agent after Task 2; `libs/editor` only)

- [ ] **Step 1:** `EditorApi.format` and `onFormatState`: bold and italic with Overleaf's toggle cases and their tests ported; heading levels (changing the command of the line's heading, or wrapping the line); lists (wrapping the selected lines in an environment, or unwrapping); math; link, cite and ref (the last two open the completion list). `Mod-b` and `Mod-i`, and the list keys, without colliding with the app's shortcuts or the Vim and Emacs modes.
- [ ] **Step 2:** Tests in both modes, with a tracking binding and in a read-only editor. Commit.

### Task 4: The screens and end-to-end tests (one agent, after Tasks 1 to 3)

- [ ] **Step 1:** A "Code | Visual" switch in the editor's tab bar, kept on the device with the other editor settings; a formatting toolbar above the text in both modes (heading level, bold, italic, lists, indent, math, link, cite, ref, and the symbol palette's toggle) that shows the state at the cursor and is one tab stop with arrow keys inside; the lazy `math` wiring; command palette entries. Hidden for a viewer: the mode switch stays, the toolbar goes.
- [ ] **Step 2:** Stories for every state, four languages, light and dark.
- [ ] **Step 3: End-to-end tests:**
  130. Switching to visual and back changes no character of a document with every supported construct, and the project has no new edit.
  131. A heading, bold text and a list look as such; clicking into the bold word shows `\textbf{` and `}`; the PDF is the same in both modes.
  132. A formula is typeset, with a macro from the preamble; a broken formula stays source; MathJax is not requested in source mode.
  133. In a list, Enter adds an item and the PDF has it; Enter on an empty item ends the list; Tab nests.
  134. Review Focus 4: bold from the toolbar with track changes on.
  135. Review Focus 3: a collaborator edits a formula this user sees typeset.
  136. The mode survives a reload and does not reach a second account in the same project. A viewer sees visual mode and cannot change the text.
  137. With the keyboard only: reach the toolbar, apply a heading level and bold, return to the text.
- [ ] **Step 4:** `tsc`, ESLint, translation check. Commit. The organizer runs the story and end-to-end layers.

### Task 5: Integrate and report Part 1 (organizer)

- [ ] **Step 1:** Launch Tasks 1 and 2 together; then Task 3; then Task 4. As each reports: review (the notices first), rerun its tests, break a rule on purpose, merge into `m4-parity`.
- [ ] **Step 2:** The story and end-to-end layers, alone; reference screenshots; look at them. Record Part 1 in the design with the measured bytes and times.

## Part 2 (each task one agent, after Part 1; details written when Part 1 is merged)

### Task 6: The title block, figures and paste
- [ ] The preamble folded into one line that opens on a click; `\title`, `\author`, `\date` and `\maketitle` drawn as a title block; `\includegraphics` showing the project's image (PNG and JPEG as they are, a PDF's first page through the PDF viewer's renderer), with its caption and label; pasting formatted text (bold, italic, headings, lists, links, tables as `tabular`) turned into LaTeX, with "paste without formatting" beside it.

### Task 7: The table editor
- [ ] A `tabular` drawn as a grid: typing in cells, Tab between them, adding and removing rows and columns, column alignment, borders, merging cells in a row; anything it does not support (`\multirow`, nested tables, `tabularx` options it does not know) falls back to source for that table, with the reason said.

### Task 8: The figure and table dialogs
- [ ] "Insert figure" (from the project's files or an upload, with width, caption, label and placement) and "insert table" (rows and columns) from the toolbar.
