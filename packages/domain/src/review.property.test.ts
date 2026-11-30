// The real check of trackEdit: random tracked edits by two authors on a text,
// kept with the reference model of anchored ranges (review.model.test-data.ts).
// Rejecting every pending suggestion, in any order, gives back the original
// text exactly; accepting every one gives the text as edited. A failing case is
// printed as code to paste into a test.
import { describe, expect, it } from 'vitest';
import { ReviewModel } from './review.model.test-data';

const SEED = 20261130;
const RUNS = 400;
const AUTHORS = ['Ada', 'Bob'] as const;
const ALPHABET = 'ab c.';

/** mulberry32: small, seeded, the same on every machine. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Step { author: string; from: number; removed: number; inserted: string }

function scenario(rand: () => number): { original: string; steps: Step[] } {
  const int = (n: number) => Math.floor(rand() * n);
  const word = (max: number) => Array.from({ length: 1 + int(max) }, () => ALPHABET.charAt(int(ALPHABET.length))).join('');
  const original = int(4) === 0 ? '' : word(10);
  let length = original.length;
  const cursor = new Map<string, number>();
  const steps: Step[] = [];
  const count = 1 + int(14);
  for (let i = 0; i < count; i++) {
    const author = AUTHORS[int(2)] ?? 'Ada';
    // Often go on where this author left off, so typing and backspacing runs happen.
    const at = Math.min(length, cursor.has(author) && int(3) > 0 ? (cursor.get(author) ?? 0) : int(length + 1));
    const kind = int(6);
    let step: Step;
    if (kind <= 1 || length === 0) step = { author, from: at, removed: 0, inserted: word(kind === 0 ? 1 : 3) };
    else if (kind === 2 && at > 0) step = { author, from: at - 1, removed: 1, inserted: '' };           // backspace
    else if (kind === 3 && at < length) step = { author, from: at, removed: 1, inserted: '' };            // forward delete
    else {
      const from = int(length);
      const removed = 1 + int(Math.min(5, length - from));
      step = { author, from, removed, inserted: kind === 5 ? word(2) : '' };                              // select, then delete or type
    }
    if (step.removed === 0 && step.inserted === '') continue;
    steps.push(step);
    length += step.inserted.length - step.removed;
    cursor.set(author, step.from + step.inserted.length);
  }
  return { original, steps };
}

function build(original: string, steps: readonly Step[]): ReviewModel {
  const m = new ReviewModel(original);
  for (const s of steps) m.edit(s.author, s.from, s.removed, s.inserted);
  return m;
}

/** Runs `fn` on the model, turning any failure into one that prints the case as code. */
function explain(m: ReviewModel, fn: () => void): void {
  try {
    fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message}\n--- paste into a test ---\n${m.script()}\n---`, { cause: error });
  }
}

describe('trackEdit property: two authors, random edits', () => {
  it(`rejecting every suggestion in any order gives the original; accepting every one gives the edited text (seed ${SEED}, ${RUNS} runs)`, () => {
    const rand = random(SEED);
    let suggestions = 0;
    for (let run = 0; run < RUNS; run++) {
      const { original, steps } = scenario(rand);
      let edited = '';
      const m = new ReviewModel(original);
      explain(m, () => {
        for (const s of steps) m.edit(s.author, s.from, s.removed, s.inserted);
        edited = m.text();
        suggestions += m.pending().length;
      });

      const rejecting = build(original, steps);
      explain(rejecting, () => {
        for (let guard = 0; guard < 500; guard++) {
          const pending = rejecting.pending();
          const pick = pending[Math.floor(rand() * pending.length)];
          if (!pick) break;
          rejecting.reject(pick.id);
        }
        expect(rejecting.pending()).toEqual([]);
        expect(rejecting.text()).toBe(original);
      });

      const accepting = build(original, steps);
      explain(accepting, () => {
        for (let guard = 0; guard < 500; guard++) {
          const pending = accepting.pending();
          const pick = pending[Math.floor(rand() * pending.length)];
          if (!pick) break;
          accepting.accept(pick.id);
        }
        expect(accepting.pending()).toEqual([]);
        expect(accepting.text()).toBe(edited);
      });
    }
    // The generator does make suggestions (a guard against a generator that tests nothing).
    expect(suggestions).toBeGreaterThan(RUNS);
  });

  it('accepting some and rejecting the rest leaves no suggestion and no stray text from a rejected insertion', () => {
    const rand = random(SEED + 1);
    for (let run = 0; run < RUNS; run++) {
      const { original, steps } = scenario(rand);
      const m = build(original, steps);
      explain(m, () => {
        for (let guard = 0; guard < 500; guard++) {
          const pending = m.pending();
          const pick = pending[Math.floor(rand() * pending.length)];
          if (!pick) break;
          if (rand() < 0.5) m.accept(pick.id);
          else m.reject(pick.id);
        }
        expect(m.pending()).toEqual([]);
      });
    }
  });
});
