import type { ProjectSession } from '@core/application';
import type { CompilerMonitor } from '../../composition/instrumented';

export interface CompileStats {
  treeFetches: number;
  runs: number;
}

export class CompileStatsCounter {
  private current: CompileStats = { treeFetches: 0, runs: 0 };

  constructor(private readonly publish: (stats: CompileStats) => void) {}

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
