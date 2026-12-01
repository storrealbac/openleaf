import { describe, expect, it } from 'vitest';
import { createKeyStore, KEY_DB } from '../src/key-store';
import { freshDbName, dumpDatabase } from './databases';
import { createZoteroHarness } from './harness';

const K1 = 'AAAAAAAAAAAAAAAAAAAAAAA1';
const K2 = 'BBBBBBBBBBBBBBBBBBBBBBB2';

describe('the key store', () => {
  it('keeps one record, { key, id }, and nothing else', async () => {
    const name = freshDbName();
    const store = createKeyStore(name);
    expect(await store.load()).toBeNull();
    const first = await store.save(K1);
    expect(await store.load()).toBe(K1);
    expect(await dumpDatabase(name)).toEqual([{ key: K1, id: first }]);
    const second = await store.save(K2);
    expect(second).not.toBe(first);
    expect(await dumpDatabase(name)).toEqual([{ key: K2, id: second }]);
    await store.clear();
    expect(await store.load()).toBeNull();
    expect(await dumpDatabase(name)).toEqual([]);
  });

  it('clearIf deletes only the key it was given', async () => {
    const name = freshDbName();
    const store = createKeyStore(name);
    await store.save(K2);
    await store.clearIf(K1);
    expect(await store.load()).toBe(K2);
    await store.clearIf(K2);
    expect(await store.load()).toBeNull();
  });

  it('clearSaved deletes only the record that save wrote, also against the same key saved again', async () => {
    const name = freshDbName();
    const store = createKeyStore(name);
    const first = await store.save(K1);
    const again = await store.save(K1);
    await store.clearSaved(first);
    expect(await store.load()).toBe(K1);
    await store.clearSaved(again);
    expect(await store.load()).toBeNull();
    await store.clearSaved(again);
  });

  it("an older release's record, { key }, is read and dropped as before", async () => {
    const name = freshDbName();
    const store = createKeyStore(name);
    const id = await store.save(K2);
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(name);
      open.onerror = () => reject(open.error ?? new Error('open failed'));
      open.onsuccess = () => {
        const tx = open.result.transaction(KEY_DB.store, 'readwrite');
        tx.objectStore(KEY_DB.store).put({ key: K1 }, KEY_DB.record);
        tx.oncomplete = () => {
          open.result.close();
          resolve();
        };
      };
    });
    await store.clearSaved(id);
    expect(await store.load()).toBe(K1);
    await store.clearIf(K1);
    expect(await store.load()).toBeNull();
  });

  it('many tabs opening a new database at the same moment all get through, and close their connections', async () => {
    const name = freshDbName();
    const stores = Array.from({ length: 8 }, () => createKeyStore(name));
    const results = await Promise.all(stores.map((s, i) => (i % 2 === 0 ? s.load() : s.save(i === 7 ? K2 : K1).then(() => 'saved'))));
    expect(results.filter((r) => r === 'saved')).toHaveLength(4);
    // One of the saves is what stays (which one depends on the order the opens completed).
    expect([K1, K2]).toContain(await createKeyStore(name).load());
    // freshDbName's cleanup deletes the database: it would stay blocked if a connection were left open.
  });

  it('a save and a forget from two tabs end in the state of the one made last', async () => {
    const name = freshDbName();
    const a = createKeyStore(name);
    const b = createKeyStore(name);
    await Promise.all([a.save(K1), b.clear()]);
    expect(await a.load()).toBeNull();
    await Promise.all([b.clear(), a.save(K1)]);
    expect(await a.load()).toBe(K1);
  });

  it('two tabs restoring at once both connect with the remembered key', async () => {
    const h = createZoteroHarness();
    await h.source.connect(h.keys.good, { remember: true });
    const [a, b] = [h.make(), h.make()];
    const [ra, rb] = await Promise.all([a.restore(), b.restore()]);
    expect(ra?.userId).toBe(rb?.userId);
    expect(ra).not.toBeNull();
  });

  it('uses its own database, named without any product or person', () => {
    expect(KEY_DB).toEqual({ name: 'zotero-key', version: 1, store: 'keys', record: 'current' });
  });
});
