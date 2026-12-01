// The workspace's model, in plain TypeScript: the compile stats the status shows. The screen is Workspace.tsx (through
// useCompileStats in hooks.ts); it is tested end to end, this file by apps/web/test/compile-stats.test.ts.
import type { ProjectSession } from '@core/application';
import type { CompilerMonitor } from '../../composition/instrumented';

/** TeX Live downloads of the latest compile, as the compiler monitor saw them. */
export interface CompileStats {
  treeFetches: number;
  runs: number;
}

/**
 * Sums `treeFetches` over the runs of each compile. A compile starts when the
 * state becomes `compiling` pass 1; its stats are final when it is `done`.
 * The monitor is the page's: the runs asked for before the session was opened
 * (`since`, the monitor's calls() then) are another session's, such as those of
 * the same project's session still closing after the route left and came back.
 */
export class CompileStatsCounter {
  private current: CompileStats = { treeFetches: 0, runs: 0 };

  constructor(private readonly publish: (stats: CompileStats) => void) {}

  /** Counts the session's compiles from the monitor's runs called after `since`; returns the unsubscribe. */
  watch(session: ProjectSession, monitor: CompilerMonitor, since = 0): () => void {
    const offRun = monitor.onRun((run) => {
      if (run.call <= since) return;
      this.current = { treeFetches: this.current.treeFetches + run.treeFetches, runs: this.current.runs + 1 };
    });
    const offState = session.onCompileState((s) => {
      if (s.status === 'compiling' && s.pass === 1) this.current = { treeFetches: 0, runs: 0 };
      if (s.status === 'done' && s.outcome !== 'no-main-file') this.publish(this.current);
    });
    return () => {
      offRun();
      offState();
    };
  }
}
