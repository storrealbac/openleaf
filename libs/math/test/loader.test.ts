// loadMath's life cycle: one load shared by concurrent calls, the same renderer after it, a failed
// load rejected and tried again by the next call, and a signal that stops a caller's wait.
import { describe, expect, it } from 'vitest';
import { createMathLoader } from '../src/loader';
import type { MathEngineModule, MathRenderer } from '../src/types';

const fakeRenderer = (): MathRenderer => ({ render: () => null, version: () => 'fake' });
const engineOf = (renderer: MathRenderer): MathEngineModule => ({ createRenderer: () => Promise.resolve(renderer) });

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('loadMath', () => {
  it('imports once; concurrent and later calls get the same renderer', async () => {
    let imports = 0;
    const renderer = fakeRenderer();
    const load = createMathLoader(() => {
      imports++;
      return Promise.resolve(engineOf(renderer));
    });
    const [a, b] = await Promise.all([load(), load()]);
    expect(a).toBe(renderer);
    expect(b).toBe(renderer);
    expect(await load()).toBe(renderer);
    expect(imports).toBe(1);
  });

  it('a failed import rejects, and the next call imports again', async () => {
    let imports = 0;
    const renderer = fakeRenderer();
    const load = createMathLoader(() => (++imports === 1 ? Promise.reject(new Error('offline')) : Promise.resolve(engineOf(renderer))));
    expect(await rejection(load())).toEqual(new Error('offline'));
    expect(await load()).toBe(renderer);
    expect(imports).toBe(2);
  });

  it('a failed set-up (a font range not fetched) rejects, and the next call tries again', async () => {
    let setups = 0;
    const renderer = fakeRenderer();
    const engine: MathEngineModule = {
      createRenderer: () => (++setups === 1 ? Promise.reject(new TypeError('Failed to fetch dynamically imported module')) : Promise.resolve(renderer)),
    };
    const load = createMathLoader(() => Promise.resolve(engine));
    expect(await rejection(load())).toBeInstanceOf(TypeError);
    expect(await load()).toBe(renderer);
  });

  it('the real engine: a failed first fetch, then a working one', { timeout: 60_000 }, async () => {
    let imports = 0;
    const load = createMathLoader(() => (++imports === 1 ? Promise.reject(new TypeError('Failed to fetch dynamically imported module')) : import('../src/engine')));
    expect(await rejection(load())).toBeInstanceOf(TypeError);
    const math = await load();
    expect(math.render('a^2', { display: false, macros: '' })).not.toBeNull();
    expect(math.version()).toBe('4.1.3');
  });

  it('an aborted signal rejects that call with its reason; the load goes on and serves the next call', async () => {
    let finish: (engine: MathEngineModule) => void = () => {};
    const renderer = fakeRenderer();
    const load = createMathLoader(() => new Promise<MathEngineModule>((resolve) => (finish = resolve)));
    const controller = new AbortController();
    const waiting = load({ signal: controller.signal });
    const reason = new DOMException('closed', 'AbortError');
    controller.abort(reason);
    expect(await rejection(waiting)).toBe(reason);
    finish(engineOf(renderer));
    expect(await load()).toBe(renderer);
  });

  it('a signal aborted before the call rejects at once and starts nothing', async () => {
    let imports = 0;
    const load = createMathLoader(() => {
      imports++;
      return Promise.resolve(engineOf(fakeRenderer()));
    });
    const controller = new AbortController();
    controller.abort();
    expect(await rejection(load({ signal: controller.signal }))).toBe(controller.signal.reason);
    expect(imports).toBe(0);
  });
});
