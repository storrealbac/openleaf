/*
 * The project index (M4e): ProjectSession.index, on top of the document and
 * the session's references. Every label of the project's LaTeX files (with
 * what it points at), every bibliography entry, every file; read from memory
 * by completion, never parsed on a keystroke.
 *
 * Which files: every text file is scanned with scanLatex (@core/domain) but
 * `.bib` files, which are the references' (citations() is their entries(),
 * parsed there once, never here). Binary files are listed by files() and never
 * read. Files are known by their file id, so a rename moves a file's labels to
 * its new path at once, without a scan.
 *
 * The first build is off the path that opens the editor: the constructor only
 * lists the files. Then tasks queued with `schedule` (a 0 ms timer in the
 * session) scan files in path order, at least one file and about
 * INDEX_SLICE_CHARS characters per task, so the page can paint and take input
 * between them; a last task reads the references' entries, so the first
 * citations() does not parse on its caller's path. Then ready() turns true and
 * onChange fires once. Until then the lists hold what is known so far.
 *
 * Staying current. The document's onChange (an edit here, a collaborator's
 * update through the room, a merge from Drive, a restore: all reach the
 * document the same way) is the one trigger:
 *   - files that came, went, were renamed or changed kind change files() and
 *     labels() at once, and onChange fires at once;
 *   - a text file named by the change is scanned INDEX_DEBOUNCE_MS after the
 *     last change to it (a timer of its own: typing in one file never scans
 *     another), and only when its text differs from the text last scanned (a
 *     rename or a merge that brought nothing new for it scans nothing);
 *     onChange fires when what the scan found differs from before.
 * The references' onChange (a `.bib` file or a link changed, here, from a
 * collaborator or from Drive) is heard the same way: INDEX_DEBOUNCE_MS after the
 * last one, the entries are read (in that timer, not on a caller's path) and
 * onChange fires.
 *
 * Every list is the same array while nothing changed. close() stops every task
 * and timer, drops the listeners, and leaves empty lists.
 */
import { scanLatex, type BibEntry, type FileScan } from '@core/domain';
import type { IndexedLabel, ProjectIndex } from './api';
import type { ProjectReferences } from '../references/api';
import type { ProjectDocument } from '../../shared/ports/project-document';

/** The pause in the edits to a file after which it is scanned again. */
export const INDEX_DEBOUNCE_MS = 300;
/** Characters scanned per task of the first build: a few milliseconds on a laptop. */
export const INDEX_SLICE_CHARS = 100_000;

export interface IndexHost {
  readonly document: ProjectDocument;
  readonly references: Pick<ProjectReferences, 'entries' | 'onChange'>;
  /** Runs a task later, after the page could paint. */
  schedule(task: () => void): void;
}

type Timer = ReturnType<typeof setTimeout>;
type Entry = BibEntry & { path: string };
type IndexedFile = { path: string; kind: 'text' | 'binary' };

interface FileRecord {
  path: string;
  kind: 'text' | 'binary';
  /** What the last scan found, and the text it read; null before the first scan. */
  scan: FileScan | null;
  text: string | null;
  /** The scan's labels with this path, until a rename or a new scan. */
  indexed: readonly IndexedLabel[] | null;
  scans: number;
}

const isBib = (path: string): boolean => /\.bib$/i.test(path);
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const scannable = (r: FileRecord): boolean => r.kind === 'text' && !isBib(r.path);
const NONE: readonly never[] = Object.freeze([]);

function sameLabels(a: FileScan, b: FileScan): boolean {
  if (a.labels.length !== b.labels.length) return false;
  for (let i = 0; i < a.labels.length; i++) {
    const x = a.labels[i];
    const y = b.labels[i];
    if (!x || !y || x.key !== y.key || x.line !== y.line || x.context !== y.context) return false;
  }
  return true;
}

export class SessionIndex implements ProjectIndex {
  /** By file id. */
  private readonly records = new Map<string, FileRecord>();
  private readonly timers = new Map<string, Timer>();
  private bibTimer: Timer | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: (() => void)[] = [];
  /** File ids the first build still has to scan, in path order. */
  private queue: string[] = [];
  private built = false;
  private closed = false;
  private labelList: readonly IndexedLabel[] | null = null;
  private duplicates: readonly string[] | null = null;
  private fileList: readonly IndexedFile[] | null = null;

  constructor(private readonly host: IndexHost) {
    this.reconcile();
    this.queue = [...this.records].filter(([, r]) => scannable(r)).sort(([, a], [, b]) => byCodeUnit(a.path, b.path)).map(([id]) => id);
    this.unsubscribe.push(
      host.document.onChange((e) => {
        if (e.paths.size > 0) this.changed(e.paths);
      }),
      host.references.onChange(() => this.referencesChanged()),
    );
    host.schedule(() => this.buildStep());
  }

  ready(): boolean {
    return this.built;
  }

