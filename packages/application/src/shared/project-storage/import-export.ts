import { encodeText, latexmkrcFor, planImport } from '@core/domain';
import type { ProjectStoragePorts as Ports } from './types';
import type { ArchiveEntry } from '../ports/archive';
import type { ProjectDocument } from '../ports/project-document';
import type { StoredProject } from '../ports/project-store';

const encoder = new TextEncoder();

/**
 * How many times a writer of a stored project (a session, a rename, the last sync after close) merges and saves
 * again when another writer saved in between (the store's write counter moved), before it gives up for now.
 */
export const MAX_SAVE_ROUNDS = 5;

/** Names a project may already use for its latexmk configuration. */
const LATEXMKRC_NAMES = ['latexmkrc', '.latexmkrc'];

/**
 * Imports a zip as a new stored project: planImport decides texts, binaries,
 * main file and engine; binaries are stored by their SHA-256.
 */
export async function importZip(
  ports: Ports,
  name: string,
  zip: Uint8Array,
): Promise<{ id: string; skipped: readonly string[] }> {
  const entries = await ports.archive.unzip(zip);
  const plan = planImport(entries);
  // An empty main file means "none found"; the compile loop then detects again.
  const doc = ports.documents.create({ name, mainFile: plan.mainFile ?? '', engine: plan.engine });
  try {
    const blobs = new Map<string, Uint8Array>();
    for (const path of [...plan.texts.keys()].sort()) doc.createText(path, plan.texts.get(path) ?? '', plan.encodings.get(path) ?? 'utf-8');
    for (const path of [...plan.binaries.keys()].sort()) {
      const bytes = plan.binaries.get(path) ?? new Uint8Array();
      const hash = await ports.crypto.sha256Hex(bytes);
      blobs.set(hash, bytes);
      doc.setBinary(path, hash, bytes.length);
    }
    const id = ports.newId();
    await ports.store.save(storedProject(ports, id, doc, blobs, new Map(), []));
    return { id, skipped: plan.skipped };
  } finally {
    doc.destroy();
  }
}

/**
 * The project's files as zip entries: texts in their own encoding (a
 * character the encoding cannot hold becomes "?", which the compile reports),
 * binaries byte for byte,
 * plus a `latexmkrc` naming the engine when it is not pdfLaTeX and the project
 * has none, so Overleaf compiles it the same way.
 */
export function exportEntries(doc: ProjectDocument, blobs: ReadonlyMap<string, Uint8Array>): ArchiveEntry[] {
  const files = doc.listFiles();
  const entries: ArchiveEntry[] = [];
  for (const path of [...files.keys()].sort()) {
    const entry = files.get(path);
    if (!entry) continue;
    if (entry.kind === 'text') {
      entries.push({ path, bytes: encodeText(doc.readText(path), entry.encoding).bytes });
    } else {
      const bytes = blobs.get(entry.hash);
      if (!bytes) throw new Error(`missing content for ${path} (${entry.hash})`);
      entries.push({ path, bytes });
    }
  }
  const rc = latexmkrcFor(doc.getSettings().engine);
  if (rc !== null && !LATEXMKRC_NAMES.some((n) => files.has(n))) {
    entries.push({ path: 'latexmkrc', bytes: encoder.encode(rc) });
  }
  return entries;
}

/**
 * Blobs the document still points at, through a current file or a labelled
 * version (`referencedHashes()`); others are dropped on save.
 */
export function referencedBlobs(doc: ProjectDocument, blobs: ReadonlyMap<string, Uint8Array>): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  for (const hash of doc.referencedHashes()) {
    const bytes = blobs.get(hash);
    if (bytes) out.set(hash, bytes);
  }
  return out;
}

export function storedProject(
  ports: Pick<Ports, 'now'>,
  id: string,
  doc: ProjectDocument,
  blobs: ReadonlyMap<string, Uint8Array>,
  aux: ReadonlyMap<string, Uint8Array>,
  prefetch: readonly string[],
  remote: StoredProject['remote'] = null,
  access: StoredProject['access'] = null,
  compile: StoredProject['compile'] = { stopOnFirstError: false, draft: false },
  chat: Uint8Array | null = null,
  linkChosenAt = 0,
): StoredProject {
  const state = doc.encode();
  const kept = referencedBlobs(doc, blobs);
  let sizeBytes = state.length;
  for (const b of kept.values()) sizeBytes += b.length;
  for (const b of aux.values()) sizeBytes += b.length;
  if (chat) sizeBytes += chat.length;
  return {
    meta: { id, name: doc.getSettings().name, updatedAt: ports.now(), sizeBytes, remoteId: remote?.remoteId ?? null },
    state,
    blobs: kept,
    aux: new Map(aux),
    prefetch: [...prefetch],
    remote: remote ? { ...remote } : null,
    access: access ? { ...access, editors: access.editors.map((e) => ({ ...e })), removed: access.removed.map((r) => ({ ...r })) } : null,
    compile: { stopOnFirstError: compile.stopOnFirstError, draft: compile.draft },
    // M4i: the chat part (counted in sizeBytes: the device holds it).
    chat: chat ? chat.slice() : null,
    ...(linkChosenAt > 0 ? { linkChosenAt } : {}),
  };
}
