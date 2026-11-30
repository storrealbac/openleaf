// @lib/math: typesetting a LaTeX formula with MathJax 4, fetched from our own build on first need.
// Importing this module does nothing to the page and fetches nothing; loadMath does.
export { loadMath } from './loader';
export type { LoadMath, LoadMathOptions } from './loader';
export type { MathRenderer, MathRenderOptions } from './types';
export { MATH_FAILED_ATTRIBUTE, MATH_PENDING_ATTRIBUTE, MATH_SETTLED_EVENT } from './types';
export { MATH_LICENSES, MISSING_MATH_NOTICES } from './licenses';
export type { MathLicense } from './licenses';
