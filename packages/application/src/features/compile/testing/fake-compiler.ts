import type { EngineKind, Tool } from '@core/domain';
import { abortable } from '../abortable';
import { CompilerNetworkError, type CompilerPort, type ToolResult, type ToolRun } from '../compiler-port';
import { onePagePdf } from './pdf';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const ENGINES: readonly Tool[] = ['pdflatex', 'xelatex', 'lualatex'];
/** A macro defined as itself, and used. */
const LOOPS = /\\def\\([A-Za-z]+)\{\\\1\}\s*\\\1(?![A-Za-z])/;

type Response = ToolResult | Error | ((req: ToolRun) => ToolResult | Promise<ToolResult>);

export interface FakeCompilerOptions {
  /** Each run() waits this long (setTimeout, so Vitest fake timers control it). Default 0. */
  delayMs?: number;
  /** Progress events warmUp() reports, in order. Default: 0 then 1000 of 1000 bytes. */
  warmUpProgress?: readonly { loadedBytes: number; totalBytes: number | null }[];
}

/**
 * Scriptable CompilerPort for the core's tests.
 *
 * By default it simulates the tools well enough for the compile loop:
 * - an engine run writes `<base>.pdf` (one page, showing the \section titles),
 *   `<base>.aux` (with \citation, \bibstyle, \bibdata), `<base>.bcf` when biblatex
 *   is loaded and `<base>.idx` when \makeindex is used;
 * - any control sequence starting with `\undefined` is an error at its line
 *   (`! Undefined control sequence.` and `l.<n>` in the log, exit code 1) that
 *   TeX recovers from: by default the run goes on, lists every such error and
 *   writes its PDF; with `options.haltOnError` it stops at the first one, as
 *   `--halt-on-error` does ("==> Fatal error occurred"), and writes nothing;
 * - a missing \input file is a give-up in both modes, with the log the real
 *   engine writes (the not-found error, "! Emergency stop.", then `l.<n>`, then
 *   "==> Fatal error occurred") and no output;
 * - a missing main file is an error;
 * - an engine run whose main file defines a macro as itself and uses it (`\def\a{\a}\a`) never ends, as TeX
 *   never does on it: only its signal ends it;
 * - bibtex needs `<base>.aux` with \bibdata and the .bib file, and writes `<base>.bbl`;
 * - biber needs `<base>.bcf` and writes `<base>.bbl`; makeindex needs `<base>.idx`
 *   and writes `<base>.ind`;
 * - every engine run reports the class and packages it "fetched" as
 *   `fetchedTexFiles`, and counts those not in `prefetch` as `treeFetches`.
 *
 * Override with enqueue() (one-shot answers, in order), setHandler() (every run),
 * or failNetwork() (the next runs reject with CompilerNetworkError).
 */
export class FakeCompiler implements CompilerPort {
  /** Every run() request, in call order. */
  readonly runs: ToolRun[] = [];
  warmUpCalls = 0;
  disposed = false;
  /** Runs started and not yet settled. */
  inFlight = 0;

  private readonly queue: Response[] = [];
  private handler: ((req: ToolRun) => ToolResult | Promise<ToolResult>) | null = null;
  private networkFailures = 0;
  private readonly delayMs: number;
  private readonly progress: readonly { loadedBytes: number; totalBytes: number | null }[];

  constructor(options: FakeCompilerOptions = {}) {
    this.delayMs = options.delayMs ?? 0;
    this.progress = options.warmUpProgress ?? [
      { loadedBytes: 0, totalBytes: 1000 },
      { loadedBytes: 1000, totalBytes: 1000 },
    ];
  }

  /** One-shot answers for the next runs: a result, an error to reject with, or a function. */
  enqueue(...responses: Response[]): this {
    this.queue.push(...responses);
    return this;
  }

  /** Answer every run with this function (after the queue is empty). null restores the simulator. */
  setHandler(handler: ((req: ToolRun) => ToolResult | Promise<ToolResult>) | null): this {
    this.handler = handler;
    return this;
  }

  /** The next `times` runs reject with CompilerNetworkError. */
  failNetwork(times = 1): this {
    this.networkFailures += times;
    return this;
  }

  async warmUp(onProgress?: (p: { loadedBytes: number; totalBytes: number | null }) => void): Promise<void> {
    this.assertAlive();
    this.warmUpCalls++;
    for (const p of this.progress) onProgress?.(p);
  }

