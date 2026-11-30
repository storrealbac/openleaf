import type { OrganizationPort } from '@core/application';
import { EMPTY_ORGANIZATION, parseOrganization, sameOrganization, type Organization } from '@core/domain';

/*
 * OrganizationPort (M4g) in IndexedDB: one person's tags, archived and trashed lists, on this device, in a
 * database of its own (never the projects database, whose version this leaves alone).
 *
 * One object store, one record at a fixed key: the Organization as plain data. What is read always goes
 * through parseOrganization, so a record written by hand, by an older version or by a broken one loads with
 * what is right in it (or as EMPTY_ORGANIZATION), and reading never rewrites it.
 *
 * Two tabs, as libs/refs-zotero/src/key-store.ts does it: each operation opens the database, runs one
 * transaction and closes, so no tab holds it open between operations. The first open creates the store in
 * `upgradeneeded`; an open that has to wait for it is "blocked" until then and goes on by itself, and every
 * connection closes itself on `versionchange`, so neither tab blocks the other for good.
 * `update` reads, runs the change and writes in ONE readwrite transaction. Readwrite transactions on one
 * store never overlap, across tabs too, and run in the order they were created, so the second of two
 * concurrent updates reads what the first wrote: neither change is lost.
 *   https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction (lifetime and scope)
 *   https://w3c.github.io/IndexedDB/#transaction-scheduling
 *   https://developer.mozilla.org/en-US/docs/Web/API/IDBDatabase/versionchange_event
 * The change runs synchronously inside the `get` request's success callback, while the transaction is still
 * active; a change that throws aborts the transaction, so nothing is stored and the promise rejects with
 * that error. A result equal to what was read (sameOrganization) is not written and fires nothing.
 *
 * Telling tabs of a change: after the transaction's `complete` (the write is durable), the listeners of this
 * port are called, and a message goes out on a BroadcastChannel named after the database; every other port
 * on that database, in this tab or another of the same origin, calls its listeners when it arrives. No
 * polling. A BroadcastChannel does not deliver to itself, so the port that wrote is told once.
 *   https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel
 * In a browser without BroadcastChannel (every current one has it), the `storage` event of localStorage
 * carries the message to other tabs instead (it does not reach other ports in the same tab); without that
 * too, only the port that wrote is told, and other tabs see the change on their next load.
 *   https://developer.mozilla.org/en-US/docs/Web/API/Window/storage_event
 */

export const ORGANIZATION_DB = { name: 'project-organization', version: 1, store: 'organization', record: 'current' } as const;

/** What crosses between tabs: no content, just "it changed". */
const MESSAGE = 'changed';

function openDb(name: string): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('this browser has no IndexedDB to keep the project list arrangement in'));
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, ORGANIZATION_DB.version);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(ORGANIZATION_DB.store)) req.result.createObjectStore(ORGANIZATION_DB.store);
    };
    req.onsuccess = () => {
      const db = req.result;
      // Let a deletion or a later version proceed instead of blocking it.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error(`could not open the ${name} database`));
    req.onblocked = () => undefined; // waits for the other tab's connection to close
  });
}

/** Runs `body` in one transaction on the record's store and resolves with what it set once committed; always closes. */
async function run<T>(name: string, mode: IDBTransactionMode, body: (store: IDBObjectStore, done: (value: T) => void, fail: (error: unknown) => void) => void): Promise<T> {
  const db = await openDb(name);
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(ORGANIZATION_DB.store, mode);
      let result: { value: T } | null = null;
      let thrown: { error: unknown } | null = null;
      body(
        tx.objectStore(ORGANIZATION_DB.store),
        (value) => {
          result = { value };
        },
        (error) => {
          thrown = { error };
          try {
            tx.abort();
          } catch {
            // Already finishing; onabort or oncomplete reports it.
          }
        },
      );
      tx.oncomplete = () => {
        const r = result as { value: T } | null;
        if (r) resolve(r.value);
        else reject(new Error('the organization transaction gave no result'));
      };
      tx.onabort = () => {
        const t = thrown as { error: unknown } | null;
        reject(t ? t.error : (tx.error ?? new Error('the organization transaction was aborted')));
      };
    });
  } finally {
    db.close();
  }
}

