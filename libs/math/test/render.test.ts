// render: what is typeset, what is rejected (null), macros and their isolation, labels, display and
// inline, the accessible name, the colour, the one stylesheet.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { loadMath, type MathRenderer } from '../src/index';
import { clearStage, rendered, shown, stage, visual } from './harness';

let math: MathRenderer;
beforeAll(async () => {
  math = await loadMath();
}, 60_000);
afterEach(() => clearStage());

describe('typesetting', () => {
  it('a formula gives an element with MathJax\'s output and assistive MathML', () => {
    const el = shown(math, 'x^2 + y^2 = z^2');
    expect(el.tagName.toLowerCase()).toBe('mjx-container');
    expect(visual(el)).not.toBeNull();
    const mml = el.querySelector('mjx-assistive-mml math');
    expect(mml).not.toBeNull();
    expect(mml?.textContent?.replace(/\s/g, '')).toContain('x2+y2=z2');
    // The visual part is hidden from assistive technology; the MathML is not.
    expect(visual(el)?.getAttribute('aria-hidden')).toBe('true');
    expect(el.querySelector('mjx-assistive-mml')?.getAttribute('aria-hidden')).toBeNull();
  });

  it('the element is named by the formula\'s source', () => {
    const el = shown(math, '\\frac{a}{b}\n  + c');
    expect(el.getAttribute('role')).toBe('math');
    expect(el.getAttribute('aria-label')).toBe('\\frac{a}{b} + c');
    // As the browser's accessibility tree sees it (Playwright's role and name computation).
    const found = page.getByRole('math', { name: '\\frac{a}{b} + c', exact: true }).elements();
    expect(found).toHaveLength(1);
    expect(found[0]).toBe(el);
  });

  it('display and inline differ', () => {
    const block = shown(math, '\\sum_{i=1}^n i', { display: true });
    const inline = shown(math, '\\sum_{i=1}^n i', { display: false });
    expect(block.getAttribute('display')).toBe('true');
    expect(inline.getAttribute('display')).toBeNull();
    expect(getComputedStyle(block).display).toBe('block');
    expect(getComputedStyle(inline).display).not.toBe('block');
    expect(block.querySelector('mjx-assistive-mml')?.getAttribute('display')).toBe('block');
    expect(inline.querySelector('mjx-assistive-mml')?.getAttribute('display')).toBe('inline');
    // Display style: the limits go above and below a larger sum, so the block is taller.
    expect(block.querySelector('mjx-math')?.getBoundingClientRect().height ?? 0).toBeGreaterThan(inline.querySelector('mjx-math')?.getBoundingClientRect().height ?? 0);
  });

  it('the formula takes the colour of the text around it (light and dark themes alike)', () => {
    for (const color of ['rgb(10, 20, 30)', 'rgb(230, 230, 230)']) {
      const box = document.createElement('div');
      box.style.color = color;
      stage().append(box);
      const el = rendered(math, 'a + b = c', { display: true });
      expect(el).not.toBeNull();
      box.append(el as HTMLElement);
      const glyphs = (el as HTMLElement).querySelectorAll('mjx-c');
      expect(glyphs.length).toBeGreaterThan(0);
      for (const g of glyphs) expect(getComputedStyle(g).color).toBe(color);
    }
  });

  it('MathJax\'s stylesheet is in the page once, however many formulas and preambles', () => {
    for (let i = 0; i < 20; i++) shown(math, `x_${i} \\alpha`, { macros: i % 2 ? '' : `\\newcommand{\\v${'abcdefghij'[i % 10]}}{v}` });
    expect(document.querySelectorAll('style#MJX-CHTML-styles')).toHaveLength(1);
    expect(document.querySelectorAll('mjx-container style, body style#MJX-CHTML-styles')).toHaveLength(0);
  });
});

