# Code adapted from Overleaf

Parts of the visual mode are adapted from Overleaf (https://github.com/overleaf/overleaf),
Copyright (C) Overleaf, licensed under the GNU Affero General Public License v3.0, the licence
of this project. They were read at commit `e039ad26c5bf5422eb57b89fc7e57c75055e631d`
(main, 2026-09-17) under `services/web/frontend/js/features/source-editor/`. Each file below says
at its top that it is adapted and from where; all of them were modified (AGPL-3.0, section 5(a)),
as listed. Nothing was copied verbatim except the node names and the group names.

| File here | Overleaf file | What changed |
|---|---|---|
| `groups.ts` | `languages/latex/latex-language.ts` (`typeMap`, `NodeProp.group.add`) | Only the five groups the visual mode uses (`$SectioningCtrlSeq`, `$ToggleTextFormattingCommand`, `$OtherTextFormattingCommand`, `$CommandTooltipCommand`, `$CtrlSeq`). `$CtrlSeq` is told from the node's name instead of Overleaf's token list. The grammar's own groups (`$Environment`, `$MathContainer`, `$Section`) are kept: `NodeProp.group` has no `combine`, so adding groups alone would replace them (the question in Overleaf's TODO). Applied to `codemirror-lang-latex`'s language with `configure`. |
| `build.ts` | `extensions/visual/atomic-decorations.ts` (`createDecorations`), `extensions/visual/mark-decorations.ts` | The walk produces constructs (hidden ranges, styles, where the selection reveals them) instead of a decoration set. Every shape is checked against the text before anything is hidden; other shapes stay source (unbraced arguments, `\enumerate` with options, `\begin` lines that hold more than the `\begin`, …). The command name of bold and italic is shown with the rest of the source when the cursor is in it (Overleaf keeps it hidden). Citations, references, labels and footnotes are chips showing their key or text, with an accessible name, instead of emoji icons. Lists count by kind of list, as LaTeX does. Formulas take their decoration after the walk, once every definition is known. Only the constructs of this task (headings, eight text styles, cite, ref, label, href, url, footnote, `~`, `\\`, six labelled environments, lists, formulas); preamble, title, figures, tables, theorems, colours are not drawn. |
| `field.ts` | `extensions/visual/atomic-decorations.ts` (`atomicDecorations`, `shouldDecorate`), `extensions/visual/selection.ts` (`selectionIntersects`, the mousedown freeze) | The tree is walked only when it changes; a selection change shows or hides only the constructs that the old or new selection touches (`RangeSet.update` with a filter over that stretch) instead of rebuilding the document. Review marks, diagnostics and the revealed line also show the source of what they lie on. A hidden editor builds nothing. The mouseup that ends the freeze is also heard outside the editor. A collaborator's caret is placed at the nearest visible edge (the `visibleCaretPlace` facet). |
| `lists.ts` | `extensions/visual/list-item-marker.ts` | Reads the drawn markers from the field instead of the tree; a cursor anywhere in a marker moves, not only at its start; only Left from an item's start goes to the line before (Home stays on the line). |
| `keymap.ts` (Enter) | `extensions/visual/visual-keymap.ts` | An empty last item of a top-level list leaves onto a new empty line after `\end`; Enter on a heading is left to CodeMirror. Tab, Shift-Tab, Backspace and Delete are written here (Overleaf's go through its toolbar's list commands). |
| `math.ts` (`MathWidget`) | `extensions/visual/visual-widgets/math.ts` | The renderer is a synchronous function given by the app (no MathJax import), called from a queue in time slices; results cached by source, display mode and definitions; a rejected formula becomes source with a quiet mark; a redrawn formula keeps its old drawing until the new one is ready; an accessible name. |

Written afresh: `widgets.ts`, `texts.ts`, `theme.ts`, `index.ts`, the scheduling in `math.ts`,
Tab, Shift-Tab, Backspace and Delete in `keymap.ts`, and the list helpers in `lists.ts`.

## Outside this folder

The toolbar's commands live in `libs/editor/src/` (they work in source mode too). They were read at the same commit, and each file says at its top what it was adapted from.

| File here | Overleaf file | What changed |
|---|---|---|
| `../format-toggle.ts` | `commands/ranges.ts` (`toggleRanges` and its helpers), `utils/tree-operations/formatting.ts` | Edits insert and delete markup only, never the words; each paragraph of a selection is handled on its own; a range that cannot safely go inside braces is refused |
| `../format-sections.ts` | `extensions/toolbar/sections.ts` | The starred form is kept; a selection inside a line goes onto a line of its own; refused on a list item or a formula line |
| `../format-lists.ts` | `extensions/toolbar/lists.ts`, the indent commands of `extensions/toolbar/commands.ts` | Unwrapping keeps nested lists; switching kind renames the innermost list only |
| `../format-tree.ts` | `utils/tree-operations/ancestors.ts` | A new check, `wrappable`, written here |

Overleaf's tests of the toggle (`test/frontend/features/source-editor/commands/ranges.test.ts`) are ported in `libs/editor/test/format-toggle.test.tsx`.
