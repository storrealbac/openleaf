import { create } from 'zustand';
import type { InsertCommand } from './commands';

/*
 * Which insert dialog is open (M4h, Task 8): asked for by the formatting toolbar and the command
 * palette, shown by the editor pane (which has the session, the shown file and its editor). One
 * per page, as the workspace's view state; the editor pane closes it when it goes.
 */

export type InsertDialogKind = 'figure' | 'table';

export const insertDialogOf = (c: InsertCommand): InsertDialogKind => (c === 'insertFigure' ? 'figure' : 'table');

interface InsertDialogState {
  open: InsertDialogKind | null;
  show(kind: InsertDialogKind): void;
  close(): void;
}

export const useInsertDialog = create<InsertDialogState>()((set) => ({
  open: null,
  show: (kind) => set({ open: kind }),
  close: () => set({ open: null }),
}));

/** Opens a dialog from outside React's tree (the command palette). */
export const showInsertDialog = (kind: InsertDialogKind): void => useInsertDialog.getState().show(kind);
