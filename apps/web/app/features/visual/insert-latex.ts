import { MAX_LABEL_KEY_LENGTH, scanLatex } from '@core/domain';

/*
 * The LaTeX the "Insert figure" and "Insert table" dialogs insert (M4h, Part 2, Task 8). Pure:
 * no React, no session; the dialogs validate each field with the checks below (to say every
 * problem next to its field), then build the text with figureLatex or tableLatex, which refuse
 * (with the field and the reason) anything the checks refuse.
 *
 * Decisions:
 * - A caption is LaTeX the user writes, as in the source: it is inserted as typed, so `$x^2$`,
 *   `\emph{..}` and `\cite{..}` work. Escaping it would make `$` and `\` impossible to type and
 *   would differ from typing the caption in the source. Only what would break the rest of the
 *   document is refused: unbalanced braces, a `%` that is not `\%` (it would comment out the
 *   closing brace), and a `\` at the very end (it would escape the closing brace). A line break
 *   is read as a space (a blank line would end the paragraph inside \caption).
 * - A path is a project path as LaTeX reads it, relative to the project's top folder: no
 *   absolute path, no `..`, no scheme, none of `\ { } # % $ & ~ ^ "` or control characters, and
 *   a PNG, JPEG or PDF file (what pdfLaTeX, XeLaTeX and LuaLaTeX include). The visual mode
 *   draws exactly these paths (libs/editor/src/visual/figures.ts).
 * - A label is a key for \ref and \cref: refused with white space, braces, a comma (\cref reads
 *   it as two keys), `\ % # ~ ^ & $`, longer than the index keeps, or already defined in the
 *   project (the index's labels, given by the caller). Surrounding white space is trimmed.
 * - The inserted text is on lines of its own. EditorApi.insert does not say what is around the
 *   cursor, so without `around` the text starts and ends with a line break (an empty line before
 *   or after a float changes nothing in the output); with `around` (the text of the cursor's line
 *   before and after it) a line break is added only where there is text.
 */

export type Placement = 'h' | 't' | 'b' | 'p';
/** In LaTeX's order: `[htbp]`. */
export const PLACEMENTS: readonly Placement[] = ['h', 't', 'b', 'p'];

/** The width as a percentage of the text width. */
export const MIN_WIDTH = 25;
export const MAX_WIDTH = 100;
export const WIDTH_STEP = 5;
export const DEFAULT_WIDTH = 80;

/** Rows and columns of an inserted table. */
export const MIN_TABLE_SIZE = 1;
export const MAX_TABLE_SIZE = 20;

export type Borders = 'none' | 'all' | 'booktabs';
export const BORDERS: readonly Borders[] = ['none', 'all', 'booktabs'];

export type NeededPackage = 'graphicx' | 'booktabs';

export interface Insertion {
  text: string;
  /** Where the cursor goes, in characters from the start of `text`. */
  cursorOffset: number;
  /** The packages this needs in the preamble. */
  needs: readonly NeededPackage[];
}

/** The text of the cursor's line before and after the cursor. */
export interface LineContext {
  before: string;
  after: string;
}

export type PathProblem = 'empty' | 'outside' | 'characters' | 'notImage';
export type LabelProblem = 'spaces' | 'braces' | 'comma' | 'characters' | 'tooLong' | 'duplicate';
export type CaptionProblem = 'braces' | 'percent' | 'backslash';

export type Refusal =
  | { field: 'path'; problem: PathProblem }
  | { field: 'label'; problem: LabelProblem }
  | { field: 'caption'; problem: CaptionProblem }
  | { field: 'width' }
  | { field: 'placement' }
  | { field: 'rows' }
  | { field: 'columns' };

export type Built = Insertion | { refused: Refusal };

export interface FigureOptions {
  /** The image's project path, as LaTeX reads it. */
  path: string;
  /** A percentage of the text width: MIN_WIDTH to MAX_WIDTH. */
  width: number;
  /** LaTeX; empty: an empty \caption{} that receives the cursor. */
  caption: string;
  /** Empty: no \label. */
  label: string;
  /** At least one; written in LaTeX's order whatever the order given. */
  placement: readonly Placement[];
  /** The labels the project defines already. */
  existingLabels?: ReadonlySet<string>;
  around?: LineContext;
}

