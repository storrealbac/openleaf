import { describe, expect, it } from 'vitest';
import { organizationContract } from '@core/application/testing';
import { EMPTY_ORGANIZATION, TAG_COLORS, withProjectLeft, withProjectsArchived, withTag } from '@core/domain';
import { ORGANIZATION_DB, createIndexedDbOrganization } from '../src/organization';
import { freshDbName } from './databases';

const RED = TAG_COLORS[1] ?? '';

/** Runs `fn` in one transaction on a raw connection to the organization database, creating its store if new. */
function raw<T>(dbName: string, mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(dbName, ORGANIZATION_DB.version);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains(ORGANIZATION_DB.store)) open.result.createObjectStore(ORGANIZATION_DB.store);
    };
    open.onerror = () => reject(open.error ?? new Error('open failed'));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(ORGANIZATION_DB.store, mode);
      const req = fn(tx.objectStore(ORGANIZATION_DB.store));
      tx.oncomplete = () => {
        db.close();
        resolve(req ? req.result : undefined);
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error('aborted'));
      };
    };
  });
}

const plant = (dbName: string, value: unknown) => raw(dbName, 'readwrite', (store) => store.put(value, ORGANIZATION_DB.record));
const stored = (dbName: string) => raw<unknown>(dbName, 'readonly', (store) => store.get(ORGANIZATION_DB.record));

// Two ports on one database stand for two tabs; their BroadcastChannels are separate objects, as in two tabs.
organizationContract(() => {
  const dbName = freshDbName();
  return {
    organization: createIndexedDbOrganization(dbName),
    make: () => createIndexedDbOrganization(dbName),
    plant: async (value) => {
      await plant(dbName, value);
    },
  };
});

describe('createIndexedDbOrganization', () => {
  it('left projects: stored and read back; a record from before left existed loads with none left', async () => {
    const dbName = freshDbName();
    await plant(dbName, { tags: [], tagged: {}, archived: ['remote:x'], trashed: [] });
    const port = createIndexedDbOrganization(dbName);
    expect((await port.load()).left).toEqual([]);
    const next = await port.update((o) => withProjectLeft(o, 'remote:x'));
    expect(next.left).toEqual(['remote:x']);
    expect(next.archived).toEqual([]);
    expect(await createIndexedDbOrganization(dbName).load()).toEqual(next);
  });

  it('does not destroy a record it cannot read: load leaves it as it was', async () => {
    const dbName = freshDbName();
    const junk = { tags: 'not a list', from: 'a later version', extra: [1, 2, 3] };
    await plant(dbName, junk);
    expect(await createIndexedDbOrganization(dbName).load()).toEqual(EMPTY_ORGANIZATION);
    expect(await stored(dbName)).toEqual(junk);
    // An update that changes nothing leaves it too.
    await createIndexedDbOrganization(dbName).update((o) => o);
    expect(await stored(dbName)).toEqual(junk);
  });

  it('writes nothing for a change that changes nothing, and stores plain data otherwise', async () => {
    const dbName = freshDbName();
    const port = createIndexedDbOrganization(dbName);
    await port.update((o) => o);
    expect(await stored(dbName)).toBeUndefined();
    const next = await port.update((o) => withProjectsArchived(withTag(o, { name: 'A', color: RED }, 'a'), ['local:p'], true));
    expect(await stored(dbName)).toEqual(next);
  });

  it('tells the tab that wrote only after the write is committed', async () => {
    const dbName = freshDbName();
    const port = createIndexedDbOrganization(dbName);
    const seen: unknown[] = [];
    port.onChange(() => {
      void stored(dbName).then((value) => seen.push(value));
    });
    await port.update((o) => withTag(o, { name: 'A', color: RED }, 'a'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen).toHaveLength(1);
    expect((seen[0] as { tags: unknown[] }).tags).toHaveLength(1);
  });

  it('serialises updates from many ports at once: none is lost', async () => {
    const dbName = freshDbName();
    const ports = Array.from({ length: 5 }, () => createIndexedDbOrganization(dbName));
    await Promise.all(ports.flatMap((port, i) => [0, 1, 2].map((j) => port.update((o) => withProjectsArchived(o, [`local:${i}-${j}`], true)))));
    expect([...(await ports[0]!.load()).archived].sort()).toHaveLength(15);
  });

  it('does not keep the database open: another connection can upgrade or delete it right after an operation', async () => {
    const dbName = freshDbName();
    const port = createIndexedDbOrganization(dbName);
    await port.update((o) => withTag(o, { name: 'A', color: RED }, 'a'));
    const listener = port.onChange(() => undefined);
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open(dbName, ORGANIZATION_DB.version + 1);
      req.onblocked = () => reject(new Error('blocked by a connection the port left open'));
      req.onsuccess = () => {
        req.result.close();
        resolve();
      };
      req.onerror = () => reject(req.error ?? new Error('open failed'));
    });
    listener();
  });
});
