// PersonalWordsPort in IndexedDB (M4f): this person's own words for the spell check, on this device.
//
// Its own database (PERSONAL_WORDS_DB), not the projects' one: one object store, `words`, whose
// keys are the words themselves (out-of-line keys, the value is the word again), so a word is there
// at most once and getAllKeys() reads them in IndexedDB's string order, which is by UTF-16 code
// unit, the order words() promises.
//
// Two tabs (the reasoning of libs/refs-zotero's key store): every operation opens the database,
// runs one transaction and closes; a tab that holds a connection closes it on `versionchange`, so
// neither blocks a later version or a delete. An add reads the count and the word and writes it in
// one readwrite transaction, and a remove reads and deletes in one: readwrite transactions on one
// store never overlap, across tabs too, so two tabs adding at once never pass MAX_PERSONAL_WORDS,
// and each knows whether it changed anything.
//   https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction
//
// onChange: a change that this tab made calls its listeners once the transaction has committed,
// then is announced on a BroadcastChannel named after the database; every other tab (another
// object on the same channel name, in this page or another of the origin) calls its listeners on
// that message. A channel does not deliver to the object that posted, so no tab hears itself twice.
// No polling. The channel is open only while the tab has listeners.
//   https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel
import { MAX_PERSONAL_WORDS, PersonalWordError, personalWordProblem, type PersonalWordsPort } from '@core/application';

/** By UTF-16 code unit, as the personal words port's byCodeUnit (features/spelling/personal-words-port.ts) (which @core/application does not export). */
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
    req.onblocked = () => undefined; // waits for another tab's connection to close
  });
}

/** Runs `body` in one transaction and resolves with what it gave once committed; always closes. */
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
    // A tab with no listeners still tells the others; its own channel is opened just to post.
    const channel = this.channel ?? new BroadcastChannel(`${this.name}:changed`);
    channel.postMessage('changed');
    if (channel !== this.channel) channel.close();
  }

  private notify(): void {
    for (const l of [...this.listeners]) {
      try {
        l();
      } catch {
        // one listener's error does not stop the others
      }
    }
  }
}

/** The personal words of this device. `name` is the database (tests use their own). */
export function createIndexedDbPersonalWords(name: string = PERSONAL_WORDS_DB.name): PersonalWordsPort {
  return new IndexedDbPersonalWords(name);
}
