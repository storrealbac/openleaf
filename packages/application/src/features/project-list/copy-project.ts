import type { ProjectStoragePorts as Ports } from '../../shared/project-storage/types';
import type { ProjectDocument } from '../../shared/ports/project-document';
import { storedProject } from '../../shared/project-storage/import-export';

/**
 * "Make a copy" (M4g, Overleaf's rules): a new project on this device built
 * from the files of `source` as an export sees them, and nothing else.
 *
 * Kept: every text file with its current text and encoding (readText: a
 * pending tracked insertion is in it, a pending tracked deletion is not, as in
 * an export), every binary file byte for byte, the main file, the engine, the
 * spell check language, and the file link of each linked reference file.
 *
 * Not kept: versions, comments and suggestions (the document is new, so it has
 * none, and tracking is off), the access list and sharing, the Drive link, the
 * device's compile choices (both false), and tags and flags (the new project
 * has a new key). The source is only read. Like createProject, the copy is
 * stored on this device only; it reaches Drive when the person saves it there.
 */
export async function copyProject(ports: Ports, source: ProjectDocument, blobs: ReadonlyMap<string, Uint8Array>, name: string): Promise<string> {
  const settings = source.getSettings();
  const doc = ports.documents.create({
    name,
    mainFile: settings.mainFile,
    engine: settings.engine,
    ...(settings.spellLanguage !== undefined && settings.spellLanguage !== null ? { spellLanguage: settings.spellLanguage } : {}),
  });
  try {
    const files = source.listFiles();
    const links = source.fileLinks();
    const kept = new Map<string, Uint8Array>();
    for (const path of [...files.keys()].sort()) {
      const entry = files.get(path);
      if (!entry) continue;
      if (entry.kind === 'text') {
        doc.createText(path, source.readText(path), entry.encoding);
        const link = links.get(path);
        if (link) doc.setFileLink(path, link);
      } else {
        const bytes = blobs.get(entry.hash);
        // As an export: a binary whose content this device does not hold cannot be copied.
        if (!bytes) throw new Error(`missing content for ${path} (${entry.hash})`);
        kept.set(entry.hash, bytes);
        doc.setBinary(path, entry.hash, entry.size);
      }
    }
    const id = ports.newId();
    await ports.store.save(storedProject(ports, id, doc, kept, new Map(), []));
    return id;
  } finally {
    doc.destroy();
  }
}
