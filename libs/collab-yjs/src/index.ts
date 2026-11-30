import type * as Y from 'yjs';
import type { ProjectDocument, ProjectDocumentPort } from '@core/application';
import { YjsDocuments, YjsProjectDocument } from './document';

export { editorBinding, remoteCursorSource } from './binding';
export type { RemoteCursor, RemoteCursorSource } from './binding';

/** ProjectDocumentPort on one Y.Doc per project. */
export function createYjsDocuments(): ProjectDocumentPort {
  return new YjsDocuments();
}

/**
 * The Y.Doc behind a document made by createYjsDocuments(), for tests and tools
 * that need Yjs itself. A live room uses the port's own onLocalUpdate,
 * applyUpdate, stateVector, updateSince and presence instead. Throws for any
 * other document.
 */
export function yDocOf(document: ProjectDocument): Y.Doc {
  if (!(document instanceof YjsProjectDocument)) {
    throw new Error('yDocOf: this document was not created by @lib/collab-yjs createYjsDocuments()');
  }
  return document.ydoc;
}