describe('amsmath and friends', () => {
  const cases: [string, string, boolean][] = [
    ['align', '\\begin{align} a &= b + c \\\\ d &= e \\end{align}', true],
    ['align*', '\\begin{align*} a &= b \\end{align*}', true],
    ['gather', '\\begin{gather} a = b \\\\ c = d \\end{gather}', true],
    ['multline', '\\begin{multline} a + b + c \\\\ + d + e \\end{multline}', true],
    ['cases', 'f(x) = \\begin{cases} 1 & x > 0 \\\\ 0 & \\text{otherwise} \\end{cases}', true],
    ['pmatrix', '\\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix}', false],
    ['bmatrix', '\\begin{bmatrix} a \\end{bmatrix}', false],
    ['\\text', 'x \\text{ for all } y', false],
    ['\\operatorname', '\\operatorname{rank} A', false],
    ['amssymb', '\\mathbb{R} \\subseteq \\mathbb{C}, \\; \\mathfrak{g}, \\; \\leqslant', false],
    ['\\tag', 'E = mc^2 \\tag{3.1}', true],
    ['\\label', 'E = mc^2 \\label{eq:einstein}', true],
    ['\\eqref', '\\eqref{eq:einstein}', false],
    ['\\boldsymbol and \\bm', '\\boldsymbol{x} + \\bm{y}', false],
    ['mathtools dcases', '\\begin{dcases} a & b \\\\ c & d \\end{dcases}', true],
    ['mathtools \\coloneqq', 'x \\coloneqq 1', false],
  ];
  for (const [name, tex, display] of cases) {
    it(`${name} is typeset`, () => {
      const el = shown(math, tex, { display });
      expect(visual(el)).not.toBeNull();
    });
  }

  it('\\tag shows its tag; there are no automatic equation numbers', () => {
    const tagged = shown(math, 'a = b \\tag{7}', { display: true });
    expect(tagged.textContent).toContain('7');
    const numbered = shown(math, '\\begin{equation} a = b \\end{equation}', { display: true });
    expect(numbered.querySelector('mjx-mlabeledtr, mjx-mtd[id]')).toBeNull();
  });

  it('the same \\label in two formulas is no error; twice in one formula is', () => {
    const tex = '\\begin{align} a &= b \\label{eq:same} \\end{align}';
    expect(rendered(math, tex, { display: true })).not.toBeNull();
    expect(rendered(math, tex, { display: true })).not.toBeNull();
    expect(rendered(math, 'a \\label{x} \\\\ b \\label{x}', { display: true })).toBeNull();
    expect(rendered(math, '\\begin{align} a \\label{x} \\\\ b \\label{x} \\end{align}', { display: true })).toBeNull();
  });
});

describe('rejected formulas give null', () => {
  const broken: [string, string][] = [
    ['an unclosed brace', 'x^{2'],
    ['an extra brace', 'x}'],
    ['a missing argument', '\\frac{1}'],
    ['an unknown macro', 'x \\in \\R'],
    ['an unknown macro, in display', '\\foo{x}'],
    ['an unknown environment', '\\begin{foo} x \\end{foo}'],
    ['a mismatched environment', '\\begin{align} x \\end{gather}'],
    ['& outside an alignment', 'a & b'],
  ];
  for (const [what, tex] of broken) {
    it(what, () => {
      expect(rendered(math, tex)).toBeNull();
      expect(rendered(math, tex, { display: true })).toBeNull();
    });
  }

  it('a rejected formula leaves no error box in the page', () => {
    rendered(math, '\\foo');
    expect(document.querySelector('mjx-merror')).toBeNull();
  });
});

