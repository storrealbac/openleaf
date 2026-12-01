import { encodeText, parseAccess, type ProjectAccess } from '@core/domain';
import type { ProjectFileContent, ProjectStoragePorts as Ports } from './types';
import type { ArchiveEntry } from '../ports/archive';
import type { ProjectDocument } from '../ports/project-document';

export class NotAProjectFileError extends Error {}
export class NewerFormatError extends Error {}

export const PROJECT_FILE_FORMAT = 1;
export const META_DIR = '.project/';
export const MANIFEST_PATH = `${META_DIR}manifest.json`;
export const DOCUMENT_PATH = `${META_DIR}document.bin`;
export const BLOBS_DIR = `${META_DIR}blobs/`;
export const ACCESS_PATH = `${META_DIR}access.json`;
export const CHAT_PATH = `${META_DIR}chat.bin`;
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

export function projectFileName(projectName: string): string {
  return `${projectName}${PROJECT_FILE_EXTENSION}`;
}

export async function encodeProjectFile(
  ports: Pick<Ports, 'archive' | 'documents'>,
  content: ProjectFileContent,
  savedAt: number,
): Promise<Uint8Array> {
  const doc = ports.documents.decode(content.state);
  try {
    const settings = doc.getSettings();
    const entries: ArchiveEntry[] = currentFileEntries(doc, content.blobs);
    const atPaths = new Set<string>();
    for (const [path, entry] of doc.listFiles()) if (entry.kind === 'binary' && !path.startsWith(META_DIR)) atPaths.add(entry.hash);
    const versionOnly = [...doc.referencedHashes()].filter((h) => !atPaths.has(h)).sort();
    for (const hash of versionOnly) {
      const bytes = content.blobs.get(hash);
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
      if (found) blobs.set(hash, found.slice());
    }
    const chat = byPath.get(CHAT_PATH)?.slice() ?? null;
    return { state: state.slice(), blobs, access, chat };
  } finally {
    doc.destroy();
  }
}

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
  return entries;
}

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
