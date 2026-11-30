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

describe('FakeCompiler errors, as the engine has them (M4d)', () => {
  const doc = (body: string) => utf8(`\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`);
  const compile = (c: FakeCompiler, body: string, options?: { haltOnError?: boolean }, extra: Record<string, string> = {}) =>
    c.run({
      tool: 'pdflatex',
      mainFile: 'main.tex',
      files: new Map([['main.tex', doc(body)], ...Object.entries(extra).map(([p, t]) => [p, utf8(t)] as const)]),
      ...(options ? { options } : {}),
    });
  const GAVE_UP = /^! Emergency stop\.|==> Fatal error occurred/m;

  it('by default goes on past an error TeX recovers from: every error with its line, and a PDF with the text after them', async () => {
    const r = await compile(new FakeCompiler(), '\\undefinedA\n\\section{Middle}\n\\undefinedB\n\\section{After}');
    expect(r.exitCode).toBe(1);
    expect(r.log).toContain('! Undefined control sequence.\nl.3 \\undefinedA');
    expect(r.log).toContain('! Undefined control sequence.\nl.5 \\undefinedB');
    expect(r.log).not.toMatch(GAVE_UP);
    expect(new TextDecoder().decode(r.outputs.get('main.pdf'))).toContain('(Middle After) Tj');
  });

  it('with haltOnError stops at the first error and writes no PDF', async () => {
    const r = await compile(new FakeCompiler(), '\\undefinedA\n\\undefinedB\n\\section{After}', { haltOnError: true });
    expect(r.exitCode).toBe(1);
    expect(r.log).toContain('l.3 \\undefinedA');
    expect(r.log).not.toContain('undefinedB');
    expect(r.log).toMatch(/==> Fatal error occurred, no output PDF file produced!/);
    expect(r.outputs.has('main.pdf')).toBe(false);
    expect(r.outputs.has('main.aux')).toBe(false);
  });

  for (const halt of [false, true]) {
    it(`a missing \\input file is a give-up${halt ? ' with haltOnError' : ' by default'}: the engine's emergency stop, its line, no PDF`, async () => {
      const r = await compile(new FakeCompiler(), 'Before.\n\\input{chapters/missing}\n\\section{After}', { haltOnError: halt });
      expect(r.exitCode).toBe(1);
      expect(r.log).toContain("! LaTeX Error: File `chapters/missing.tex' not found.");
      // What the real engine writes (packages/domain/src/log-fixtures.real.test-data.ts, missing-input): the line after the stop.
      expect(r.log).toMatch(/Enter file name: \n! Emergency stop\.\n<read \*> \n[^\n]*\nl\.4 \\input\{chapters\/missing\}/);
      expect(r.log).toMatch(GAVE_UP);
      expect(r.outputs.has('main.pdf')).toBe(false);
    });
  }

  it('an error before a missing file is listed too, and the give-up still ends the run', async () => {
    const r = await compile(new FakeCompiler(), '\\undefinedA\n\\input{gone}\n\\undefinedB');
    expect(r.log).toContain('l.3 \\undefinedA');
    expect(r.log).toContain("File `gone.tex' not found.");
    expect(r.log).not.toContain('undefinedB');
    expect(r.outputs.has('main.pdf')).toBe(false);
  });

  it('an error in an \\input file is at its line there, and the run goes on after it', async () => {
    const r = await compile(new FakeCompiler(), '\\input{intro}\n\\section{After}', {}, { 'intro.tex': 'Text.\n\\undefinedC\n' });
    expect(r.log).toMatch(/\(\.\/intro\.tex\n! Undefined control sequence\.\nl\.2 \\undefinedC/);
    expect(new TextDecoder().decode(r.outputs.get('main.pdf'))).toContain('(After) Tj');
  });
});

