import { describe, expect, it } from 'vitest';
import type { ProjectAccess } from '@core/domain';
import { createIndexedDbStore } from '../src/index';
import { freshDbName } from './databases';

// M4g: the owner of the Drive file, kept in the link, and owner and canEdit in the listing record.
// A device with projects saved before M4g (database version 2, no owner anywhere) must list and open
// them exactly as before, with owner null; the database version does not move.

const encoder = new TextEncoder();
const key = (c: string): string => `${c.repeat(42)}A`;
const ACCESS: ProjectAccess = { roomId: 'r'.repeat(32), roomKey: key('k'), epoch: 1, editors: [], removed: [] };
/** Links as M3b stored them: canEdit, no owner. */
const VIEWER_LINK = { remoteId: 'drive-viewer', revision: 'rev-1', syncedAt: 1_700_000_000_000, syncedFingerprint: 'f'.repeat(64), canEdit: false };
const EDITOR_LINK = { remoteId: 'drive-editor', revision: 'rev-2', syncedAt: 1_700_000_000_001, syncedFingerprint: 'e'.repeat(64), canEdit: true };
const HASH = 'a'.repeat(64);

function rawOpen(dbName: string, version: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(dbName, version);
    open.onupgradeneeded = () => {
      const db = open.result;
      for (const name of ['projects', 'contents', 'blobs']) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, name === 'projects' ? { keyPath: 'id' } : undefined);
      }
    };
    open.onerror = () => reject(open.error ?? new Error('open failed'));
    open.onsuccess = () => resolve(open.result);
  });
}

function run(db: IDBDatabase, fn: (tx: IDBTransaction) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['projects', 'contents', 'blobs'], 'readwrite');
    fn(tx);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('aborted'));
  });
}

function read(db: IDBDatabase, store: string, id: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).get(id);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('read failed'));
  });
}

const OLD_RECORDS = {
  viewer: { id: 'viewer', name: 'Shared with me', updatedAt: 3, sizeBytes: 7, remoteId: 'drive-viewer' },
  editor: { id: 'editor', name: 'Mine in Drive', updatedAt: 2, sizeBytes: 8, remoteId: 'drive-editor' },
  local: { id: 'local', name: 'Only here', updatedAt: 1, sizeBytes: 9, remoteId: null },
};

/** Records exactly as M4f wrote them, database version 2. */
async function m4fDatabase(): Promise<string> {
  const dbName = freshDbName();
  const db = await rawOpen(dbName, 2);
  await run(db, (tx) => {
    for (const r of Object.values(OLD_RECORDS)) tx.objectStore('projects').put(r);
    const contents = (remote: unknown, extra: Record<string, unknown> = {}) => ({ state: encoder.encode('state'), aux: [['main.aux', encoder.encode('\\relax')]], prefetch: ['x.cls'], remote, access: null, compile: { stopOnFirstError: true, draft: false }, ...extra });
    tx.objectStore('contents').put(contents(VIEWER_LINK, { access: ACCESS }), 'viewer');
    tx.objectStore('contents').put(contents(EDITOR_LINK), 'editor');
    tx.objectStore('contents').put(contents(null), 'local');
    tx.objectStore('blobs').put(encoder.encode('image'), ['viewer', HASH]);
  });
  db.close();
  return dbName;
}

describe('createIndexedDbStore: the owner (M4g)', () => {
  it('lists and opens projects saved before M4g exactly as before, with owner null and the stored canEdit', async () => {
    const store = createIndexedDbStore(await m4fDatabase());
    expect(await store.list()).toEqual([
      { ...OLD_RECORDS.viewer, owner: null, canEdit: false },
      { ...OLD_RECORDS.editor, owner: null, canEdit: true },
      { ...OLD_RECORDS.local, owner: null, canEdit: true },
    ]);
    const viewer = await store.load('viewer');
    expect(viewer?.remote).toEqual({ ...VIEWER_LINK, owner: null });
    expect(viewer?.meta).toEqual({ ...OLD_RECORDS.viewer, owner: null, canEdit: false });
    expect(viewer?.access).toEqual(ACCESS);
    expect(viewer?.blobs.get(HASH)).toEqual(encoder.encode('image'));
    expect(viewer?.aux.get('main.aux')).toEqual(encoder.encode('\\relax'));
    expect(viewer?.compile).toEqual({ stopOnFirstError: true, draft: false });
    expect((await store.load('local'))?.remote).toBeNull();
  });

  it('writes owner and canEdit into an old linked listing record once, keeps the database version, and leaves the rest alone', async () => {
    const dbName = await m4fDatabase();
    await createIndexedDbStore(dbName).list();
    const db = await rawOpen(dbName, 2);
    try {
      expect(db.version).toBe(2);
      expect(await read(db, 'projects', 'viewer')).toEqual({ ...OLD_RECORDS.viewer, owner: null, canEdit: false });
      expect(await read(db, 'projects', 'editor')).toEqual({ ...OLD_RECORDS.editor, owner: null, canEdit: true });
      // Not linked: nothing to learn, nothing written.
      expect(await read(db, 'projects', 'local')).toEqual(OLD_RECORDS.local);
      expect(((await read(db, 'contents', 'viewer')) as { remote: unknown }).remote).toEqual(VIEWER_LINK);
      // Code from before M4g saves again: its listing record lacks the fields, and the next list repairs it.
      await run(db, (tx) => tx.objectStore('projects').put({ ...OLD_RECORDS.viewer, name: 'Renamed by old code' }));
    } finally {
      db.close();
    }
    expect((await createIndexedDbStore(dbName).list())[0]).toEqual({ ...OLD_RECORDS.viewer, name: 'Renamed by old code', owner: null, canEdit: false });
  });

  it('keeps the owner in the link and in the listing, and a link with a malformed owner loads with null', async () => {
    const dbName = await m4fDatabase();
    const store = createIndexedDbStore(dbName);
    const loaded = await store.load('editor');
    expect(loaded).not.toBeNull();
    if (!loaded?.remote) return;
    await store.save({ ...loaded, remote: { ...loaded.remote, owner: { name: 'Ada Lovelace', me: true } } });
    expect((await store.list()).find((m) => m.id === 'editor')).toEqual({ ...OLD_RECORDS.editor, owner: { name: 'Ada Lovelace', me: true }, canEdit: true });
    const db = await rawOpen(dbName, 2);
    try {
      const contents = (await read(db, 'contents', 'viewer')) as Record<string, unknown>;
      await run(db, (tx) => tx.objectStore('contents').put({ ...contents, remote: { ...VIEWER_LINK, owner: { name: 42, me: 'yes' } } }, 'viewer'));
    } finally {
      db.close();
    }
    expect((await createIndexedDbStore(dbName).load('viewer'))?.remote?.owner).toBeNull();
  });

  it('cuts a long owner name on the way in, as ownerOf does', async () => {
    const store = createIndexedDbStore(freshDbName());
    const long = 'n'.repeat(1000);
    await store.save({
      meta: { id: 'p', name: 'P', updatedAt: 1, sizeBytes: 1, remoteId: null },
      state: encoder.encode('s'),
      blobs: new Map(),
      aux: new Map(),
      prefetch: [],
      remote: { ...EDITOR_LINK, owner: { name: long, me: false } },
      access: null,
      compile: { stopOnFirstError: false, draft: false },
    });
    const listed = (await store.list())[0]?.owner;
    expect(listed?.name.length).toBeLessThan(long.length);
    expect((await store.load('p'))?.remote?.owner).toEqual(listed);
  });
});
