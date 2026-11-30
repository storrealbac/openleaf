import { nextStep, parseLatexLog, startPlan, type CompilePlan, type Diagnostic, type EngineKind, type Tool } from '@core/domain';
import type { CompileState } from '../index';
import { CompilerNetworkError, type CompilerPort, type ToolResult } from '../ports/compiler';

export type DoneState = Extract<CompileState, { status: 'done' }>;

export interface CompileInput {
  compiler: CompilerPort;
  engine: EngineKind;
  mainFile: string;
  /** Project files as bytes: texts encoded as UTF-8, binaries as stored. */
  sources: ReadonlyMap<string, Uint8Array>;
  /** Aux files carried over from earlier compiles. */
  aux: ReadonlyMap<string, Uint8Array>;
  prefetch: readonly string[];
  /** The plan the previous compile ended with, so its memory carries over. */
  plan: CompilePlan | undefined;
  /** The last good PDF and SyncTeX, shown until this compile has a better one. */
  previousPdf: Uint8Array | null;
  previousSynctex: Uint8Array | null;
  /** Given to every engine run (not to bibtex, biber or makeindex). */
  options: { haltOnError: boolean; draft: boolean };
  /** Called before each engine pass, with the newest PDF available at that point. */
  onPass(pass: number, pdf: Uint8Array | null): void;
  /** Checked after every await; when true the loop stops and returns null. */
  isCancelled(): boolean;
}

export interface CompileOutput {
  state: DoneState;
  /** Aux files for the next compile. Unchanged unless the outcome is ok. */
  aux: ReadonlyMap<string, Uint8Array>;
  /** Plan for the next compile's startPlan. Unchanged unless the outcome is ok. */
  plan: CompilePlan | undefined;
  /** The input prefetch plus every TeX file fetched during this compile, in first-seen order. */
  prefetch: readonly string[];
}

const ENGINES: readonly Tool[] = ['pdflatex', 'xelatex', 'lualatex'];
const HELPER_DIAGNOSTIC_LIMIT = 20;

/**
 * One compile: asks the domain planner for each step, runs it on the compiler,
 * merges its outputs into the aux files, and repeats until the planner stops.
 * Returns null when cancelled; never throws for compiler failures.
 */
export async function runCompile(input: CompileInput): Promise<CompileOutput | null> {
  const base = input.mainFile.replace(/\.[^./]*$/, '');
  const pdfPath = `${base}.pdf`;
  const synctexPath = `${base}.synctex.gz`;
  /** Outputs that are results or logs, not inputs to later runs. */
  const notAux = new Set([pdfPath, synctexPath, `${base}.synctex`, `${base}.log`, `${base}.blg`, `${base}.ilg`]);

  const aux = new Map(input.aux);
  const prefetch = [...input.prefetch];
  const seen = new Set(prefetch);
  const helperDiagnostics: Diagnostic[] = [];
  let plan = startPlan(input.engine, input.mainFile, input.plan);
  let step: Tool | null;
  ({ step, plan } = nextStep(plan, null));

  let passes = 0;
  let ms = 0;
  let pdf: Uint8Array | null = null;
  let synctex: Uint8Array | null = null;
  let last: ToolResult | null = null;

  const done = (outcome: DoneState['outcome'], log: string, diagnostics: readonly Diagnostic[]): CompileOutput => {
    const ok = outcome === 'ok';
    return {
      state: {
        status: 'done',
        outcome,
        pdf: ok ? pdf ?? input.previousPdf : input.previousPdf,
        synctex: ok ? synctex ?? (pdf ? null : input.previousSynctex) : input.previousSynctex,
        diagnostics,
        log,
        passes,
        ms,
      },
      aux: ok ? aux : input.aux,
      plan: ok ? plan : input.plan,
      prefetch,
    };
  };

  while (step) {
    const ran = step;
    const isEngine = ENGINES.includes(ran);
    if (isEngine) {
      passes++;
      input.onPass(passes, pdf ?? input.previousPdf);
    }
    const files = new Map(input.sources);
    for (const [path, bytes] of aux) files.set(path, bytes);

    let result: ToolResult;
    try {
      result = await input.compiler.run({
        tool: ran,
        mainFile: input.mainFile,
        files,
        prefetch: [...prefetch],
        ...(isEngine ? { options: { ...input.options } } : {}),
      });
    } catch (error) {
      if (input.isCancelled()) return null;
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof CompilerNetworkError) return done('network-error', message, []);
      return done('latex-error', message, [{ severity: 'error', file: null, line: null, message }]);
    }
    if (input.isCancelled()) return null;

    ms += result.ms;
    for (const f of result.fetchedTexFiles) {
      if (!seen.has(f)) {
        seen.add(f);
        prefetch.push(f);
      }
    }
    for (const [path, bytes] of result.outputs) {
      if (path === pdfPath) pdf = bytes;
      else if (path === synctexPath) synctex = bytes;
      else if (!notAux.has(path)) aux.set(path, bytes);
    }
    if (isEngine) last = result;
    else if (result.exitCode !== 0) helperDiagnostics.push(...helperProblems(ran, result));

    const observed = new Map(input.sources);
    for (const [path, bytes] of aux) observed.set(path, bytes);
    ({ step, plan } = nextStep(plan, { tool: ran, exitCode: result.exitCode, log: result.log, files: observed }));
  }

  const log = last?.log ?? '';
  const diagnostics = [...parseLatexLog(log, input.mainFile), ...helperDiagnostics];
  return done(last && last.exitCode === 0 ? 'ok' : 'latex-error', log, diagnostics);
}

/** The error and warning lines of a helper (bibtex, biber, makeindex) that exited non-zero. */
function helperProblems(tool: Tool, result: ToolResult): Diagnostic[] {
  const severity = result.exitCode >= 2 ? 'error' : 'warning';
  const lines = result.log
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /error|warning|couldn't|can't|cannot|not find|didn't find/i.test(l))
    .slice(0, HELPER_DIAGNOSTIC_LIMIT);
  const messages = lines.length > 0 ? lines : [`${tool} exited with code ${result.exitCode}`];
  return messages.map((message) => ({ severity, file: null, line: null, message: `${tool}: ${message}` }));
}