  onChange(listener: () => void): () => void {
    if (!this.closed) this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  labels(): readonly IndexedLabel[] {
    if (this.closed) return NONE;
    if (this.labelList) return this.labelList;
    const out: IndexedLabel[] = [];
    for (const r of [...this.records.values()].sort((a, b) => byCodeUnit(a.path, b.path))) {
      if (!r.scan || !scannable(r)) continue;
      r.indexed ??= Object.freeze(r.scan.labels.map((l) => Object.freeze({ ...l, path: r.path })));
      out.push(...r.indexed);
    }
    this.labelList = Object.freeze(out);
    return this.labelList;
  }

  duplicateLabels(): readonly string[] {
    if (this.closed) return NONE;
    if (this.duplicates) return this.duplicates;
    const seen = new Map<string, number>();
    for (const l of this.labels()) seen.set(l.key, (seen.get(l.key) ?? 0) + 1);
    this.duplicates = Object.freeze([...seen].filter(([, n]) => n > 1).map(([k]) => k));
    return this.duplicates;
  }

  citations(): readonly Entry[] {
    return this.closed ? NONE : this.host.references.entries();
  }

  files(): readonly IndexedFile[] {
    if (this.closed) return NONE;
    this.fileList ??= Object.freeze(
      [...this.records.values()].map((r) => Object.freeze({ path: r.path, kind: r.kind })).sort((a, b) => byCodeUnit(a.path, b.path)),
    );
    return this.fileList;
  }

  /** Scans so far by current path: for tests and diagnostics, not part of ProjectIndex. */
  scanCounts(): ReadonlyMap<string, number> {
    return new Map([...this.records.values()].filter((r) => r.scans > 0).map((r) => [r.path, r.scans]));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    if (this.bibTimer !== null) clearTimeout(this.bibTimer);
    this.bibTimer = null;
    for (const off of this.unsubscribe) off();
    this.unsubscribe.length = 0;
    this.listeners.clear();
    this.records.clear();
    this.queue = [];
    this.labelList = null;
    this.duplicates = null;
    this.fileList = null;
  }

  // --- the first build ---

  private buildStep(): void {
    if (this.closed) return;
    let budget = INDEX_SLICE_CHARS;
    while (budget > 0 && this.queue.length > 0) {
      const id = this.queue.shift() ?? '';
      const r = this.records.get(id);
      // Gone, renamed to .bib, made binary, or already scanned after an edit: nothing to do.
      if (!r || !scannable(r) || r.scan) continue;
      const text = this.read(r);
      if (text === null) continue;
      budget -= text.length;
      this.scanInto(r, text);
    }
    if (this.queue.length > 0) {
      this.host.schedule(() => this.buildStep());
      return;
    }
    this.host.schedule(() => {
      if (this.closed) return;
      this.host.references.entries();
      this.built = true;
      this.notify();
    });
  }

  // --- changes ---

  /** Makes the records match the document's files: new ones added, renames followed by file id, removed ones dropped. `changed`: files() changed. */
  private reconcile(): { changed: boolean; ids: ReadonlyMap<string, string> } {
    const doc = this.host.document;
    const ids = doc.fileIds();
    let changed = false;
    const seen = new Set<string>();
    for (const [path, entry] of doc.listFiles()) {
      const id = ids.get(path) ?? `path:${path}`;
      seen.add(id);
      const r = this.records.get(id);
      if (!r) {
        this.records.set(id, { path, kind: entry.kind, scan: null, text: null, indexed: null, scans: 0 });
        changed = true;
        continue;
      }
      if (r.path !== path) {
        r.path = path;
        r.indexed = null;
        changed = true;
      }
      if (r.kind !== entry.kind) {
        r.kind = entry.kind;
        r.scan = null;
        r.text = null;
        r.indexed = null;
        changed = true;
      }
      if (!scannable(r) && r.scan) {
        // Renamed to .bib: its labels go; renamed back, it is scanned again.
        r.scan = null;
        r.text = null;
        r.indexed = null;
      }
    }
    for (const id of [...this.records.keys()]) {
      if (seen.has(id)) continue;
      this.records.delete(id);
      this.cancel(id);
      changed = true;
    }
    return { changed, ids };
  }

  private changed(paths: ReadonlySet<string>): void {
    if (this.closed) return;
    const { changed: structural, ids } = this.reconcile();
    for (const path of paths) {
      const id = ids.get(path) ?? `path:${path}`;
      const r = this.records.get(id);
      if (!r) continue;
      if (scannable(r)) this.later(id);
      else this.cancel(id);
    }
    if (structural) {
      this.invalidate();
      this.notify();
    }
  }

  /** Scans the file INDEX_DEBOUNCE_MS after the last change to it. */
  private later(id: string): void {
    this.cancel(id);
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        if (this.closed) return;
        const r = this.records.get(id);
        if (!r || !scannable(r)) return;
        const text = this.read(r);
        if (text === null || text === r.text) return;
        if (this.scanInto(r, text)) this.notify();
      }, INDEX_DEBOUNCE_MS),
    );
  }

  private cancel(id: string): void {
    const t = this.timers.get(id);
    if (t !== undefined) clearTimeout(t);
    this.timers.delete(id);
  }

  private referencesChanged(): void {
    if (this.closed) return;
    if (this.bibTimer !== null) clearTimeout(this.bibTimer);
    this.bibTimer = setTimeout(() => {
      this.bibTimer = null;
      if (this.closed) return;
      this.host.references.entries();
      this.notify();
    }, INDEX_DEBOUNCE_MS);
  }

  // --- scanning ---

  private read(r: FileRecord): string | null {
    try {
      return this.host.document.readText(r.path);
    } catch {
      return null;
    }
  }

  /** Scans the text into the record; true when its labels changed. */
  private scanInto(r: FileRecord, text: string): boolean {
    r.scans++;
    const scan = scanLatex(text);
    const before = r.scan;
    r.text = text;
    r.scan = scan;
    if (before ? sameLabels(before, scan) : scan.labels.length === 0) return false;
    r.indexed = null;
    this.labelList = null;
    this.duplicates = null;
    return true;
  }

  private invalidate(): void {
    this.labelList = null;
    this.duplicates = null;
    this.fileList = null;
  }

  private notify(): void {
    if (this.closed) return;
    for (const listener of [...this.listeners]) listener();
  }
}
