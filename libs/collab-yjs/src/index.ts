import type { ProjectDocument, ProjectDocumentPort } from '@core/application';
import type { Extension } from '@codemirror/state';

/** ProjectDocumentPort on one Y.Doc per project. Task 8 implements it. */
export function createYjsDocuments(): ProjectDocumentPort {
  throw new Error('not implemented');
}

/**
 * CodeMirror binding (y-codemirror.next) for one text file of a document made by
 * createYjsDocuments(). Throws when the document came from another adapter.
 */
export function editorBinding(document: ProjectDocument, path: string): Extension {
  void document;
  void path;
  throw new Error('not implemented');
}