  async run(req: ToolRun, opts: { signal?: AbortSignal } = {}): Promise<ToolResult> {
    this.assertAlive();
    this.runs.push(req);
    this.inFlight++;
    try {
      opts.signal?.throwIfAborted();
      return await abortable(this.answer(req, opts.signal), opts.signal);
    } finally {
      this.inFlight--;
    }
  }

  private async answer(req: ToolRun, signal: AbortSignal | undefined): Promise<ToolResult> {
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    // An aborted run takes no scripted answer: those are for the runs that end.
    signal?.throwIfAborted();
    if (this.networkFailures > 0) {
      this.networkFailures--;
      throw new CompilerNetworkError('FakeCompiler: simulated network failure');
    }
    const next = this.queue.shift();
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next(req);
    if (next) return next;
    if (this.handler) return this.handler(req);
    if (ENGINES.includes(req.tool) && LOOPS.test(stripComments(readText(req.files, req.mainFile) ?? ''))) return new Promise(() => {});
    return this.simulate(req);
  }

  dispose(): void {
    this.disposed = true;
  }

  /** The default simulation, public so a handler can wrap it. */
  simulate(req: ToolRun): ToolResult {
    const base = req.mainFile.replace(/\.tex$/, '');
    if (ENGINES.includes(req.tool)) return this.simulateEngine(req, base);
    if (req.tool === 'bibtex') return simulateBibtex(req.files, base);
    if (req.tool === 'biber') return simulateBiber(req.files, base);
    return simulateMakeindex(req.files, base);
  }

