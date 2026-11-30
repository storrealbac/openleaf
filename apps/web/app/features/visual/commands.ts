import { formatKeyCollisions, formatKeys, type FormatCommand } from '@lib/editor';
import type { KeyBindingsChoice } from '../editor-aids/settings';
import { isLatexPath } from '../spelling/language';

/*
 * The formatting toolbar's commands (M4h), in the order they are drawn, with the key each has and
 * which fold first into the "More formatting" menu when the toolbar is narrow.
 */

export type FormatToolbarCommand = 'bold' | 'italic' | 'itemize' | 'enumerate' | 'indent' | 'outdent' | 'inlineMath' | 'displayMath' | 'link' | 'cite' | 'ref';
/** The buttons that open a dialog (Task 8) instead of formatting: insert-dialog.ts. */
export type InsertCommand = 'insertFigure' | 'insertTable';
export type ToolbarCommand = FormatToolbarCommand | InsertCommand;

export const INSERT_COMMANDS: readonly InsertCommand[] = ['insertFigure', 'insertTable'];
export const isInsertCommand = (c: ToolbarCommand): c is InsertCommand => c === 'insertFigure' || c === 'insertTable';
export type HeadingLevel = 'text' | 'section' | 'subsection' | 'subsubsection' | 'paragraph';

export const HEADING_LEVELS: readonly HeadingLevel[] = ['text', 'section', 'subsection', 'subsubsection', 'paragraph'];

/** The groups as drawn (a divider between groups). */
export const TOOLBAR_GROUPS: readonly (readonly ToolbarCommand[])[] = [
  ['bold', 'italic'],
  ['itemize', 'enumerate', 'indent', 'outdent'],
  ['inlineMath', 'displayMath'],
  ['link', 'cite', 'ref'],
  ['insertFigure', 'insertTable'],
];

/** The commands in the order they fold into the menu: the insert dialogs, then the least used first. Bold and italic fold last. */
export const FOLD_ORDER: readonly ToolbarCommand[] = ['insertTable', 'insertFigure', 'outdent', 'indent', 'ref', 'cite', 'link', 'displayMath', 'enumerate', 'itemize', 'inlineMath', 'italic', 'bold'];

/** One button and the gap after it (size-7 plus gap-0.5), a divider with its margins, the bar's padding: in CSS pixels. */
const ITEM_PX = 30;
const DIVIDER_PX = 9;
const PADDING_PX = 8;

/**
 * How many commands are drawn as buttons in `width` pixels, the heading select taking
 * `headingWidth`: the rest fold into the "More formatting" menu, least used first (FOLD_ORDER).
 */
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

/** Whether a file is edited visually: LaTeX files only (not .bib, not text). */
export const canBeVisual = (path: string): boolean => isLatexPath(path);

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** A key's hint for a toolbar command: what it shows, and its aria-keyshortcuts when the key always works. */
export interface KeyHint {
  /** "Ctrl+B" (Cmd on macOS). */
  label: string;
  /** For aria-keyshortcuts: absent when the key works only in some of the mode's states. */
  aria?: string;
  /** Vim: the key formats in insert mode only (in normal and visual mode it is Vim's). */
  insertOnly: boolean;
}

/**
 * The truth about a command's key in the chosen key-binding mode (formatKeyCollisions): Mod-b and
 * Mod-i format in the standard mode; in Vim only in insert mode; in Emacs Ctrl-b moves back a
 * character (no key to show), Ctrl-i formats. On macOS Mod is Cmd, which neither mode binds.
 */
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

/** The format keys a mode keeps for itself (for the settings dialog's list); none on macOS. */
export function formatCollisionsOf(mode: KeyBindingsChoice, mac = isMac): readonly ('bold' | 'italic')[] {
  if (mac) return [];
  return (['bold', 'italic'] as const).filter((c) => formatKeyCollisions[mode].includes(formatKeys[c]));
}
