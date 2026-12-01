import { nextStep, parseLatexLog, startPlan, type CompilePlan, type Diagnostic, type EngineKind, type Tool } from '@core/domain';
import type { CompileState } from './api';
import { CompilerNetworkError, type CompilerPort, type ToolResult } from './compiler-port';

export type DoneState = Extract<CompileState, { status: 'done' }>;

export interface CompileInput {
  compiler: CompilerPort;
  engine: EngineKind;
  mainFile: string;
  sources: ReadonlyMap<string, Uint8Array>;
  aux: ReadonlyMap<string, Uint8Array>;
  prefetch: readonly string[];
  plan: CompilePlan | undefined;
  previousPdf: Uint8Array | null;
  previousSynctex: Uint8Array | null;
  options: { haltOnError: boolean; draft: boolean };
  onPass(pass: number, pdf: Uint8Array | null, synctex: Uint8Array | null): void;
  signal: AbortSignal;
}

export interface CompileOutput {
  state: DoneState;
  aux: ReadonlyMap<string, Uint8Array>;
  plan: CompilePlan | undefined;
  prefetch: readonly string[];
}

const ENGINES: readonly Tool[] = ['pdflatex', 'xelatex', 'lualatex'];
const HELPER_DIAGNOSTIC_LIMIT = 20;

const GAVE_UP =
  /^! Emergency stop\.|==> Fatal error occurred|^\(That makes 100 errors|^\*\*\* \(job aborted|^! TeX capacity exceeded|^! This can't happen|I can't go on meeting you like this/m;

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
