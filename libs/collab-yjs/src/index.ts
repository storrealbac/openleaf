import type * as Y from 'yjs';
import type { ChatDocumentFactory, ProjectDocument, ProjectDocumentPort } from '@core/application';
import { YjsChatDocuments } from './chat';
import { YjsDocuments, YjsProjectDocument } from './document';

export { editorBinding, remoteCursorSource, reviewMarksSource } from './binding';
export type { EditorBindingOptions, RemoteCursor, RemoteCursorSource, ReviewMarksSource } from './binding';
export type { ReviewMark } from './review/review';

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

/** ChatDocumentFactory on Yjs (M4i): each chat a Y.Doc of its own, beside the project's. */
export function createYjsChats(): ChatDocumentFactory {
  return new YjsChatDocuments();
}
