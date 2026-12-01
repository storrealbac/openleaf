import { loadMath, type MathRenderer } from '@lib/math';

export function startMath(): Promise<MathRenderer> {
  return loadMath();
}
