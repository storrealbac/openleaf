/** One unit of render work, such as drawing one page at one scale. */
export interface RenderJob {
  /** Identifies the work: a job with the same key as a queued or running one is the same job. */
  readonly key: string;
  /** Lower runs first. */
  readonly priority: number;
  /** Does the work. Must stop soon after `signal` aborts. */
  run(signal: AbortSignal): Promise<void>;
}

interface Running {
  job: RenderJob;
  controller: AbortController;
}

/**
 * Runs render jobs by priority with bounded concurrency. The caller states the
 * complete set of work it wants (`want`), typically on every scroll or zoom:
 * jobs that are no longer wanted are dropped, or aborted if already running, so
 * stale work never delays the pages the user is looking at.
 */
export class RenderQueue {
  readonly #concurrency: number;
  #queued: RenderJob[] = [];
  readonly #running = new Map<string, Running>();
  #idleWaiters: (() => void)[] = [];

  constructor(concurrency = 1) {
    this.#concurrency = Math.max(1, concurrency);
  }

  /** Number of jobs queued or running. */
  get size(): number {
    return this.#queued.length + this.#running.size;
  }

  /** Makes `jobs` the complete set of wanted work. */
  want(jobs: readonly RenderJob[]): void {
    const wanted = new Set(jobs.map((j) => j.key));
    for (const [key, r] of this.#running) {
      if (!wanted.has(key)) {
        r.controller.abort();
        this.#running.delete(key);
      }
    }
    this.#queued = jobs.filter((j) => !this.#running.has(j.key)).sort((a, b) => a.priority - b.priority);
    this.#pump();
  }

  /** Drops and aborts everything. */
  clear(): void {
    this.want([]);
  }

  /** Resolves once nothing is queued or running. */
  idle(): Promise<void> {
    if (this.size === 0) return Promise.resolve();
    return new Promise((resolve) => this.#idleWaiters.push(resolve));
  }

  #pump(): void {
    while (this.#running.size < this.#concurrency) {
      const job = this.#queued.shift();
      if (!job) break;
      const entry: Running = { job, controller: new AbortController() };
      this.#running.set(job.key, entry);
      job
        .run(entry.controller.signal)
        .catch(() => undefined)
        .finally(() => {
          if (this.#running.get(job.key) === entry) this.#running.delete(job.key);
          this.#pump();
        });
    }
    if (this.size === 0) {
      const waiters = this.#idleWaiters;
      this.#idleWaiters = [];
      for (const w of waiters) w();
    }
  }
}
