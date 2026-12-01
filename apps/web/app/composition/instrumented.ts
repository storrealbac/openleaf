import type { CompilerPort, ToolResult, ToolRun } from '@core/application';

/** One tool run as the app saw it, for the compile details and the self-test. */
export interface RunRecord {
  /** The order in which run() was called on this page, from 1: a screen ignores the runs asked for before its session. */
  call: number;
  tool: ToolRun['tool'];
  exitCode: number;
  ms: number;
  treeFetches: number;
  fetchedTexFiles: number;
}

/** Download progress of the engine, as warmUp() reports it. */
export interface WarmUpRecord {
  loadedBytes: number;
  totalBytes: number | null;
  ms: number;
  done: boolean;
}

export interface CompilerMonitor {
  /** Called after every run() that resolved. */
  onRun(listener: (run: RunRecord) => void): () => void;
  /** The last warm-up seen (null before the first). */
  lastWarmUp(): WarmUpRecord | null;
  /** How many runs were asked for so far: those of every session opened before now. */
  calls(): number;
}

/**
 * Wraps a CompilerPort so the app can show what the core does not report in
 * CompileState: how many TeX Live files each run downloaded one at a time.
 */
export function monitorCompiler(inner: CompilerPort): { compiler: CompilerPort; monitor: CompilerMonitor } {
  const listeners = new Set<(run: RunRecord) => void>();
  let warm: WarmUpRecord | null = null;
  let calls = 0;
  const compiler: CompilerPort = {
    async warmUp(onProgress) {
      const started = performance.now();
      warm = { loadedBytes: 0, totalBytes: null, ms: 0, done: false };
      await inner.warmUp((p) => {
        warm = { ...p, ms: performance.now() - started, done: false };
        onProgress?.(p);
      });
      warm = { ...(warm ?? { loadedBytes: 0, totalBytes: null }), ms: performance.now() - started, done: true };
    },
    async run(req, opts): Promise<ToolResult> {
      const call = ++calls;
      const result = await inner.run(req, opts);
      const record: RunRecord = {
        call,
        tool: req.tool,
        exitCode: result.exitCode,
        ms: result.ms,
        treeFetches: result.treeFetches,
        fetchedTexFiles: result.fetchedTexFiles.length,
      };
      for (const listener of [...listeners]) listener(record);
      return result;
    },
    dispose: () => inner.dispose(),
  };
  return {
    compiler,
    monitor: {
      onRun(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      lastWarmUp: () => warm,
      calls: () => calls,
    },
  };
}