describe('preamble macros', () => {
  const R = '\\newcommand{\\R}{\\mathbb{R}}';
  /** Whether the formula's MathML has a double-struck letter (MathJax may write ℝ or R with mathvariant). */
  const blackboard = (el: HTMLElement | null): boolean => {
    const mml = el?.querySelector('mjx-assistive-mml')?.innerHTML ?? '';
    return /double-struck|ℝ/.test(mml);
  };

  it('a \\newcommand of the preamble is applied (Review Focus 5)', () => {
    const el = shown(math, 'x \\in \\R', { macros: R });
    expect(blackboard(el)).toBe(true);
  });

  it('every kind of definition: \\newcommand with arguments, \\renewcommand, \\def, \\DeclareMathOperator, \\newenvironment', () => {
    const macros = [
      '\\newcommand{\\norm}[1]{\\lVert #1 \\rVert}',
      '\\newcommand{\\pair}[2][0]{(#1, #2)}',
      '\\renewcommand{\\vec}[1]{\\mathbf{#1}}',
      '\\def\\half{\\frac{1}{2}}',
      '\\DeclareMathOperator{\\Tr}{Tr}',
      '\\DeclareMathOperator*{\\argmax}{arg\\,max}',
      '\\newenvironment{mat}{\\begin{pmatrix}}{\\end{pmatrix}}',
      '% a comment line',
      '\\let\\eps\\varepsilon',
    ].join('\n');
    for (const tex of ['\\norm{x}', '\\pair{a}', '\\pair[b]{a}', '\\vec{v}', '\\half', '\\Tr A', '\\argmax_x f', '\\begin{mat} a \\end{mat}', '\\eps']) {
      expect(rendered(math, tex, { macros }), tex).not.toBeNull();
    }
    expect(rendered(math, '\\vec{v}', { macros })?.querySelector('mjx-assistive-mml')?.innerHTML).toMatch(/mathvariant="bold"/);
  });

  it('one bad definition does not lose the others', () => {
    const macros = `${R}\n\\newcommand{\\broken}{\\frac{1}\n\\newcommand{\\N}{\\mathbb{N}}`;
    expect(rendered(math, '\\R', { macros })).not.toBeNull();
    expect(rendered(math, '\\N', { macros })).not.toBeNull();
  });

  it('macros do not leak into a call with other macros, nor into one with none', () => {
    expect(rendered(math, 'x \\in \\R', { macros: R })).not.toBeNull();
    expect(rendered(math, 'x \\in \\R', { macros: '' })).toBeNull();
    expect(rendered(math, 'x \\in \\R', { macros: '\\newcommand{\\N}{\\mathbb{N}}' })).toBeNull();
    // Another project defining \R differently sees its own definition, and the first one still its.
    const other = rendered(math, '\\R', { macros: '\\newcommand{\\R}{\\mathcal{R}}' });
    const first = rendered(math, '\\R', { macros: R });
    expect(other).not.toBeNull();
    expect(blackboard(other)).toBe(false);
    expect(blackboard(first)).toBe(true);
  });

  it('a definition inside a formula stays in that formula', () => {
    expect(rendered(math, '\\newcommand{\\Q}{\\mathbb{Q}} \\Q', { macros: R })).not.toBeNull();
    expect(rendered(math, '\\Q', { macros: R })).toBeNull();
    expect(rendered(math, '\\def\\Z{z} \\Z', { macros: '' })).not.toBeNull();
    expect(rendered(math, '\\Z', { macros: '' })).toBeNull();
    // A \renewcommand of a preamble macro inside a formula does not change it for the next one.
    rendered(math, '\\renewcommand{\\R}{r} \\R', { macros: R });
    expect(blackboard(rendered(math, '\\R', { macros: R }))).toBe(true);
  });

  it('many preambles in turn (more than the cache keeps) still each give their own definitions', () => {
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 12; i++) {
        const macros = `\\newcommand{\\k}{${i}}`;
        expect(rendered(math, '\\k', { macros })?.querySelector('mjx-assistive-mml')?.textContent, macros).toContain(String(i));
      }
    }
  });
});

describe('unsafe commands', () => {
  // Each is either unknown to this build (null), or typeset with what it asks for removed.
  const rejected: [string, string][] = [
    ['\\href', '\\href{https://example.com}{x}'],
    ['\\url', '\\url{https://example.com}'],
    ['\\includegraphics', '\\includegraphics{https://example.com/a.png}'],
    ['\\class', '\\class{evil}{x}'],
    ['\\style', '\\style{background:url(https://example.com/a.png)}{x}'],
    ['\\cssId', '\\cssId{evil}{x}'],
    ['\\data', '\\data{a=1}{x}'],
    ['\\require', '\\require{html}'],
    ['\\unicode', '\\unicode{x41}'],
    ['\\begingroupSandbox', '\\begingroupSandbox'],
  ];
  for (const [name, tex] of rejected) {
    it(`${name} gives null`, () => {
      expect(rendered(math, tex)).toBeNull();
      expect(rendered(math, tex, { display: true })).toBeNull();
    });
  }

  it('a preamble that defines an unsafe command does not make it work', () => {
    const macros = '\\newcommand{\\link}[1]{\\href{#1}{x}}';
    expect(rendered(math, '\\link{https://example.com}', { macros })).toBeNull();
  });

  it('\\mmlToken is typeset with its href, style, class and id removed', () => {
    const el = shown(math, '\\mmlToken{mi}[href="javascript:alert(1)" style="background:url(https://example.com/a.png)" class="evil" id="evil"]{x}');
    expect(el.querySelector('[href], a')).toBeNull();
    expect(el.querySelector('#evil, .evil')).toBeNull();
    // MathJax keeps the formula's source as inert text in its own data-latex attributes: the
    // words may survive there and nowhere else, neither in another attribute nor in the text shown.
    const live = [...el.querySelectorAll('*')]
      .flatMap((n) => [...n.attributes].filter((at) => !at.name.startsWith('data-latex')).map((at) => `${at.name}=${at.value}`))
      .join('\n');
    expect(live).not.toContain('example.com');
    expect(live).not.toContain('javascript:');
    expect(live).not.toContain('url(');
    expect(el.textContent).not.toContain('example.com');
    expect(el.textContent).not.toContain('javascript:');
  });

  it('\\eqref is typeset as text, with no link', () => {
    const el = shown(math, 'see \\eqref{eq:1}');
    expect(el.querySelector('[href], a')).toBeNull();
  });

  it('\\text does not run commands', () => {
    const el = shown(math, '\\text{\\href{https://example.com}{x}}');
    expect(el.querySelector('[href], a')).toBeNull();
  });
});
