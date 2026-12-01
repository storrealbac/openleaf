import * as Y from 'yjs';
import type { ProjectDocument, ProjectSettings } from '@core/application';
import type { YjsProjectDocument } from '../src/document';

export const SETTINGS: ProjectSettings = { name: 'Thesis', mainFile: 'main.tex', engine: 'pdflatex' };

export type ChangeEvent = { paths: string[]; settings: boolean };

export function record(doc: ProjectDocument): ChangeEvent[] {
  const events: ChangeEvent[] = [];
  doc.onChange((e) => events.push({ paths: [...e.paths].sort(), settings: e.settings }));
  return events;
}

/** The live Y.Text of a text file, as an editor would edit it. */
export function ytext(doc: YjsProjectDocument, path: string): Y.Text {
  return doc.textAt(path).text;
}

/** Sends every change `from` has that `to` lacks, as a network peer would. */
export function sync(from: Y.Doc, to: Y.Doc): void {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
}

/** Settings, file list and texts, comparable with toEqual. */
export function contents(doc: ProjectDocument) {
  const files = [...doc.listFiles()].sort(([a], [b]) => a.localeCompare(b));
  return {
    settings: doc.getSettings(),
    files,
    texts: files.filter(([, e]) => e.kind === 'text').map(([p]) => [p, doc.readText(p)]),
  };
}

/**
 * A document as M1 saved it: the same layout, format 1, no project key, no
 * versions, and written by a Y.Doc with garbage collection on (the Yjs default),
 * so content deleted before the save is already collected.
 */
export function m1State(build: (files: Y.Map<Y.Map<unknown>>, doc: Y.Doc) => void, name = 'Old'): Uint8Array {
  const old = new Y.Doc();
  old.transact(() => {
    old.getMap('meta').set('format', 1);
    const settings = old.getMap('settings');
    settings.set('name', name);
    settings.set('mainFile', 'main.tex');
    settings.set('engine', 'pdflatex');
  });
  build(old.getMap('files'), old);
  const state = Y.encodeStateAsUpdate(old);
  old.destroy();
  return state;
}

/** Adds an M1 text record (ids were random hex in M1; any unique string works). */
export function m1Text(files: Y.Map<Y.Map<unknown>>, id: string, path: string, text: string): Y.Text {
  const record = new Y.Map<unknown>();
  files.set(id, record);
  record.set('path', path);
  record.set('kind', 'text');
  const ytext = new Y.Text();
  record.set('text', ytext);
  ytext.insert(0, text);
  return ytext;
}

/** A tracked edit of main.tex as the editor binding makes it: the text and its record in one transaction. */
export function trackedEdit(doc: YjsProjectDocument, author: string, from: number, removedLength: number, inserted: string): void {
  const { id, text } = doc.textAt('main.tex');
  const removed = doc.readText('main.tex').slice(from, from + removedLength);
  doc.ydoc.transact(() => doc.review.trackedEdit(id, text, from, removed, inserted, author, 1));
}

/** What `to` lacks goes from `from` to `to`. */
export const send = (from: ProjectDocument, to: ProjectDocument): void => to.applyUpdate(from.updateSince(to.stateVector()));

/** The copies exchange until nothing is left to send. */
export function settle(...docs: readonly ProjectDocument[]): void {
  for (let round = 0; round < 4; round++) for (const a of docs) for (const b of docs) if (a !== b) send(a, b);
}

/** mulberry32: small, seeded, the same on every machine. */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
