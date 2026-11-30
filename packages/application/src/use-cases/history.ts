/*
 * Project history (M4a): ProjectSession.history, on top of the versions the
 * document already records (M2).
 *
 * Reading is open to everyone: list() reads only what listVersions gives (no
 * version's content), read() reads one version, changes() reads at most two
 * and matches files by id (VersionFile.id, fileIds), so a rename is one entry.
 *
 * Changing is for editors. A viewer gets ReadOnlyProjectError before anything
 * happens. Every restore first records a version of the project as it is
 * (createVersion with no label, so none when nothing changed since the last
 * one); that version is named BEFORE_RESTORE_LABEL when it has no name, so its
 * binary contents are kept (M2 keeps old binaries only for named versions) and
 * restoring it brings everything back. The restore itself is one change of the
 * document: collaborators receive it as an ordinary update, an editor's undo
 * reverts it, and the session saves, uploads and compiles after it as after
 * any edit (its onChange).
 *
 * Binary files. The session knows which contents it holds (hasBlob). A restore
 * leaves exactly as it is every binary file of the version whose content the
 * session lacks, together with whatever it would collide with (the file at its
 * path now, and the version's file at the path where the kept file is now), and
 * reports their paths. So the document never names a hash the session lacks.
 *
 * onChange fires when the list or a label changed: through this interface, the
 * session's own versions (automatic, named, at close), a collaborator's update
 * (the session calls check() after applying one) and a merge from Drive (after
 * a sync's merge). Typing never fires it. close() drops every listener.
 */
import { fileChanges, type FileChange, type FileState } from '@core/domain';
import type { ProjectHistory, ProjectRole } from '../index';
import type { ProjectDocument, VersionContent, VersionFile, VersionInfo } from '../ports/project-document';

/** What the editors-only members of ProjectHistory throw for a viewer. */
export class ReadOnlyProjectError extends Error {}

/**
 * The name given to the version a restore records first, when that version has
 * no name. Stored as this text in the document (shared with collaborators); a
 * view shows it translated when a version's label equals it.
 */
export const BEFORE_RESTORE_LABEL = 'Before restore';

/** What the history needs from the session that owns it. */
export interface HistoryHost {
  readonly document: ProjectDocument;
  role(): ProjectRole;
  /** Whether this session holds the content of a binary. */
  hasBlob(hash: string): boolean;
  /** Records a version now, with this session's author; saved and uploaded like any change. */
  recordVersion(label?: string): VersionInfo;
  /** A label changed through this interface: saved and uploaded like any change. */
  labelled(): void;
  /** Throws when the session is closed. */
  assertOpen(): void;
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const keyOf = (versions: readonly VersionInfo[]): string => JSON.stringify(versions.map((v) => [v.id, v.at, v.label, v.author]));

function versionState(v: VersionContent): FileState[] {
  return [...v.files].map(([path, f]) => ({ id: f.id, path, binary: f.kind === 'binary', content: f.kind === 'text' ? f.text : f.hash }));
}

export class SessionHistory implements ProjectHistory {
  private readonly listeners = new Set<() => void>();
  private listed: readonly VersionInfo[] = [];
  private listedKey: string | null = null;
  /** The list as listeners last heard of it. */
  private notifiedKey: string;
  private closed = false;

  constructor(private readonly host: HistoryHost) {
    this.notifiedKey = keyOf(host.document.listVersions());
  }

  list(): readonly VersionInfo[] {
    if (this.closed) return this.listed;
    const fresh = this.host.document.listVersions();
    const key = keyOf(fresh);
    if (key !== this.listedKey) {
      this.listedKey = key;
      this.listed = Object.freeze([...fresh].reverse());
    }
    return this.listed;
  }

