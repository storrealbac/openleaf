import type { MathEngineModule, MathRenderer } from './types';

export interface LoadMathOptions {
  signal?: AbortSignal;
}

export type LoadMath = (opts?: LoadMathOptions) => Promise<MathRenderer>;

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

export const loadMath: LoadMath = createMathLoader(() => import('./engine'));