  private simulateEngine(req: ToolRun, base: string): ToolResult {
    const engine = req.tool as EngineKind;
    const log: string[] = [`This is FakeCompiler (${engine})`, `(./${req.mainFile}`];
    const main = readText(req.files, req.mainFile);
    if (main === null) return result(1, [...log, `! I can't find file \`${req.mainFile}'.`]);

    const fetched = new Set<string>();
    const cls = /\\documentclass(?:\[[^\]]*\])?\{([^}]+)\}/.exec(stripComments(main));
    if (!cls) {
      return result(1, [...log, '! LaTeX Error: Missing \\begin{document}.', 'l.1 ']);
    }
    fetched.add(`tex/latex/base/${cls[1]}.cls`);

    // Walk the main file and every \input / \include, in order. Errors go to the log as they come;
    // `stop` ends the run (a give-up, or any error with haltOnError).
    const halt = req.options?.haltOnError === true;
    const sources: { path: string; text: string }[] = [];
    let errors = 0;
    let stop = false;
    const visit = (path: string, text: string, depth: number): void => {
      sources.push({ path, text: '' });
      const source = sources[sources.length - 1] as { path: string; text: string };
      const lines = text.split('\n');
      for (let i = 0; i < lines.length && !stop; i++) {
        const raw = lines[i] ?? '';
        const line = stripComments(raw);
        const undefinedCs = /\\undefined[A-Za-z]*/.exec(line);
        if (undefinedCs) {
          errors++;
          log.push('! Undefined control sequence.', `l.${i + 1} ${raw}`, '');
          if (halt) {
            stop = true;
            break;
          }
        }
        source.text += `${line}\n`;
        for (const m of line.matchAll(/\\(?:input|include)\{([^}]+)\}/g)) {
          const name = m[1] ?? '';
          const target = req.files.has(name) ? name : `${name}.tex`;
          const child = readText(req.files, target);
          if (child === null) {
            errors++;
            stop = true;
            log.push(
              `! LaTeX Error: File \`${name.endsWith('.tex') ? name : `${name}.tex`}' not found.`, '',
              'Type X to quit or <RETURN> to proceed,', 'or enter new name. (Default extension: tex)', '',
              'Enter file name: ', '! Emergency stop.', '<read *> ', '         ', `l.${i + 1} ${raw}`,
              '*** (cannot \\read from terminal in nonstop modes)',
            );
            return;
          }
          if (depth > 10) {
            errors++;
            stop = true;
            log.push('! TeX capacity exceeded, sorry [text input levels=10].');
            return;
          }
          log.push(`(./${target}`);
          visit(target, child, depth + 1);
          if (stop) return;
          log.push(')');
        }
      }
    };
    visit(req.mainFile, main, 0);
    if (stop) {
      log.push('!  ==> Fatal error occurred, no output PDF file produced!');
      return result(1, log);
    }

    const all = sources.map((s) => stripComments(s.text)).join('\n');
    for (const m of all.matchAll(/\\usepackage(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
      for (const pkg of (m[1] ?? '').split(',')) fetched.add(`tex/latex/${pkg.trim()}/${pkg.trim()}.sty`);
    }
    const cites = [...all.matchAll(/\\(?:no)?cite[a-zA-Z]*\*?(?:\[[^\]]*\])*\{([^}]+)\}/g)].flatMap((m) =>
      (m[1] ?? '').split(',').map((k) => k.trim()),
    );
    const bibdata = /\\bibliography\{([^}]+)\}/.exec(all)?.[1];
    const bibstyle = /\\bibliographystyle\{([^}]+)\}/.exec(all)?.[1];
    const biblatex = /\\usepackage(?:\[[^\]]*\])?\{biblatex\}/.test(all);
    const resources = [...all.matchAll(/\\addbibresource\{([^}]+)\}/g)].map((m) => m[1] ?? '');
    const makeindex = /\\makeindex\b/.test(all);
    const indexEntries = [...all.matchAll(/\\index\{([^}]+)\}/g)].map((m) => m[1] ?? '');
    const titles = [...all.matchAll(/\\section\*?\{([^}]+)\}/g)].map((m) => m[1] ?? '');

    const aux = ['\\relax'];
    if (biblatex) for (const k of cites) aux.push(`\\abx@aux@cite{0}{${k}}`);
    else for (const k of cites) aux.push(`\\citation{${k}}`);
    if (bibstyle) aux.push(`\\bibstyle{${bibstyle}}`);
    if (bibdata) aux.push(`\\bibdata{${bibdata}}`);
    aux.push(`\\gdef \\@abspage@last{1}`);

    const outputs = new Map<string, Uint8Array>([
      [`${base}.aux`, encoder.encode(`${aux.join('\n')}\n`)],
      [`${base}.pdf`, onePagePdf(titles.length > 0 ? titles.join(' ') : 'FakeCompiler')],
    ]);
    if (biblatex) {
      const bcf = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<bcf:controlfile xmlns:bcf="https://sourceforge.net/projects/biblatex">',
        ...resources.map((r) => `  <bcf:datasource type="file" datatype="bibtex">${r}</bcf:datasource>`),
        ...cites.map((k, i) => `  <bcf:citekey order="${i + 1}">${k}</bcf:citekey>`),
        '</bcf:controlfile>',
      ];
      outputs.set(`${base}.bcf`, encoder.encode(`${bcf.join('\n')}\n`));
    }
    if (makeindex) {
      outputs.set(`${base}.idx`, encoder.encode(indexEntries.map((e) => `\\indexentry{${e}}{1}\n`).join('')));
    }

    const hasBbl = req.files.has(`${base}.bbl`);
    if (!hasBbl) {
      for (const k of cites) log.push(`LaTeX Warning: Citation \`${k}' on page 1 undefined on input line 1.`);
    }
    log.push(')', `Output written on ${base}.pdf (1 page).`);

    const prefetch = new Set(req.prefetch ?? []);
    const fetchedTexFiles = [...fetched];
    return {
      exitCode: errors > 0 ? 1 : 0,
      log: `${log.join('\n')}\n`,
      outputs,
      fetchedTexFiles,
      treeFetches: fetchedTexFiles.filter((f) => !prefetch.has(f)).length,
      ms: this.delayMs,
    };
  }

  private assertAlive(): void {
    if (this.disposed) throw new Error('FakeCompiler: used after dispose()');
  }
}

