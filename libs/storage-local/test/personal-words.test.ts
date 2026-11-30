import { describe, expect, it } from 'vitest';
import { MAX_PERSONAL_WORDS, PersonalWordError } from '@core/application';
import { personalWordsContract } from '@core/application/testing';
import { createIndexedDbPersonalWords, PERSONAL_WORDS_DB } from '../src/index';
import { freshDbName } from './databases';

// Each test gets a database no other uses; `make` is another tab on it (its own connections and
// its own BroadcastChannel object, as a second tab of the same origin has).
personalWordsContract(() => {
  const name = freshDbName();
  return { words: createIndexedDbPersonalWords(name), make: () => createIndexedDbPersonalWords(name) };
});

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('personal words in IndexedDB', () => {
  it('uses a database of its own, named without any product or person', () => {
    expect(PERSONAL_WORDS_DB).toEqual({ name: 'personal-words', version: 1, store: 'words' });
  });

  it('two tabs adding at once: every word is there once, and onChange fired once per real change in each', async () => {
    const name = freshDbName();
    const a = createIndexedDbPersonalWords(name);
    const b = createIndexedDbPersonalWords(name);
    let inA = 0;
    let inB = 0;
    a.onChange(() => inA++);
    b.onChange(() => inB++);
    const words = Array.from({ length: 20 }, (_, k) => `word${String(k).padStart(2, '0')}`);
    // Each word is added by both tabs at the same moment: one of them changes the list.
    await Promise.all(words.flatMap((w) => [a.add(w), b.add(w)]));
    expect(await a.words()).toEqual(words);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect([inA, inB]).toEqual([20, 20]);
  });

  it('never holds more than MAX_PERSONAL_WORDS, even with two tabs adding the last one at once', { timeout: 60_000 }, async () => {
    const name = freshDbName();
    // Fill directly to one below the limit, in one transaction.
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open(name, PERSONAL_WORDS_DB.version);
      req.onupgradeneeded = () => req.result.createObjectStore(PERSONAL_WORDS_DB.store);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(PERSONAL_WORDS_DB.store, 'readwrite');
        for (let k = 0; k < MAX_PERSONAL_WORDS - 1; k++) tx.objectStore(PERSONAL_WORDS_DB.store).put(`w${k}`, `w${k}`);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
    const a = createIndexedDbPersonalWords(name);
    const b = createIndexedDbPersonalWords(name);
    const results = await Promise.allSettled([a.add('lastA'), b.add('lastB')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected');
    expect(refused?.status === 'rejected' && refused.reason).toBeInstanceOf(PersonalWordError);
    expect((await a.words()).length).toBe(MAX_PERSONAL_WORDS);
    expect(await rejection(a.add('more'))).toBeInstanceOf(PersonalWordError);
  });

  it('a tab with no listeners still tells the others', async () => {
    const name = freshDbName();
    const quiet = createIndexedDbPersonalWords(name);
    const other = createIndexedDbPersonalWords(name);
    let heard = 0;
    other.onChange(() => heard++);
    await quiet.add('Dijkstra');
    for (let k = 0; k < 100 && heard === 0; k++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(heard).toBe(1);
  });
});
