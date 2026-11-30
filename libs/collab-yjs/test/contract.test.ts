import { chatDocumentContract, projectDocumentContract, type EditText } from '@core/application/testing';
import { YjsChatDocuments } from '../src/chat';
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

projectDocumentContract(() => createYjsDocuments(), { editText });

// M4i: the chat, a Y.Doc of its own.
chatDocumentContract(() => new YjsChatDocuments());
