// The device's Ed25519 signing pair, kept in this package's own IndexedDB database.
//
// A CryptoKey is structured-cloneable, and IndexedDB stores values by structured
// clone, so the non-extractable private key is stored as the CryptoKey object itself:
// the browser keeps the key material, and no script (this one included) can read it out.
//   https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Structured_clone_algorithm
//   (lists CryptoKey among the supported types, and IndexedDB among its users)
//   https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API/Using_IndexedDB
//
// Two tabs that start at the same moment: each reads, finds nothing, and makes a pair.
// The pair is then written in a readwrite transaction that first reads again and keeps
// whatever is already there. Readwrite transactions on one store never overlap, across
// tabs too, so the first to commit wins and every other tab adopts its pair and drops
// its own. No tab has signed with its own pair before that, so nothing signed is lost.
//   https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction (transaction lifetime and scope)

export interface DeviceKeyPair {
  privateKey: CryptoKey;
  /** Raw, 32 bytes. */
  publicKey: Uint8Array;
}

/** The database layout (version 1): one object store, one record at a fixed key. No product name. */
export const DEVICE_KEY_DB = { name: 'device-keys', version: 1, store: 'keys', key: 'device' } as const;

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function open(name: string): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('this browser has no IndexedDB to keep the device key in'));
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, DEVICE_KEY_DB.version);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DEVICE_KEY_DB.store)) req.result.createObjectStore(DEVICE_KEY_DB.store);
    };
    req.onsuccess = () => {
      const db = req.result;
      // Let a deletion or a later version proceed instead of blocking it.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('could not open the device key database'));
    req.onblocked = () => undefined;   // waits for the other tab's connection to close
  });
}

function asPair(value: unknown): DeviceKeyPair | null {
  if (typeof value !== 'object' || value === null) return null;
  const { privateKey, publicKey } = value as Record<string, unknown>;
  if (!(privateKey instanceof CryptoKey) || privateKey.type !== 'private' || privateKey.algorithm.name !== 'Ed25519') return null;
  if (!(publicKey instanceof Uint8Array) || publicKey.length !== 32) return null;
  return { privateKey, publicKey };
}

/** The stored pair or null; resolves once the transaction is over, so a close() right after is immediate. */
async function read(db: IDBDatabase): Promise<DeviceKeyPair | null> {
  const tx = db.transaction(DEVICE_KEY_DB.store, 'readonly');
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('reading the device key was aborted'));
  });
  const value = await request(tx.objectStore(DEVICE_KEY_DB.store).get(DEVICE_KEY_DB.key));
  await done;
  return asPair(value);
}

/** Keeps the stored pair if there is one, else stores `mine`; resolves once committed. */
function keepFirst(db: IDBDatabase, mine: DeviceKeyPair): Promise<DeviceKeyPair> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DEVICE_KEY_DB.store, 'readwrite');
    const store = tx.objectStore(DEVICE_KEY_DB.store);
    let chosen: DeviceKeyPair = mine;
    const get = store.get(DEVICE_KEY_DB.key);
    get.onsuccess = () => {
      const existing = asPair(get.result);
      if (existing) chosen = existing;
      else store.put({ privateKey: mine.privateKey, publicKey: mine.publicKey }, DEVICE_KEY_DB.key);
    };
    tx.oncomplete = () => resolve(chosen);
    tx.onerror = () => reject(tx.error ?? new Error('could not store the device key'));
    tx.onabort = () => reject(tx.error ?? new Error('storing the device key was aborted'));
  });
}

/** The stored pair, or a new one made with `generate` and stored, safe against other tabs doing the same. */
export async function loadOrCreateDeviceKey(name: string | undefined, generate: () => Promise<DeviceKeyPair>): Promise<DeviceKeyPair> {
  const db = await open(name ?? DEVICE_KEY_DB.name);
  try {
    const stored = await read(db);
    if (stored) return stored;
    return await keepFirst(db, await generate());
  } finally {
    db.close();
  }
}
