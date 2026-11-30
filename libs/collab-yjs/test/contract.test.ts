import { PROJECT_DOCUMENT_REVIEW_CASES, projectDocumentContract, type EditText } from '@core/application/testing';
import { YjsProjectDocument } from '../src/document';
import { createYjsDocuments } from '../src/index';

/** A local edit of part of a text, as a bound editor makes one (one transaction on the Y.Text). */
const editText: EditText = (doc, path, from, removedLength, inserted) => {
  if (!(doc instanceof YjsProjectDocument)) throw new Error('not a collab-yjs document');
  const { text } = doc.textAt(path);
  doc.ydoc.transact(() => {
    if (removedLength > 0) text.delete(from, removedLength);
    if (inserted.length > 0) text.insert(from, inserted);
  });
};

// M4b Task 2 implements the review section; its cases fail until then. The two
// that pass on the stub (an empty review, and a startThread that throws) are run as usual.
const PASS_ON_STUB = new Set([
  'review: a new document has no threads, no suggestions, and tracking off',
  'review: startThread throws for an empty or outside range and for a path that is no text file, changing nothing',
]);

projectDocumentContract(() => createYjsDocuments(), {
  editText,
  expectedFailures: PROJECT_DOCUMENT_REVIEW_CASES.filter((name) => !PASS_ON_STUB.has(name)),
});