export interface TableOptions {
  rows: number;
  columns: number;
  /** The first row is set apart: a rule under it (\midrule with booktabs, a double \hline with all borders). */
  header: boolean;
  borders: Borders;
  /** LaTeX; empty: none. */
  caption: string;
  /** Empty: none. */
  label: string;
  existingLabels?: ReadonlySet<string>;
  around?: LineContext;
}

/** The image files a figure can include (what the engines read). */
const FIGURE_FILE = /\.(png|jpe?g|pdf)$/i;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
// eslint-disable-next-line no-control-regex
const PATH_CHARACTERS = /[\\{}#%$&~^"\u0000-\u001f\u007f]/;
const LABEL_CHARACTERS = /[\\%#~^&$]/;

/** Why `path` cannot be included, or null. */
export function figurePathProblem(path: string): PathProblem | null {
  if (path === '') return 'empty';
  if (PATH_CHARACTERS.test(path)) return 'characters';
  if (path.startsWith('/') || SCHEME.test(path) || path.split('/').some((part) => part === '' || part === '.' || part === '..')) return 'outside';
  if (!FIGURE_FILE.test(path)) return 'notImage';
  return null;
}

/** A project file the figure dialog lists: an image a figure can include as it is named. */
export const isFigureFile = (path: string): boolean => figurePathProblem(path) === null;

/** Why `label` (trimmed) cannot be a label, or null; an empty label is none and has no problem. */
export function labelProblem(label: string, existing?: ReadonlySet<string>): LabelProblem | null {
  const key = label.trim();
  if (key === '') return null;
  if (/\s/.test(key)) return 'spaces';
  if (/[{}]/.test(key)) return 'braces';
  if (key.includes(',')) return 'comma';
  if (LABEL_CHARACTERS.test(key)) return 'characters';
  if (key.length > MAX_LABEL_KEY_LENGTH) return 'tooLong';
  if (existing?.has(key)) return 'duplicate';
  return null;
}

/** Why `caption` would break the document, or null. */
export function captionProblem(caption: string): CaptionProblem | null {
  let depth = 0;
  for (let i = 0; i < caption.length; i++) {
    const c = caption[i];
    if (c === '\\') {
      if (i === caption.length - 1) return 'backslash';
      i++;
      continue;
    }
    if (c === '%') return 'percent';
    if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return 'braces';
  }
  return depth === 0 ? null : 'braces';
}

/** Whether `value` is a whole number of rows or columns a table can have. */
export const isTableSize = (value: number): boolean => Number.isInteger(value) && value >= MIN_TABLE_SIZE && value <= MAX_TABLE_SIZE;

/** Whether `value` is a width the dialog offers. */
export const isFigureWidth = (value: number): boolean => Number.isInteger(value) && value >= MIN_WIDTH && value <= MAX_WIDTH;

/**
 * The label suggested for an image: `fig:` and its file name without folder and extension,
 * lowercased, with every run of characters a label cannot hold (or that are awkward in one)
 * made a `-`; numbered (`-2`, `-3` ...) past the labels the project has.
 */
export function suggestFigureLabel(path: string, existing: ReadonlySet<string> = new Set()): string {
  const name = (path.split('/').pop() ?? '').replace(/\.[^.]*$/, '');
  const base = name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_.:-]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  const key = `fig:${base === '' ? 'figure' : base}`;
  if (!existing.has(key)) return key;
  for (let n = 2; ; n++) if (!existing.has(`${key}-${n}`)) return `${key}-${n}`;
}

/** The packages loaded by these texts (\usepackage, \RequirePackage), and graphicx where the class is beamer (which loads it). */
export function loadedPackages(texts: Iterable<string>): ReadonlySet<string> {
  const out = new Set<string>();
  for (const text of texts) {
    for (const name of scanLatex(text).packages) out.add(name);
    if (/\\documentclass\s*(\[[^\]]*\])?\s*\{\s*beamer\s*\}/.test(text)) out.add('graphicx');
  }
  return out;
}

/** The packages of `needs` that `loaded` lacks. */
export const missingPackages = (needs: readonly NeededPackage[], loaded: ReadonlySet<string>): NeededPackage[] => needs.filter((p) => !loaded.has(p));

const oneLine = (text: string): string => text.replace(/\r\n?|\n/g, ' ');

/** The line breaks that put a block on lines of its own. */
function edges(around: LineContext | undefined): { lead: string; trail: string } {
  if (!around) return { lead: '\n', trail: '\n' };
  return { lead: around.before.trim() === '' ? '' : '\n', trail: around.after.trim() === '' ? '' : '\n' };
}

