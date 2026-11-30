// Fakes the app plugs in where a real adapter does not fit: the in-app self-test
// (a store that leaves the visitor's projects alone) and the feature-view stories
// (a scripted compiler, so every compile state can be shown without the engine).
// The core's own fakes (@core/application/testing) also export Vitest contract
// suites, so the app does not bundle them.
import {
  CompilerNetworkError,
  type CompilerPort,
  type ProjectMeta,
  type ProjectStorePort,
  type StoredProject,
  type ToolResult,
  type ToolRun,
} from '@core/application';

const copyMap = (m: ReadonlyMap<string, Uint8Array>) => new Map([...m].map(([k, v]) => [k, v.slice()]));

function clone(p: StoredProject): StoredProject {
  return {
    meta: { ...p.meta },
    state: p.state.slice(),
    blobs: copyMap(p.blobs),
    aux: copyMap(p.aux),
    prefetch: [...p.prefetch],
    remote: p.remote ? { ...p.remote } : null,
    access: p.access ?? null,
    compile: { stopOnFirstError: p.compile?.stopOnFirstError === true, draft: p.compile?.draft === true },
  };
}

/**
 * ProjectStorePort in memory. Copies on the way in and out, like a real store,
 * and like one derives `meta.remoteId` from `remote` on every save.
 */
export class MemoryStore implements ProjectStorePort {
  private readonly projects = new Map<string, StoredProject>();

  async list(): Promise<ProjectMeta[]> {
    return [...this.projects.values()].map((p) => ({ ...p.meta })).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async load(id: string): Promise<StoredProject | null> {
    const p = this.projects.get(id);
    return p ? clone(p) : null;
  }

  async save(project: StoredProject): Promise<void> {
    const copy = clone(project);
    copy.meta.remoteId = project.remote?.remoteId ?? null;
    this.projects.set(project.meta.id, copy);
  }

  async remove(id: string): Promise<void> {
    this.projects.delete(id);
  }
}

/** What a scripted engine run answers. */
export type ScriptedRun =
  | { kind: 'ok'; pdf: Uint8Array; ms?: number }
  | { kind: 'latex-error'; line: number; message: string; pdf?: Uint8Array | null }
  | { kind: 'network-error' };

export interface ScriptedCompilerOptions {
  /** Progress reported by warmUp(). With `hangWarmUp`, warmUp never resolves after reporting it. */
  warmUp?: { loadedBytes: number; totalBytes: number | null };
  hangWarmUp?: boolean;
  /** Answers for successive engine runs; the last one repeats. */
  runs: readonly ScriptedRun[];
}

/** A CompilerPort that answers from a script, for stories. Only engine runs are expected. */
export class ScriptedCompiler implements CompilerPort {
  private index = 0;

  constructor(private readonly options: ScriptedCompilerOptions) {}

  warmUp(onProgress?: (p: { loadedBytes: number; totalBytes: number | null }) => void): Promise<void> {
    if (this.options.warmUp) onProgress?.(this.options.warmUp);
    if (this.options.hangWarmUp) return new Promise(() => {});
    return Promise.resolve();
  }

  async run(req: ToolRun): Promise<ToolResult> {
    const runs = this.options.runs;
    const step = runs[Math.min(this.index, runs.length - 1)];
    this.index++;
    if (!step || step.kind === 'network-error') {
      throw new CompilerNetworkError('could not download tex/latex/base/article.cls');
    }
    const base = req.mainFile.replace(/\.tex$/, '');
    const outputs = new Map<string, Uint8Array>();
    outputs.set(`${base}.aux`, new TextEncoder().encode('\\relax\n'));
    if (step.kind === 'ok') {
      outputs.set(`${base}.pdf`, step.pdf);
      return { exitCode: 0, log: `This is pdfTeX\n(./${req.mainFile}\n)\nOutput written on ${base}.pdf (1 page).\n`, outputs, fetchedTexFiles: [], treeFetches: 0, ms: step.ms ?? 412 };
    }
    if (step.pdf) outputs.set(`${base}.pdf`, step.pdf);
    const log = [
      'This is pdfTeX',
      `(./${req.mainFile}`,
      `! ${step.message}`,
      `l.${step.line} \\foo`,
      '',
      ')',
      'No pages of output.',
      '',
    ].join('\n');
    return { exitCode: 1, log, outputs, fetchedTexFiles: [], treeFetches: 0, ms: 380 };
  }

  dispose(): void {}
}
