import { fingerprint } from './text';
import type { CompilePlan, EngineKind, RunObservation, Tool } from './types';

/** The plan's timing constant: never more than this many engine runs per compile. */
export const MAX_ENGINE_RUNS = 5;

/** Files whose change during an engine run means the engine must run again. */
const AUX_TYPE = /\.(?:aux|toc|lof|lot|out|nav|snm|bbl|ind)$/;

const decoder = new TextDecoder();

/**
 * What the planner remembers. Fingerprints and helper keys carry over between
 * compiles (startPlan with `previous`); the counters are per compile.
 */
interface Memory {
  readonly kind: 'openleaf-compile-plan/1';
  /** Fingerprints of aux-type files at the last observation. */
  readonly aux: Readonly<Record<string, string>>;
  /** Input keys at the last run of each helper; null when it never ran. */
  readonly biber: string | null;
  readonly bibtex: string | null;
  readonly makeindex: string | null;
  readonly engineRuns: number;
  readonly ended: boolean;
}

const FRESH: Memory = {
  kind: 'openleaf-compile-plan/1',
  aux: {},
  biber: null,
  bibtex: null,
  makeindex: null,
  engineRuns: 0,
  ended: false,
};

function isMemory(x: unknown): x is Memory {
  return typeof x === 'object' && x !== null && 'kind' in x && x.kind === FRESH.kind;
}

export function startPlan(engine: EngineKind, mainFile: string, previous?: CompilePlan): CompilePlan {
  const carry =
    previous && previous.engine === engine && previous.mainFile === mainFile && isMemory(previous.memory)
      ? previous.memory
      : FRESH;
  const memory: Memory = { ...carry, engineRuns: 0, ended: false };
  return { engine, mainFile, memory };
}

/**
 * The tool to run next, given what the last one did (null before the first run).
 * Rules: start with the engine. After an engine run, run each helper whose inputs
 * changed since its last run (biber: the .bcf and the .bib files it names;
 * bibtex: the citation lines and .bib files of a main .aux with \bibdata;
 * makeindex: the .idx), then the engine again; with no helper due, rerun the
 * engine only if an aux-type file changed during that run. A non-zero engine
 * exit ends the plan, and so does the MAX_ENGINE_RUNS cap.
 */
export function nextStep(plan: CompilePlan, last: RunObservation | null): { step: Tool | null; plan: CompilePlan } {
  const memory = isMemory(plan.memory) ? plan.memory : FRESH;
  const done = (m: Memory) => ({ step: null, plan: { ...plan, memory: { ...m, ended: true } } });
  const go = (step: Tool, m: Memory) => ({ step, plan: { ...plan, memory: m } });

  if (memory.ended) return done(memory);
  if (last === null) {
    return memory.engineRuns === 0 ? go(plan.engine, memory) : done(memory);
  }

  const base = plan.mainFile.replace(/\.[^./]*$/, '');
  const aux = auxPrints(last.files);
  const isEngine = last.tool === plan.engine || last.tool === 'pdflatex' || last.tool === 'xelatex' || last.tool === 'lualatex';
  let next: Memory = { ...memory, aux };

  if (isEngine) {
    next = { ...next, engineRuns: memory.engineRuns + 1 };
    if (last.exitCode !== 0) return done(next);
  } else if (last.tool === 'biber' || last.tool === 'bibtex' || last.tool === 'makeindex') {
    next = { ...next, [last.tool]: helperKey(last.tool, last.files, base) };
  }

  const helper = dueHelper(next, last.files, base);
  if (next.engineRuns >= MAX_ENGINE_RUNS) return done(next);
  if (helper) return go(helper, next);
  if (!isEngine) return go(plan.engine, next);
  return changed(memory.aux, aux) ? go(plan.engine, next) : done(next);
}

function dueHelper(m: Memory, files: ReadonlyMap<string, Uint8Array>, base: string): Tool | null {
  for (const tool of ['biber', 'bibtex', 'makeindex'] as const) {
    const key = helperKey(tool, files, base);
    if (key === null) continue;
    const output = tool === 'makeindex' ? `${base}.ind` : `${base}.bbl`;
    if (key !== m[tool] || !files.has(output)) return tool;
  }
  return null;
}

/** A fingerprint of everything the helper reads; null when it has nothing to do. */
function helperKey(tool: 'biber' | 'bibtex' | 'makeindex', files: ReadonlyMap<string, Uint8Array>, base: string): string | null {
  if (tool === 'makeindex') {
    const idx = files.get(`${base}.idx`);
    return idx ? fingerprint(idx) : null;
  }
  if (tool === 'biber') {
    const bcf = files.get(`${base}.bcf`);
    if (!bcf) return null;
    const sources = [...decoder.decode(bcf).matchAll(/<bcf:datasource[^>]*>([^<]+)<\/bcf:datasource>/g)].map((m) => (m[1] ?? '').trim());
    return [fingerprint(bcf), ...sources.map((s) => inputPrint(files, s, '.bib'))].join('|');
  }
  const mainAux = files.get(`${base}.aux`);
  if (!mainAux) return null;
  const mainText = decoder.decode(mainAux);
  const bibdata = /\\bibdata\{([^}]*)\}/.exec(mainText)?.[1];
  if (bibdata === undefined) return null;
  // \include'd chapters write their own .aux files, which BibTeX also reads.
  const others = [...files.keys()].filter((p) => p.endsWith('.aux') && p !== `${base}.aux`).sort();
  const lines = [mainText, ...others.map((p) => decoder.decode(files.get(p)))]
    .flatMap((t) => t.split('\n'))
    .filter((l) => /^\\(?:citation|bibdata|bibstyle)\{/.test(l.trim()))
    .map((l) => l.trim());
  const style = /\\bibstyle\{([^}]*)\}/.exec(mainText)?.[1];
  const inputs = [
    ...bibdata.split(',').map((name) => inputPrint(files, name.trim(), '.bib')),
    ...(style ? [inputPrint(files, style.trim(), '.bst')] : []),
  ];
  return [fingerprint(new TextEncoder().encode(lines.join('\n'))), ...inputs].join('|');
}

function inputPrint(files: ReadonlyMap<string, Uint8Array>, name: string, ext: string): string {
  const bytes = files.get(name) ?? files.get(`${name}${ext}`);
  return `${name}=${bytes ? fingerprint(bytes) : '-'}`;
}

function auxPrints(files: ReadonlyMap<string, Uint8Array>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [path, bytes] of files) if (AUX_TYPE.test(path)) out[path] = fingerprint(bytes);
  return out;
}

function changed(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): boolean {
  const a = Object.keys(before);
  const b = Object.keys(after);
  if (a.length !== b.length) return true;
  return b.some((k) => before[k] !== after[k]);
}
