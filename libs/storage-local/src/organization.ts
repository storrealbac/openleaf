import type { OrganizationPort } from '@core/application';
import { EMPTY_ORGANIZATION, parseOrganization, sameOrganization, type Organization } from '@core/domain';

export const ORGANIZATION_DB = { name: 'project-organization', version: 1, store: 'organization', record: 'current' } as const;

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
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error(`could not open the ${name} database`));
    req.onblocked = () => undefined;
  });
}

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
          } catch {}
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

function plain(o: Organization): Organization {
  const tagged: Record<string, readonly string[]> = {};
  for (const [key, ids] of Object.entries(o.tagged)) Object.defineProperty(tagged, key, { value: [...ids], enumerable: true, writable: true, configurable: true });
  return { tags: o.tags.map((t) => ({ id: t.id, name: t.name, color: t.color })), tagged, archived: [...o.archived], trashed: [...o.trashed], left: [...o.left] };
}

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
        storage.setItem(channelName, `${Date.now()}:${Math.random()}`);
      } catch {}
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
