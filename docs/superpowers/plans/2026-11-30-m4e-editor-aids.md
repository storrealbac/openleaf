# M4e Editor Aids Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Row 5 of the Overleaf parity list, without spell check (its own plan, because it needs dictionaries): completion of `\ref` labels, `\cite` keys and file paths from the whole project, a symbol palette, Vim and Emacs key bindings, and a few editor preferences kept on the device.

**Architecture:** A project index in the core knows every `\label`, every bibliography entry and every file of the project, and keeps itself current by reading only the file that changed. The editor gets completion through a small data-source prop, as it gets remote cursors and review marks, so it never imports the core's session. Key bindings and preferences are props of the editor; the app keeps the user's choices on the device. The symbol palette is static data in the app that inserts text through the editor's API.

**Tech Stack:** as M4d, plus `@replit/codemirror-vim` and `@replit/codemirror-emacs` (confirm both work with the installed CodeMirror versions before pinning).

**Spec:** `docs/superpowers/specs/2026-11-29-openleaf-design.md` ("Overleaf parity", row 5).

## Global Constraints

Everything in the "Global Constraints" of the M1, M2, M3b, M4a and M4d plans still holds (agents run the tests of the packages they own, single-run, one at a time; the organizer runs Storybook, Playwright and the corpus). In addition:

- Completion never blocks typing: the index is read from memory, and nothing is parsed on a keystroke except the file being typed in, after a pause.
- Labels, keys, titles and names come from the project's files, which collaborators and reference managers write: shown as plain text only, cut to a sane length.
- Preferences belong to the device. They are not written into a project or into Drive, and a collaborator's editor is unaffected.
- Vim and Emacs bindings are off unless chosen, and choosing one must not break the app's own shortcuts (save, compile, palette, show in PDF, review marks). Where a binding collides, the mode's own meaning wins inside the editor and the app's shortcut stays reachable from the palette; the collisions are listed in the settings.
- With a screen reader or keyboard only, everything here is reachable and nothing depends on hovering.

## Review Focus

1. A thesis with 2,000 labels and 5,000 bibliography entries. Expected: the list opens in under 50 ms, filters as the user types, and typing stays smooth (Task 1, Step 2; Task 2, Step 1).
2. A label added by a collaborator a moment ago. Expected: it is offered without a compile (Task 1, Step 2).
3. `\cite{a,b,|}` with the cursor after the last comma, and `\cite[p.~3]{|}`. Expected: keys are offered in both, and choosing one does not delete the others (Task 2, Step 1).
4. Vim mode with track changes on and a collaborator typing. Expected: tracked edits, remote edits, undo and the review shortcuts all still behave (Task 2, Step 3).
5. A read-only editor (a viewer, a linked `.bib` file). Expected: no completion, no symbol insertion, and the key bindings cannot change text (Task 2; Task 3).

## Contracts

`packages/domain/src/latex-index.ts`

```ts
export interface LabelEntry { key: string; line: number; context: string }          // context: the heading, caption or equation text nearby, as plain text, cut to 80 characters
export interface FileScan { labels: readonly LabelEntry[]; inputs: readonly string[]; bibResources: readonly string[]; packages: readonly string[] }
export function scanLatex(text: string): FileScan;    // tolerant, never throws; comments and verbatim are not scanned
```

`packages/application/src/index.ts`

```ts
export interface IndexedLabel extends LabelEntry { path: string }
export interface ProjectIndex {
  labels(): readonly IndexedLabel[];                                   // every text file, in file then line order
  citations(): readonly (BibEntry & { path: string })[];               // the same data as references.entries()
  files(): readonly { path: string; kind: 'text' | 'binary' }[];
  duplicateLabels(): readonly string[];
  onChange(listener: () => void): () => void;                          // after a pause in the edits, here or from a collaborator
}
// ProjectSession gains:   readonly index: ProjectIndex
```

`libs/editor`

```ts
export interface CompletionItem { label: string; detail?: string; info?: string }    // label: what is inserted
export interface CompletionSource {
  labels(): readonly CompletionItem[];
  citations(): readonly CompletionItem[];
  files(kind: 'graphics' | 'tex' | 'bib'): readonly CompletionItem[];               // paths relative to the project root, as LaTeX wants them for that command
}
export type KeyBindings = 'default' | 'vim' | 'emacs';
// LatexEditorProps gains:  completion?: CompletionSource;  keyBindings?: KeyBindings;  fontSize?: number;  lineWrapping?: boolean
// EditorApi gains:         insert(text: string, opts?: { cursorOffset?: number }): void     // at the cursor, replacing a selection; nothing in a read-only editor
```

