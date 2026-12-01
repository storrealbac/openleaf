import type { EngineKind, TextEdit, TextEncoding, TextRange, TrackedChange } from '@core/domain';
import type { BibFormat } from '../../features/references/reference-source-port';
import type { SpellLanguage } from '../../features/spelling/spell-check-port';
export type { CutFrom, EditBefore, TextEdit, TextRange, TrackedChange, TrackOp } from '@core/domain';
/** A text file's `encoding` is how it is written out (compile, export); documents saved before encodings existed hold UTF-8. */
export type DocEntry = { kind: 'text'; encoding: TextEncoding } | { kind: 'binary'; hash: string; size: number };
/**
 * `spellLanguage` (M4f): the project's spell check language; null or absent: the language the app was opened in. Absent in a
 * project saved before M4f and in an adapter that does not store it yet: readers treat absent as null. Every copy of the
 * project shares it (it syncs like the other settings). A version does not differ by it alone and restoring a version leaves it.
 */
export interface ProjectSettings { name: string; mainFile: string; engine: EngineKind; spellLanguage?: SpellLanguage | null }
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
/*
 * Comments and track changes (M4b): DocumentReview, the review section of a
 * project document.
 *
 * Review data is not text: listFiles, readText, versions and export are
 * unchanged by it, and the document's onChange does not fire for a comment, a
 * thread change, the switch, record() or accept() (nothing to compile). It
 * fires for reject(), which changes the text. Every change through this
 * interface is a local change: onLocalUpdate passes it on, and another copy
 * gets it through applyUpdate or merge, which fire review.onChange.
 *
 * Anchors. A thread's range and a suggestion follow the text as people type
 * (relative positions in the Yjs adapter; see trackEdit in @core/domain for
 * exactly how). Text typed strictly inside a range belongs to it; text typed at
 * its start or end does not (an insertion grows only through record()). A
 * thread whose text is all deleted reads `range: null` (detached) and keeps its
 * quote; it reads attached again if the text comes back (a rejected deletion).
 * An insertion whose text is all deleted is not listed. Threads and suggestions
 * of a file follow it through a rename and go with it when it is removed.
 *
 * Limits, applied where data enters and again where it is read from another
 * copy: names (authors) MAX_NAME_LENGTH, comment texts MAX_COMMENT_LENGTH,
 * quotes MAX_QUOTE_LENGTH, a deletion's kept text MAX_DELETED_TEXT_LENGTH (from
 * @core/domain), each cut with cutText (never inside a surrogate pair). Stored
 * as given otherwise; shown as plain text only.
 *
 * Merging two copies:
 *   - two replies to one thread at once: both are there, in time order (`at`,
 *     then id);
 *   - one resolves while the other replies: resolved, with the reply;
 *   - concurrent setResolved: the later write wins;
 *   - one deletes a thread while the other replies: the thread is gone, reply
 *     included (a deletion is deliberate; in Yjs the reply goes into the deleted
 *     thread's subtree). The same for a message: a deletion beats an edit;
 *   - one deletes the last message (so the thread) while the other replies: as
 *     above, the thread is gone;
 *   - one accepts while the other rejects one suggestion: the suggestion is gone
 *     on both, and the rejection's text change stands (an accept changes no
 *     text), so the text ends the same on both sides: as rejected;
 *   - several reject one deletion, or deletions that hold the same characters: each
 *     character is back once, in its order, whatever part of it each copy had;
 *   - two delete the same characters and one of the deletions is rejected, before or
 *     after the other arrives: the characters are back, and the other deletion stays
 *     listed as it was made; accepting or rejecting it then changes no text;
 *   - one accepts or rejects a suggestion while its author adds to it on another
 *     copy (text in it or at its ends; characters removed next to a deletion): it
 *     is resolved as the reviewer's copy had it, and what that copy had not seen
 *     becomes a new suggestion of the author, made by the author's copy when it
 *     learns of it. The same for characters the author removes from their own
 *     insertion while it is accepted: a deletion. Not by a copy closed or reloaded
 *     before that, nor when the reviewer's copy is of a version that does not say
 *     what it had seen: then the added text stays in the text and the characters
 *     removed stay removed, with no suggestion (a version of the history has the
 *     text as it was). The in-memory adapter, which merges a file's text whole,
 *     does not do this, nor the next;
 *   - one types inside an insertion while its author types at its ends: each has
 *     their own text pending (the copies that typed see to it, as above);
 *   - one accepts or rejects an insertion while someone else types inside it: it is
 *     resolved whole, and only what they typed is pending;
 *   - the tracking switch: the later write wins.
 * Old documents have no review section: no threads, no suggestions, tracking off.
 */
