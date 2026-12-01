import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { mouseFreeze, visualField } from './field';
import { figureTheme, imagesFacet, imagesPlugin, type ImagesLoader } from './figures';
import { visualKeymap } from './keymap';
import { keepCursorOffMarkers } from './lists';
import { mathLoaderFacet, mathPlugin, type MathLoader } from './math';
import { visualPaste, type PasteTexts } from './paste';
import { visualTexts, type VisualTexts } from './texts';
import { visualTheme } from './theme';
import { tableExtension } from './table/index';
import { keptCells } from './table/kept-cells';
import { preambleState, titleTheme } from './title';

/*
 * The visual mode (M4h): the same LaTeX source, drawn with headings, styled text, lists,
 * chips, typeset formulas, the folded preamble, the title block and figures wherever the
 * selection is not. See field.ts for the rules and
 * NOTICE.md for what was adapted from Overleaf.
 */

export type EditorMode = 'source' | 'visual';
export type { MathLoader, MathRenderer } from './math';
export type { ImagesLoader } from './figures';
export type { VisualTexts } from './texts';
export type { VisualTableTexts } from './table/texts';

export interface VisualSettings {
  mode: EditorMode;
  /** Asked for when a formula is first drawn; absent: formulas stay source. */
  math: MathLoader | undefined;
  texts: VisualTexts;
  /** The project's images for `\includegraphics` (figures.ts); absent: placeholders. */
  images?: ImagesLoader | undefined;
  /** What a formatted paste says (paste.ts); absent: English. */
  paste?: PasteTexts | undefined;
}

/** The mode's compartment. In source mode only what is left of a table cell that was being edited (kept-cells.ts). */
export function visualExtension(settings: VisualSettings): Extension {
  if (settings.mode !== 'visual') return [visualTexts.of(settings.texts), keptCells];
  return [
    visualTexts.of(settings.texts),
    keptCells,
    mathLoaderFacet.of(settings.math ?? null),
    imagesFacet.of(settings.images ?? null),
    preambleState,
    visualField,
    keepCursorOffMarkers,
    mouseFreeze,
    mathPlugin,
    imagesPlugin,
    visualKeymap,
    visualPaste(settings.paste),
    visualTheme,
    titleTheme,
    figureTheme,
    tableExtension,
    EditorView.editorAttributes.of({ class: 'cm-ol-visualMode' }),
  ];
}
