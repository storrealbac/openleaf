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

export function ytext(doc: YjsProjectDocument, path: string): Y.Text {
  return doc.textAt(path).text;
}

export function sync(from: Y.Doc, to: Y.Doc): void {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
}

export function contents(doc: ProjectDocument) {
  const files = [...doc.listFiles()].sort(([a], [b]) => a.localeCompare(b));
  return {
    settings: doc.getSettings(),
    files,
    texts: files.filter(([, e]) => e.kind === 'text').map(([p]) => [p, doc.readText(p)]),
  };
}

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

export function trackedEdit(doc: YjsProjectDocument, author: string, from: number, removedLength: number, inserted: string): void {
  const { id, text } = doc.textAt('main.tex');
  const removed = doc.readText('main.tex').slice(from, from + removedLength);
  doc.ydoc.transact(() => doc.review.trackedEdit(id, text, from, removed, inserted, author, 1));
}

export const send = (from: ProjectDocument, to: ProjectDocument): void => to.applyUpdate(from.updateSince(to.stateVector()));

export function settle(...docs: readonly ProjectDocument[]): void {
  for (let round = 0; round < 4; round++) for (const a of docs) for (const b of docs) if (a !== b) send(a, b);
}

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
