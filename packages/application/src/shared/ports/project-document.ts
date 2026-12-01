import type { EngineKind, TextEdit, TextEncoding, TextRange, TrackedChange } from '@core/domain';
import type { BibFormat } from '../../features/references/reference-source-port';
import type { SpellLanguage } from '../../features/spelling/spell-check-port';
export type { CutFrom, EditBefore, TextEdit, TextRange, TrackedChange, TrackOp } from '@core/domain';
export type DocEntry = { kind: 'text'; encoding: TextEncoding } | { kind: 'binary'; hash: string; size: number };
export interface ProjectSettings { name: string; mainFile: string; engine: EngineKind; spellLanguage?: SpellLanguage | null }
export interface VersionInfo { id: string; at: number; label: string | null; author: string | null }
export type VersionFile =
  | { kind: 'text'; id: string; text: string; encoding: TextEncoding }
  | { kind: 'binary'; id: string; hash: string; size: number };
export const MAX_AUTHOR_LENGTH = 200;
export function cutAuthor(author: unknown): string | null {
  if (typeof author !== 'string') return null;
  if (author.length <= MAX_AUTHOR_LENGTH) return author;
  const end = MAX_AUTHOR_LENGTH;
  const code = author.charCodeAt(end - 1);
  return author.slice(0, code >= 0xd800 && code <= 0xdbff ? end - 1 : end);
}
export interface VersionContent { settings: ProjectSettings; files: ReadonlyMap<string, VersionFile> }
export class DifferentProjectError extends Error {}
export interface PresenceUser { name: string; color: string }
export interface PresencePeer { id: string; user: PresenceUser; path: string | null }
export interface DocumentPresence {
  readonly id: string;
  setUser(user: PresenceUser | null): void;
  onLocalUpdate(listener: (bytes: Uint8Array) => void): () => void;
  snapshot(): Uint8Array | null;
  applyRemote(bytes: Uint8Array): void;
  peers(): readonly PresencePeer[];
  onPeers(listener: (peers: readonly PresencePeer[]) => void): () => void;
}
export interface CommentMessage { id: string; author: string; at: number; text: string; edited: boolean }
export interface CommentThread {
  id: string; path: string;
  range: TextRange | null;
  quote: string;
  resolved: boolean;
  messages: readonly CommentMessage[];
}
export type FileTrackedChange = TrackedChange & { path: string };
export interface DocumentReview {
  threads(path?: string): readonly CommentThread[];
  startThread(path: string, range: TextRange, author: string, at: number, text: string): CommentThread;
  reply(threadId: string, author: string, at: number, text: string): CommentMessage;
  editMessage(threadId: string, messageId: string, text: string): void;
  deleteMessage(threadId: string, messageId: string): void;
  setResolved(threadId: string, resolved: boolean): void;
  deleteThread(threadId: string): void;
  isTracking(): boolean;
  setTracking(on: boolean): void;
  changes(path?: string): readonly FileTrackedChange[];
  record(path: string, edit: TextEdit, author: string, at: number): void;
  accept(changeId: string | readonly string[]): void;
  reject(changeId: string | readonly string[]): void;
  onChange(listener: (e: { paths: ReadonlySet<string> }) => void): () => void;
}
export interface FileLink {
  provider: 'zotero';
  libraryId: string; libraryName: string;
  collectionId: string | null; collectionName: string | null;
  format: BibFormat;
  version: string; refreshedAt: number; refreshedBy: string;
}
export const MAX_LINK_TEXT_LENGTH = 200;

function cutTo(value: string, max: number): string {
  if (value.length <= max) return value;
  const code = value.charCodeAt(max - 1);
  return value.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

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

export function sameFileLink(a: FileLink | null | undefined, b: FileLink | null | undefined): boolean {
  if (!a || !b) return (a ?? null) === (b ?? null);
  return (
    a.provider === b.provider && a.libraryId === b.libraryId && a.libraryName === b.libraryName && a.collectionId === b.collectionId &&
    a.collectionName === b.collectionName && a.format === b.format && a.version === b.version && a.refreshedAt === b.refreshedAt && a.refreshedBy === b.refreshedBy
  );
}

export interface ProjectDocument {
  readonly review: DocumentReview;
  fileLinks(): ReadonlyMap<string, FileLink>;
  setFileLink(path: string, link: FileLink | null, text?: string): void;
  listFiles(): ReadonlyMap<string, DocEntry>;
  readText(path: string): string;
  createText(path: string, text: string, encoding?: TextEncoding): void;
  setBinary(path: string, hash: string, size: number): void;
  rename(from: string, to: string): void;
  remove(path: string): void;
  getSettings(): ProjectSettings;
  setSettings(patch: Partial<ProjectSettings>): void;
  onChange(listener: (e: { paths: ReadonlySet<string>; settings: boolean }) => void): () => void;
  encode(): Uint8Array;
  destroy(): void;
  listVersions(): readonly VersionInfo[];
  createVersion(at: number, label?: string, author?: string): VersionInfo;
  labelVersion(id: string, label: string | null): void;
  readVersion(id: string): VersionContent;
  restoreVersion(id: string, keep?: ReadonlySet<string>): void;
  restoreVersionFile(id: string, path: string): void;
  fileIds(): ReadonlyMap<string, string>;
  merge(state: Uint8Array): void;
  referencedHashes(): ReadonlySet<string>;
  onLocalUpdate(listener: (update: Uint8Array) => void): () => void;
  applyUpdate(update: Uint8Array): void;
  stateVector(): Uint8Array;
  updateSince(vector: Uint8Array): Uint8Array;
  lacks(vector: Uint8Array): boolean;
  readonly presence: DocumentPresence;
}
export interface ProjectDocumentPort {
  create(settings: ProjectSettings): ProjectDocument;
  decode(state: Uint8Array): ProjectDocument;
}
