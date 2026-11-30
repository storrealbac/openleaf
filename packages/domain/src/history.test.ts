import { describe, expect, it } from 'vitest';
import { fileChanges, type FileState } from './history';

const text = (id: string, path: string, content: string): FileState => ({ id, path, binary: false, content });
const bin = (id: string, path: string, hash: string): FileState => ({ id, path, binary: true, content: hash });

describe('fileChanges', () => {
  it('is empty for equal states, whatever their order', () => {
    const a = [text('1', 'main.tex', 'x'), bin('2', 'fig.png', 'h')];
    expect(fileChanges(a, [...a].reverse())).toEqual([]);
    expect(fileChanges([], [])).toEqual([]);
  });

  it('reports an added file', () => {
    expect(fileChanges([], [text('1', 'main.tex', 'x')])).toEqual([{ kind: 'added', path: 'main.tex', binary: false }]);
  });

  it('reports a removed file', () => {
    expect(fileChanges([bin('1', 'fig.png', 'h')], [])).toEqual([{ kind: 'removed', path: 'fig.png', binary: true }]);
  });

  it('reports a changed text and a changed binary', () => {
    expect(fileChanges([text('1', 'a.tex', 'old'), bin('2', 'b.png', 'h1')], [text('1', 'a.tex', 'new'), bin('2', 'b.png', 'h2')])).toEqual([
      { kind: 'changed', path: 'a.tex', binary: false },
      { kind: 'changed', path: 'b.png', binary: true },
    ]);
  });

  it('reports a rename with the same content as renamed, unchanged', () => {
    expect(fileChanges([text('1', 'old.tex', 'x')], [text('1', 'new.tex', 'x')])).toEqual([
      { kind: 'renamed', from: 'old.tex', path: 'new.tex', binary: false, changed: false },
    ]);
  });

  it('reports a file renamed and edited as one renamed entry, changed', () => {
    expect(fileChanges([text('1', 'old.tex', 'x')], [text('1', 'chapters/new.tex', 'y')])).toEqual([
      { kind: 'renamed', from: 'old.tex', path: 'chapters/new.tex', binary: false, changed: true },
    ]);
    expect(fileChanges([bin('1', 'a.png', 'h1')], [bin('1', 'b.png', 'h2')])).toEqual([
      { kind: 'renamed', from: 'a.png', path: 'b.png', binary: true, changed: true },
    ]);
  });

  it('matches by id: a text replaced by a binary at the same path is a removal and an addition, the removal first', () => {
    expect(fileChanges([text('1', 'fig.png', 'not an image')], [bin('2', 'fig.png', 'h')])).toEqual([
      { kind: 'removed', path: 'fig.png', binary: false },
      { kind: 'added', path: 'fig.png', binary: true },
    ]);
  });

  it('matches by id, not by path: two files that swapped paths are two renames', () => {
    expect(fileChanges([text('1', 'a.tex', 'A'), text('2', 'b.tex', 'B')], [text('1', 'b.tex', 'A'), text('2', 'a.tex', 'B')])).toEqual([
      { kind: 'renamed', from: 'b.tex', path: 'a.tex', binary: false, changed: false },
      { kind: 'renamed', from: 'a.tex', path: 'b.tex', binary: false, changed: false },
    ]);
  });

  it('treats the same content string as changed when one side is binary and the other text', () => {
    expect(fileChanges([text('1', 'x', 'h')], [bin('1', 'x', 'h')])).toEqual([{ kind: 'changed', path: 'x', binary: true }]);
  });

  it('sorts the output by path, by code unit, whatever the input order', () => {
    const before = [text('1', 'z.tex', 'z'), text('2', 'b.tex', 'b'), text('3', 'm.tex', 'm'), text('4', 'B.tex', 'B')];
    const after = [text('5', 'a.tex', 'a'), text('3', 'm.tex', 'M'), text('2', 'y.tex', 'b'), text('4', 'B.tex', 'B')];
    expect(fileChanges(before, after).map((c) => c.path)).toEqual(['a.tex', 'm.tex', 'y.tex', 'z.tex']);
    expect(fileChanges(before, after)).toEqual([
      { kind: 'added', path: 'a.tex', binary: false },
      { kind: 'changed', path: 'm.tex', binary: false },
      { kind: 'renamed', from: 'b.tex', path: 'y.tex', binary: false, changed: false },
      { kind: 'removed', path: 'z.tex', binary: false },
    ]);
  });

  it('is the reverse when the arguments swap', () => {
    const before = [text('1', 'a.tex', 'x'), bin('2', 'gone.png', 'h')];
    const after = [text('1', 'b.tex', 'y'), text('3', 'new.tex', 'n')];
    expect(fileChanges(after, before)).toEqual([
      { kind: 'renamed', from: 'b.tex', path: 'a.tex', binary: false, changed: true },
      { kind: 'added', path: 'gone.png', binary: true },
      { kind: 'removed', path: 'new.tex', binary: false },
    ]);
  });
});
