import { describe, expect, it } from 'vitest';
import { MAX_PERSONAL_WORD_LENGTH, PersonalWordError, type PersonalWordsPort } from '../../ports/personal-words';
import { registrar, type ContractOptions } from '../../shared/testing/contracts/helpers';

/** What personalWordsContract needs: a port on a device that holds no words, and another tab (or a page reload) on the same device. */
export interface PersonalWordsHarness {
  words: PersonalWordsPort;
  /** Another tab on the same device, or the same page reloaded. */
  make(): PersonalWordsPort;
}

const C = {
  empty: 'a new device holds no words',
  add: 'add keeps a word as given, case and all; words() is sorted by code unit; a word added twice is there once',
  remove: 'remove takes a word away; removing one that is not there changes nothing',
  refused: 'add rejects with PersonalWordError for an empty word, white space, a control character and a word too long, storing nothing',
  persist: 'the words survive a reload of the page',
  change: 'onChange fires in this tab and in another for a real change, once, and not for a change that changes nothing; its unsubscribe works',
} as const;

/** The case names of personalWordsContract, for `expectedFailures`. */
export const PERSONAL_WORDS_CASES: readonly string[] = Object.values(C);

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

const settle = (ms = 50): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits (real time, up to a second) until `done` holds. */
async function until(done: () => boolean): Promise<void> {
  for (let k = 0; k < 100 && !done(); k++) await settle(10);
}

/** Registers the PersonalWordsPort contract. `factory` gives a fresh device for each test. Real timers throughout. */
export function personalWordsContract(factory: () => PersonalWordsHarness | Promise<PersonalWordsHarness>, options?: ContractOptions): void {
  describe('PersonalWordsPort contract', () => {
    const test = registrar(it, options, PERSONAL_WORDS_CASES);

    test(C.empty, async () => {
      const h = await factory();
      expect(await h.words.words()).toEqual([]);
    });

    test(C.add, async () => {
      const h = await factory();
      for (const w of ['kubernetes', 'Kubernetes', 'Zotero', 'añadir', "l'Oréal", 'Zotero']) await h.words.add(w);
      expect(await h.words.words()).toEqual(['Kubernetes', 'Zotero', 'añadir', 'kubernetes', "l'Oréal"]);
    });

    test(C.remove, async () => {
      const h = await factory();
      await h.words.add('Overleafy');
      await h.words.add('texlab');
      await h.words.remove('Overleafy');
      await h.words.remove('absent');
      await h.words.remove('TEXLAB');
      expect(await h.words.words()).toEqual(['texlab']);
    });

    test(C.refused, async () => {
      const h = await factory();
      for (const w of ['', 'two words', 'tab\tbed', 'line\nbreak', 'nul\u0000', '‮flip', 'x'.repeat(MAX_PERSONAL_WORD_LENGTH + 1)]) {
        expect(await rejection(h.words.add(w)), JSON.stringify(w.slice(0, 20))).toBeInstanceOf(PersonalWordError);
      }
      await h.words.add('y'.repeat(MAX_PERSONAL_WORD_LENGTH));
      expect(await h.words.words()).toEqual(['y'.repeat(MAX_PERSONAL_WORD_LENGTH)]);
    });

    test(C.persist, async () => {
      const h = await factory();
      await h.words.add('Lovelace');
      await h.words.add('biber');
      expect(await h.make().words()).toEqual(['Lovelace', 'biber']);
    });

    test(C.change, async () => {
      const h = await factory();
      const other = h.make();
      let here = 0;
      let there = 0;
      const offHere = h.words.onChange(() => here++);
      other.onChange(() => there++);
      await h.words.add('Lamport');
      await until(() => here >= 1 && there >= 1);
      await settle();
      expect([here, there]).toEqual([1, 1]);
      expect(await other.words()).toEqual(['Lamport']);
      await h.words.add('Lamport');
      await h.words.remove('absent');
      await settle();
      expect([here, there]).toEqual([1, 1]);
      await other.remove('Lamport');
      await until(() => here >= 2 && there >= 2);
      await settle();
      expect([here, there]).toEqual([2, 2]);
      offHere();
      await other.add('Knuth');
      await until(() => there >= 3);
      await settle();
      expect([here, there]).toEqual([2, 3]);
    });
  });
}
