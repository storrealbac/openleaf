import { fileChanges, type FileChange, type FileState } from '@core/domain';
import type { ProjectHistory } from './api';
import type { ProjectRole } from '../../shared/roles';
import type { ProjectDocument, VersionContent, VersionFile, VersionInfo } from '../../shared/ports/project-document';
import { ReadOnlyProjectError } from '../../shared/errors';

export const BEFORE_RESTORE_LABEL = 'Before restore';

export interface HistoryHost {
  readonly document: ProjectDocument;
  role(): ProjectRole;
  hasBlob(hash: string): boolean;
  recordVersion(label?: string): VersionInfo;
  labelled(): void;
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

  private lacks(path: string, file: VersionFile, ids: ReadonlyMap<string, string>): boolean {
    if (file.kind !== 'binary' || this.host.hasBlob(file.hash)) return false;
    const now = this.host.document.listFiles().get(path);
    return !(ids.get(path) === file.id && now?.kind === 'binary' && now.hash === file.hash);
  }

  private unchanged(path: string, file: VersionFile, ids: ReadonlyMap<string, string>): boolean {
    const doc = this.host.document;
    const now = doc.listFiles().get(path);
    if (ids.get(path) !== file.id || !now || now.kind !== file.kind) return false;
    if (file.kind === 'binary') return now.kind === 'binary' && now.hash === file.hash && now.size === file.size;
    return now.kind === 'text' && now.encoding === file.encoding && doc.readText(path) === file.text;
  }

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
