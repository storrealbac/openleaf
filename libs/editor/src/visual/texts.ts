import { Facet } from '@codemirror/state';
import { HIDDEN } from '../remote-cursors';
import type { VisualTableTexts } from './table/texts';

export const LABELLED_ENVIRONMENTS = ['figure', 'table', 'quote', 'center', 'abstract', 'verbatim', 'document'] as const;
export type LabelledEnvironment = (typeof LABELLED_ENVIRONMENTS)[number];

export interface VisualTexts {
  citation(keys: string): string;
  reference(key: string): string;
  label(key: string): string;
  footnote(text: string): string;
  formula(source: string): string;
  formulaRejected: string;
  begin(environment: LabelledEnvironment): string;
  end(environment: LabelledEnvironment): string;
  visualMode: string;
  sourceMode: string;
  preamble(lines: number): string;
  showPreamble: string;
  titleBlock: string;
  today: string;
  thanksLeftOut: string;
  caption: string;
  image(path: string): string;
  imageMissing(path: string): string;
  imagePdf(path: string): string;
  imageNotShown(path: string): string;
  imageFailed(path: string): string;
  table?: VisualTableTexts;
}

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

export function shownText(text: string, max: number): string {
  const clean = text.replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim();
  const points = Array.from(clean);
  return points.length > max ? `${points.slice(0, max).join('')}…` : clean;
}

export const SHOWN_KEY_LENGTH = 60;
export const SHOWN_NOTE_LENGTH = 40;
export const SHOWN_URL_LENGTH = 200;
export const FORMULA_NAME_LENGTH = 300;
