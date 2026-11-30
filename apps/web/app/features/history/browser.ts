// What the history view shows, kept apart from React so its cost can be counted
// (test/history.test.ts): which version is selected, what it is compared with,
// the files that changed between the two, and the two sides of one file.
//
// Cost (Review Focus 3): opening reads nothing but history.list(). Selecting a
// version asks history.changes() once, for that version and the one it is
// compared with (by default the version before it), and reads those two
// versions (history.read) for the first changed file's diff. Contents are
// cached by version id (a version's content never changes), so selecting
// another file of the same pair reads nothing more. Moving through the list by
// keyboard reads nothing: only a selection does.
//
// The project is live while the history is open. A comparison with the project
// as it is now is computed again shortly after the document changes (a
// collaborator's edit, a restore), so it never shows a past state as current.
// Comparisons between two versions are fixed and cached.
import type { DocEntry, ProjectDocument, ProjectHistory, VersionContent, VersionFile } from '@core/application';
import type { FileChange } from '@core/domain';

/** A point in the project's history: before anything, a version, or the project as it is now. */
export type Point = { kind: 'start' } | { kind: 'now' } | { kind: 'version'; id: string };
/** What a selected point is compared with: by default the version before it. */
export type Compare = { kind: 'previous' } | { kind: 'now' } | { kind: 'version'; id: string };

/** One side of a file in a comparison. */
export type FileSide = { kind: 'text'; path: string; text: string } | { kind: 'binary'; path: string; size: number };

export interface FileView {
  key: string;
  change: FileChange;
  /** Null when the file is not on that side (added, or removed). */
  before: FileSide | null;
  after: FileSide | null;
}

/** What the last action of the view did, said until the next selection or action. */
export type ActionResult =
  | { kind: 'restored'; version: string; skipped: readonly string[] }
  | { kind: 'file-restored'; version: string; path: string; restored: boolean };

export interface BrowserState {
  selected: Point | null;
  compare: Compare;
  /** The older side of the comparison, and the newer one. */
  from: Point;
  to: Point;
  changes: readonly FileChange[] | null;
  file: FileView | null;
  result: ActionResult | null;
}

/** What the browser needs of the document: the project as it is now. */
export type LiveFiles = Pick<ProjectDocument, 'listFiles' | 'readText' | 'onChange'>;

/** How long after the last change of the document a comparison with now is computed again. */
export const NOW_REFRESH_MS = 300;
const CONTENT_CACHE = 8;

const START: Point = { kind: 'start' };
const NONE: BrowserState = { selected: null, compare: { kind: 'previous' }, from: START, to: START, changes: null, file: null, result: null };

export const changeKey = (c: FileChange): string => `${c.kind}:${c.path}`;
const pointKey = (p: Point): string => (p.kind === 'version' ? `v:${p.id}` : p.kind);
const idOf = (p: Point): string | null => (p.kind === 'version' ? p.id : null);
export const samePoint = (a: Point | null, b: Point | null): boolean => a !== null && b !== null && pointKey(a) === pointKey(b);

/** The path a changed file has on the older side, or null when it is not there. */
export function beforePath(c: FileChange): string | null {
  if (c.kind === 'added') return null;
  return c.kind === 'renamed' ? c.from : c.path;
}

/** The path a changed file has on the newer side, or null when it is not there. */
export function afterPath(c: FileChange): string | null {
  return c.kind === 'removed' ? null : c.path;
}

export class HistoryBrowser {
  private state: BrowserState = NONE;
  private readonly listeners = new Set<() => void>();
  private readonly contents = new Map<string, VersionContent>();
  private readonly changeCache = new Map<string, readonly FileChange[]>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly offs: (() => void)[] = [];

  constructor(
    private readonly history: ProjectHistory,
    private readonly live: LiveFiles,
  ) {}

  getState = (): BrowserState => this.state;

