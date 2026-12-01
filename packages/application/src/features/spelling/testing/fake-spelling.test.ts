// The spell check fakes (M4f) pass their own contract suites, as the real adapters will.
import { describe, expect, it } from 'vitest';
import { FakeSpellCheck } from './fake-spell-check';
import { MemoryPersonalWordsDevice } from './memory-personal-words';
import { personalWordsContract } from './personal-words-contract';
import { spellCheckContract } from './spell-check-contract';

spellCheckContract(() => {
  const port = new FakeSpellCheck();
  return {
    port,
    failNextOpen: () => port.failNext(),
    slow: (ms) => {
      port.delayMs = ms;
    },
  };
});

personalWordsContract(() => {
  const device = new MemoryPersonalWordsDevice();
  return { words: device.tab(), make: () => device.tab() };
});

describe('FakeSpellCheck', () => {
  it('counts opens, open checkers and the words sent; an open cancelled during its delay leaves no checker', async () => {
    const port = new FakeSpellCheck({ words: { 'en-US': ['Kubernetes'] }, delayMs: 30 });
    const a = await port.open('en-US');
    expect(await a.check(['Kubernetes', 'kubernetes', 'KUBERNETES'])).toEqual([true, false, true]);
    const ac = new AbortController();
    const p = port.open('de', { signal: ac.signal }).catch((e: unknown) => e);
    ac.abort(new Error('x'));
    expect(await p).toMatchObject({ message: 'x' });
    expect(port.opens).toEqual(['en-US', 'de']);
    expect(port.openCheckers()).toEqual([a]);
    expect(port.checked).toEqual(['Kubernetes', 'kubernetes', 'KUBERNETES']);
    a.close();
    expect(port.openCheckers()).toEqual([]);
  });
});
