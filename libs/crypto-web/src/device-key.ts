export interface DeviceKeyPair {
  privateKey: CryptoKey;
  publicKey: Uint8Array;
}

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
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('could not open the device key database'));
    req.onblocked = () => undefined;
  });
}

function asPair(value: unknown): DeviceKeyPair | null {
  if (typeof value !== 'object' || value === null) return null;
  const { privateKey, publicKey } = value as Record<string, unknown>;
  if (!(privateKey instanceof CryptoKey) || privateKey.type !== 'private' || privateKey.algorithm.name !== 'Ed25519') return null;
  if (!(publicKey instanceof Uint8Array) || publicKey.length !== 32) return null;
  return { privateKey, publicKey };
}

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
