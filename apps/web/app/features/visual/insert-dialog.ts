import type { DocEntry, ProjectDocument } from '@core/application';
import { create } from 'zustand';
import { canBeVisual, type InsertCommand } from './commands';

/*
 * Which insert dialog is open: asked for by the formatting toolbar and the command
 * palette, shown by the editor pane (which has the session, the shown file and its editor). One
 * per page, as the workspace's view state; the editor pane closes it when it goes.
 *
 * A dialog belongs to the file it was opened in. It stays while that file is shown, also while the
 * file cannot be edited (what was typed in it is kept, and nothing is inserted then), and closes for
 * good when another file is shown or the file goes: it never comes back by itself.
 */

export type InsertDialogKind = 'figure' | 'table';

export const insertDialogOf = (c: InsertCommand): InsertDialogKind => (c === 'insertFigure' ? 'figure' : 'table');

/** The LaTeX file the editor pane shows: the id of its record, and whether this user may write in it now. */
export interface ShownFile {
  id: string;
  editable: boolean;
}

/** The file an insert dialog inserts into, as the editor pane draws it; null when the shown file is not LaTeX, or gone. */
export function shownFileOf(
  document: ProjectDocument,
  files: ReadonlyMap<string, DocEntry>,
  active: string | null,
  opts: { readOnly: boolean; linked: boolean },
): ShownFile | null {
  if (active === null || files.get(active)?.kind !== 'text' || !canBeVisual(active)) return null;
  const id = document.fileIds().get(active);
  return id === undefined ? null : { id, editable: !opts.readOnly && !opts.linked };
}

interface InsertDialogState {
  open: { kind: InsertDialogKind; file: string } | null;
  shown: ShownFile | null;
  /** Opens a dialog in the shown file; nothing when that file cannot be edited. */
  show(kind: InsertDialogKind): void;
  close(): void;
  /** The editor pane shows this file now. */
  fileShown(file: ShownFile | null): void;
}

export const useInsertDialog = create<InsertDialogState>()((set) => ({
  open: null,
  shown: null,
  show: (kind) => set((s) => (s.shown?.editable ? { open: { kind, file: s.shown.id } } : {})),
  close: () => set({ open: null }),
  fileShown: (file) => set((s) => ({ shown: file, open: s.open && s.open.file === file?.id ? s.open : null })),
}));

/** The dialog the editor pane draws while it shows `file`. */
export const dialogOver = ({ open }: Pick<InsertDialogState, 'open'>, file: ShownFile | null): InsertDialogKind | null =>
  open !== null && open.file === file?.id ? open.kind : null;

/** Opens a dialog from outside React's tree (the command palette). */
export const showInsertDialog = (kind: InsertDialogKind): void => useInsertDialog.getState().show(kind);
