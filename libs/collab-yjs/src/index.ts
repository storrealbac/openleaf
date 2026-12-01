import type * as Y from 'yjs';
import type { ChatDocumentFactory, ProjectDocument, ProjectDocumentPort } from '@core/application';
import { YjsChatDocuments } from './chat';
import { YjsDocuments, YjsProjectDocument } from './document';

export { editorBinding, remoteCursorSource, reviewMarksSource } from './binding';
export type { EditorBindingOptions, RemoteCursor, RemoteCursorSource, ReviewMarksSource } from './binding';
export type { ReviewMark } from './review/review';

export function createYjsDocuments(): ProjectDocumentPort {
  return new YjsDocuments();
}

export function yDocOf(document: ProjectDocument): Y.Doc {
  if (!(document instanceof YjsProjectDocument)) {
    throw new Error('yDocOf: this document was not created by @lib/collab-yjs createYjsDocuments()');
  }
  return document.ydoc;
}

export function createYjsChats(): ChatDocumentFactory {
  return new YjsChatDocuments();
}
