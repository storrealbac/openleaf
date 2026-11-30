# M4d Compile Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Row 4 of the Overleaf parity list: jump between a place in the source and its place in the PDF (SyncTeX), choose whether a compile stops at the first error, a fast draft mode without images, and a word count.

**Architecture:** The engine already writes SyncTeX data on every compile and the session already keeps it. A pure parser in the domain turns it into an index that answers both directions. The word count is a pure function over the project's text files. The two compile choices are per device and per project, passed to the engine adapter as options of a run. The PDF viewer learns to show a located box and to report a located click; the editor gets a "show in PDF" command; the app wires them.

**Tech Stack:** as M4a. No new runtime dependency is expected: the gzip of SyncTeX data is undone by the archive adapter, which already has `fflate`.

**Spec:** `docs/superpowers/specs/2026-11-29-openleaf-design.md` ("Compile pipeline"; "Overleaf parity", row 4).

## Global Constraints

Everything in the "Global Constraints" of the M1, M2, M3b and M4a plans still holds (agents run the tests of the packages they own, single-run, one at a time; the organizer runs Storybook, Playwright and the corpus). In addition:

- Positions in the PDF are in PDF points with the origin at the bottom left of the page, the convention `PdfViewer.onPointClick` already uses.
- Lines are 1-based and columns 0-based in every interface of this plan.
- A jump never fails loudly: when nothing matches, the interface returns nothing and the screen says so quietly.
- The compile choices are a preference of this device for this project. They are not written into the shared document and do not change a collaborator's compile.
- Default: a compile goes on past errors and shows the PDF it could make, as Overleaf does. "Stop on the first error" is the choice. This changes today's behaviour (the engine halts at the first error), and every test that relied on it is updated in the same task.
- The engine runs of other agents are expensive (about 1 GB of memory each): the agent that owns `libs/compiler-busytex` runs its tests one file at a time.

## Review Focus

1. A click in the PDF on text that came from an `\input` file three levels deep. Expected: the right file and line (Task 1, Step 2; Task 4, e2e 80).
2. A source line that produced text on two pages (a long paragraph across a page break). Expected: the jump goes to the first box, and never to a page where the line has nothing (Task 1, Step 2).
3. SyncTeX data from each engine (pdfLaTeX, XeLaTeX, LuaLaTeX). Expected: parsed, with paths mapped to project files (Task 1, Step 2; Task 2, Step 2).
4. A document with an error on line 10 and good text after it. Expected by default: a PDF with the text after the error, and the error listed; with "stop on the first error": the last good PDF stays and the error is listed (Task 2, Step 1; Task 4, e2e 82).
5. A 300-page thesis. Expected: parsing its SyncTeX data does not freeze the page (it runs off the main thread or in slices), and a jump answers in under 50 ms once parsed (Task 1, Step 2; Task 3).
6. Word count of a document with comments, math, a bibliography and `\input` files. Expected: within 2% of `texcount` with its default options on the same files, and the differences that remain are listed (Task 1, Step 3).

## Contracts

`packages/domain/src/synctex.ts`

```ts
export class SynctexFormatError extends Error {}
export interface PdfBox { page: number; x: number; y: number; width: number; height: number }   // page is 1-based; x, y: the box's bottom-left corner
export interface SourcePlace { file: string; line: number; column: number | null }              // file: as the engine wrote it
export interface SynctexIndex { readonly files: readonly string[]; readonly pages: number }      // opaque beyond these two
export function parseSynctex(text: string): SynctexIndex;                 // the uncompressed data. Throws SynctexFormatError
export function sourceToPdf(index: SynctexIndex, file: string, line: number, column?: number): PdfBox[];   // best first; empty when that line set nothing
export function pdfToSource(index: SynctexIndex, page: number, x: number, y: number): SourcePlace | null;
```

`packages/domain/src/word-count.ts`

```ts
export interface WordCount {
  words: number;            // in the running text
  headers: number;          // words in headings
  captions: number;         // words in captions and footnotes
  inlineMath: number;       // how many inline formulas
  displayMath: number;      // how many displayed formulas
  perFile: ReadonlyMap<string, number>;   // words in the running text, by project file
  missing: readonly string[];             // files named by \input or \include that the project does not have
}
export function countWords(files: ReadonlyMap<string, string>, mainFile: string): WordCount;
```

`packages/application/src/ports/` (changes)

```ts
// compiler.ts: ToolRun gains
//   options?: { haltOnError?: boolean; draft?: boolean }   // haltOnError default false; draft: images are not read, their boxes stay
// archive.ts: ArchivePort gains
//   gunzip(bytes: Uint8Array): Uint8Array                  // throws on bytes that are not gzip
// project-store.ts: StoredProject gains
//   compile: { stopOnFirstError: boolean; draft: boolean }   // a record saved before this loads with both false
```

`packages/application/src/index.ts`

```ts
export interface ProjectLocate {
  available(): boolean;                                                    // the last compile left SyncTeX data and it was read
  onChange(listener: () => void): () => void;                              // it became available, or changed with a new compile
  toPdf(path: string, line: number, column?: number): PdfBox | null;       // path: a project file
  toSource(page: number, x: number, y: number): { path: string; line: number; column: number | null } | null;   // null also when the place is in a file outside the project (a class or package file)
}
export interface CompileChoices { stopOnFirstError: boolean; draft: boolean }
// ProjectSession gains:
//   readonly locate: ProjectLocate
//   wordCount(): WordCount
//   getCompileChoices(): CompileChoices;  setCompileChoices(patch: Partial<CompileChoices>): void   // saved on this device; a change recompiles
```

