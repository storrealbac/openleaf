const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const utf8 = (s: string): Uint8Array => encoder.encode(s);
export const text = (b: Uint8Array): string => decoder.decode(b);
export const bytesOf = (values: readonly number[]): Uint8Array => Uint8Array.from(values);

export interface ContractOptions {
  expectedFailures?: readonly string[];
}

type CaseFn = () => Promise<void>;
interface ItLike {
  (name: string, fn: CaseFn): void;
  fails(name: string, fn: CaseFn): void;
}

export function registrar(it: ItLike, options: ContractOptions | undefined, known: readonly string[]): (name: string, fn: CaseFn) => void {
  const expected = new Set(options?.expectedFailures ?? []);
  const unknown = [...expected].filter((name) => !known.includes(name));
  if (unknown.length > 0) throw new Error(`expectedFailures names no case: ${unknown.join(', ')}`);
  return (name, fn) => {
    if (!known.includes(name)) throw new Error(`case "${name}" is missing from its suite's list of cases`);
    if (expected.has(name)) it.fails(name, fn);
    else it(name, fn);
  };
}

export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function pseudoRandomBytes(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
}