  onChange(listener: () => void): () => void {
    if (!this.closed) this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  read(id: string): VersionContent {
    return this.host.document.readVersion(id);
  }

  changes(from: string | null, to: string | null): readonly FileChange[] {
    const before = from === null ? [] : versionState(this.read(from));
    const after = to === null ? this.currentState() : versionState(this.read(to));
    return fileChanges(before, after);
  }

  create(label: string): VersionInfo {
    this.editorsOnly();
    const v = this.host.recordVersion(label);
    this.check();
    return v;
  }

  label(id: string, label: string | null): void {
    this.editorsOnly();
    this.host.document.labelVersion(id, label);
    this.host.labelled();
    this.check();
  }

  restore(id: string): { skipped: readonly string[] } {
    this.editorsOnly();
    const version = this.read(id);
    const { keep, skipped } = this.plan(version);
    this.recordPresent();
    this.host.document.restoreVersion(id, keep);
    this.check();
    return { skipped };
  }

  restoreFile(id: string, path: string): { restored: boolean } {
    this.editorsOnly();
    const file = this.read(id).files.get(path);
    if (!file) throw new Error(`version ${id} has no file at ${path}`);
    if (this.lacks(path, file, this.host.document.fileIds())) return { restored: false };
    this.recordPresent();
    this.host.document.restoreVersionFile(id, path);
    this.check();
    return { restored: true };
  }

  /** Tells the listeners when the list or a label changed since they last heard; true when it did. */
  check(): boolean {
    if (this.closed) return false;
    const key = keyOf(this.host.document.listVersions());
    if (key === this.notifiedKey) return false;
    this.notifiedKey = key;
    for (const listener of [...this.listeners]) listener();
    return true;
  }

  close(): void {
    this.closed = true;
    this.listeners.clear();
  }

  private editorsOnly(): void {
    this.host.assertOpen();
    if (this.host.role() === 'viewer') throw new ReadOnlyProjectError('a viewer cannot name, create or restore versions');
  }

  /** The version of the present a restore records first, named so its binaries are kept. */
  private recordPresent(): void {
    const present = this.host.recordVersion();
    if (present.label !== null) return;
    this.host.document.labelVersion(present.id, BEFORE_RESTORE_LABEL);
    this.host.labelled();
  }

  private currentState(): FileState[] {
    const doc = this.host.document;
    const ids = doc.fileIds();
    return [...doc.listFiles()].map(([path, e]) => ({
      id: ids.get(path) ?? `path:${path}`,
      path,
      binary: e.kind === 'binary',
      content: e.kind === 'text' ? doc.readText(path) : e.hash,
    }));
  }

  /** A binary of a version whose content this session lacks, unless the document holds it there already. */
  private lacks(path: string, file: VersionFile, ids: ReadonlyMap<string, string>): boolean {
    if (file.kind !== 'binary' || this.host.hasBlob(file.hash)) return false;
    const now = this.host.document.listFiles().get(path);
    return !(ids.get(path) === file.id && now?.kind === 'binary' && now.hash === file.hash);
  }

  /** Whether the version's file at `path` is there now, as it was. */
  private unchanged(path: string, file: VersionFile, ids: ReadonlyMap<string, string>): boolean {
    const doc = this.host.document;
    const now = doc.listFiles().get(path);
    if (ids.get(path) !== file.id || !now || now.kind !== file.kind) return false;
    if (file.kind === 'binary') return now.kind === 'binary' && now.hash === file.hash && now.size === file.size;
    return now.kind === 'text' && now.encoding === file.encoding && doc.readText(path) === file.text;
  }

  /**
   * The file ids a restore of `version` leaves as they are, and the paths of
   * the version it does not restore. Starts from the binaries the session
   * lacks, then holds whatever each held file would collide with: the file at
   * its path now, and the version's file at the path where it is now.
   */
  private plan(version: VersionContent): { keep: ReadonlySet<string>; skipped: readonly string[] } {
    const ids = this.host.document.fileIds();
    const pathOf = new Map([...ids].map(([path, id]) => [id, path]));
    const keep = new Set<string>();
    const records = new Set<string>();
    const held = new Map<string, VersionFile>();
    const holdRecord = (id: string): void => {
      if (records.has(id)) return;
      records.add(id);
      keep.add(id);
      const path = pathOf.get(id);
      const there = path === undefined ? undefined : version.files.get(path);
      if (path !== undefined && there) holdEntry(path, there);
    };
    const holdEntry = (path: string, file: VersionFile): void => {
      if (held.has(path)) return;
      held.set(path, file);
      keep.add(file.id);
      if (pathOf.has(file.id)) holdRecord(file.id);
      const occupant = ids.get(path);
      if (occupant !== undefined) holdRecord(occupant);
    };
    for (const [path, file] of version.files) if (this.lacks(path, file, ids)) holdEntry(path, file);
    const skipped = [...held].filter(([path, file]) => !this.unchanged(path, file, ids)).map(([path]) => path);
    return { keep, skipped: skipped.sort(byCodeUnit) };
  }
}
