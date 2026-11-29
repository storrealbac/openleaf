import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { projectDocumentContract } from '@core/application/testing';
import { createYjsDocuments, editorBinding } from '../src/index';

describe('collab-yjs scaffold', () => {
  it('loads Yjs in a real browser', () => {
    const doc = new Y.Doc();
    doc.getText('t').insert(0, 'hi');
    expect(doc.getText('t').toString()).toBe('hi');
  });

  it('can reach its contract suite and its exports', () => {
    expect(typeof projectDocumentContract).toBe('function');
    expect(typeof createYjsDocuments).toBe('function');
    expect(typeof editorBinding).toBe('function');
  });
});
