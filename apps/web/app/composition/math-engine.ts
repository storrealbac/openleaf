// The formula typesetter (@lib/math, MathJax), alone in a module so that its dynamic import
// (features/visual/math.ts) gets a chunk of its own, named after this file. Never import it
// statically: nothing of MathJax may be fetched before a formula is to be drawn.
import { loadMath, type MathRenderer } from '@lib/math';

/** Loads MathJax (our own hashed files) on the first call; later calls resolve at once. */
export function startMath(): Promise<MathRenderer> {
  return loadMath();
}
