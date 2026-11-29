// The scripting knobs the core's tests rely on, beyond the contract.
import { describe, expect, it, vi } from 'vitest';
import { CompilerNetworkError, type ToolResult } from '../ports/compiler';
import { FakeCompiler } from './fake-compiler';

const utf8 = (s: string) => new TextEncoder().encode(s);
const HELLO = utf8('\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}\n\\section{Intro}\n\\end{document}\n');
const run = (c: FakeCompiler, prefetch?: string[]) =>
  c.run({ tool: 'pdflatex', mainFile: 'main.tex', files: new Map([['main.tex', HELLO]]), ...(prefetch ? { prefetch } : {}) });

describe('FakeCompiler scripting', () => {
  it('answers from the queue first, in order, then simulates', async () => {
    const canned: ToolResult = { exitCode: 7, log: 'canned', outputs: new Map(), fetchedTexFiles: [], treeFetches: 0, ms: 1 };
    const c = new FakeCompiler().enqueue(canned, new Error('boom'));
    expect((await run(c)).exitCode).toBe(7);
    await expect(run(c)).rejects.toThrow('boom');
    expect((await run(c)).exitCode).toBe(0);
    expect(c.runs).toHaveLength(3);
  });

  it('rejects with CompilerNetworkError when told to, then recovers', async () => {
    const c = new FakeCompiler().failNetwork();
    await expect(run(c)).rejects.toBeInstanceOf(CompilerNetworkError);
    expect((await run(c)).exitCode).toBe(0);
  });

  it('counts tree fetches not covered by prefetch', async () => {
    const c = new FakeCompiler();
    const first = await run(c);
    expect(first.treeFetches).toBe(2);
    expect([...first.fetchedTexFiles].sort()).toEqual(['tex/latex/base/article.cls', 'tex/latex/tikz/tikz.sty']);
    const second = await run(c, [...first.fetchedTexFiles]);
    expect(second.treeFetches).toBe(0);
  });

  it('waits delayMs on fake timers', async () => {
    vi.useFakeTimers();
    try {
      const c = new FakeCompiler({ delayMs: 500 });
      let done = false;
      const p = run(c).then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(499);
      expect(done).toBe(false);
      expect(c.inFlight).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await p;
      expect(done).toBe(true);
      expect(c.inFlight).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the section titles in its PDF', async () => {
    const pdf = (await run(new FakeCompiler())).outputs.get('main.pdf');
    expect(new TextDecoder().decode(pdf)).toContain('(Intro) Tj');
  });

  it('refuses to run after dispose', async () => {
    const c = new FakeCompiler();
    c.dispose();
    await expect(run(c)).rejects.toThrow();
  });
});