`libs/pdf-viewer` and `libs/editor`

```ts
// PdfViewerProps gains
//   highlight?: { box: PdfBox; token: number } | null    // scrolls the box into view and marks it briefly; a new token repeats it for the same box
//   onLocate?(p: { page: number; x: number; y: number }): void   // the user asked where this place comes from (double click, or the context key on a focused page)
// LatexEditorProps gains
//   onShowInPdf?(place: { line: number; column: number }): void   // a command with a shortcut and a gutter or context control
// EditorApi gains
//   reveal(line: number, column?: number): void           // scrolls there, puts the cursor there and marks the line briefly; does not take focus unless asked
```

---

### Task 1: The pure parts and the session (one agent; `packages/` only)

- [ ] **Step 1:** Contracts verbatim, with the fakes and suites updated (`FakeCompiler` keeps the options of each run so tests can assert on them; `FakeArchive.gunzip`; `MemoryProjectStore` keeps `compile`).
- [ ] **Step 2:** `parseSynctex`, `sourceToPdf`, `pdfToSource`. Read the format from its reference (`synctex(5)` and the parser shipped with TeX Live) and from real data: produce small fixtures with this project's own engine, for each of the three engines, including `\input` files three levels deep, a paragraph across a page break, a figure, a table and display math, and commit them (uncompressed text, kept small). If a native `synctex` command is installed, use its answers as the expected values and say so; if not, derive the expected values from the PDF text positions and say how. A 300-page fixture is generated in the test, not committed; parsing it is measured.
- [ ] **Step 3:** `countWords` with the rules of `texcount`'s defaults, each rule with a test, and the list of known differences at the top of the file. If a native `texcount` is installed, compare on the project's corpus documents and record the figures; if not, say so.
- [ ] **Step 4:** The session: `locate` (parsing off the main path of a compile: a compile result is shown before its SyncTeX data is parsed; engine paths mapped to project paths; `available` false until parsed and after a compile that left none), `wordCount`, the compile choices saved with the project on this device and passed to every engine run, a recompile when they change. Tests on the fakes.
- [ ] **Step 5:** Tests, `tsc`, ESLint, `pnpm exec turbo run typecheck`. Commit.

### Task 2: The engine, the archive and the local store (one agent, after Task 1)

- [ ] **Step 1:** `libs/compiler-busytex`: `haltOnError` and `draft` for each of the three engines. Default now goes on past errors: the PDF and the SyncTeX data of such a run are returned, and the log parser still reports every error. Draft mode skips reading images and keeps their boxes; find the least invasive way that works on all three engines, and state what it does to a document that does not load `graphicx`. Engine tests one file at a time.
- [ ] **Step 2:** SyncTeX data from each engine goes through `parseSynctex` in a test with the real engine, with paths that map to project files.
- [ ] **Step 3:** `libs/archive-zip`: `gunzip`. `libs/storage-local`: the `compile` field; a record saved before loads with both false; the save path still issues its writes with no read first.
- [ ] **Step 4:** Update every test that relied on halting at the first error, in the adapter and in the core's compile loop. Tests, `tsc`, ESLint. Commit.

### Task 3: `libs/pdf-viewer` (one agent, in parallel with Task 2)

- [ ] **Step 1:** `highlight`: scrolls the box into view (not when it already is), marks it for about two seconds without animation that a screenshot could catch mid-way, respects reduced motion, works at every zoom and across a PDF replaced by a new compile. `onLocate` from a double click and from the keyboard on a focused page. Stories and tests.
- [ ] **Step 2:** Tests, `tsc`, ESLint. Commit.

### Task 4: The editor command, the screens and end-to-end tests (one agent, after Tasks 2 and 3 and after the review marks of M4b are merged into `libs/editor`)

- [ ] **Step 1:** `libs/editor`: `onShowInPdf` and `EditorApi.reveal`.
- [ ] **Step 2:** The app: source to PDF and PDF to source, opening the right file when the place is in another one; a quiet message when nothing matches. The compile choices in the Recompile control, with their state visible while not default. A word count dialog with the totals, the per-file list and the missing files. New keys in four languages; stories.
- [ ] **Step 3: End-to-end tests:**
  80. A double click on a word in the PDF that comes from an `\input` file opens that file at the right line.
  81. "Show in PDF" from a source line scrolls the PDF to the page with that text and marks it.
  82. An error on one line: by default the PDF has the text after it and the error is listed; with "stop on the first error" the last good PDF stays.
  83. Draft mode compiles a document with a large image faster than normal mode and shows the image's box; normal mode shows the image again.
  84. The compile choices survive a reload and do not reach a second account in the same project.
  85. The word count of a known document shows the expected figures and names a missing `\input` file.
- [ ] **Step 4:** `tsc`, ESLint, translation check. Commit. The organizer runs the story, end-to-end and corpus layers: the corpus must give the same page counts with the new default.

### Task 5: Integrate and report (organizer)

- [ ] **Step 1:** Launch Task 1; then Tasks 2 and 3 together; then Task 4. As each reports: review, rerun its tests, break a rule on purpose, merge into `m4-parity`.
- [ ] **Step 2:** The story, end-to-end and corpus layers, alone; reference screenshots; look at them.
- [ ] **Step 3:** Record the feature in the design's parity table and move on.
