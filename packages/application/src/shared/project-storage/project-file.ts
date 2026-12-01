import { encodeText, parseAccess, type ProjectAccess } from '@core/domain';
import type { ProjectFileContent, ProjectStoragePorts as Ports } from './types';
import type { ArchiveEntry } from '../ports/archive';
import type { ProjectDocument } from '../ports/project-document';

/*
 * The project file, format 1 (see the M2 plan, "Contracts"). A zip holding every
 * current file at its own path, `.project/manifest.json`, `.project/document.bin`
 * (the authority) and `.project/blobs/<sha256>` for binaries only a labelled
 * version still uses, and `.project/access.json` (the access list of M3b) when
 * sharing is on, and (M4i) `.project/chat.bin`, the chat, when there is one.
 */

/** The zip is not one of our project files (no `.project/document.bin`, or it does not decode). */
export class NotAProjectFileError extends Error {}
/** The manifest's `format` is above the one this code reads. */
export class NewerFormatError extends Error {}

/** The format this code writes and the highest it reads. */
export const PROJECT_FILE_FORMAT = 1;
/** The folder of the file's own data. A project file at a path under it is kept only in the document. */
export const META_DIR = '.project/';
export const MANIFEST_PATH = `${META_DIR}manifest.json`;
export const DOCUMENT_PATH = `${META_DIR}document.bin`;
export const BLOBS_DIR = `${META_DIR}blobs/`;
/** The project's access list (room, room key, editors' keys). Absent when sharing is off. */
export const ACCESS_PATH = `${META_DIR}access.json`;
/**
 * The chat (M4i): ChatDocument.encode(), or a part this version could not read,
 * written back byte for byte. Absent when the project never had one. The
 * reader does not interpret it (the session does, with its ChatDocumentFactory),
 * and like every `.project/` entry it is never a project file. Before M4i the
 * reader ignored every `.project/` entry it did not know, and the next save
 * dropped it; it still does for any other unknown entry.
 */
export const CHAT_PATH = `${META_DIR}chat.bin`;
/** The extension of the remote file's name. */
export const PROJECT_FILE_EXTENSION = '.texproj';

