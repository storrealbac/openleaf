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
