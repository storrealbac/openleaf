import { MAX_PERSONAL_WORDS, PersonalWordError, personalWordProblem, type PersonalWordsPort } from '@core/application';

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const PERSONAL_WORDS_DB = { name: 'personal-words', version: 1, store: 'words' } as const;

function open(name: string): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('this browser has no IndexedDB to keep personal words in'));
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, PERSONAL_WORDS_DB.version);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(PERSONAL_WORDS_DB.store)) req.result.createObjectStore(PERSONAL_WORDS_DB.store);
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('could not open the personal words database'));
    req.onblocked = () => undefined;
  });
}

async function run<T>(name: string, mode: IDBTransactionMode, body: (store: IDBObjectStore, done: (value: T) => void, fail: (error: Error) => void) => void): Promise<T> {
  const db = await open(name);
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(PERSONAL_WORDS_DB.store, mode);
      let result: { value: T } | null = null;
      let refused: Error | null = null;
      body(
        tx.objectStore(PERSONAL_WORDS_DB.store),
        (value) => {
          result = { value };
        },
        (error) => {
          refused = error;
        },
      );
      tx.oncomplete = () => {
        if (refused) reject(refused);
        else if (result) resolve(result.value);
        else reject(new Error('the personal words transaction gave no result'));
      };
      tx.onerror = () => reject(tx.error ?? new Error('the personal words transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('the personal words transaction was aborted'));
    });
  } finally {
    db.close();
  }
}

class IndexedDbPersonalWords implements PersonalWordsPort {
  private readonly listeners = new Set<() => void>();
  private channel: BroadcastChannel | null = null;

  constructor(private readonly name: string) {}

  async words(): Promise<readonly string[]> {
    const keys = await run<IDBValidKey[]>(this.name, 'readonly', (store, done) => {
      const req = store.getAllKeys();
      req.onsuccess = () => done(req.result);
    });
    return Object.freeze(keys.filter((k): k is string => typeof k === 'string').sort(byCodeUnit));
  }

  async add(word: string): Promise<void> {
    const problem = personalWordProblem(word);
    if (problem) throw new PersonalWordError(problem);
    const changed = await run<boolean>(this.name, 'readwrite', (store, done, fail) => {
      const has = store.count(word);
      has.onsuccess = () => {
        if (has.result > 0) {
          done(false);
          return;
        }
        const all = store.count();
        all.onsuccess = () => {
          if (all.result >= MAX_PERSONAL_WORDS) {
            fail(new PersonalWordError(`at most ${MAX_PERSONAL_WORDS} personal words`));
            done(false);
            return;
          }
          store.put(word, word).onsuccess = () => done(true);
        };
      };
    });
    if (changed) this.changed();
  }

  async remove(word: string): Promise<void> {
    if (typeof word !== 'string' || word === '') return;
    const changed = await run<boolean>(this.name, 'readwrite', (store, done) => {
      const has = store.count(word);
      has.onsuccess = () => {
        if (has.result === 0) done(false);
        else store.delete(word).onsuccess = () => done(true);
      };
    });
    if (changed) this.changed();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    this.listen();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.channel?.close();
        this.channel = null;
      }
    };
  }

  private listen(): void {
    if (this.channel || typeof BroadcastChannel === 'undefined') return;
    this.channel = new BroadcastChannel(`${this.name}:changed`);
    this.channel.onmessage = () => this.notify();
  }

  private changed(): void {
    this.notify();
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = this.channel ?? new BroadcastChannel(`${this.name}:changed`);
    channel.postMessage('changed');
    if (channel !== this.channel) channel.close();
  }

  private notify(): void {
    for (const l of [...this.listeners]) {
      try {
        l();
      } catch {}
    }
  }
}

export function createIndexedDbPersonalWords(name: string = PERSONAL_WORDS_DB.name): PersonalWordsPort {
  return new IndexedDbPersonalWords(name);
}
