import type { ProjectStoragePorts as Ports } from '../../shared/project-storage/types';
import type { ProjectDocument } from '../../shared/ports/project-document';
import { storedProject } from '../../shared/project-storage/import-export';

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
