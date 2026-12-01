// The editor registry (app/features/workspace/EditorPane.tsx): which file record the
// editor shown for a path is bound to, after a file is deleted and made again, a
// history restore, a rename by someone else, or a record made apart on another copy.
// A "render" here is what EditorPane does for each open text file (registry.entry);
// the record an entry is bound to is read from the comments its editor draws, which
// come from the same record as the text it edits.
import type { ProjectDocument, ProjectSession, ProjectSettings } from '@core/application';
import { createYjsDocuments } from '@lib/collab-yjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReviewSelection } from '../app/features/review/model';
import { EditorRegistry } from '../app/features/workspace/EditorPane';
import { fileList, nextFileList } from '../app/features/workspace/hooks';

const SETTINGS: ProjectSettings = { name: 'Thesis', mainFile: 'main.tex', engine: 'pdflatex' };

function copies(): { mine: ProjectDocument; theirs: ProjectDocument } {
  const port = createYjsDocuments();
  const mine = port.create(SETTINGS);
  return { mine, theirs: port.decode(mine.encode()) };
}

function registryOf(document: ProjectDocument): EditorRegistry {
  const session = { document } as unknown as ProjectSession;
  return new EditorRegistry(session, false, { selection: new ReviewSelection(), author: () => 'Ada', now: () => 0 });
}

/** The ids of the comments the editor shown for `path` draws. */
function drawn(registry: EditorRegistry, path: string): string[] {
  return (registry.entry(path).marks?.marks() ?? []).map((m) => m.id);
}

/** A comment on the file now at `path`; its id. */
function comment(document: ProjectDocument, path: string): string {
  return document.review.startThread(path, { from: 0, to: 1 }, 'Ada', 0, 'here').id;
}

/** Brings every change `theirs` holds to `mine` in one update, as the catch-up after a reconnect does. */
function catchUp(mine: ProjectDocument, theirs: ProjectDocument): void {
  mine.applyUpdate(theirs.updateSince(mine.stateVector()));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('EditorRegistry', () => {
  it('keeps one editor for a file through text edits, a close and a rename', () => {
    const { mine } = copies();
    mine.createText('main.tex', 'Hello');
    const registry = registryOf(mine);
    const first = registry.entry('main.tex');
    mine.createText('main.tex', 'Hello world');
    expect(registry.entry('main.tex')).toBe(first);
    // A closed tab keeps its entry: reopening the same file gives the same editor.
    expect(registry.entry('main.tex')).toBe(first);
    registry.renamed('main.tex', 'thesis.tex');
    mine.rename('main.tex', 'thesis.tex');
    expect(registry.entry('thesis.tex')).toBe(first);
    const note = comment(mine, 'thesis.tex');
    expect(drawn(registry, 'thesis.tex')).toEqual([note]);
  });

  it('binds a file deleted and made again at its path to the new file, after its tab was closed', () => {
    const { mine } = copies();
    mine.createText('main.tex', 'old');
    const registry = registryOf(mine);
    registry.entry('main.tex');
    // The tab is closed (no drop), then the file is deleted and made again with New file.
    mine.remove('main.tex');
    mine.createText('main.tex', 'new');
    const note = comment(mine, 'main.tex');
    expect(drawn(registry, 'main.tex')).toEqual([note]);
  });

  it('binds an open file that another copy deleted and made again to the new file', () => {
    const { mine, theirs } = copies();
    mine.createText('main.tex', 'old');
    catchUp(theirs, mine);
    const registry = registryOf(mine);
    registry.entry('main.tex');
    theirs.remove('main.tex');
    theirs.createText('main.tex', 'new');
    catchUp(mine, theirs);
    // The path is still a text file: the tab stays open.
    expect(mine.listFiles().get('main.tex')?.kind).toBe('text');
    const note = comment(mine, 'main.tex');
    expect(drawn(registry, 'main.tex')).toEqual([note]);
  });

  it('binds an open file to the record a history restore put at its path', () => {
    const { mine } = copies();
    mine.createText('main.tex', 'version text');
    const version = mine.createVersion(1000);
    const registry = registryOf(mine);
    registry.entry('main.tex');
    // Deleted with its tab open: the workspace drops the entry and closes the tab.
    mine.remove('main.tex');
    registry.drop(['main.tex']);
    mine.createText('main.tex', 'after');
    registry.entry('main.tex');
    mine.restoreVersion(version.id);
    expect(mine.readText('main.tex')).toBe('version text');
    const note = comment(mine, 'main.tex');
    expect(drawn(registry, 'main.tex')).toEqual([note]);
  });

  it('binds an open file to the new file at its path after another copy renamed it away and made a new one', () => {
    const { mine, theirs } = copies();
    mine.createText('intro.tex', 'intro');
    catchUp(theirs, mine);
    const registry = registryOf(mine);
    registry.entry('intro.tex');
    theirs.rename('intro.tex', 'old-intro.tex');
    theirs.createText('intro.tex', 'fresh');
    catchUp(mine, theirs);
    const note = comment(mine, 'intro.tex');
    comment(mine, 'old-intro.tex');
    expect(drawn(registry, 'intro.tex')).toEqual([note]);
  });

  it('binds a new file to its own record when a closed tab had the same path and another copy renamed that file away', () => {
    const { mine, theirs } = copies();
    mine.createText('intro.tex', 'intro');
    catchUp(theirs, mine);
    const registry = registryOf(mine);
    registry.entry('intro.tex');
    // The tab is closed (no drop); another copy renames the file; then New file at the old path.
    theirs.rename('intro.tex', 'old-intro.tex');
    catchUp(mine, theirs);
    mine.createText('intro.tex', 'fresh');
    const note = comment(mine, 'intro.tex');
    comment(mine, 'old-intro.tex');
    expect(drawn(registry, 'intro.tex')).toEqual([note]);
  });

  it('binds an open file to the record that took its path when another copy made the same file apart', () => {
    // Record ids are random; the greater one wins a path. Fix them so the other copy's wins.
    const idBytes = (byte: number) =>
      vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
        if (array instanceof Uint8Array) array.fill(byte);
        return array;
      });
    const { mine, theirs } = copies();
    idBytes(0x00);
    mine.createText('notes.tex', 'mine');
    idBytes(0xff);
    theirs.createText('notes.tex', 'theirs');
    vi.restoreAllMocks();
    const registry = registryOf(mine);
    registry.entry('notes.tex');
    catchUp(mine, theirs);
    expect(mine.readText('notes.tex')).toBe('theirs');
    const note = comment(mine, 'notes.tex');
    expect(drawn(registry, 'notes.tex')).toEqual([note]);
  });
});

describe('the file list the editors are drawn from', () => {
  it('is kept through text edits and changes when another record takes a path', () => {
    const { mine, theirs } = copies();
    mine.createText('main.tex', 'old');
    catchUp(theirs, mine);
    const first = fileList(mine);
    mine.createText('main.tex', 'edited');
    expect(nextFileList(first, mine)).toBe(first);
    // Another copy deletes the file and makes it again; both arrive in one update. The entries look
    // the same (one text file, utf-8), yet the list changes, so the open editor is drawn and bound again.
    theirs.remove('main.tex');
    theirs.createText('main.tex', 'new');
    catchUp(mine, theirs);
    const next = nextFileList(first, mine);
    expect(next).not.toBe(first);
    expect(next.files).toEqual(first.files);
  });
});
