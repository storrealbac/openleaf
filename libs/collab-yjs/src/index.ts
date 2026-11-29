import type * as Y from 'yjs';
import type { ProjectDocument, ProjectDocumentPort } from '@core/application';
import { YjsDocuments, YjsProjectDocument } from './document';

export { editorBinding } from './binding';

/** ProjectDocumentPort on one Y.Doc per project. */
export function createYjsDocuments(): ProjectDocumentPort {
  return new YjsDocuments();
}

/**
 * The Y.Doc behind a document made by createYjsDocuments(), for a sync transport
 * (later milestones) to apply and broadcast updates. Throws for any other document.
 */
export function yDocOf(document: ProjectDocument): Y.Doc {
  if (!(document instanceof YjsProjectDocument)) {
    throw new Error('yDocOf: this document was not created by @lib/collab-yjs createYjsDocuments()');
  }
  return document.ydoc;
}