function simulateBibtex(files: ReadonlyMap<string, Uint8Array>, base: string): ToolResult {
  const aux = readText(files, `${base}.aux`);
  if (aux === null) return result(2, [`I couldn't open file name \`${base}.aux'`]);
  const bibdata = /\\bibdata\{([^}]+)\}/.exec(aux)?.[1];
  if (!bibdata) return result(2, [`I found no \\bibdata command---while reading file ${base}.aux`]);
  const keys = [...aux.matchAll(/\\citation\{([^}]+)\}/g)].map((m) => m[1] ?? '');
  const entries = new Map<string, string>();
  for (const name of bibdata.split(',')) {
    const bib = readText(files, name.endsWith('.bib') ? name : `${name}.bib`);
    if (bib === null) return result(2, [`I couldn't open database file ${name}.bib`]);
    for (const m of bib.matchAll(/@(\w+)\s*\{\s*([^,\s]+)\s*,/g)) entries.set(m[2] ?? '', m[1] ?? '');
  }
  const found = keys.filter((k) => entries.has(k));
  const missing = keys.filter((k) => !entries.has(k));
  const bbl = [
    `\\begin{thebibliography}{${found.length}}`,
    ...found.map((k) => `\\bibitem{${k}}\nEntry ${k}.`),
    '\\end{thebibliography}',
  ];
  const log = ['This is FakeCompiler (bibtex)', ...missing.map((k) => `Warning--I didn't find a database entry for "${k}"`)];
  return {
    exitCode: missing.length > 0 ? 1 : 0,
    log: `${log.join('\n')}\n`,
    outputs: new Map([
      [`${base}.bbl`, encoder.encode(`${bbl.join('\n')}\n`)],
      [`${base}.blg`, encoder.encode(`${log.join('\n')}\n`)],
    ]),
    fetchedTexFiles: [],
    treeFetches: 0,
    ms: 0,
  };
}

function simulateBiber(files: ReadonlyMap<string, Uint8Array>, base: string): ToolResult {
  const bcf = readText(files, `${base}.bcf`);
  if (bcf === null) return result(2, [`ERROR - Cannot find control file '${base}.bcf'!`]);
  const resources = [...bcf.matchAll(/<bcf:datasource[^>]*>([^<]+)<\/bcf:datasource>/g)].map((m) => m[1] ?? '');
  const keys = [...bcf.matchAll(/<bcf:citekey[^>]*>([^<]+)<\/bcf:citekey>/g)].map((m) => m[1] ?? '');
  const entries = new Map<string, string>();
  for (const r of resources) {
    const bib = readText(files, r);
    if (bib === null) return result(2, [`ERROR - Cannot find '${r}'!`]);
    for (const m of bib.matchAll(/@(\w+)\s*\{\s*([^,\s]+)\s*,/g)) entries.set(m[2] ?? '', m[1] ?? '');
  }
  const bbl = [
    '\\refsection{0}',
    ...keys.filter((k) => entries.has(k)).map((k) => `  \\entry{${k}}{${entries.get(k)}}{}\n  \\endentry`),
    '\\endrefsection',
  ];
  return {
    exitCode: 0,
    log: 'This is FakeCompiler (biber)\n',
    outputs: new Map([
      [`${base}.bbl`, encoder.encode(`${bbl.join('\n')}\n`)],
      [`${base}.blg`, encoder.encode('This is FakeCompiler (biber)\n')],
    ]),
    fetchedTexFiles: [],
    treeFetches: 0,
    ms: 0,
  };
}

function simulateMakeindex(files: ReadonlyMap<string, Uint8Array>, base: string): ToolResult {
  const idx = readText(files, `${base}.idx`);
  if (idx === null) return result(1, [`Can't find input file ${base}.idx.`]);
  const items = [...idx.matchAll(/\\indexentry\{([^}]+)\}\{(\d+)\}/g)].map((m) => `  \\item ${m[1]}, ${m[2]}`);
  return {
    exitCode: 0,
    log: 'This is FakeCompiler (makeindex)\n',
    outputs: new Map([
      [`${base}.ind`, encoder.encode(['\\begin{theindex}', ...items, '\\end{theindex}', ''].join('\n'))],
      [`${base}.ilg`, encoder.encode('This is FakeCompiler (makeindex)\n')],
    ]),
    fetchedTexFiles: [],
    treeFetches: 0,
    ms: 0,
  };
}

function readText(files: ReadonlyMap<string, Uint8Array>, path: string): string | null {
  const bytes = files.get(path);
  return bytes ? decoder.decode(bytes) : null;
}

function stripComments(line: string): string {
  return line.replace(/(^|[^\\])%.*$/gm, '$1');
}

function result(exitCode: number, log: readonly string[]): ToolResult {
  return { exitCode, log: `${log.join('\n')}\n`, outputs: new Map(), fetchedTexFiles: [], treeFetches: 0, ms: 0 };
}