/** Organization as plain data for the store: fresh arrays and a fresh object, `__proto__` and the like as own keys. */
function plain(o: Organization): Organization {
  const tagged: Record<string, readonly string[]> = {};
  for (const [key, ids] of Object.entries(o.tagged)) Object.defineProperty(tagged, key, { value: [...ids], enumerable: true, writable: true, configurable: true });
  return { tags: o.tags.map((t) => ({ id: t.id, name: t.name, color: t.color })), tagged, archived: [...o.archived], trashed: [...o.trashed], left: [...o.left] };
}

/** The other tabs, told by BroadcastChannel, or by the storage event where there is none. */
interface Signal {
  send(): void;
  listen(on: () => void): () => void;
}

function signal(name: string): Signal {
  const channelName = `${name}:changes`;
  if (typeof BroadcastChannel !== 'undefined') {
    let channel: BroadcastChannel | null = null;
    const get = (): BroadcastChannel => (channel ??= new BroadcastChannel(channelName));
    return {
      send: () => get().postMessage(MESSAGE),
      listen(on) {
        const c = get();
        const handler = (event: MessageEvent): void => {
          if (event.data === MESSAGE) on();
        };
        c.addEventListener('message', handler);
        return () => c.removeEventListener('message', handler);
      },
    };
  }
  const storage = ((): Storage | null => {
    try {
      return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      return null;
    }
  })();
  if (storage === null || typeof addEventListener !== 'function') return { send: () => undefined, listen: () => () => undefined };
  return {
    send() {
      try {
        // A new value each time: the storage event fires only when the value changes.
        storage.setItem(channelName, `${Date.now()}:${Math.random()}`);
      } catch {
        // Storage full or blocked: other tabs see the change on their next load.
      }
    },
    listen(on) {
      const handler = (event: StorageEvent): void => {
        if (event.key === channelName) on();
      };
      addEventListener('storage', handler);
      return () => removeEventListener('storage', handler);
    },
  };
}

/** OrganizationPort on IndexedDB, in the database `dbName` (default ORGANIZATION_DB.name). */
export function createIndexedDbOrganization(dbName: string = ORGANIZATION_DB.name): OrganizationPort {
  const listeners = new Set<() => void>();
  const others = signal(dbName);
  let stopListening: (() => void) | null = null;
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  return {
    async load() {
      if (typeof indexedDB === 'undefined') return EMPTY_ORGANIZATION;
      return run<Organization>(dbName, 'readonly', (store, done) => {
        const get = store.get(ORGANIZATION_DB.record);
        get.onsuccess = () => done(parseOrganization(get.result));
      });
    },

    async update(change) {
      const outcome = await run<{ next: Organization; changed: boolean }>(dbName, 'readwrite', (store, done, fail) => {
        const get = store.get(ORGANIZATION_DB.record);
        get.onsuccess = () => {
          try {
            const current = parseOrganization(get.result);
            const next = parseOrganization(change(current));
            if (sameOrganization(current, next)) {
              done({ next: current, changed: false });
              return;
            }
            store.put(plain(next), ORGANIZATION_DB.record);
            done({ next, changed: true });
          } catch (error) {
            fail(error);
          }
        };
      });
      // Committed: the write is durable before anyone is told.
      if (outcome.changed) {
        notify();
        others.send();
      }
      return outcome.next;
    },

    onChange(listener) {
      const entry = (): void => listener();
      listeners.add(entry);
      stopListening ??= others.listen(notify);
      return () => {
        listeners.delete(entry);
        if (listeners.size === 0 && stopListening) {
          stopListening();
          stopListening = null;
        }
      };
    },
  };
}