export interface CommentMessage { id: string; author: string; at: number; text: string; edited: boolean }
export interface CommentThread {
  id: string; path: string;
  range: TextRange | null;          // null: the text it was on is gone
  quote: string;                    // the text it was started on, cut to 200 characters
  resolved: boolean;
  messages: readonly CommentMessage[];   // oldest first; never empty
}
export type FileTrackedChange = TrackedChange & { path: string };
export interface DocumentReview {
  threads(path?: string): readonly CommentThread[];            // in text order, detached ones last
  /** Throws for a path that is no text file, or a range that is empty or outside the text. */
  startThread(path: string, range: TextRange, author: string, at: number, text: string): CommentThread;
  reply(threadId: string, author: string, at: number, text: string): CommentMessage;
  editMessage(threadId: string, messageId: string, text: string): void;
  deleteMessage(threadId: string, messageId: string): void;     // the last message left: the thread goes too
  setResolved(threadId: string, resolved: boolean): void;
  deleteThread(threadId: string): void;
  isTracking(): boolean;
  setTracking(on: boolean): void;
  changes(path?: string): readonly FileTrackedChange[];         // in text order (by path, then position; deletions at one position in the order of their characters)
  /**
   * Records a local edit that the editor has just made to the text, with the rules of trackEdit. Does not change the text.
   * Records whatever the switch says (the caller, an editor binding, checks isTracking). `edit.before` must be read with
   * beforeEdit(changes(path), ...) before the edit was applied, whenever it removed text.
   */
  record(path: string, edit: TextEdit, author: string, at: number): void;
  /** A list: all of them in one change (one update for collaborators, one step for undo). */
  accept(changeId: string | readonly string[]): void;   // the suggestion goes; the text stays as it is
  reject(changeId: string | readonly string[]): void;   // an insertion's text is removed; a deletion's text is put back. Not recorded as a suggestion
  onChange(listener: (e: { paths: ReadonlySet<string> }) => void): () => void;   // threads, suggestions or the switch changed (paths: the files concerned; empty for the switch), here or from another copy. Not fired by ranges merely moving with the text: the document's onChange tells that
}
/*
 * File links (M4c): where a linked file comes from (a library or a collection
 * of a reference manager), at which version, and when and by whom it was last
 * refreshed. Shared with collaborators; the API key that fetched it never is.
 *
 * A link belongs to a file, not to a path: it follows a rename, goes when the
 * file is removed or replaced by a binary, and is not on a new file later
 * created at that path, nor on a file brought back from a version. It is not
 * content: listFiles, readText, fileIds, versions and export are unchanged by
 * it (a version recorded after a link change alone is the previous one), but
 * onChange reports the file's path. Two copies setting different links on one
 * file: the later write wins, whole (never a mix of fields); for writes neither
 * copy had seen, one of them, the same on both. Old documents have no links.
 *
 * Every link is text another device wrote: read back through readFileLink; one
 * that is not a link reads as none. Names and refreshedBy are cut to
 * MAX_LINK_TEXT_LENGTH; ids and the version are refused beyond it.
 */
export interface FileLink {
  provider: 'zotero';
  libraryId: string; libraryName: string;
  collectionId: string | null; collectionName: string | null;
  format: BibFormat;
  version: string; refreshedAt: number; refreshedBy: string;
}
export const MAX_LINK_TEXT_LENGTH = 200;

/** Cut to `max` UTF-16 code units, never inside a surrogate pair. */
function cutTo(value: string, max: number): string {
  if (value.length <= max) return value;
  const code = value.charCodeAt(max - 1);
  return value.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

/** A link as adapters store and read it: checked field by field, names cut; null for anything that is not a link. */
export function readFileLink(value: unknown): FileLink | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const id = (x: unknown): x is string => typeof x === 'string' && x !== '' && x.length <= MAX_LINK_TEXT_LENGTH;
  if (v.provider !== 'zotero' || !id(v.libraryId) || !id(v.version)) return null;
  if (v.format !== 'bibtex' && v.format !== 'biblatex') return null;
  if (typeof v.refreshedAt !== 'number' || !Number.isFinite(v.refreshedAt)) return null;
  if (typeof v.libraryName !== 'string' || typeof v.refreshedBy !== 'string') return null;
  if (v.collectionId !== null && !id(v.collectionId)) return null;
  if (v.collectionName !== null && typeof v.collectionName !== 'string') return null;
  return {
    provider: 'zotero',
    libraryId: v.libraryId,
    libraryName: cutTo(v.libraryName, MAX_LINK_TEXT_LENGTH),
    collectionId: v.collectionId,
    collectionName: v.collectionName === null ? null : cutTo(v.collectionName, MAX_LINK_TEXT_LENGTH),
    format: v.format,
    version: v.version,
    refreshedAt: v.refreshedAt,
    refreshedBy: cutTo(v.refreshedBy, MAX_LINK_TEXT_LENGTH),
  };
}

/** Whether two links say the same thing. */
export function sameFileLink(a: FileLink | null | undefined, b: FileLink | null | undefined): boolean {
  if (!a || !b) return (a ?? null) === (b ?? null);
  return (
    a.provider === b.provider && a.libraryId === b.libraryId && a.libraryName === b.libraryName && a.collectionId === b.collectionId &&
    a.collectionName === b.collectionName && a.format === b.format && a.version === b.version && a.refreshedAt === b.refreshedAt && a.refreshedBy === b.refreshedBy
  );
}

// Unknown ids throw, before anything changes (for a list too).
export interface ProjectDocument {
  readonly review: DocumentReview;
  /** M4c. The link of every linked file, by path (a copy). */
  fileLinks(): ReadonlyMap<string, FileLink>;
  /**
   * M4c. Sets (null: clears) the link of the text file at `path`. With `text`,
   * also makes the file hold exactly that text, as UTF-8 (creating it when
   * there is no file at `path`; replacing a text file's text by its smallest
   * replacement), in the same change: one onChange, one local update, one step
   * for collaborators. Throws, changing nothing, for a binary file, a path with
   * no file (without `text`), and a link readFileLink refuses. Changes and sends
   * nothing when the link and the text are already so.
   */
  setFileLink(path: string, link: FileLink | null, text?: string): void;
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
