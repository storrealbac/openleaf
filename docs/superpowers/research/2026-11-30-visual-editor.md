# A visual ("rich text") LaTeX editor on CodeMirror 6: how Overleaf does it, and what to build

Research date: 2026-11-30. Overleaf's code was read through the GitHub API on its `main` branch, whose last commit is dated 2026-09-17. "OL" below stands for `https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/`. Local paths are in the worktree `/home/storrealbac/Desktop/openleaf/.claude/worktrees/m4`. Each claim is marked **[primary]** (the project's own code, docs or licence), **[secondary]**, or **[inference]** (my reading or my measurement).

## Summary and recommendation

**The grammar question is already settled.** `codemirror-lang-latex` 0.6.2 is Overleaf's Lezer grammar. Its README says it is "based on the Overleaf LaTeX grammar", and its repository has a `sync-upstream` script that copies `latex.grammar` and `tokens.mjs` from Overleaf. The last sync was on 2026-11-15. The parser we already ship has the same node names that Overleaf's visual extension checks: `Cite`, `Ref`, `Label`, `Title`, `Author`, `Maketitle`, `IncludeGraphics`, `Caption`, `HrefCommand`, `UrlCommand`, `FootnoteCommand`, `TextBoldCommand`, `ListEnvironment`, `TabularEnvironment`, `NewCommand`, `Item`, `UnknownCommand` and others. It also has the grammar groups `$Environment`, `$MathContainer` and `$Section`. The groups Overleaf adds in its own language file are missing: `$SectioningCtrlSeq`, `$ToggleTextFormattingCommand`, `$OtherTextFormattingCommand`, `$CtrlSeq` and `$CommandTooltipCommand`. We can add them with `NodeProp.group` in about 40 lines. Overleaf's visual extension is about 200 KB of TypeScript, and its table editor and figure modal add another 87 KB. It is tied to Overleaf's React app in a few known places: React widgets, i18n, analytics, the file-preview facet and the MathJax loader.

**Overleaf's design in one paragraph.** One state field rebuilds a `DecorationSet` from the whole syntax tree on every tree or selection change. It provides that set both as decorations and as `atomicRanges`. A construct is drawn (hidden markup, widgets, styled marks) only when the selection does not touch it, so placing the cursor in it shows the source. Visual mode is a `Compartment` switched by a `StateEffect`. The text never changes, and scroll position is stored and restored across the switch. Math is MathJax 4 (SVG output) with the preamble's `\newcommand`, `\def`, `\let` and `\newenvironment` definitions passed to it. Bold and italic toggle through a ten-case algorithm over the syntax tree.

**Recommendation.**

1. **Port Overleaf's extension selectively onto the grammar we already have. Do not write the decorations from scratch, and do not import Overleaf's grammar separately.** Both projects are AGPL-3.0, so copying is allowed if notices are kept. Copy the logic of `atomic-decorations.ts`, `mark-decorations.ts`, `selection.ts`, `visual-keymap.ts`, `list-item-marker.ts`, the plain-DOM widgets and `commands/ranges.ts`. Replace the React widgets, i18n, analytics, file preview and MathJax loader with our own. Re-add the five group props listed above. Before relying on any argument shape, test it against the texlyre changes: its grammar allows unbraced arguments (`\textbf x`) and adds `ArgumentChar`, `Star` and `Equals`.
2. **Math: MathJax 4 (Apache-2.0), self-hosted, loaded only when visual mode is first turned on.** It covers amsmath (including `multline`, `\DeclareMathOperator`, `\label` and `\eqref`) and `\newcommand` from the preamble. Theses need that, and Overleaf's approach can be copied as it is. KaTeX is 4 to 8 times smaller and faster, but it does not support `\label`, `\eqref` or `\DeclareMathOperator`. Use MathJax's CHTML output (281 KB gzip plus fonts) rather than SVG (615 KB gzip), and turn on assistive MathML, which Overleaf turns off.
3. **First version (about 2,300 to 3,000 lines with tests):**
   - mode switch, state field, reveal-on-cursor, atomic ranges and scroll restore: about 350 lines;
   - sectioning headings, `\textbf`, `\textit`, `\emph`, `\underline`, `\texttt`, `\textsc`, `\sout`, superscript and subscript: about 400;
   - lists (`itemize`, `enumerate`, `description`, nested), with bullet and number markers, Enter that continues a list, and Tab or Mod-] to indent: about 500;
   - inline and display math with MathJax and preamble macros, with the source shown on error: about 300;
   - `\cite`, `\ref`, `\label`, `\href`, `\url`, `\footnote` (collapsed), `~` and `\\`; `figure`, `table`, `quote` and `verbatim` begin and end lines; comments left as they are: about 350;
   - toolbar Bold and Italic with Overleaf's toggle algorithm, Mod-B and Mod-I, the section-level menu and the list buttons: about 700;
   - an accessible name and live announcements: about 100.
