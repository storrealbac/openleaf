import type { EngineKind, TextEncoding } from '@core/domain';
/** A text file's `encoding` is how it is written out (compile, export); documents saved before encodings existed hold UTF-8. */
export type DocEntry = { kind: 'text'; encoding: TextEncoding } | { kind: 'binary'; hash: string; size: number };
export interface ProjectSettings { name: string; mainFile: string; engine: EngineKind }
export interface VersionInfo { id: string; at: number; label: string | null; author: string | null }   // author: the name its recorder gave; null for versions recorded before this plan
/**
 * `id` stays the same for one file across renames, so a rename can be told from
 * a removal and an addition. A version recorded before file ids existed (none in
 * the Yjs adapter, whose versions always listed record ids) reads with an id
 * derived from the path, so its files match by path.
 */
export type VersionFile =
  | { kind: 'text'; id: string; text: string; encoding: TextEncoding }
  | { kind: 'binary'; id: string; hash: string; size: number };
/** An author is cut to this many UTF-16 code units (never inside a surrogate pair), on write and on read: it is text another device wrote. */
export const MAX_AUTHOR_LENGTH = 200;
/** An author as adapters store and read it: a string cut to MAX_AUTHOR_LENGTH, or null for anything else (absent, not a string). */
export function cutAuthor(author: unknown): string | null {
  if (typeof author !== 'string') return null;
  if (author.length <= MAX_AUTHOR_LENGTH) return author;
  const end = MAX_AUTHOR_LENGTH;
  const code = author.charCodeAt(end - 1);
  // A high surrogate as the last kept unit would be half of a pair.
  return author.slice(0, code >= 0xd800 && code <= 0xdbff ? end - 1 : end);
}
export interface VersionContent { settings: ProjectSettings; files: ReadonlyMap<string, VersionFile> }
export class DifferentProjectError extends Error {}
export interface PresenceUser { name: string; color: string }
export interface PresencePeer { id: string; user: PresenceUser; path: string | null }   // path: the file their cursor is in
export interface DocumentPresence {
  readonly id: string;                                               // this copy's presence id
  setUser(user: PresenceUser | null): void;                          // null: not shown to others
  onLocalUpdate(listener: (bytes: Uint8Array) => void): () => void;  // this copy's user and cursor changes
  snapshot(): Uint8Array | null;                                     // this copy's presence in full, for a newcomer; null with no user
  applyRemote(bytes: Uint8Array): void;                              // malformed bytes are ignored
  peers(): readonly PresencePeer[];                                  // the others; one that sent nothing for 30 s is gone
  onPeers(listener: (peers: readonly PresencePeer[]) => void): () => void;
}
export interface ProjectDocument {
  listFiles(): ReadonlyMap<string, DocEntry>;
  readText(path: string): string;
  /** Creates the file, or replaces its text and encoding. `encoding` defaults to 'utf-8'. */
  createText(path: string, text: string, encoding?: TextEncoding): void;
  setBinary(path: string, hash: string, size: number): void;
  rename(from: string, to: string): void;    // a file, or a folder prefix
  remove(path: string): void;                // a file, or a folder prefix
  getSettings(): ProjectSettings;
  setSettings(patch: Partial<ProjectSettings>): void;
  onChange(listener: (e: { paths: ReadonlySet<string>; settings: boolean }) => void): () => void;
  encode(): Uint8Array;
  destroy(): void;
  listVersions(): readonly VersionInfo[];                  // oldest first; reads no version's content
  createVersion(at: number, label?: string, author?: string): VersionInfo;  // records the current state. With no label and no change since the last version, returns that version (with its own author)
  labelVersion(id: string, label: string | null): void;
  readVersion(id: string): VersionContent;
  /**
   * Makes files and settings equal to that version, as new changes, in one
   * change. `keep`: file ids left exactly as they are now. A file now holding
   * one of them is not touched (not moved, edited or removed), and a file of
   * the version with one of them is not restored (nor recreated when it is gone).
   */
  restoreVersion(id: string, keep?: ReadonlySet<string>): void;
  restoreVersionFile(id: string, path: string): void;   // makes that one file equal to its state in the version, as new changes; recreates it if it was removed. Throws if the version has no such path
  // restoreVersionFile, further: one change. The file moves back to `path` when
  // it was renamed since, and onChange then names both paths. When another file
  // holds `path` now, the restored file takes the path and that other file is
  // removed (the session records a version first, so it can be brought back).
  // Other files, the settings and the versions are untouched.
  /** Every current file's id, by path: the id a version recorded now would give it (VersionFile.id). */
  fileIds(): ReadonlyMap<string, string>;
  merge(state: Uint8Array): void;                          // merges another encoded state of the same project and fires onChange. Throws DifferentProjectError otherwise
  referencedHashes(): ReadonlySet<string>;                 // binary hashes used by the current files or by any labelled version
  onLocalUpdate(listener: (update: Uint8Array) => void): () => void;   // changes made on this copy (this interface, a bound editor, restoreVersion). Not fired by applyUpdate or merge
  applyUpdate(update: Uint8Array): void;      // from another copy. Safe to repeat and in any order. Fires onChange before it returns. Throws on bytes that are not an update
  stateVector(): Uint8Array;                  // what this copy holds
  updateSince(vector: Uint8Array): Uint8Array;  // what a copy with that vector lacks
  lacks(vector: Uint8Array): boolean;         // true when a copy with that vector holds something this copy does not
  readonly presence: DocumentPresence;
}
export interface ProjectDocumentPort {
  create(settings: ProjectSettings): ProjectDocument;
  decode(state: Uint8Array): ProjectDocument;
}