  /**
   * The browser listens to the history and the document while it has a
   * listener (useSyncExternalStore subscribes and unsubscribes it), so it needs
   * no separate disposal and survives React's double effects in development.
   */
  subscribe = (listener: () => void): (() => void) => {
    if (this.listeners.size === 0) this.attach();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.detach();
    };
  };

  dispose(): void {
    this.listeners.clear();
    this.detach();
  }

  private attach(): void {
    this.offs.push(this.history.onChange(() => this.refresh(false)));
    this.offs.push(
      this.live.onChange((e) => {
        if (e.paths.size === 0) return;
        const s = this.state;
        if (s.selected === null || (s.to.kind !== 'now' && s.from.kind !== 'now')) return;
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          this.timer = null;
          this.refresh(true);
        }, NOW_REFRESH_MS);
      }),
    );
    // Whatever changed while nobody listened.
    this.refresh(true);
  }

  private detach(): void {
    for (const off of this.offs.splice(0)) off();
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Selects a version, or the project now, compared with what comes before it. Shows its first changed file. */
  select(point: Point): void {
    if (samePoint(point, this.state.selected) && this.state.compare.kind === 'previous') return;
    this.compute(point, { kind: 'previous' }, null, null);
  }

  /** Compares the selected point with another one (or again with the one before it). */
  compareWith(compare: Compare): void {
    const selected = this.state.selected;
    if (selected === null) return;
    this.compute(selected, compare, this.state.file?.key ?? null, this.state.result);
  }

  selectFile(key: string): void {
    const s = this.state;
    const change = s.changes?.find((c) => changeKey(c) === key);
    if (!change || s.file?.key === key) return;
    this.set({ ...s, file: this.fileView(change, s.from, s.to) });
  }

  /** A named version of the project now (editors only: throws ReadOnlyProjectError for a viewer). */
  create(name: string) {
    return this.history.create(name);
  }

  /** Names or renames a version; null removes the name. */
  rename(id: string, name: string | null): void {
    this.history.label(id, name);
  }

  restore(id: string): { skipped: readonly string[] } {
    const outcome = this.history.restore(id);
    this.refresh(true);
    this.set({ ...this.state, result: { kind: 'restored', version: id, skipped: outcome.skipped } });
    return outcome;
  }

  restoreFile(id: string, path: string): { restored: boolean } {
    const outcome = this.history.restoreFile(id, path);
    this.refresh(true);
    this.set({ ...this.state, result: { kind: 'file-restored', version: id, path, restored: outcome.restored } });
    return outcome;
  }

  dismissResult(): void {
    if (this.state.result !== null) this.set({ ...this.state, result: null });
  }

  /** The comparison again, after the list or the document changed; `fresh` recomputes a comparison with now. */
  private refresh(fresh: boolean): void {
    const s = this.state;
    if (s.selected === null) return;
    const { from, to } = this.resolve(s.selected, s.compare);
    const unchanged = samePoint(from, s.from) && samePoint(to, s.to);
    if (unchanged && !(fresh && to.kind === 'now')) return;
    this.compute(s.selected, s.compare, s.file?.key ?? null, s.result);
  }

  private compute(selected: Point, compare: Compare, fileKey: string | null, result: ActionResult | null): void {
    const { from, to } = this.resolve(selected, compare);
    const changes = this.changesBetween(from, to);
    const change = changes.find((c) => changeKey(c) === fileKey) ?? changes[0] ?? null;
    this.set({ selected, compare, from, to, changes, file: change ? this.fileView(change, from, to) : null, result });
  }

  /** The two sides, older first. A selected point is compared with the version before it unless told otherwise. */
  private resolve(selected: Point, compare: Compare): { from: Point; to: Point } {
    const list = this.history.list();
    const rank = (p: Point): number => {
      if (p.kind === 'now') return -1;
      if (p.kind === 'start') return list.length;
      const i = list.findIndex((v) => v.id === p.id);
      return i < 0 ? list.length : i;
    };
    const previous = (p: Point): Point => {
      const next = list[rank(p) + 1];
      return next ? { kind: 'version', id: next.id } : START;
    };
    let other: Point = compare.kind === 'previous' ? previous(selected) : compare;
    if (samePoint(other, selected)) other = previous(selected);
    return rank(other) > rank(selected) ? { from: other, to: selected } : { from: selected, to: other };
  }

  private changesBetween(from: Point, to: Point): readonly FileChange[] {
    const key = `${pointKey(from)}>${pointKey(to)}`;
    const fixed = from.kind !== 'now' && to.kind !== 'now';
    const cached = fixed ? this.changeCache.get(key) : undefined;
    if (cached) return cached;
    const changes = this.history.changes(idOf(from), idOf(to));
    if (fixed) this.changeCache.set(key, changes);
    return changes;
  }

  private fileView(change: FileChange, from: Point, to: Point): FileView {
    const b = beforePath(change);
    const a = afterPath(change);
    return { key: changeKey(change), change, before: b === null ? null : this.side(from, b), after: a === null ? null : this.side(to, a) };
  }

  private side(point: Point, path: string): FileSide | null {
    if (point.kind === 'start') return null;
    if (point.kind === 'now') {
      const entry: DocEntry | undefined = this.live.listFiles().get(path);
      if (!entry) return null;
      return entry.kind === 'binary' ? { kind: 'binary', path, size: entry.size } : { kind: 'text', path, text: this.live.readText(path) };
    }
    const file: VersionFile | undefined = this.content(point.id).files.get(path);
    if (!file) return null;
    return file.kind === 'binary' ? { kind: 'binary', path, size: file.size } : { kind: 'text', path, text: file.text };
  }

  private content(id: string): VersionContent {
    const hit = this.contents.get(id);
    if (hit) {
      // Most recently used last.
      this.contents.delete(id);
      this.contents.set(id, hit);
      return hit;
    }
    const content = this.history.read(id);
    this.contents.set(id, content);
    while (this.contents.size > CONTENT_CACHE) {
      const oldest = this.contents.keys().next().value;
      if (oldest === undefined) break;
      this.contents.delete(oldest);
    }
    return content;
  }

  private set(next: BrowserState): void {
    this.state = next;
    for (const l of [...this.listeners]) l();
  }
}

/** How many versions the list shows per page: the rest waits behind "Show older versions". */
export const PAGE_SIZE = 50;

/** A version's name as typed: trimmed and cut to `max` characters (whole code points); empty means no name. */
export function cleanName(input: string, max: number): string | null {
  const trimmed = Array.from(input.trim()).slice(0, max).join('').trim();
  return trimmed === '' ? null : trimmed;
}

export const MAX_VERSION_NAME_LENGTH = 100;
