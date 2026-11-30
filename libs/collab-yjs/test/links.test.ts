import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { sampleLink } from '@core/application/testing';
import type { YjsProjectDocument } from '../src/document';
import { createYjsDocuments } from '../src/index';
import { SETTINGS, m1State, m1Text, sync, ytext } from './helpers';

// The Yjs side of file links (M4c): what the contract suite leaves to each
// adapter (old documents, a link written by another copy) and what Yjs makes
// possible (a refresh that keeps a collaborator's place in the text).

const port = createYjsDocuments();

describe('file links in the Yjs document', () => {
  it('a document saved before M4c reads as no links, and takes one', () => {
    const doc = port.decode(m1State((files) => m1Text(files, 'aa', 'refs.bib', '@book{a,}'))) as YjsProjectDocument;
    expect(doc.fileLinks().size).toBe(0);
    doc.setFileLink('refs.bib', sampleLink());
    expect(doc.fileLinks().get('refs.bib')).toEqual(sampleLink());
    expect(port.decode(doc.encode()).fileLinks().get('refs.bib')).toEqual(sampleLink());
  });

  it('a link another copy wrote that is not one reads as none; names are cut on read', () => {
    const doc = port.create(SETTINGS) as YjsProjectDocument;
    doc.createText('refs.bib', 'x');
    const id = doc.fileIds().get('refs.bib') ?? '';
    const record = doc.ydoc.getMap<Y.Map<unknown>>('files').get(id);
    record?.set('link', { ...sampleLink(), provider: 'other' });
    expect(doc.fileLinks().size).toBe(0);
    record?.set('link', 'not an object');
    expect(doc.fileLinks().size).toBe(0);
    record?.set('link', { ...sampleLink(), libraryName: 'n'.repeat(5000) });
    expect(doc.fileLinks().get('refs.bib')?.libraryName).toHaveLength(200);
  });

  it('is stored in the file record as one value, and onChange names the path', () => {
    const doc = port.create(SETTINGS) as YjsProjectDocument;
    doc.createText('refs.bib', 'x');
    const events: string[][] = [];
    doc.onChange((e) => events.push([...e.paths]));
    doc.setFileLink('refs.bib', sampleLink());
    const id = doc.fileIds().get('refs.bib') ?? '';
    expect(doc.ydoc.getMap<Y.Map<unknown>>('files').get(id)?.get('link')).toEqual(sampleLink());
    expect(events).toEqual([['refs.bib']]);
  });

  it('a refresh replaces only what changed, so a collaborator typing elsewhere in the file keeps their text and place', () => {
    const a = port.create(SETTINGS) as YjsProjectDocument;
    a.createText('refs.bib', '@book{one, title={One}}\n@book{two, title={Two}}\n');
    const b = port.decode(a.encode()) as YjsProjectDocument;
    // B's cursor, as a relative position, at the end of the first entry.
    const at = '@book{one, title={One}}'.length;
    const cursor = Y.createRelativePositionFromTypeIndex(ytext(b, 'refs.bib'), at);
    a.setFileLink('refs.bib', sampleLink(), '@book{one, title={One}}\n@book{two, title={Second}}\n');
    sync(a.ydoc, b.ydoc);
    expect(b.readText('refs.bib')).toBe('@book{one, title={One}}\n@book{two, title={Second}}\n');
    expect(b.fileLinks().get('refs.bib')).toEqual(sampleLink());
    expect(Y.createAbsolutePositionFromRelativePosition(cursor, b.ydoc)?.index).toBe(at);
  });

  it('a link set on one copy and a text edit on another both survive the merge', () => {
    const a = port.create(SETTINGS) as YjsProjectDocument;
    a.createText('refs.bib', 'abc');
    const b = port.decode(a.encode()) as YjsProjectDocument;
    a.setFileLink('refs.bib', sampleLink());
    ytext(b, 'refs.bib').insert(3, 'd');
    sync(a.ydoc, b.ydoc);
    sync(b.ydoc, a.ydoc);
    for (const d of [a, b]) {
      expect(d.readText('refs.bib')).toBe('abcd');
      expect(d.fileLinks().get('refs.bib')).toEqual(sampleLink());
    }
  });
});
