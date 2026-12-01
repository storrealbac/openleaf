import { nextStep, parseLatexLog, startPlan, type CompilePlan, type Diagnostic, type EngineKind, type Tool } from '@core/domain';
import type { CompileState } from './api';
import { CompilerNetworkError, type CompilerPort, type ToolResult } from './compiler-port';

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
  /** The PDF and SyncTeX shown now, kept until this compile has one to show (see Totals.shown). */
  previousPdf: Uint8Array | null;
  previousSynctex: Uint8Array | null;
  /** Given to every engine run (not to bibtex, biber or makeindex). */
  options: { haltOnError: boolean; draft: boolean };
  /** Called before each engine pass, with the newest PDF available at that point and its SyncTeX data. */
  onPass(pass: number, pdf: Uint8Array | null, synctex: Uint8Array | null): void;
  /** Given to every run. Once aborted, the run in flight ends, and the loop stops and returns null. */
  signal: AbortSignal;
}

export interface CompileOutput {
  state: DoneState;
  /** Aux files for the next compile. Unchanged unless the compile's PDF is shown (see runCompile). */
  aux: ReadonlyMap<string, Uint8Array>;
  /** Plan for the next compile's startPlan. Unchanged unless the compile's PDF is shown. */
  plan: CompilePlan | undefined;
  /** The input prefetch plus every TeX file fetched during this compile, in first-seen order. */
  prefetch: readonly string[];
}

const ENGINES: readonly Tool[] = ['pdflatex', 'xelatex', 'lualatex'];
const HELPER_DIAGNOSTIC_LIMIT = 20;

/**
 * What TeX prints when it gives up on the job rather than going on past an
 * error: an emergency stop (a missing file in nonstop mode, a document with no
 * \end), a fatal error (a capacity exceeded, --halt-on-error), 100 errors in
 * one paragraph, an internal confusion. The pages shipped out before may still
 * be written to a PDF; that PDF is not shown.
 */
