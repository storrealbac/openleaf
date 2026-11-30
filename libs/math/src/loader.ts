// Fetching MathJax on first need. Nothing here touches the page: the engine (src/engine.ts, with
// every MathJax module) is a chunk of its own that `import()` fetches from our origin, under a
// content-hashed name, on the first call.
import type { MathEngineModule, MathRenderer } from './types';

export interface LoadMathOptions {
  /** Stops waiting: the returned promise rejects with the signal's reason. */
  signal?: AbortSignal;
}

export type LoadMath = (opts?: LoadMathOptions) => Promise<MathRenderer>;

/**
 * A loader over `importEngine`. The first call imports it; calls made while that runs share it;
 * once it has succeeded every call resolves with the same renderer at once and imports nothing. A
 * failed import rejects every call waiting on it, and the next call imports again.
 *
 * `signal` cancels the caller's wait, not the shared import: a browser cannot stop a module fetch,
 * and if it completes its result serves the next call.
 */
export function createMathLoader(importEngine: () => Promise<MathEngineModule>): LoadMath {
  let ready: MathRenderer | null = null;
  let loading: Promise<MathRenderer> | null = null;

  return (opts) => {
    const signal = opts?.signal;
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (ready) return Promise.resolve(ready);
    if (!loading) {
      loading = importEngine()
        .then((engine) => engine.createRenderer())
        .then(
          (renderer) => {
            ready = renderer;
            return renderer;
          },
          (error: unknown) => {
            loading = null;
            throw error;
          },
        );
    }
    const shared = loading;
    if (!signal) return shared;
    return new Promise<MathRenderer>((resolve, reject) => {
      const onAbort = (): void => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      shared.then(
        (renderer) => {
          signal.removeEventListener('abort', onAbort);
          resolve(renderer);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  };
}

/**
 * Fetches MathJax (code and font data, from our own build) on the first call; later calls resolve
 * at once with the same renderer.
 */
export const loadMath: LoadMath = createMathLoader(() => import('./engine'));