---

### Task 1: The project index (one agent; `packages/` only)

- [ ] **Step 1:** `scanLatex` with tests: `\label` in sections, equations, figures and tables with its context; labels inside comments, `verbatim` and `\verb` ignored; `\input`, `\include`, `\subfile`; `\bibliography{a,b}` and `\addbibresource`; `\usepackage[opts]{a,b}`; a megabyte of hostile input in linear time.
- [ ] **Step 2:** `ProjectIndex` on the session: built once when a project opens (off the path that shows the editor), then only the changed file is scanned, after a 300 ms pause; changes from a collaborator and from a Drive merge are seen; a renamed or removed file leaves no stale entry; `duplicateLabels`; nothing left after `close()`. Tests with 200 files and 2,000 labels, with a counter proving one scan per edit.
- [ ] **Step 3:** Tests, `tsc`, ESLint, `pnpm exec turbo run typecheck`. Commit.

### Task 2: The editor (one agent, in parallel with Task 1)

- [ ] **Step 1:** Completion from a `CompletionSource`: after `\ref{`, `\eqref{`, `\pageref{`, `\autoref{`, `\cref{`, `\Cref{` and their starred forms (labels); after every `\cite` command of natbib and biblatex, with optional arguments and several keys (citations, shown with author, year and title); after `\includegraphics`, `\input`, `\include`, `\subfile`, `\bibliography`, `\addbibresource` (files of the right kind). The existing command and environment completion keeps working. 5,000 items filter without lag (measure it).
- [ ] **Step 2:** `fontSize`, `lineWrapping`, and `EditorApi.insert`.
- [ ] **Step 3:** `keyBindings`: read the current documentation of both packages, pin exact versions, and put the URLs beside the code. Tests: each mode's basic motions and edits; the app's shortcuts listed in Global Constraints still reach their handlers or are documented as collisions; with a binding-like extension that tags remote changes, a remote edit while in Vim normal mode does not corrupt the mode's state; read-only editors cannot be changed from any mode; the mode indicator and command line are announced to assistive technology.
- [ ] **Step 4:** Stories (completion lists for each kind, both modes with their status line, large font, wrapping off). Tests, `tsc`, ESLint, translation check. Commit.

### Task 3: The screens and end-to-end tests (one agent, after Tasks 1 and 2)

**Files:** `apps/web/`, new keys in four languages, stories, `tests/e2e/100-` to `105-`.

- [ ] **Step 1:** The app's `CompletionSource` from `session.index`. Editor settings (key bindings, font size, wrapping, completion on or off), kept on the device, applied to every open editor at once, reachable from the workspace and the palette, with the list of collisions for the chosen mode.
- [ ] **Step 2:** A symbol palette: Greek letters, operators, relations, arrows, delimiters and common constructs, searchable by name and by LaTeX command, inserting at the cursor (with `\usepackage` hints where a symbol needs a package, as text, never by editing the preamble silently). Hidden in a read-only editor.
- [ ] **Step 3:** Stories for every state, four languages, light and dark.
- [ ] **Step 4: End-to-end tests:**
  100. A label typed in one file is offered after `\ref{` in another, with its context, and the reference compiles.
  101. A `.bib` entry is offered after `\cite{`, a second key after a comma, and both are in the PDF's bibliography.
  102. `\includegraphics{` offers an uploaded image by its path and the image is in the PDF.
  103. A symbol from the palette is inserted at the cursor and compiles; the palette is absent for a viewer.
  104. Vim mode: `i`, typing, `Esc`, `dd`, `u` change the text as Vim would; the choice survives a reload; a second account in the same project still has the default bindings.
  105. Font size and wrapping change every open editor and survive a reload.
- [ ] **Step 5:** `tsc`, ESLint, translation check. Commit. The organizer runs the story and end-to-end layers.

### Task 4: Integrate and report (organizer)

- [ ] **Step 1:** Launch Tasks 1 and 2 together; then Task 3. As each reports: review, rerun its tests, break a rule on purpose, merge into `m4-parity`.
- [ ] **Step 2:** The story and end-to-end layers, alone; reference screenshots; look at them. Record the feature in the design and write the spell check plan.
