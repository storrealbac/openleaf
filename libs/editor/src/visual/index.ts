import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { mouseFreeze, visualField } from './field';
import { visualKeymap } from './keymap';
import { keepCursorOffMarkers } from './lists';
import { mathLoaderFacet, mathPlugin, type MathLoader } from './math';
import { visualTexts, type VisualTexts } from './texts';
import { visualTheme } from './theme';

/*
 * The visual mode (M4h): the same LaTeX source, drawn with headings, styled text, lists,
 * chips and typeset formulas wherever the selection is not. See field.ts for the rules and
 * NOTICE.md for what was adapted from Overleaf.
 */

export type EditorMode = 'source' | 'visual';
export type { MathLoader, MathRenderer } from './math';
export type { VisualTexts } from './texts';

export interface VisualSettings {
  mode: EditorMode;
  /** Asked for when a formula is first drawn; absent: formulas stay source. */
  math: MathLoader | undefined;
  texts: VisualTexts;
}

/** The mode's compartment: nothing in source mode. */
export function visualExtension(settings: VisualSettings): Extension {
  if (settings.mode !== 'visual') return [];
  return [
    visualTexts.of(settings.texts),
    mathLoaderFacet.of(settings.math ?? null),
    visualField,
    keepCursorOffMarkers,
    mouseFreeze,
    mathPlugin,
    visualKeymap,
    visualTheme,
    EditorView.editorAttributes.of({ class: 'cm-ol-visualMode' }),
  ];
}
