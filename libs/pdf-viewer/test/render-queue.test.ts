import { describe, expect, it } from 'vitest';
import { RenderQueue, type RenderJob } from '../src/render-queue';

interface Probe {
  job: RenderJob;
  started: boolean;
  aborted: boolean;
  finish(): void;
}

function probe(key: string, priority: number): Probe {
  let finish = (): void => undefined;
  const p: Probe = {
    started: false,
    aborted: false,
    finish: () => finish(),
    job: {
      key,
      priority,
      run: (signal) =>
        new Promise<void>((resolve) => {
          p.started = true;
          finish = resolve;
          signal.addEventListener('abort', () => {
            p.aborted = true;
            resolve();
          });
        }),
    },
  };
  return p;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('RenderQueue', () => {
  it('runs the lowest priority first, up to the concurrency limit', async () => {
    const q = new RenderQueue(1);
    const far = probe('far', 5);
    const near = probe('near', 0);
    q.want([far.job, near.job]);
    await tick();
    expect(near.started).toBe(true);
    expect(far.started).toBe(false);
    near.finish();
    await tick();
    expect(far.started).toBe(true);
    far.finish();
    await q.idle();
    expect(q.size).toBe(0);
  });

  it('aborts running work and drops queued work that is no longer wanted', async () => {
    const q = new RenderQueue(1);
    const a = probe('a', 0);
    const b = probe('b', 1);
    q.want([a.job, b.job]);
    await tick();
    const c = probe('c', 0);
    q.want([c.job]);
    await tick();
    expect(a.aborted).toBe(true);
    expect(b.started).toBe(false);
    expect(c.started).toBe(true);
    c.finish();
    await q.idle();
  });

  it('keeps a job that is still wanted instead of restarting it', async () => {
    const q = new RenderQueue(1);
    const a = probe('a', 1);
    q.want([a.job]);
    await tick();
    const again = probe('a', 0);
    q.want([again.job]);
    await tick();
    expect(a.aborted).toBe(false);
    expect(again.started).toBe(false);
    a.finish();
    await q.idle();
  });

  it('clear aborts everything and idle resolves', async () => {
    const q = new RenderQueue(2);
    const a = probe('a', 0);
    const b = probe('b', 0);
    const c = probe('c', 0);
    q.want([a.job, b.job, c.job]);
    await tick();
    q.clear();
    await q.idle();
    expect(a.aborted && b.aborted).toBe(true);
    expect(c.started).toBe(false);
  });

  it('a job that throws does not stop the queue', async () => {
    const q = new RenderQueue(1);
    const ok = probe('ok', 1);
    q.want([{ key: 'bad', priority: 0, run: () => Promise.reject(new Error('boom')) }, ok.job]);
    await tick();
    await tick();
    expect(ok.started).toBe(true);
    ok.finish();
    await q.idle();
  });
});