export interface ProjectManifest {
  format: number;
  name: string;
  mainFile: string;
  engine: string;
  savedAt: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The remote file's name for a project. */
export function projectFileName(projectName: string): string {
  return `${projectName}${PROJECT_FILE_EXTENSION}`;
}

/**
 * The project file of a document state and its blobs. Every current file is
 * written at its path (texts in their own encoding), so the zip opens as an
 * ordinary project; a binary only a labelled version still uses goes under
 * `.project/blobs/`. A blob in `content.blobs` that nothing references is left
 * out. Throws when a current binary's content is missing.
 */
export async function encodeProjectFile(
  ports: Pick<Ports, 'archive' | 'documents'>,
  content: ProjectFileContent,
  savedAt: number,
): Promise<Uint8Array> {
  const doc = ports.documents.decode(content.state);
  try {
    const settings = doc.getSettings();
    const entries: ArchiveEntry[] = currentFileEntries(doc, content.blobs);
    // Hashes whose content is already in the zip at a file's own path.
    const atPaths = new Set<string>();
    for (const [path, entry] of doc.listFiles()) if (entry.kind === 'binary' && !path.startsWith(META_DIR)) atPaths.add(entry.hash);
    const versionOnly = [...doc.referencedHashes()].filter((h) => !atPaths.has(h)).sort();
    for (const hash of versionOnly) {
      const bytes = content.blobs.get(hash);
      // A labelled version's binary this device never had: the version keeps its hash, the content is lost already.
      if (bytes) entries.push({ path: `${BLOBS_DIR}${hash}`, bytes });
    }
    const manifest: ProjectManifest = {
      format: PROJECT_FILE_FORMAT,
      name: settings.name,
      mainFile: settings.mainFile,
      engine: settings.engine,
      savedAt,
    };
    entries.push({ path: MANIFEST_PATH, bytes: encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`) });
    if (content.access) entries.push({ path: ACCESS_PATH, bytes: encoder.encode(`${JSON.stringify(content.access, null, 2)}\n`) });
    if (content.chat) entries.push({ path: CHAT_PATH, bytes: content.chat });
    entries.push({ path: DOCUMENT_PATH, bytes: content.state });
    return await ports.archive.zip(entries);
  } finally {
    doc.destroy();
  }
}

/**
 * The document state and blobs of a project file: exactly the blobs the
 * document references (its current binaries and those of labelled versions).
 * Refuses a zip that is not a project file with NotAProjectFileError, and one
 * written by a newer format with NewerFormatError.
 */
export async function decodeProjectFile(
  ports: Pick<Ports, 'archive' | 'documents'>,
  bytes: Uint8Array,
): Promise<ProjectFileContent> {
  let entries: ArchiveEntry[];
  try {
    entries = await ports.archive.unzip(bytes);
  } catch (error) {
    throw new NotAProjectFileError(`not a zip archive: ${messageOf(error)}`);
  }
  const byPath = new Map(entries.map((e) => [e.path, e.bytes]));
  const state = byPath.get(DOCUMENT_PATH);
  if (!state) throw new NotAProjectFileError(`no ${DOCUMENT_PATH} in the archive`);

  // The format is checked before the state is read: a newer format may hold a state this code cannot decode.
  const manifestBytes = byPath.get(MANIFEST_PATH);
  if (!manifestBytes) throw new NotAProjectFileError(`no ${MANIFEST_PATH} in the archive`);
  const format = readFormat(manifestBytes);
  if (format > PROJECT_FILE_FORMAT) {
    throw new NewerFormatError(`the project file has format ${format}; this version reads format ${PROJECT_FILE_FORMAT} and older`);
  }

  const accessBytes = byPath.get(ACCESS_PATH);
  const access = accessBytes ? readAccess(accessBytes) : null;

  let doc: ProjectDocument;
  try {
    doc = ports.documents.decode(state);
  } catch (error) {
    throw new NotAProjectFileError(`${DOCUMENT_PATH} does not decode: ${messageOf(error)}`);
  }
  try {
    const blobs = new Map<string, Uint8Array>();
    const files = doc.listFiles();
    // Current binaries are read from their own path; a stored blob of the same hash serves too.
    for (const [path, entry] of files) {
      if (entry.kind !== 'binary' || blobs.has(entry.hash)) continue;
      const atPath = path.startsWith(META_DIR) ? undefined : byPath.get(path);
      const found = atPath && atPath.length === entry.size ? atPath : byPath.get(`${BLOBS_DIR}${entry.hash}`);
      if (!found) throw new NotAProjectFileError(`the content of ${path} is missing from the archive`);
      blobs.set(entry.hash, found.slice());
    }
    for (const hash of doc.referencedHashes()) {
      if (blobs.has(hash)) continue;
      const found = byPath.get(`${BLOBS_DIR}${hash}`);
      // Only a labelled version uses it; the version still lists the file, its content was never saved.
      if (found) blobs.set(hash, found.slice());
    }
    // The chat part as it is: readable or not, the session decides (a file from before M4i has none: null).
    const chat = byPath.get(CHAT_PATH)?.slice() ?? null;
    return { state: state.slice(), blobs, access, chat };
  } finally {
    doc.destroy();
  }
}

/** The current files at their own paths, texts in their encoding. A path under `.project/` is left out. */
function currentFileEntries(doc: ProjectDocument, blobs: ReadonlyMap<string, Uint8Array>): ArchiveEntry[] {
  const files = doc.listFiles();
  const entries: ArchiveEntry[] = [];
  for (const path of [...files.keys()].sort()) {
    const entry = files.get(path);
    if (!entry || path.startsWith(META_DIR)) continue;
    if (entry.kind === 'text') {
      entries.push({ path, bytes: encodeText(doc.readText(path), entry.encoding).bytes });
    } else {
      const bytes = blobs.get(entry.hash);
      if (!bytes) throw new Error(`missing content for ${path} (${entry.hash})`);
      entries.push({ path, bytes });
    }
  }
  // Exactly the project's files: no latexmkrc is added (exportZip adds one); the engine is in the manifest and the document.
  return entries;
}

/** The manifest's format number; NotAProjectFileError for a manifest that is not one. */
function readFormat(bytes: Uint8Array): number {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch (error) {
    throw new NotAProjectFileError(`${MANIFEST_PATH} is not JSON: ${messageOf(error)}`);
  }
  const format = typeof parsed === 'object' && parsed !== null && 'format' in parsed ? parsed.format : undefined;
  if (typeof format !== 'number' || !Number.isInteger(format) || format < 1) {
    throw new NotAProjectFileError(`${MANIFEST_PATH} has no valid format number`);
  }
  return format;
}

/** The access list; NotAProjectFileError for one that is not valid (parseAccess is strict). */
function readAccess(bytes: Uint8Array): ProjectAccess {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch (error) {
    throw new NotAProjectFileError(`${ACCESS_PATH} is not JSON: ${messageOf(error)}`);
  }
  const access = parseAccess(parsed);
  if (!access) throw new NotAProjectFileError(`${ACCESS_PATH} is not a valid access list`);
  return access;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
