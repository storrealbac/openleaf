// For Vite's `optimizeDeps.include` (dev server and vitest only; a production build does not use
// it): every MathJax module src/engine.ts imports, and every dynamic font file src/font-files.ts
// can import. Found up front, they are bundled in one optimizer run, so there is one copy of the
// font class (the dynamic files register their data on it) and Vite does not reload the page when
// a formula first needs a range. Kept beside the engine so its import list and this one change
// together.
import { readdirSync } from 'node:fs';

const MODULES = [
  '@mathjax/src/js/mathjax.js',
  '@mathjax/src/js/core/MathItem.js',
  '@mathjax/src/js/input/tex.js',
  '@mathjax/src/js/output/chtml.js',
  '@mathjax/src/js/adaptors/browserAdaptor.js',
  '@mathjax/src/js/handlers/html.js',
  '@mathjax/src/js/a11y/assistive-mml.js',
  '@mathjax/src/js/ui/safe/SafeHandler.js',
  '@mathjax/src/js/input/tex/base/BaseConfiguration.js',
  '@mathjax/src/js/input/tex/ams/AmsConfiguration.js',
  '@mathjax/src/js/input/tex/newcommand/NewcommandConfiguration.js',
  '@mathjax/src/js/input/tex/mathtools/MathtoolsConfiguration.js',
  '@mathjax/src/js/input/tex/boldsymbol/BoldsymbolConfiguration.js',
  '@mathjax/src/js/input/tex/configmacros/ConfigMacrosConfiguration.js',
  '@mathjax/mathjax-newcm-font/js/chtml.js',
];

/**
 * @param {string} [from] a package whose dependencies these are, for a project that does not
 *   depend on MathJax itself: each entry becomes `${from} > ${entry}` (Vite's nested form).
 * @returns {string[]}
 */
export function mathOptimizeDeps(from) {
  const dynamic = readdirSync(new URL('./node_modules/@mathjax/mathjax-newcm-font/mjs/chtml/dynamic/', import.meta.url))
    .filter((f) => f.endsWith('.js'))
    .map((f) => `@mathjax/mathjax-newcm-font/js/chtml/dynamic/${f}`);
  return [...MODULES, ...dynamic].map((entry) => (from ? `${from} > ${entry}` : entry));
}
