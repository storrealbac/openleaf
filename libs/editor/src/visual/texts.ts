import { Facet } from '@codemirror/state';
import { HIDDEN } from '../remote-cursors';
import type { VisualTableTexts } from './table/texts';

/** The environments whose begin and end lines are drawn as quiet labels. */
export const LABELLED_ENVIRONMENTS = ['figure', 'table', 'quote', 'center', 'abstract', 'verbatim', 'document'] as const;
export type LabelledEnvironment = (typeof LABELLED_ENVIRONMENTS)[number];

/** What the visual mode says, in the UI language (the `visual` block of the editor catalog). */
export interface VisualTexts {
  citation(keys: string): string;
  reference(key: string): string;
  label(key: string): string;
  footnote(text: string): string;
  formula(source: string): string;
  /** The quiet mark on a formula the renderer could not typeset. */
  formulaRejected: string;
  begin(environment: LabelledEnvironment): string;
  end(environment: LabelledEnvironment): string;
  /** Announced when the mode changes. */
  visualMode: string;
  sourceMode: string;
  /** The folded preamble's line ("Preamble: 12 lines") and its button's name (title.ts). */
  preamble(lines: number): string;
  showPreamble: string;
  /** The title block's name, `\today`, and the mark where a `\thanks` note is left out (title.ts). */
  titleBlock: string;
  today: string;
  thanksLeftOut: string;
  /** The quiet label before a caption's text, and what an image or its placeholder says (figures.ts). */
  caption: string;
  image(path: string): string;
  imageMissing(path: string): string;
  imagePdf(path: string): string;
  imageNotShown(path: string): string;
  imageFailed(path: string): string;
  /** The table editor's texts (table/texts.ts); absent: English. */
  table?: VisualTableTexts;
}

/** English, for an editor given no texts (tests of single modules). */
export const ENGLISH_TEXTS: VisualTexts = {
  citation: (keys) => `Citation: ${keys}`,
  reference: (key) => `Reference: ${key}`,
  label: (key) => `Label: ${key}`,
  footnote: (text) => `Footnote: ${text}`,
  formula: (source) => `Formula: ${source}`,
  formulaRejected: 'This formula could not be typeset; its source is shown.',
  begin: (e) => ({ figure: 'Figure', table: 'Table', quote: 'Quote', center: 'Centered', abstract: 'Abstract', verbatim: 'Verbatim', document: 'Document' })[e],
  end: (e) =>
    ({
      figure: 'End of figure',
      table: 'End of table',
      quote: 'End of quote',
      center: 'End of centered block',
      abstract: 'End of abstract',
      verbatim: 'End of verbatim',
      document: 'End of document',
    })[e],
  visualMode: 'Visual editing',
  sourceMode: 'Code editing',
  preamble: (lines) => `Preamble: ${lines} ${lines === 1 ? 'line' : 'lines'}`,
  showPreamble: 'Show the preamble',
  titleBlock: 'Title block',
  today: 'today’s date',
  thanksLeftOut: 'A note (\\thanks) is left out here',
  caption: 'Caption',
  image: (path) => `Image: ${path}`,
  imageMissing: (path) => `Not in the project: ${path}`,
  imagePdf: (path) => `PDF, not previewed: ${path}`,
  imageNotShown: (path) => `Not previewed: ${path}`,
  imageFailed: (path) => `Could not be shown: ${path}`,
};

export const visualTexts = Facet.define<VisualTexts, VisualTexts>({ combine: (values) => values.at(-1) ?? ENGLISH_TEXTS });

/** Text from the document shown by the editor: hidden characters dropped, white space collapsed, cut to `max` code points with an ellipsis. */
export function shownText(text: string, max: number): string {
  const clean = text.replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim();
  const points = Array.from(clean);
  return points.length > max ? `${points.slice(0, max).join('')}…` : clean;
}

/** How much of a key, title or note is shown in a mark; and how much of a formula's source names it. */
export const SHOWN_KEY_LENGTH = 60;
export const SHOWN_NOTE_LENGTH = 40;
export const SHOWN_URL_LENGTH = 200;
export const FORMULA_NAME_LENGTH = 300;
