import { formatKeyCollisions, formatKeys, type FormatCommand } from '@lib/editor';
import type { KeyBindingsChoice } from '../editor-aids/settings';
import { isLatexPath } from '../spelling/language';

export type FormatToolbarCommand = 'bold' | 'italic' | 'itemize' | 'enumerate' | 'indent' | 'outdent' | 'inlineMath' | 'displayMath' | 'link' | 'cite' | 'ref';
export type InsertCommand = 'insertFigure' | 'insertTable';
export type ToolbarCommand = FormatToolbarCommand | InsertCommand;

export const isInsertCommand = (c: ToolbarCommand): c is InsertCommand => c === 'insertFigure' || c === 'insertTable';
export type HeadingLevel = 'text' | 'section' | 'subsection' | 'subsubsection' | 'paragraph';

export const HEADING_LEVELS: readonly HeadingLevel[] = ['text', 'section', 'subsection', 'subsubsection', 'paragraph'];

export const TOOLBAR_GROUPS: readonly (readonly ToolbarCommand[])[] = [
  ['bold', 'italic'],
  ['itemize', 'enumerate', 'indent', 'outdent'],
  ['inlineMath', 'displayMath'],
  ['link', 'cite', 'ref'],
  ['insertFigure', 'insertTable'],
];

export const FOLD_ORDER: readonly ToolbarCommand[] = ['insertTable', 'insertFigure', 'outdent', 'indent', 'ref', 'cite', 'link', 'displayMath', 'enumerate', 'itemize', 'inlineMath', 'italic', 'bold'];

const ITEM_PX = 30;
const DIVIDER_PX = 9;
const PADDING_PX = 8;

export function visibleCount(width: number, headingWidth: number): number {
  const total = FOLD_ORDER.length;
  for (let shown = total; shown >= 0; shown--) {
    const folded = new Set(FOLD_ORDER.slice(0, total - shown));
    const groups = TOOLBAR_GROUPS.filter((g) => g.some((c) => !folded.has(c))).length;
    const need = PADDING_PX + headingWidth + groups * DIVIDER_PX + shown * ITEM_PX + (shown < total ? ITEM_PX + DIVIDER_PX : 0);
    if (need <= width) return shown;
  }
  return 0;
}

export function commandOf(c: FormatToolbarCommand): FormatCommand {
  switch (c) {
    case 'bold':
    case 'italic':
    case 'indent':
    case 'outdent':
    case 'link':
    case 'cite':
    case 'ref':
      return { kind: c };
    case 'itemize':
    case 'enumerate':
      return { kind: 'list', list: c };
    case 'inlineMath':
      return { kind: 'math', display: false };
    case 'displayMath':
      return { kind: 'math', display: true };
  }
}

export const canBeVisual = (path: string): boolean => isLatexPath(path);

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export interface KeyHint {
  label: string;
  aria?: string;
  insertOnly: boolean;
}

export function keyHintFor(command: ToolbarCommand, mode: KeyBindingsChoice, mac = isMac): KeyHint | null {
  if (command !== 'bold' && command !== 'italic') return null;
  const key = formatKeys[command];
  const letter = key.slice(-1).toUpperCase();
  const label = `${mac ? 'Cmd' : 'Ctrl'}+${letter}`;
  const aria = `${mac ? 'Meta' : 'Control'}+${letter}`;
  const collides = !mac && formatKeyCollisions[mode].includes(key);
  if (!collides) return { label, aria, insertOnly: false };
  if (mode === 'vim') return { label, insertOnly: true };
  return null;
}

export function formatCollisionsOf(mode: KeyBindingsChoice, mac = isMac): readonly ('bold' | 'italic')[] {
  if (mac) return [];
  return (['bold', 'italic'] as const).filter((c) => formatKeyCollisions[mode].includes(formatKeys[c]));
}
