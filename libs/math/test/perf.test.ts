// Review Focus 2: a thesis chapter's 300 formulas, typeset synchronously one after another, after
// MathJax is loaded. Prints the figure; the budget is generous for a shared CI machine.
import { describe, expect, it } from 'vitest';
import { loadMath } from '../src/index';
import { clearStage, stage } from './harness';

const MACROS = [
  '\\newcommand{\\R}{\\mathbb{R}}',
  '\\newcommand{\\norm}[1]{\\left\\lVert #1 \\right\\rVert}',
  '\\DeclareMathOperator{\\Tr}{Tr}',
  '\\def\\eps{\\varepsilon}',
].join('\n');

const TEMPLATES: ((i: number) => [string, boolean])[] = [
  (i) => [`x_{${i}} \\in \\R`, false],
  (i) => [`\\alpha_${i} + \\beta^{${i}}`, false],
  (i) => [`\\frac{a_${i}}{b_${i} + 1}`, false],
  (i) => [`\\sum_{k=1}^{${i}} k^2 = \\frac{n(n+1)(2n+1)}{6}`, true],
  (i) => [`\\int_0^{${i}} e^{-t^2}\\,dt`, true],
  (i) => [`\\norm{v_${i}} \\le \\eps`, false],
  (i) => [`\\Tr(A_${i} B)`, false],
  (i) => [`\\begin{align} f(x) &= x^${i} + 1 \\\\ g(x) &= \\sqrt{x} \\label{eq:${i}} \\end{align}`, true],
  (i) => [`\\begin{pmatrix} ${i} & 0 \\\\ 0 & 1 \\end{pmatrix}`, true],
  (i) => [`f(x) = \\begin{cases} ${i} & x > 0 \\\\ 0 & \\text{otherwise} \\end{cases}`, true],
  (i) => [`\\lim_{n \\to \\infty} \\left(1 + \\frac{1}{n}\\right)^{n} = e + ${i}`, true],
  (i) => [`\\mathcal{O}(n^{${i}})`, false],
];

describe('speed', () => {
  it('300 formulas are typeset within the budget', { timeout: 120_000 }, async () => {
    const math = await loadMath();
    math.render('x', { display: false, macros: MACROS }); // the preamble's context, made once
    const formulas = Array.from({ length: 300 }, (_, i): [string, boolean] => TEMPLATES[i % TEMPLATES.length]?.(i) ?? ['x', false]);
    const out: (HTMLElement | null)[] = [];
    const start = performance.now();
    for (const [tex, display] of formulas) out.push(math.render(tex, { display, macros: MACROS }));
    const typeset = performance.now() - start;
    const into = performance.now();
    stage().append(...out.filter((el): el is HTMLElement => el !== null));
    stage().getBoundingClientRect(); // layout
    const laidOut = performance.now() - into;
    const pending = out.filter((el) => el?.hasAttribute('data-math-pending')).length;
    console.log(`300 formulas: typeset ${typeset.toFixed(0)} ms (${(typeset / 300).toFixed(2)} ms each), into the page and laid out ${laidOut.toFixed(0)} ms, ${pending} pending`);
    expect(out.every((el) => el !== null)).toBe(true);
    expect(pending).toBe(0);
    expect(typeset).toBeLessThan(3000);
    clearStage();
  });
});
