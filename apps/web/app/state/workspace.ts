import { create } from 'zustand';

export type LogTab = 'diagnostics' | 'raw';

/** View state of the open workspace (one per page). Reset when a project opens. */
interface WorkspaceState {
  /** Text files with a mounted editor, in the order they were opened. */
  openFiles: readonly string[];
  /** The file shown in the editor pane (a text file or a binary preview), or null. */
  active: string | null;
  /** Folders created in the tree that hold no file yet (the document has no empty folders). */
  emptyFolders: readonly string[];
  /** Folders collapsed in the tree. */
  collapsed: readonly string[];
  logOpen: boolean;
  logTab: LogTab;
  paletteOpen: boolean;

  reset(active: string | null): void;
  open(path: string, isText: boolean): void;
  closeFile(path: string): void;
  renamed(from: string, to: string): void;
  removed(paths: ReadonlySet<string>): void;
  addEmptyFolder(path: string): void;
  dropEmptyFoldersWithin(paths: readonly string[]): void;
  toggleFolder(path: string): void;
  setLog(open: boolean, tab?: LogTab): void;
  setPalette(open: boolean): void;
}

const within = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);
const renamePath = (path: string, from: string, to: string) => (within(path, from) ? to + path.slice(from.length) : path);

export const useWorkspaceStore = create<WorkspaceState>()((set) => ({
  openFiles: [],
  active: null,
  emptyFolders: [],
  collapsed: [],
  logOpen: false,
  logTab: 'diagnostics',
  paletteOpen: false,

  reset(active) {
    set({ openFiles: active ? [active] : [], active, emptyFolders: [], collapsed: [], logOpen: false, logTab: 'diagnostics', paletteOpen: false });
  },
  open(path, isText) {
    set((s) => ({
      active: path,
      openFiles: isText && !s.openFiles.includes(path) ? [...s.openFiles, path] : s.openFiles,
    }));
  },
  closeFile(path) {
    set((s) => {
      const index = s.openFiles.indexOf(path);
      const openFiles = s.openFiles.filter((p) => p !== path);
      const active = s.active === path ? (openFiles[Math.min(index, openFiles.length - 1)] ?? null) : s.active;
      return { openFiles, active };
    });
  },
  renamed(from, to) {
    set((s) => ({
      openFiles: s.openFiles.map((p) => renamePath(p, from, to)),
      active: s.active === null ? null : renamePath(s.active, from, to),
      emptyFolders: s.emptyFolders.map((p) => renamePath(p, from, to)),
      collapsed: s.collapsed.map((p) => renamePath(p, from, to)),
    }));
  },
  removed(paths) {
    set((s) => {
      const openFiles = s.openFiles.filter((p) => !paths.has(p));
      const active = s.active !== null && paths.has(s.active) ? (openFiles[0] ?? null) : s.active;
      return { openFiles, active };
    });
  },
  addEmptyFolder(path) {
    set((s) => ({ emptyFolders: s.emptyFolders.includes(path) ? s.emptyFolders : [...s.emptyFolders, path] }));
  },
  dropEmptyFoldersWithin(paths) {
    set((s) => ({ emptyFolders: s.emptyFolders.filter((f) => !paths.some((p) => within(p, f) || within(f, p))) }));
  },
  toggleFolder(path) {
    set((s) => ({ collapsed: s.collapsed.includes(path) ? s.collapsed.filter((p) => p !== path) : [...s.collapsed, path] }));
  },
  setLog(open, tab) {
    set((s) => ({ logOpen: open, logTab: tab ?? s.logTab }));
  },
  setPalette(open) {
    set({ paletteOpen: open });
  },
}));
