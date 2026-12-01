export interface RenderJob {
  readonly key: string;
  readonly priority: number;
  run(signal: AbortSignal): Promise<void>;
}

interface Running {
  job: RenderJob;
  controller: AbortController;
}

export class RenderQueue {
  readonly #concurrency: number;
  #queued: RenderJob[] = [];
  readonly #running = new Map<string, Running>();
  #idleWaiters: (() => void)[] = [];

  constructor(concurrency = 1) {
    this.#concurrency = Math.max(1, concurrency);
  }

  get size(): number {
    return this.#queued.length + this.#running.size;
  }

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

  clear(): void {
    this.want([]);
  }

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
