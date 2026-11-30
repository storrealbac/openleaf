import { Facet } from '@codemirror/state';
import { HIDDEN } from '../remote-cursors';

/** The environments whose begin and end lines are drawn as quiet labels. */
export const LABELLED_ENVIRONMENTS = ['figure', 'table', 'quote', 'center', 'abstract', 'verbatim'] as const;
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
}

/** English, for an editor given no texts (tests of single modules). */
export const ENGLISH_TEXTS: VisualTexts = {
  citation: (keys) => `Citation: ${keys}`,
  reference: (key) => `Reference: ${key}`,
  label: (key) => `Label: ${key}`,
  footnote: (text) => `Footnote: ${text}`,
  formula: (source) => `Formula: ${source}`,
  formulaRejected: 'This formula could not be typeset; its source is shown.',
  begin: (e) => ({ figure: 'Figure', table: 'Table', quote: 'Quote', center: 'Centred', abstract: 'Abstract', verbatim: 'Verbatim' })[e],
  end: (e) =>
    ({ figure: 'End of figure', table: 'End of table', quote: 'End of quote', center: 'End of centred block', abstract: 'End of abstract', verbatim: 'End of verbatim' })[e],
  visualMode: 'Visual editing',
  sourceMode: 'Code editing',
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