function checkLabelAndCaption(caption: string, label: string, existing: ReadonlySet<string> | undefined): Refusal | null {
  const c = captionProblem(caption);
  if (c) return { field: 'caption', problem: c };
  const l = labelProblem(label, existing);
  if (l) return { field: 'label', problem: l };
  return null;
}

/** `width=0.8\textwidth`; `\textwidth` itself at 100%. */
const widthOption = (percent: number): string => (percent === MAX_WIDTH ? '\\textwidth' : `${percent / 100}\\textwidth`);

/**
 * A `figure` environment with `\centering`, `\includegraphics[width=…\textwidth]{path}`,
 * `\caption{…}` (always: empty, it receives the cursor) and `\label{…}` (when given). The
 * cursor goes into an empty caption, else after the figure.
 */
export function figureLatex(options: FigureOptions): Built {
  const path = figurePathProblem(options.path);
  if (path) return { refused: { field: 'path', problem: path } };
  if (!isFigureWidth(options.width)) return { refused: { field: 'width' } };
  const placement = PLACEMENTS.filter((p) => options.placement.includes(p)).join('');
  if (placement === '') return { refused: { field: 'placement' } };
  const caption = oneLine(options.caption).trim();
  const label = options.label.trim();
  const refused = checkLabelAndCaption(caption, label, options.existingLabels);
  if (refused) return { refused };

  const { lead, trail } = edges(options.around);
  const lines = [`\\begin{figure}[${placement}]`, '  \\centering', `  \\includegraphics[width=${widthOption(options.width)}]{${options.path}}`];
  const captionLine = lines.length;
  lines.push(`  \\caption{${caption}}`);
  if (label !== '') lines.push(`  \\label{${label}}`);
  lines.push('\\end{figure}');
  const text = lead + lines.join('\n') + trail;
  const cursorOffset = caption === '' ? lead.length + lines.slice(0, captionLine).join('\n').length + '\n  \\caption{'.length : text.length;
  return { text, cursorOffset, needs: ['graphicx'] };
}

/**
 * A `table` environment with `\centering`, the caption and label (when given) above the
 * table, and a `tabular` of empty `l` cells, one row per line with aligned `&`. Borders: none
 * (a `\hline` under a header), all (`|` between columns, `\hline` between rows, a double one
 * under a header) or booktabs (`\toprule`, `\midrule` under a header, `\bottomrule`). The
 * cursor goes into the first cell. Every table it writes is read by parseTabular.
 */
export function tableLatex(options: TableOptions): Built {
  if (!isTableSize(options.rows)) return { refused: { field: 'rows' } };
  if (!isTableSize(options.columns)) return { refused: { field: 'columns' } };
  const caption = oneLine(options.caption).trim();
  const label = options.label.trim();
  const refused = checkLabelAndCaption(caption, label, options.existingLabels);
  if (refused) return { refused };

  const { borders, rows, columns } = options;
  const header = options.header && rows > 1;
  const spec = borders === 'all' ? `|${Array.from({ length: columns }, () => 'l').join('|')}|` : 'l'.repeat(columns);
  const row = `    ${Array.from({ length: columns }, () => '').join(' & ')} \\\\`;
  const rule = (name: string) => `    ${name}`;

  const lines = ['\\begin{table}[htbp]', '  \\centering'];
  if (caption !== '') lines.push(`  \\caption{${caption}}`);
  if (label !== '') lines.push(`  \\label{${label}}`);
  lines.push(`  \\begin{tabular}{${spec}}`);
  if (borders === 'all') lines.push(rule('\\hline'));
  if (borders === 'booktabs') lines.push(rule('\\toprule'));
  const firstRow = lines.length;
  for (let r = 0; r < rows; r++) {
    lines.push(row);
    const last = r === rows - 1;
    if (borders === 'all') lines.push(rule(header && r === 0 ? '\\hline\\hline' : '\\hline'));
    else if (header && r === 0) lines.push(rule(borders === 'booktabs' ? '\\midrule' : '\\hline'));
    if (last && borders === 'booktabs') lines.push(rule('\\bottomrule'));
  }
  lines.push('  \\end{tabular}', '\\end{table}');

  const { lead, trail } = edges(options.around);
  const text = lead + lines.join('\n') + trail;
  const cursorOffset = lead.length + lines.slice(0, firstRow).join('\n').length + '\n    '.length;
  return { text, cursorOffset, needs: borders === 'booktabs' ? ['booktabs'] : [] };
}
