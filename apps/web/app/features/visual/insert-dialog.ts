import type { DocEntry, ProjectDocument } from '@core/application';
import { create } from 'zustand';
import { canBeVisual, type InsertCommand } from './commands';

export type InsertDialogKind = 'figure' | 'table';

export const insertDialogOf = (c: InsertCommand): InsertDialogKind => (c === 'insertFigure' ? 'figure' : 'table');

export interface ShownFile {
  id: string;
  editable: boolean;
}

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
  show(kind: InsertDialogKind): void;
  close(): void;
  fileShown(file: ShownFile | null): void;
}

export const useInsertDialog = create<InsertDialogState>()((set) => ({
  open: null,
  shown: null,
  show: (kind) => set((s) => (s.shown?.editable ? { open: { kind, file: s.shown.id } } : {})),
  close: () => set({ open: null }),
  fileShown: (file) => set((s) => ({ shown: file, open: s.open && s.open.file === file?.id ? s.open : null })),
}));

export const dialogOver = ({ open }: Pick<InsertDialogState, 'open'>, file: ShownFile | null): InsertDialogKind | null =>
  open !== null && open.file === file?.id ? open.kind : null;

export const showInsertDialog = (kind: InsertDialogKind): void => useInsertDialog.getState().show(kind);
