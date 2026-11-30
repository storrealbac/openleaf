import { spellWords } from '@core/domain';
import { describe, expect, it } from 'vitest';
import { spellingStats } from '../src/spelling';
import { mount } from './mount';
import { afterPause, standInSource, wait } from './spelling-source';

// What the spell check costs on a 1 MB file (Review Focus 3): finding the words once per pause,
// off the keystroke path, and a keystroke that never waits for it.

function megabyte(): string {
  const para =
    'The quick brown fox jumps over the lazy dog, as the \\emph{careful} reader sees in \\cite{knuth84} and $x_{maxx}$ here; teh end. % a comment\n';
  const parts = ['\\documentclass{article}\n\\begin{document}\n'];
  let length = parts[0]?.length ?? 0;
  for (let n = 0; length < 1_000_000; n++) {
    const chunk = `\\section{Results and discussion}\n${para.repeat(8)}\n`;
    parts.push(chunk);
    length += chunk.length;
  }
  parts.push('\\end{document}\n');
  return parts.join('');
}

describe('spelling: the cost on 1 MB', () => {
  it('finds the words of 1 MB in well under 50 ms, once per pause, and sends only the visible ones', async () => {
    const text = megabyte();
    expect(text.length).toBeGreaterThan(1_000_000);
    // Warm (as after the first pass of a session); the first, cold run is measured by the editor below.
    const runs: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      spellWords(text);
      runs.push(performance.now() - t);
    }
    const s = standInSource(['teh']);
    const finds = spellingStats.finds;
    const { view } = await mount({ initialText: text, spelling: s.source });
    await expect.poll(() => s.checks.length, { timeout: 3000 }).toBe(1);
    expect(spellingStats.finds).toBe(finds + 1);
    const firstPass = { find: spellingStats.lastFindMs, pass: spellingStats.lastPassMs };
    // About 130,000 words in the file; a screenful is sent.
    expect(s.checks[0]?.length).toBeLessThan(100);

    // Typing: a keystroke is CodeMirror's own work; nothing of the spell check runs in it.
    const keys: number[] = [];
    const findsBefore = spellingStats.finds;
    for (let i = 0; i < 20; i++) {
      const t = performance.now();
      view.dispatch({ changes: { from: 40_000, insert: 'a' }, userEvent: 'input.type' });
      keys.push(performance.now() - t);
      await wait(20);
    }
    expect(spellingStats.finds).toBe(findsBefore);
    await afterPause();
    expect(spellingStats.finds).toBe(findsBefore + 1);
    const pause = { find: spellingStats.lastFindMs, pass: spellingStats.lastPassMs };

    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
    const report = {
      spellWordsWarmMs: runs.map((x) => +x.toFixed(1)),
      openFindMs: +firstPass.find.toFixed(1),
      openPassMs: +firstPass.pass.toFixed(1),
      pauseFindMs: +pause.find.toFixed(1),
      pausePassMs: +pause.pass.toFixed(1),
      keystrokeMedianMs: +median(keys).toFixed(2),
      keystrokeMaxMs: +Math.max(...keys).toFixed(2),
    };
    console.info(`spelling cost on ${text.length} characters: ${JSON.stringify(report)}`);
    // Review Focus 3: finding the words of 1 MB under 50 ms (the median of warm runs; alone on
    // this machine about 8 to 12 ms). One whole pass is a single measure, slower when the other
    // test files run beside this one: a loose bound, the figures are in the log.
    expect(median(runs)).toBeLessThan(50);
    expect(pause.pass).toBeLessThan(150);
    expect(median(keys)).toBeLessThan(16);
  });
});
