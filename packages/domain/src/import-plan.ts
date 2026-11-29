import { detectEngine, detectMainFile } from './detect';
import { InvalidPathError, isTextPath, normalizePath } from './paths';
import { decodeUtf8Strict } from './text';
import type { ImportPlan } from './types';

/** File names that operating systems leave behind; never part of a project. */
const JUNK_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

/** True for OS junk, and for anything inside a hidden folder (.git, our .project metadata ...). */
function isJunk(path: string): boolean {
  const segments = path.split('/');
  const name = segments.at(-1) ?? '';
  if (JUNK_NAMES.has(name.toLowerCase()) || name.startsWith('._')) return true;
  return segments.slice(0, -1).some((dir) => dir === '__MACOSX' || dir.startsWith('.'));
}

/**
 * Plans an import from zip entries: normalizes paths, drops junk, strips one
 * common top-level folder, and splits texts (text extension and valid UTF-8)
 * from binaries (everything else, bytes kept exactly). `skipped` lists the
 * entries left out, by their path as given.
 */
export function planImport(entries: readonly { path: string; bytes: Uint8Array }[]): ImportPlan {
  const skipped: string[] = [];
  const kept: { raw: string; path: string; bytes: Uint8Array }[] = [];
  for (const entry of entries) {
    let path: string;
    try {
      path = normalizePath(entry.path);
    } catch (e) {
      if (!(e instanceof InvalidPathError)) throw e;
      skipped.push(entry.path);
      continue;
    }
    if (isJunk(path)) skipped.push(entry.path);
    else kept.push({ raw: entry.path, path, bytes: entry.bytes });
  }

  const root = commonRoot(kept.map((k) => k.path));
  const texts = new Map<string, string>();
  const binaries = new Map<string, Uint8Array>();
  for (const { raw, path: full, bytes } of kept) {
    const path = root ? full.slice(root.length + 1) : full;
    if (texts.has(path) || binaries.has(path)) {
      skipped.push(raw);
      continue;
    }
    const text = isTextPath(path) ? decodeUtf8Strict(bytes) : null;
    if (text !== null) texts.set(path, text);
    else binaries.set(path, bytes.slice());
  }

  const mainFile = detectMainFile(texts);
  return { texts, binaries, mainFile, engine: detectEngine(texts, mainFile ?? ''), skipped };
}

/** The first folder every path sits in, or null. */
function commonRoot(paths: readonly string[]): string | null {
  let root: string | null = null;
  for (const path of paths) {
    const slash = path.indexOf('/');
    if (slash < 0) return null;
    const first = path.slice(0, slash);
    if (root === null) root = first;
    else if (root !== first) return null;
  }
  return root;
}
