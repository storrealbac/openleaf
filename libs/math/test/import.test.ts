// Importing the library does nothing to the page and fetches nothing of MathJax; loadMath does.
import { describe, expect, it } from 'vitest';
import { startRequestLog, takeRequestLog } from './harness';

const isMathJax = (url: string): boolean => /mathjax|engine\.ts|woff2/i.test(url);

describe('import', () => {
  it('importing @lib/math adds nothing to the page and requests no MathJax file', async () => {
    await startRequestLog();
    const before = document.head.innerHTML;
    const lib = await import('../src/index');
    expect(typeof lib.loadMath).toBe('function');
    const seen = await takeRequestLog();
    expect(seen.filter(isMathJax), seen.join('\n')).toEqual([]);
    expect(document.getElementById('MJX-CHTML-styles')).toBeNull();
    expect(document.head.innerHTML).toBe(before);
  });

  it('loadMath fetches MathJax; the stylesheet arrives with the first formula, once', { timeout: 60_000 }, async () => {
    const { loadMath } = await import('../src/index');
    await startRequestLog();
    const math = await loadMath();
    const seen = await takeRequestLog();
    expect(seen.some(isMathJax), seen.join('\n')).toBe(true);
    expect(document.getElementById('MJX-CHTML-styles')).toBeNull();
    expect(math.render('x^2', { display: false, macros: '' })).not.toBeNull();
    math.render('\\frac{a}{b}', { display: true, macros: '\\newcommand{\\R}{\\mathbb{R}}' });
    math.render('y', { display: false, macros: '' });
    expect(document.querySelectorAll('#MJX-CHTML-styles')).toHaveLength(1);
    expect(math.version()).toBe('4.1.3');
  });
});