4. **Later, in order of value:** the preamble collapse and `\maketitle` title block (about 300 lines); `\includegraphics` previews from project files (about 300, needs a blob-URL source); HTML paste to LaTeX (port `paste-html.ts`, 950 lines, with a "paste without formatting" menu); theorem-like environments, `\textcolor` and `\colorbox`; the visual table editor (about 3,000 lines of React plus a parser, the largest single piece); and the figure modal.
5. **Leave out of every version:** editing inside rendered math (Overleaf does not do it either), right-to-left text (Overleaf has none, issue #1440 is open), and replacing user macros outside math.

---

## 1. How it is built

### 1.1 The CodeMirror mechanisms

- **One state field for everything that hides or replaces.** `atomicDecorations` is a `StateField` that holds `{decorations, preamble, previousTree, mousedown}`. Its `provide` gives the same set to `EditorView.decorations` and to `EditorView.atomicRanges` ([OL extensions/visual/atomic-decorations.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/visual/atomic-decorations.ts), lines 1239–1322) **[primary]**. It must be a field, not a view plugin, because "Decorations that span multiple lines must be contained in a StateField" (same file, comment at about line 1239) **[primary]**. CodeMirror's docs agree: decorations supplied as a function "must not introduce block widgets or replacing decorations that cover line breaks", and atomic ranges make cursor motion "skip across such regions" but do "not prevent direct programmatic selection updates" (`@codemirror/view` 6.44.2 `index.d.ts`, `EditorView.decorations` and `atomicRanges`; [reference](https://codemirror.net/docs/ref/#view.EditorView^atomicRanges)) **[primary]**.
- **Decoration kinds.** `Decoration.replace({widget})` hides `\section{` and the closing brace and puts a widget in their place. `Decoration.replace({block: true})` hides whole `\begin{…}` and `\end{…}` lines and the preamble. Mark decorations come from a second extension, `markDecorations`, which must come after `atomicDecorations` "so that mark decorations wrap inline widgets" ([OL extensions/visual/visual.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/visual/visual.ts), `latexVisualExtensions`) **[primary]**.
- **The syntax tree drives everything.** `createDecorations` walks `tree.iterate` and branches on `nodeRef.type.is('…')` (atomic-decorations.ts, lines 150–1230) **[primary]**. Until parsing reaches the end, the field only maps old decorations through the changes ("still parsing", lines 1270–1278) **[primary]**. When visual mode starts, `showContentWhenParsed` keeps the editor non-editable, calls `forceParsing(view, doc.length, Infinity)`, and then shows the content. A fallback timer shows it after 5 s regardless (visual.ts) **[primary]**.
- **Full rebuild.** When the tree or the selection changes (and the mouse is not down), all decorations are rebuilt over the whole document. A comment admits it: "TODO: update the existing decorations for the changed range(s)?" (atomic-decorations.ts, about line 1288) **[primary]**. Every cursor move therefore costs a full tree walk. **[inference]**

### 1.2 Revealing the source when the cursor enters

- The rule is `shouldDecorate(state, extents) = state.readOnly || !selectionIntersects(state.selection, extents)` (atomic-decorations.ts, lines 92–96) **[primary]**. A construct is drawn unless the selection touches it. Block constructs use the extents of their whole lines (`shouldDecorateFromLineEdges`) **[primary]**.
- In a **read-only** editor, everything is always drawn. Footnotes are a special case there: they are shown expanded and styled differently (lines 1060–1090) **[primary]**.
- **Bold and italic are an exception.** Their command name is always hidden. With the cursor inside, only the braces `{` and `}` appear, and they appear only when the argument is empty or the cursor is inside (lines 1031–1046) **[primary]**. Other formatting commands (`\emph`, `\underline`, `\textsc`, …) show their full source when the cursor enters (lines 1047–1059) **[primary]**.
- **Mouse.** While the mouse button is down, decorations are frozen (the `mousedown` effect in [OL extensions/visual/selection.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/visual/selection.ts)), so a drag-selection does not make the text jump under the pointer. On mouseup a transaction extender adds `scrollIntoView` "to adjust for any jumps that may occur when hiding/showing decorations" (visual.ts, `scrollJumpAdjuster`) **[primary]**.
- `skipPreambleWithCursor` and `selectDecoratedArgument` are provided by the field: the cursor jumps over the collapsed preamble, and a click can select a decorated argument (atomic-decorations.ts, `provide`) **[primary]**.

### 1.3 Selection, copy and paste, and undo across hidden markup

- **The document is always the LaTeX source.** Hidden markup is still in the selection. Copying therefore copies the source, including `\textbf{…}`. **[inference from the design: CodeMirror copies document text, and Overleaf has no visual-mode copy handler; `commands/clipboard.ts` only handles paste]** ([OL commands/clipboard.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/commands/clipboard.ts)).
- **Paste** in visual mode converts HTML to LaTeX (section 4).
- **Undo** sees only text changes, so it works the same in both modes. Overleaf uses its own `history-ot.ts`. Here, the Yjs undo manager of `y-codemirror.next` 0.3.6 would be used unchanged. **[inference]**
- **Atomic ranges** make arrow keys and Backspace treat a hidden `\section{` as a single unit, but programmatic selections can still land inside (CodeMirror reference, above) **[primary]**.

### 1.4 The mode switch

- `setVisual(show)` returns `{effects: [toggleVisualEffect.of(show), visualConf.reconfigure(…)]}`. `visualOnly(…)` and `sourceOnly(…)` wrap other extensions in their own compartments, which a transaction extender reconfigures on the same effect (visual.ts, lines 60–115) **[primary]**. The document does not change. **[primary]**
- **Scroll position.** `scroll-position.ts` stores "the scroll position when switching between source and rich text" and restores it after the switch (lines 69–112). `showContentWhenParsed` calls `restoreScrollPosition()` once the decorations are built ([OL extensions/scroll-position.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/scroll-position.ts)) **[primary]**.
- The visual content gets `aria-label: 'Visual Editor editing'` (visual.ts, `sharedVisualExtensions`) **[primary]**.
- Overleaf's docs: "You can still switch between the **Code** and **Visual** editors using the toggle at the top-left of the editing pane" ([Redesigned editor](https://docs.overleaf.com/getting-started/how-do-i-use-overleaf/redesigned-overleaf-editor)) **[primary]**.

## 2. What it renders, exactly

All of the following is from atomic-decorations.ts and mark-decorations.ts unless stated otherwise **[primary]**.

| Construct | How it appears |
|---|---|
| `\part` … `\subparagraph` | `\section{` and `}` are replaced. The title gets a heading style class from `markDecorations` (`SectioningCommand`). The source shows when the selection touches the command, either brace or the title (lines 548–595). |
| `\textbf`, `\textit` | Always styled. The command name is hidden; braces show only with the cursor inside or when the argument is empty. |
| `\emph`, `\underline`, `\textsc`, `\texttt`, `\textmd`, `\textsf`, `\textsuperscript`, `\textsubscript`, `\sout` | Styled, with the command hidden while the cursor is outside. This is the `$OtherTextFormattingCommand` group in [OL languages/latex/latex-language.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/languages/latex/latex-language.ts), lines 57–70. |
| `itemize`, `enumerate`, `description` | Begin and end lines are hidden while the cursor is outside them. `\item` becomes a bullet, or a number from an ordinal stack that handles nesting (`ListEnvironment`, `Item`, lines 292–334 and 953–1006). |
| Enter in a list | Inserts a new `\item` at the same indentation. On an empty last item it leaves the list; in a nested list it continues the parent list. In `description` it puts the cursor inside `[]`. On a section heading line it jumps to the next line ([OL extensions/visual/visual-keymap.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/visual/visual-keymap.ts), lines 23–125). |
| Tab, Shift-Tab, Mod-], Mod-[ | Indent or outdent a list item (visual-keymap.ts, lines 148–170). |
| Inline and display math | `Math` nodes inside a `$MathContainer` or a math environment are replaced by a `MathWidget` (block for display). "never decorate inside math" (lines 759–785). |
| User macros | The source of every `\newcommand`, `\renewcommand`, `\def`, `\let`, `\newenvironment` and `\renewenvironment` is concatenated and typeset first, with errors ignored, before each formula (lines 615–662; [OL visual-widgets/math.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/visual/visual-widgets/math.ts)). |
| Math errors | The widget gets the class `ol-cm-math-error` (math.ts). MathJax's own error output is otherwise what appears. Unknown macros are typeset by MathJax as red text **[inference from MathJax defaults; not checked in a browser]**. |
| `figure`, `table`, `verbatim`, `lstlisting`, `quote`, `quotation`, `quoting`, `displayquote` | Begin and end lines are replaced by a labelled `EnvironmentLineWidget`. `\centering` is hidden (lines 232–291). |
| `\includegraphics`, `\includesvg` | Previewed when the file is in the project (`previewByPathFacet`). On a line of its own it becomes a block widget; otherwise inline. Editable widgets open the figure modal. `.svg` is skipped for `\includegraphics` (lines 866–935). |
| `\caption` | Braces replaced; caption styled. `\label` gets a 🏷 marker (lines 702–718, 854–865). |
| `\cite` | 📚 marker in place of `\cite{` (lines 663–679). |
| `\ref` | 🏷 marker; braces when the cursor is in it (lines 680–701). |
| `\href`, `\url` | Shown as link text; not decorated if the URL spans lines (lines 786–833). |
| `\footnote`, `\endnote` | Collapsed to a marker widget while the cursor is outside (lines 1060–1090). |
| `~`, `\\` | Replaced by a space and a line break (lines 834–853). |
| `\LaTeX`, `\TeX`, `\keywords`, `\ce` | Special cases of `UnknownCommand` (lines 1092–1190). |
| Preamble | Everything up to `\maketitle` (or the last `\title`, `\author` or `\affil`) collapses into a `PreambleWidget`, which expands when the cursor enters (lines 1193–1230). |
| `\maketitle` | `MakeTitleWidget` draws the title and authors collected from the preamble (lines 936–952). |
| `abstract` | Begin and end lines become widgets (lines 397–406, 503–512). |
| Theorems | `theorem`, `corollary`, `lemma` and `proof`, plus environments defined with `\newtheorem`, get a heading widget (lines 160–166, 1007–1013). |
| `frame` (beamer) | Its own widget (lines 407–487). |
| `\textcolor`, `\colorbox` | Coloured (lines 1014–1030; mark-decorations lines 109–142). |
| `verbatim`, `\verb` | Content left as it is; the `\verb` delimiters are hidden ("no markup in verbatim content", lines 596–613). |
| Comments | No decoration code handles `Comment`; they stay as source text, styled by the theme. **[inference from the absence of a handler]** |
| Unknown environments | Not hidden; shown as source. **[inference: only listed names are decorated]** |
| Unknown commands | Shown as source, except for the four special cases above. |

**Tables.** A `tabular` that `generateTable` can parse and `validateParsedTable` accepts becomes a React `TabularWidget`. Otherwise a `TableRenderingErrorWidget` is placed above the source, which stays visible (atomic-decorations.ts, lines 335–383) **[primary]**. The parser throws on a missing column specification, a malformed `\multicolumn`, or an `\hline` that is not at the start of a row ([OL components/table-generator/utils.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/components/table-generator/utils.ts), lines 24–466) **[primary]**.

The docs describe what the table editor supports: editing cells (which can contain `\( … \)`, `\textbf`, `\textit`), choosing rows and columns, caption above, below or none, the borders "All", "None" and "Booktabs", the label, alignment and width of a column, merging cells in a row, inserting and deleting rows and columns, and deleting the table ([Edit or customize an inserted table](https://docs.overleaf.com/writing-and-editing/generating-and-inserting-tables/edit-or-customize-an-inserted-table)) **[primary]**. Its limits:

- "The caption drop-down is disabled if the tabular environment is not directly inside a table environment."
- "Complex tables, such as those created using LaTeX packages, journal article templates, or custom user commands (macros), may be partially, or entirely displayed as LaTeX code."
- Width changes affect "the typeset table only, not the preview".
- "The alignment of individual, non-merged, cells can't be changed."

All four are from ([docs index, full text](https://docs.overleaf.com/llms-full.txt)) **[primary]**.

## 3. The toolbar and shortcuts

From [OL components/toolbar/toolbar-items.tsx](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/components/toolbar/toolbar-items.tsx) and [OL extensions/toolbar/commands.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/toolbar/commands.ts) **[primary]**:

| Button | Effect |
|---|---|
| Section heading menu | Changes the current sectioning level, or makes the line normal text (`section-heading-dropdown.tsx`, `extensions/toolbar/sections.ts`). |
| Bold (Mod-B) | `toggleRanges('\\textbf')` |
| Italic (Mod-I) | `toggleRanges('\\textit')` |
| Math menu | Inline math wraps the selection in `\(…\)`; display math wraps it in `\n\[…\]\n`. |
| Symbol palette (Ω) | Opens the palette (a premium feature at Overleaf). |
| Link | Wraps the selection in `\href{}{…}` and puts the cursor in the URL. |
| Add comment | Opens a review comment. |
| Cross-reference | Inserts the `\ref{}` snippet. |
| Citation | Inserts the `\cite{}` snippet. |
| Figure menu | Upload, choose from the project, another project or a URL (figure modal), or insert the figure snippet. |
| Table | A size picker inserts a `table` with `\centering`, a `tabular` of the chosen size, `\caption{Caption}` and `\label{tab:placeholder}`. |
| Lists | Bullet or numbered list (`toggleListForRanges('itemize'/'enumerate')`). |
| Indent and outdent | Mod-] and Mod-[ (shown only in visual mode). |
| Search | Toggles the search panel. |

**Toggling bold on a partly bold selection** follows ten documented cases ([OL commands/ranges.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/commands/ranges.ts), lines 415–447) **[primary]**:

- A selection whose start and end have different parents does nothing. The code says "TODO: signal error to the user".
- A selection containing a blank line does nothing.
- A selection at the start or the end of a `\textbf` shrinks it.
- A selection in the middle of a `\textbf` splits it: `\textbf{this }<is a>\textbf{ test}`.
- A selection covering a whole `\textbf` removes it.
- A selection spanning two `\textbf`s under the same parent joins them.
- A selection running out of a `\textbf` extends it.
- When the selection is nested several levels deep in bold and non-bold, it "bail[s] out" (line 294).

## 4. Paste

- In visual mode, pasting `text/html` runs `htmlToLaTeX`. Exceptions: HTML from VS Code, a clipboard with files (unless it is Office HTML or a lone table), and content that is only a code block. When the conversion produces no formatting, the plain text is used instead ([OL extensions/visual/paste-html.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/visual/paste-html.ts), lines 28–110) **[primary]**.
- Mapping (same file, from line 690) **[primary]**:
  - `b`, `strong` and bold-styled spans become `\textbf`; `i`, `em` and italic spans become `\textit`;
  - `sup` and `sub` become `\textsuperscript` and `\textsubscript`;
  - `a` becomes `\href{url}{…}`, with URL characters escaped;
  - `h1`–`h5` become `\section` through `\subparagraph`;
  - `br` becomes a blank line;
  - `code` becomes `\verb|…|`; `pre` becomes `verbatim`;
  - `ul` and `ol` become `itemize` and `enumerate`, with a list of one item flattened; `li` becomes `\item`;
  - `blockquote` becomes `quote`;
  - `table` becomes `table` with `tabular`, keeping borders, `\multicolumn`, `\multirow` and the caption;
  - LaTeX special characters in text are escaped, and `\` becomes `\textbackslash{}`.
- A menu after the paste offers "Paste with formatting" and "Paste without formatting" (Ctrl+Shift+V or ⇧⌘V). Formatted content is not pasted into a math container ([OL components/paste-html/pasted-content-menu.tsx](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/components/paste-html/pasted-content-menu.tsx); [OL extensions/visual/pasted-content.tsx](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/visual/pasted-content.tsx), line 26) **[primary]**.
- Docs: Visual Editor "can't fully preserve the form and style of every table pasted". Single pasted images are saved as `.png`. "Pasting multiple images is not currently supported." ([docs full text](https://docs.overleaf.com/llms-full.txt)) **[primary]**

## 5. Limits and known problems

- **Performance.** There is a full rebuild over the whole document on each tree or selection change, with the TODO quoted in 1.1. Visual mode forces a full parse before the content is shown, with a 5 s fallback (visual.ts) **[primary]**. Large files therefore cost a full walk per keystroke and per cursor move. **[inference]** The math widget re-renders through `updateDOM`, and its comment reads "TODO: re-render on element resize" (math.ts) **[primary]**.
- **Custom commands.** Outside math, a user macro is an `UnknownCommand` and stays as source. Inside math, preamble definitions are passed to MathJax (section 2) **[primary]**. Old issue: ["rich text not recognising user defined commands" #622](https://github.com/overleaf/overleaf/issues/622) (closed 2019) **[primary]**.
- **Nested formatting.** The bold toggle bails out when bold and non-bold are nested several levels deep (ranges.ts, line 294) **[primary]**.
- **Right-to-left text.** No support in the editor. ["Native RTL Support in CodeMirror Editor" #1440](https://github.com/overleaf/overleaf/issues/1440) is open since 2026-01-05 **[primary]**. Japanese input method problems with emoji candidates: [#1485](https://github.com/overleaf/overleaf/issues/1485) (open) **[primary]**. Visual mode draws emoji markers (📚, 🏷) **[primary]**, so this may matter here. **[inference]**
- **Math editing.** A request for WYSIWYG equation editing, [#1442](https://github.com/overleaf/overleaf/issues/1442), was closed after being forwarded to the product team **[primary]**.
- **Lists.** A request for Enter to add `\item` ([#1384](https://github.com/overleaf/overleaf/issues/1384), open) concerns the code editor. Visual mode already does it (visual-keymap.ts) **[primary]**.
- **Track changes and comments.** No code in `extensions/visual/` refers to review ranges, and `extensions/ranges.ts` has no visual-mode branch (grep of both, 2026-11-30) **[primary]**. Review marks are a separate decoration layer, so a tracked deletion inside hidden markup has nothing visible to attach to. **[inference]** Here, review marks are mark decorations plus a `DeletionWidget` placed with `side: -1` (local `libs/editor/src/review-marks.ts`, lines 476–499). A deletion widget that falls inside a replaced range would be hidden. This needs a test. **[inference]**

## 6. What can be reused

### 6.1 The grammar: we already have Overleaf's

- `codemirror-lang-latex` 0.6.2 has the licence `AGPL-3.0-or-later`, and its repository is `texlyre/codemirror-lang-latex` (local `node_modules/.pnpm/codemirror-lang-latex@0.6.2_…/package.json`) **[primary]**. Its README says it is "based on the [Overleaf LaTeX grammar]" at Overleaf commit `3b5a148`, dated 2025-04-03 ([README](https://github.com/texlyre/codemirror-lang-latex)) **[primary]**.
- Its `scripts/sync-upstream.cjs` copies `latex.grammar`, `tokens.mjs` and `README.md` from `github.com/overleaf/overleaf` into `grammar/` ([sync-upstream.cjs](https://github.com/texlyre/codemirror-lang-latex/blob/main/scripts/sync-upstream.cjs), lines 6–16). Its commit of 2026-11-15 is "Update Overleaf grammars from upstream" ([commits](https://github.com/texlyre/codemirror-lang-latex/commits/main)) **[primary]**.
- A diff of the current Overleaf `latex.grammar` against texlyre's `grammar/latex.grammar` (2026-11-30) shows only these additions by texlyre **[primary]**:
  - an `ArgumentChar` tokenizer;
  - `Star` and `Equals` exports;
  - `BlankLine` that allows spaces on the blank line;
  - `mandatoryArgument<…>`, which accepts an unbraced single argument;
  - changes to definition bodies ("starred definitions, unbraced arguments, and multiline commands").
- The node names in the bundled parser (`nodeNames` in `src/latex.mjs`) include every name that Overleaf's visual code checks (the full list was read on 2026-11-30) **[primary]**. Its grammar groups are `$Environment`, `$MathContainer` and `$Section` (`src/latex.mjs`, line 13) **[primary]**.
- Overleaf adds more groups in its own language file with `NodeProp.group.add`: `$SectioningCtrlSeq`, `$CommandTooltipCommand`, `$ToggleTextFormattingCommand`, `$OtherTextFormattingCommand`, `$CtrlSeq`, `$CtrlSym` and `$EnvName` (latex-language.ts, lines 41–70 and 158–175) **[primary]**. These are a small piece of our own code. **[inference]**
- The local editor uses `latex({ enableLinting: false, enableTooltips: false, enableAutocomplete: false })` (`libs/editor/src/extensions.ts`, line 187), and `latexLanguage` in the diff view (`libs/editor/src/diff-view/extensions.ts`, line 5) **[primary]**. The package exports `parser` and the language, but not `latex.terms.mjs` (`src/index.ts`) **[primary]**. Overleaf's visual code imports terms once (`OpenBrace`, `CloseBrace`). Those can be looked up by name instead. **[inference]**
- **Adopting Overleaf's grammar directly** would mean building it with `@lezer/generator` (MIT, 1.8.1) and its external tokenizers in `tokens.mjs` (755 lines, importing only `@lezer/lr` and the generated terms) ([OL lezer-latex/README.md](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/lezer-latex/README.md)) **[primary]**. The folder is separable, but there is nothing to gain from it: texlyre already does this. **[inference]**

### 6.2 How tied the extension is to Overleaf's app

Imports from outside `extensions/visual/` that are not CodeMirror or Lezer (counted over all files on 2026-11-30) **[primary]**:

- Overleaf's tree helpers `utils/tree-operations/*` and `tree-query`. These are pure functions over the tree and can be copied.
- The MathJax loader `features/mathjax/load-mathjax` (3 imports).
- `react-dom/client`, used by the tabular widget and the pasted-content menu.
- `figure-modal`, which is React.
- `toolbar/utils/analytics`, `split-test-context`, `material-icon`, `debugging` and `lodash`.
- `file-preview` (`previewByPathFacet`) and `pdfjs-dist` types.
- `import-overleaf-module.macro`, Overleaf's module system.

Sizes (bytes of source, from the GitHub API):

| Folder | Size |
|---|---|
| `extensions/visual/` | 146,295 |
| `visual-widgets/` | 50,171 |
| `extensions/visual/utils/` | 6,813 |
| `components/table-generator/` | 55,322 |
| `components/figure-modal/` | 32,023 |

The largest files are `atomic-decorations.ts` (45 KB, 1,322 lines), `paste-html.ts` (27 KB), `table-generator.ts` (17 KB) and `visual-theme.ts` (14 KB) **[primary]**.

**Judgement.** The core files (`atomic-decorations`, `mark-decorations`, `selection`, `visual-keymap`, `list-item-marker` and the plain-DOM widgets) depend on CodeMirror, on the tree helpers and on node names that we already have. They can be ported with modest edits. The table generator and the figure modal are React UI tied to Overleaf's components, and are better rewritten later in our UI style. **[inference]**

### 6.3 Licence

Both projects are AGPL-3.0, so copying is allowed. Keep Overleaf's copyright notices, and mark the files as modified (AGPL-3.0, section 5(a)). **[primary for the licence; my reading of the obligation]** ([AGPL-3.0](https://www.gnu.org/licenses/agpl-3.0.html))

## 7. Math rendering in a static, offline-capable page

| | MathJax 4 | KaTeX |
|---|---|---|
| Version and licence (npm, 2026-11-30) | `mathjax` 4.1.3, Apache-2.0, unpacked 20 MB, modified 2026-07-03 | `katex` 0.19.1, MIT, unpacked 4 MB, modified 2026-10-23 |
| Size on the wire (jsDelivr, my gzip -9) | `tex-chtml.js` 997 KB raw, 281 KB gzip, with fonts loaded separately. `tex-svg.js` 1.85 MB raw, 615 KB gzip, fonts included. | `katex.min.js` 273 KB raw, 76 KB gzip. CSS 3.5 KB gzip. Fonts are woff2 per face, for example Main-Regular 26 KB and Math-Italic 16 KB, loaded only when used. |
| amsmath | The `ams` extension implements "AMS math environments and macros", including `multline` ([ams](https://docs.mathjax.org/en/latest/input/tex/extensions/ams.html)) | `align`, `gather`, `alignat`, `split` and `cases` are supported. `\label`, `\eqref` and `\DeclareMathOperator` are "Not supported" ([support table](https://katex.org/docs/support_table)) |
| `\newcommand` | The `newcommand` extension ([newcommand](https://docs.mathjax.org/en/latest/input/tex/extensions/newcommand.html)). Overleaf typesets the preamble's definitions before each formula (math.ts). | `\newcommand`, `\def`, `\gdef` and `\renewcommand` work. A shared `macros` object keeps `\gdef` definitions across calls ([options](https://katex.org/docs/options)) |
| Errors | Rendered in place. Overleaf catches failures and adds a class. | `throwOnError` defaults to `true`. With `false`, "invalid LaTeX shows its source" in `errorColor` ([options](https://katex.org/docs/options)) |
| Accessibility | v4: "Expression Explorer Updated and On by Default". Speech moved "into a web-worker". Labels via `aria-label` and `aria-braille-label`. Assistive MathML is removed from the combined builds but can be enabled ([explorer](https://docs.mathjax.org/en/latest/upgrading/whats-new-4.0/explorer.html), [breaking changes](https://docs.mathjax.org/en/latest/upgrading/whats-new-4.0/breaking.html)) | `output` defaults to `htmlAndMathml`, which gives MathML "for accessibility" ([options](https://katex.org/docs/options)) |
| Safety | The `ui/safe` component filters URLs and styles. Overleaf loads it and removes the `html` and `require` packages (load-mathjax.ts) | `trust: false` by default blocks `\href`, `\includegraphics` and similar ([options](https://katex.org/docs/options)) |
| Lazy loading | Add a script element on first need, as Overleaf does ([OL features/mathjax/load-mathjax.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/mathjax/load-mathjax.ts)). Speech needs its worker file served with the page. **[inference]** | `import('katex')`, as one chunk. **[inference]** |

All rows are **[primary]** except where a row says **[inference]**. The sizes are my own measurements on 2026-11-30.

**What Overleaf does.** `mathjax` `^4.1.2` (and `katex` `^0.16.28`, used elsewhere) in `services/web/package.json`. The configuration in load-mathjax.ts **[primary]**:

- inline delimiters `\(…\)` and `$…$`, display delimiters `\[…\]` and `$$…$$`;
- the packages `html`, `require` and `textmacros` removed;
- `\bm` defined as `\boldsymbol`;
- `ui/safe` loaded;
- `displayOverflow: 'linebreak'`;
- a custom tag class so that `align` with labels raises no "multiple label" error.

With the menu off, it sets `enrich`, `speech`, `braille` and `assistiveMml` to false "for performance". Screen readers get nothing for math in Overleaf's visual mode. **[inference from the configuration]**

**Speed.** I found no current benchmark from a primary source. KaTeX renders synchronously and MathJax works through promises. Overleaf renders each widget after a `setTimeout` and caches its height (math.ts) **[primary]**. Measure on a 200-formula thesis chapter before deciding on CHTML or SVG. **[inference]**

**Offline.** Both packages can be served from our own origin and cached by the service worker. MathJax 4's fonts are separate packages in CHTML mode, so precache the font files we use. **[inference]**

## 8. Accessibility

- **CodeMirror.** The content element has `role="textbox"`. Overleaf gives the visual mode `aria-label: 'Visual Editor editing'` (visual.ts) **[primary]**. `EditorView.announce` adds text to a visually hidden `aria-live="polite"` element, for "effects that are visually obvious but may not be noticed by screen reader users" (`@codemirror/view` `index.d.ts`, around line 1470) **[primary]**.
- **Replaced content.** A screen reader reads the DOM, so it reads the widget's content (emoji markers, the rendered title, the MathJax output), not the hidden LaTeX. **[inference]** Widgets are whatever DOM the author builds; CodeMirror gives them no ARIA by default (`WidgetType`, same file) **[primary]**. A CodeMirror maintainer, asked about labels on highlight spans, reported that the screen-reader users he consulted did not think labels on every span were a good idea ([forum](https://discuss.codemirror.net/t/adding-aria-labels-to-highlight-spans/2899)) **[secondary]**. Hover tooltips are "at odds with screen-reader or keyboard-only usage" ([forum](https://discuss.codemirror.net/t/how-to-build-accessible-hovertooltips-in-cm6/6141)) **[secondary]**.
- **What a screen-reader user gets in Overleaf's visual mode** **[inference from the code]**:
  - "📚" or "🏷" for citations and labels;
  - heading text without heading semantics, because only style classes are used;
  - list bullets drawn by widgets;
  - for math, an SVG with speech and assistive MathML turned off, so nothing useful.

  Overleaf's docs have no visual-editor accessibility page. Their accessibility page is about PDFs ([Creating accessible PDFs](https://docs.overleaf.com/writing-and-editing/creating-accessible-pdfs)) **[primary]**.
- **For us** **[inference]**:
  - give widgets `aria-label`s in words ("citation: key", "label: key", "footnote");
  - turn on MathJax assistive MathML, or KaTeX MathML;
  - announce the mode switch with `EditorView.announce`;
  - keep source mode one shortcut away, because it is the accessible fallback.

## Not settled

- How a tracked deletion or a comment range behaves when it lies inside markup that visual mode hides, in Overleaf and in our review marks. Neither has code for it. It needs a browser test.
- Real performance of the full-rebuild approach on a 5,000-line chapter, with our Yjs binding. No published measurement was found.
- What MathJax shows for an unknown macro with Overleaf's configuration (red text or an error box). This needs a browser check.
- KaTeX `multline` support: the supported-functions page is drawn by script and did not show it to my fetch.
- Whether MathJax 4's speech worker loads from a self-hosted copy without extra configuration under our Content-Security-Policy.
- Whether texlyre's unbraced-argument changes alter any child shape that Overleaf's decoration code expects (for example a `TextArgument` without `OpenBrace`). This needs parser tests on sample documents.
- The exact text of Overleaf's figure modal and table menus. They are React components that I read only by file name.
- Overleaf's TUG 2023 talk slides on the visual editor (tug.org) returned 403, so the designers' own description of known limits was not read.
