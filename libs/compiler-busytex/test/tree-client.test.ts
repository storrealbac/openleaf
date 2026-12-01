import { describe, expect, it } from 'vitest';
import { extensionAlias, parseIndex, resolveTexFile } from '../src/tree-client';

const INDEX = [
  '# texmf-index 1',
  'fonts/tfm/public/cm\tcmr10.tfm',
  'fonts/vf/public/cm\tcmr10.vf',
  'tex/generic/pgf\tpgf.revision.tex',
  'tex/latex/base\tarticle.cls\tsize10.clo',
  'tex/latex/pgf/frontendlayer\ttikz.sty',
  'tex/xelatex/xunicode\tlist.cfg',
  'tex/latex/listings\tlist.cfg',
  'tex/latex/Mixed\tMixedCase.sty',
  '',
].join('\n');

describe('tree index', () => {
  const index = parseIndex(INDEX);

  it('finds a file by exact name', () => {
    expect(resolveTexFile(index, 'tikz.sty', 26, 'pdflatex')).toBe('tex/latex/pgf/frontendlayer/tikz.sty');
  });

  it('adds the format suffixes kpathsea tries for a bare name', () => {
    expect(resolveTexFile(index, 'cmr10', 3, 'pdflatex')).toBe('fonts/tfm/public/cm/cmr10.tfm');
    expect(resolveTexFile(index, 'cmr10', 33, 'pdflatex')).toBe('fonts/vf/public/cm/cmr10.vf');
    expect(resolveTexFile(index, 'article', 26, 'pdflatex')).toBe('tex/latex/base/article.cls');
  });

  it('answers a name the tree does not have with null', () => {
    expect(resolveTexFile(index, 'main.aux', 26, 'pdflatex')).toBeNull();
    expect(resolveTexFile(index, 'lstlocal.cfg', 26, 'pdflatex')).toBeNull();
  });

  it('breaks ties by the engine’s folder order', () => {
    expect(resolveTexFile(index, 'list.cfg', 26, 'pdflatex')).toBe('tex/latex/listings/list.cfg');
    expect(resolveTexFile(index, 'list.cfg', 26, 'xelatex')).toBe('tex/xelatex/xunicode/list.cfg');
  });

  it('matches names case-insensitively', () => {
    expect(resolveTexFile(index, 'mixedcase.sty', 26, 'pdflatex')).toBe('tex/latex/Mixed/MixedCase.sty');
  });
});

describe('extension alias for files the engine saves under the name asked', () => {
  it('links the extension-less name XeTeX asks for to the name xdvipdfmx looks for', () => {
    expect(extensionAlias('lmroman10-regular', 47, 'fonts/opentype/public/lm/lmroman10-regular.otf')).toEqual({
      stored: '/tmp/texlive_remote/47/lmroman10-regular',
      alias: '/tmp/texlive_remote/47/lmroman10-regular.otf',
    });
  });

  it('needs no alias when the name has the extension or is not a prefix of the file; needs one when it is the bare prefix', () => {
    expect(extensionAlias('lmroman10-regular.otf', 47, 'fonts/opentype/public/lm/lmroman10-regular.otf')).toBeNull();
    expect(extensionAlias('article', 26, 'tex/latex/base/article.cls')).not.toBeNull();
    expect(extensionAlias('other', 47, 'fonts/opentype/public/lm/lmroman10-regular.otf')).toBeNull();
  });

  it('sanitizes the stored name as the engine does', () => {
    expect(extensionAlias('My Font', 47, 'fonts/opentype/x/My Font.otf')).toEqual({
      stored: '/tmp/texlive_remote/47/My_Font',
      alias: '/tmp/texlive_remote/47/My_Font.otf',
    });
  });
});
