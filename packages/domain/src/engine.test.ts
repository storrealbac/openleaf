import { describe, expect, it } from 'vitest';
import { ENGINE_KINDS, LUALATEX_SETTING, readEngine } from './engine';

describe('readEngine', () => {
  it('offers pdfLaTeX and XeLaTeX only', () => {
    expect(ENGINE_KINDS).toEqual(['pdflatex', 'xelatex']);
  });

  it('reads the two engines as themselves', () => {
    expect(readEngine('pdflatex')).toEqual({ engine: 'pdflatex', replaced: false, setting: 'pdflatex' });
    expect(readEngine('xelatex')).toEqual({ engine: 'xelatex', replaced: false, setting: 'xelatex' });
  });

  it('reads a stored lualatex (a project saved by an earlier version) as XeLaTeX, replaced, keeping the stored value', () => {
    expect(readEngine('lualatex')).toEqual({ engine: 'xelatex', replaced: true, setting: LUALATEX_SETTING });
    expect(LUALATEX_SETTING).toBe('lualatex');
  });

  it.each(['lualatex', 'LuaLaTeX', ' lualatex ', 'luatex', 'LuaTeX', 'luahbtex', 'luahblatex', 'luajittex', 'luajitlatex', 'lualatex-dev'])(
    'reads %s, a name of LuaTeX, as XeLaTeX in its place',
    (name) => {
      expect(readEngine(name)).toEqual({ engine: 'xelatex', replaced: true, setting: 'lualatex' });
    },
  );

  it('ignores case, spaces and a -dev suffix for the two engines too', () => {
    expect(readEngine('XeLaTeX')?.engine).toBe('xelatex');
    expect(readEngine(' pdfLaTeX')?.engine).toBe('pdflatex');
    expect(readEngine('pdflatex-dev')).toEqual({ engine: 'pdflatex', replaced: false, setting: 'pdflatex' });
  });

  it('gives null for anything that names no engine, so each caller keeps what it did before', () => {
    for (const value of ['', 'context', 'tectonic', 'latex', 'lua', 'xetex-ish', 42, null, undefined, {}, ['xelatex']]) {
      expect(readEngine(value)).toBeNull();
    }
  });
});
