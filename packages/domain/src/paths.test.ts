import { describe, expect, it } from 'vitest';
import { InvalidPathError, isTextPath, normalizePath } from './paths';

describe('normalizePath', () => {
  it('turns backslashes into slashes and drops "." segments', () => {
    expect(normalizePath('a\\b/./c.tex')).toBe('a/b/c.tex');
  });

  it('drops empty segments and a trailing slash', () => {
    expect(normalizePath('a//b/')).toBe('a/b');
  });

  it('resolves ".." that stays inside the project', () => {
    expect(normalizePath('a/../b.tex')).toBe('b.tex');
  });

  it.each(['../x', '/abs', '', '.', 'a/../../x', 'C:\\x.tex', 'c:/x.tex', '\\\\server\\share', 'a\u0000b'])(
    'rejects %j',
    (raw) => {
      expect(() => normalizePath(raw)).toThrow(InvalidPathError);
    },
  );
});

describe('isTextPath', () => {
  it.each(['main.tex', 'refs.bib', 'x/style.sty', 'my.cls', 'plain.bst', 'latexmkrc', '.latexmkrc', 'README.md', 'MAIN.TEX', 'notes.txt'])(
    'treats %s as text',
    (p) => {
      expect(isTextPath(p)).toBe(true);
    },
  );

  it.each(['fig.png', 'photo.jpg', 'doc.pdf', 'font.otf', 'Makefile.bin', 'noext'])('treats %s as binary', (p) => {
    expect(isTextPath(p)).toBe(false);
  });
});
