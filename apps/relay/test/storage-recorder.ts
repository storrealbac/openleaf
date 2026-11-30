// Records every call to Durable Object storage made anywhere in this test isolate.
// The Worker, its Durable Objects and the tests share one isolate in the Workers test
// runtime, and the storage objects of every Durable Object share their prototypes, so
// wrapping the prototypes' methods once catches a call from any room.
import { runInDurableObject } from 'cloudflare:test';

const WRAPPED = Symbol('relay-test-wrapped');

function wrapPrototype(label: string, target: object, calls: string[]): void {
  const proto: object | null = Object.getPrototypeOf(target);
  if (!proto || Reflect.get(proto, WRAPPED)) return;
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (name === 'constructor') continue;
    const descriptor = Object.getOwnPropertyDescriptor(proto, name);
    const original: unknown = descriptor?.value;
    if (!descriptor || typeof original !== 'function') continue;
    Object.defineProperty(proto, name, {
      ...descriptor,
      value: function (this: unknown, ...args: unknown[]) {
        calls.push(`${label}.${name}`);
        return Reflect.apply(original, this, args);
      },
    });
  }
  Reflect.set(proto, WRAPPED, true);
}

/**
 * Wraps DurableObjectStorage, its SQL API and its synchronous KV API. Uses `probe`
 * (a stub of a room no test uses) only to reach the shared prototypes.
 */
export async function recordStorageCalls(probe: DurableObjectStub): Promise<string[]> {
  const calls: string[] = [];
  await runInDurableObject(probe, (_instance, state) => {
    const storage = state.storage;
    wrapPrototype('storage', storage, calls);
    wrapPrototype('storage.sql', storage.sql, calls);
    wrapPrototype('storage.kv', storage.kv, calls);
  });
  return calls;
}
