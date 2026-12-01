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

export type EditorMode = 'source' | 'visual';
export type { MathLoader, MathRenderer } from './math';
export type { ImagesLoader } from './figures';
export type { VisualTexts } from './texts';
export type { VisualTableTexts } from './table/texts';

export interface VisualSettings {
  mode: EditorMode;
  math: MathLoader | undefined;
  texts: VisualTexts;
  images?: ImagesLoader | undefined;
  paste?: PasteTexts | undefined;
}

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
