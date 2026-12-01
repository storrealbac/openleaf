import { MAX_LABEL_KEY_LENGTH, scanLatex } from '@core/domain';

export type Placement = 'h' | 't' | 'b' | 'p';
export const PLACEMENTS: readonly Placement[] = ['h', 't', 'b', 'p'];

export const MIN_WIDTH = 25;
export const MAX_WIDTH = 100;
export const WIDTH_STEP = 5;
export const DEFAULT_WIDTH = 80;

export const MIN_TABLE_SIZE = 1;
export const MAX_TABLE_SIZE = 20;

export type Borders = 'none' | 'all' | 'booktabs';
export const BORDERS: readonly Borders[] = ['none', 'all', 'booktabs'];

export type NeededPackage = 'graphicx' | 'booktabs';

export interface Insertion {
  text: string;
  cursorOffset: number;
  needs: readonly NeededPackage[];
}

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
  path: string;
  width: number;
  caption: string;
  label: string;
  placement: readonly Placement[];
  existingLabels?: ReadonlySet<string>;
  around?: LineContext;
}

export interface TableOptions {
  rows: number;
  columns: number;
  header: boolean;
  borders: Borders;
  caption: string;
  label: string;
  existingLabels?: ReadonlySet<string>;
  around?: LineContext;
}

const FIGURE_FILE = /\.(png|jpe?g|pdf)$/i;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
// eslint-disable-next-line no-control-regex
const PATH_CHARACTERS = /[\\{}#%$&~^"\u0000-\u001f\u007f]/;
const LABEL_CHARACTERS = /[\\%#~^&$]/;

export function figurePathProblem(path: string): PathProblem | null {
  if (path === '') return 'empty';
  if (PATH_CHARACTERS.test(path)) return 'characters';
  if (path.startsWith('/') || SCHEME.test(path) || path.split('/').some((part) => part === '' || part === '.' || part === '..')) return 'outside';
  if (!FIGURE_FILE.test(path)) return 'notImage';
  return null;
}

export const isFigureFile = (path: string): boolean => figurePathProblem(path) === null;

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

export const isTableSize = (value: number): boolean => Number.isInteger(value) && value >= MIN_TABLE_SIZE && value <= MAX_TABLE_SIZE;

export const isFigureWidth = (value: number): boolean => Number.isInteger(value) && value >= MIN_WIDTH && value <= MAX_WIDTH;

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

export function loadedPackages(texts: Iterable<string>): ReadonlySet<string> {
  const out = new Set<string>();
  for (const text of texts) {
    for (const name of scanLatex(text).packages) out.add(name);
    if (/\\documentclass\s*(\[[^\]]*\])?\s*\{\s*beamer\s*\}/.test(text)) out.add('graphicx');
  }
  return out;
}

export const missingPackages = (needs: readonly NeededPackage[], loaded: ReadonlySet<string>): NeededPackage[] => needs.filter((p) => !loaded.has(p));

const oneLine = (text: string): string => text.replace(/\r\n?|\n/g, ' ');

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

const widthOption = (percent: number): string => (percent === MAX_WIDTH ? '\\textwidth' : `${percent / 100}\\textwidth`);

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