const GAVE_UP =
  /^! Emergency stop\.|==> Fatal error occurred|^\(That makes 100 errors|^\*\*\* \(job aborted|^! TeX capacity exceeded|^! This can't happen|I can't go on meeting you like this/m;

/**
 * One compile: asks the domain planner for each step, runs it on the compiler,
 * merges its outputs into the aux files, and repeats until the planner stops.
 * Returns null when its signal is aborted; never throws for compiler failures.
 *
 * Errors (M4d). By default (haltOnError false) TeX goes on past an error and
 * writes the PDF it can. An engine run that exits non-zero but wrote a PDF and
 * did not give up (GAVE_UP) "went on past its errors": its PDF and SyncTeX are
 * shown with the outcome latex-error and every error of its log listed; the
 * planner sees it as a finished run, so the passes go on while the aux files
 * change and the helpers run, as latexmk -f does; and its aux files and plan
 * are carried to the next compile, as Overleaf does. A run that gave up or
 * wrote no PDF, and any failed run with haltOnError, keeps what is shown and
 * carries nothing, as before M4d.
 *
 * Aux files of a run with errors can hold the error (a \foo in a heading goes
 * to the .toc). When the source is fixed, the next compile reads it again:
 * going on, that run writes clean files and the planner reruns on them; with
 * haltOnError it stops there, so when the first error of a run that failed
 * is in a carried aux file (not a project file), the compile starts once more
 * with no aux files and no plan memory.
 */
export async function runCompile(input: CompileInput): Promise<CompileOutput | null> {
  const totals: Totals = { passes: 0, ms: 0, prefetch: [...input.prefetch], shown: null };
  const first = await attempt(input, input.aux, input.plan, totals);
  if (first === null || !first.retryWithoutAux) return first?.output ?? null;
  const second = await attempt(input, new Map(), undefined, totals);
  return second?.output ?? null;
}

interface Totals {
  passes: number;
  ms: number;
  prefetch: string[];
  /**
   * The newest PDF of this compile handed to onPass, with its SyncTeX data. A compile that
   * ends without a PDF of its own to show keeps this one rather than the one from before
   * it: the pane never goes back to an older PDF than one it already showed.
   */
  shown: { pdf: Uint8Array; synctex: Uint8Array | null } | null;
}

async function attempt(
  input: CompileInput,
  startAux: ReadonlyMap<string, Uint8Array>,
  startMemory: CompilePlan | undefined,
  totals: Totals,
): Promise<{ output: CompileOutput; retryWithoutAux: boolean } | null> {
  const base = input.mainFile.replace(/\.[^./]*$/, '');
  const pdfPath = `${base}.pdf`;
  const synctexPath = `${base}.synctex.gz`;
  /** Outputs that are results or logs, not inputs to later runs. */
  const notAux = new Set([pdfPath, synctexPath, `${base}.synctex`, `${base}.log`, `${base}.blg`, `${base}.ilg`]);

  const aux = new Map(startAux);
  const prefetch = totals.prefetch;
  const seen = new Set(prefetch);
  const helperDiagnostics: Diagnostic[] = [];
  let plan = startPlan(input.engine, input.mainFile, startMemory);
  let step: Tool | null;
  ({ step, plan } = nextStep(plan, null));

  let pdf: Uint8Array | null = null;
  let synctex: Uint8Array | null = null;
  let last: ToolResult | null = null;
  /** The last engine run went on past its errors (see runCompile). */
  let lastRecovered = false;

  const kept = (): { pdf: Uint8Array | null; synctex: Uint8Array | null } =>
    totals.shown ?? { pdf: input.previousPdf, synctex: input.previousSynctex };
  const done = (outcome: DoneState['outcome'], log: string, diagnostics: readonly Diagnostic[], show: boolean): CompileOutput => ({
    state: {
      status: 'done',
      outcome,
      pdf: show ? pdf ?? kept().pdf : kept().pdf,
      pdfFresh: show && pdf !== null,
      synctex: show ? synctex ?? (pdf ? null : kept().synctex) : kept().synctex,
      diagnostics,
      log,
      passes: totals.passes,
      ms: totals.ms,
    },
    // Carried only from a compile whose PDF is shown; otherwise what came in.
    aux: show ? aux : input.aux,
    plan: show ? plan : input.plan,
    prefetch,
  });

  while (step) {
    const ran = step;
    const isEngine = ENGINES.includes(ran);
    if (isEngine) {
      totals.passes++;
      if (pdf) totals.shown = { pdf, synctex };
      input.onPass(totals.passes, kept().pdf, kept().synctex);
    }
    const files = new Map(input.sources);
    for (const [path, bytes] of aux) files.set(path, bytes);

    let result: ToolResult;
    try {
      result = await input.compiler.run(
        {
          tool: ran,
          mainFile: input.mainFile,
          files,
          prefetch: [...prefetch],
          ...(isEngine ? { options: { ...input.options } } : {}),
        },
        { signal: input.signal },
      );
    } catch (error) {
      if (input.signal.aborted) return null;
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof CompilerNetworkError) {
        const output = done('network-error', message, [], false);
        return { output: error.appPartMissing ? { ...output, state: { ...output.state, appPartMissing: true } } : output, retryWithoutAux: false };
      }
      return { output: done('latex-error', message, [{ severity: 'error', file: null, line: null, message }], false), retryWithoutAux: false };
    }
    if (input.signal.aborted) return null;

    totals.ms += result.ms;
    for (const f of result.fetchedTexFiles) {
      if (!seen.has(f)) {
        seen.add(f);
        prefetch.push(f);
      }
    }
    const recovered =
      isEngine && result.exitCode !== 0 && !input.options.haltOnError && result.outputs.has(pdfPath) && !GAVE_UP.test(result.log);
    // A run's PDF and SyncTeX belong together: a PDF from a run that wrote no SyncTeX shows with none.
    const usable = !isEngine || result.exitCode === 0 || recovered;
    if (isEngine && usable && result.outputs.has(pdfPath)) {
      pdf = result.outputs.get(pdfPath) ?? null;
      synctex = result.outputs.get(synctexPath) ?? null;
    }
    for (const [path, bytes] of result.outputs) if (!notAux.has(path)) aux.set(path, bytes);
    if (isEngine) {
      last = result;
      lastRecovered = recovered;
    } else if (result.exitCode !== 0) helperDiagnostics.push(...helperProblems(ran, result));

    const observed = new Map(input.sources);
    for (const [path, bytes] of aux) observed.set(path, bytes);
    // The planner ends a compile on a failed engine run; one that went on past its errors goes on like a good one.
    const exitCode = recovered ? 0 : result.exitCode;
    ({ step, plan } = nextStep(plan, { tool: ran, exitCode, log: result.log, files: observed }));
  }

  const log = last?.log ?? '';
  const diagnostics = [...parseLatexLog(log, input.mainFile), ...helperDiagnostics];
  const ok = last !== null && last.exitCode === 0;
  const output = done(ok ? 'ok' : 'latex-error', log, diagnostics, ok || lastRecovered);
  const failed = last !== null && !ok && !lastRecovered;
  const firstError = diagnostics.find((d) => d.severity === 'error')?.file ?? null;
  const inCarriedAux = firstError !== null && startAux.has(firstError) && !input.sources.has(firstError);
  return { output, retryWithoutAux: failed && inCarriedAux };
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
