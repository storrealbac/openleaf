import { describe, expect, it } from 'vitest';
import { checkBibKeys, isGeneratedLookingKey, parseBibEntries, plainBibText, type BibEntry } from './bibtex';

const one = (text: string): BibEntry => {
  const entries = parseBibEntries(text);
  expect(entries).toHaveLength(1);
  const e = entries[0];
  if (!e) throw new Error('no entry');
  return e;
};

describe('parseBibEntries: entries and fields', () => {
  it('reads a Zotero-shaped export: key, type, title, authors, year, starting line', () => {
    const text = [
      '',
      '@article{lovelace_sketch_1843,',
      '\ttitle = {Sketch of the {Analytical} {Engine}},',
      '\tvolume = {3},',
      '\tjournal = {Scientific Memoirs},',
      '\tauthor = {Menabrea, Luigi Federico and Lovelace, Ada},',
      '\tyear = {1843},',
      '\tpages = {666--731},',
      '}',
      '',
      '@book{babbage_passages_1864,',
      '\taddress = {London},',
      '\ttitle = {Passages from the Life of a Philosopher},',
      '\tpublisher = {Longman},',
      '\tauthor = {Babbage, Charles},',
      '\tyear = {1864},',
      '}',
    ].join('\n');
    expect(parseBibEntries(text)).toEqual([
      { key: 'lovelace_sketch_1843', type: 'article', title: 'Sketch of the Analytical Engine', authors: ['Luigi Federico Menabrea', 'Ada Lovelace'], year: '1843', line: 2 },
      { key: 'babbage_passages_1864', type: 'book', title: 'Passages from the Life of a Philosopher', authors: ['Charles Babbage'], year: '1864', line: 11 },
    ]);
  });

  it('takes entry types and field names in any case, and ( ) as entry delimiters', () => {
    const e = parseBibEntries('@ARTICLE{a, TITLE = {T}, Author = {X, Y}, YEAR = 2001}\n@Book(b, title = "U")');
    expect(e.map((x) => [x.key, x.type, x.title, x.authors, x.year])).toEqual([
      ['a', 'article', 'T', ['Y X'], '2001'],
      ['b', 'book', 'U', [], null],
    ]);
  });

  it('nested braces, quotes inside braces, braces inside quotes', () => {
    expect(one('@misc{k, title = {A {B {C}} "quoted" D}}').title).toBe('A B C "quoted" D');
    expect(one('@misc{k, title = "A {"}B{"} {C, D}"}').title).toBe('A "B" C, D');
  });

  it('@string abbreviations, # concatenation, numbers and the month macros', () => {
    const e = one('@string{ acm = "Association for {Computing} Machinery" }\n@STRING(pre = {Proc. })\n@inproceedings{k, title = pre # acm # " " # {2020}, year = 2020, month = jan, booktitle = undefinedmacro}');
    expect(e.title).toBe('Proc. Association for Computing Machinery 2020');
    expect(e.year).toBe('2020');
  });

  it('skips @comment, @preamble and text between entries, even when they contain @ and braces', () => {
    const text = 'Some notes, an email a@b.c here.\n@comment{ jabref-meta: @article{fake, title={no}} }\n@preamble{ "\\newcommand{\\noop}[1]{}" }\n% @book{commented,}\n@article{real, title={Yes}}';
    // A line comment is no comment in BibTeX: text outside an entry is skipped, but an @ there starts an entry.
    expect(parseBibEntries(text).map((e) => e.key)).toEqual(['commented', 'real']);
  });

  it('accents and special letters become characters; the rest of TeX is left as it is', () => {
    expect(one('@misc{k, title = {G{\\"o}del, Erd\\H{o}s, Ess\\\'e, {\\`a} la, \\^{o}, \\~n, \\c{c}, \\v{S}koda, \\\'{\\i}, \\ss{}, \\o, \\AE, \\l\\&\\%\\$\\#\\_ $x^2$ \\LaTeX}}').title).toBe(
      'Gödel, Erdős, Essé, à la, ô, ñ, ç, Škoda, í, ß, ø, Æ, ł&%$#_ $x^2$ \\LaTeX',
    );
    expect(one('@misc{k, title = {\\textit{Italic} and \\emph{em} and H\\textsubscript{2}O and \\unknown{arg}}}').title).toBe('Italic and em and H2O and \\unknown arg');
    expect(one('@misc{k, title = {Tie~here, and   spaces\n\tacross lines}}').title).toBe('Tie here, and spaces across lines');
  });

  it('names: "Last, First", "First Last", "von Last, Jr, First", {Corporate, Names}, and others', () => {
    expect(one('@misc{k, author = {Knuth, Donald E. and Leslie Lamport and {Barnes and Noble, Inc.} and van der Berg, Jr, Anna and D{\\"u}rer, A. and others}}').authors).toEqual([
      'Donald E. Knuth',
      'Leslie Lamport',
      'Barnes and Noble, Inc.',
      'Anna van der Berg, Jr',
      'A. Dürer',
      'et al.',
    ]);
    // AND in capitals separates too; "and" inside a word does not.
    expect(one('@misc{k, author = {Andersen, Hans AND Sandberg, Ina}}').authors).toEqual(['Hans Andersen', 'Ina Sandberg']);
  });

  it('falls back to the editor without an author, and to the year of a BibLaTeX date', () => {
    const e = one('@book{k, editor = {Doe, Jane}, date = {2019-05-01}}');
    expect(e.authors).toEqual(['Jane Doe']);
    expect(e.year).toBe('2019');
    expect(one('@book{k, date = {2019/2020}, year = {1999}}').year).toBe('1999');
    expect(one('@book{k, title = {}}').title).toBeNull();
  });

  it('a missing comma between fields, a missing key, a field without a value', () => {
    expect(one('@article{k, title = {T}\n author = {A, B}\n year = {2000}}')).toMatchObject({ title: 'T', authors: ['B A'], year: '2000' });
    // No key: that entry is skipped, the next one is read.
    expect(parseBibEntries('@article{title = {No key}}\n@article{ok, title = {OK}}').map((e) => e.key)).toEqual(['ok']);
    expect(parseBibEntries('@article{, title = {No key}}').map((e) => e.key)).toEqual([]);
    expect(one('@article{k, title = , year = 2000}')).toMatchObject({ title: null, year: '2000' });
    expect(one('@article{k, title}')).toMatchObject({ title: null });
  });

  it('an unterminated entry at the end of the file is read as far as it goes', () => {
    expect(parseBibEntries('@article{a, title={A}}\n@article{b, title = {Cut off}, year = {20')).toEqual([
      expect.objectContaining({ key: 'a', title: 'A' }),
      expect.objectContaining({ key: 'b', title: 'Cut off', year: '20' }),
    ]);
  });

  it('an entry missing its closing brace does not swallow the entries after it', () => {
    const text = '@article{a,\n  title = {Unclosed {brace},\n  year = {2001}\n\n@book{b,\n  title = {Kept}\n}\n';
    expect(parseBibEntries(text).map((e) => [e.key, e.line])).toEqual([
      ['a', 1],
      ['b', 5],
    ]);
    expect(parseBibEntries(text)[1]?.title).toBe('Kept');
  });

  it('Windows line endings, a byte order mark, keys with odd characters', () => {
    const text = '﻿@article{key:with/odd-chars.1,\r\n  title = {Line\r\n  two},\r\n  year = {2000}\r\n}\r\n@misc{second,\r\n}\r\n';
    expect(parseBibEntries(text)).toEqual([
      { key: 'key:with/odd-chars.1', type: 'article', title: 'Line two', authors: [], year: '2000', line: 1 },
      { key: 'second', type: 'misc', title: null, authors: [], year: null, line: 6 },
    ]);
  });

  it('never throws on garbage', () => {
    const inputs = ['', '@', '@@@@', '@{', '@article', '@article{', '@article{k', '@article{k,', '@article{k, t', '@article{k, t =', '@article{k, t = {', '@article{k, t = "', '@article{k, t = a #', '}}}}{{{', '@string{', '@string{x = }', '@comment', '@comment{', '\\', '@article{k, title = {\\', '@article{k, title = {\\"', '@article{k, author = { and and , , }}', '\u0000𐏿'];
    for (const input of inputs) expect(() => parseBibEntries(input)).not.toThrow();
    for (let i = 0; i < 2000; i++) {
      let s = '';
      for (let j = 0; j < 40; j++) s += '@{}(),="#\\ ak\n'[(i * 7919 + j * 104729) % 15];
      expect(() => parseBibEntries(s)).not.toThrow();
    }
  });
});

describe('parseBibEntries: time', () => {
  const big = (n: number): string => {
    const parts: string[] = [];
    for (let i = 0; i < n; i++) {
      parts.push(
        `@article{author${i}_title_${1900 + (i % 120)},\n\ttitle = {A {Title} with G{\\"o}del number ${i}},\n\tvolume = {${i}},\n\tjournal = {Journal of {Things}},\n\tauthor = {Last${i}, First and Other, A. and {Corp ${i}}},\n\tyear = {${1900 + (i % 120)}},\n\tabstract = {${'Words and more words, {braced} and "quoted". '.repeat(8)}},\n\tpages = {1--10},\n}\n`,
      );
    }
    return parts.join('\n');
  };

  /** The best of three runs, in ms. */
  const time = (text: string): number => {
    let best = Infinity;
    for (let r = 0; r < 3; r++) {
      const t0 = performance.now();
      parseBibEntries(text);
      best = Math.min(best, performance.now() - t0);
    }
    return best;
  };

  it('5,000 entries in under 100 ms', () => {
    const text = big(5000);
    expect(parseBibEntries(text)).toHaveLength(5000);
    const ms = time(text);
    console.info(`bibtex: 5,000 entries (${(text.length / 1e6).toFixed(1)} MB) in ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(100);
  });

  it('hostile inputs of a megabyte take linear time', () => {
    const mb = 1_000_000;
    const hostile: [string, string][] = [
      ['open braces', '{'.repeat(mb)],
      ['an entry of open braces', `@article{k, title = ${'{'.repeat(mb)}`],
      ['at signs', '@'.repeat(mb)],
      ['entry starts', '@a{'.repeat(mb / 3)],
      ['quotes', `@article{k, title = "${'{"'.repeat(mb / 2)}`],
      ['concatenations', `@article{k, title = ${'a#'.repeat(mb / 2)}}`],
      ['ands', `@article{k, author = {${'x and '.repeat(mb / 6)}}}`],
      ['backslashes', `@article{k, title = {${'\\'.repeat(mb)}}}`],
      ['line breaks then @', `@article{k, title = {${'\n@'.repeat(mb / 2)}`],
    ];
    for (const [name, text] of hostile) {
      const ms = time(text);
      console.info(`bibtex: hostile ${name} (${(text.length / 1e6).toFixed(1)} MB) in ${ms.toFixed(1)} ms`);
      expect(ms, name).toBeLessThan(500);
    }
  });

  it('@string expansions that double each time are capped, not exponential', () => {
    let text = '@string{s0 = "xxxxxxxxxx"}\n';
    for (let i = 1; i < 40; i++) text += `@string{s${i} = s${i - 1} # s${i - 1}}\n`;
    text += '@article{k, title = s39 # s39}';
    const t0 = performance.now();
    const e = parseBibEntries(text);
    expect(performance.now() - t0).toBeLessThan(500);
    expect(e[0]?.title?.length).toBeLessThanOrEqual(100_000);
  });
});

describe('plainBibText', () => {
  it('turns a field value into plain text', () => {
    expect(plainBibText('{\\"U}ber {\\em} \\textbf{fett}')).toBe('Über \\em fett');
    expect(plainBibText('\\{literal braces\\}')).toBe('{literal braces}');
    // What Zotero's export writes for \, ^ and ~ in a title.
    expect(plainBibText('a\\textbackslash{}b\\textasciicircum{}c\\textasciitilde{}d')).toBe('a\\b^c~d');
  });
});

describe('checkBibKeys', () => {
  const entry = (key: string): BibEntry => ({ key, type: 'article', title: null, authors: [], year: null, line: 1 });

  it('reports exact duplicates once each, in order of first appearance', () => {
    const report = checkBibKeys(['b', 'a', 'b', 'c', 'a', 'b'].map(entry));
    expect(report.duplicates).toEqual(['b', 'a']);
    expect(report.caseDuplicates).toEqual([]);
  });

  it('reports keys that differ only in case apart, as groups of their spellings', () => {
    const report = checkBibKeys(['Smith2019', 'smith2019', 'SMITH2019', 'Smith2019', 'Other', 'x'].map(entry));
    expect(report.duplicates).toEqual(['Smith2019']);
    expect(report.caseDuplicates).toEqual([['Smith2019', 'smith2019', 'SMITH2019']]);
  });

  it("counts keys shaped like Zotero's generated name_word_year keys", () => {
    const generated = ['smith_climate_2019', 'van_der_berg_study_2001', 'noauthor_notitle_nodate', 'smith_climate_2019-1', 'lee_-_2020', 'o-brien_x_99'];
    const stored = ['Smith2019', 'smithClimateChange2019', 'smith_climate', 'Smith_Climate_2019', 'smith_2019', 'knuth:1984', 'smith_climate_2019a', 'doe_x_y'];
    for (const k of generated) expect(isGeneratedLookingKey(k), k).toBe(true);
    for (const k of stored) expect(isGeneratedLookingKey(k), k).toBe(false);
    expect(checkBibKeys([...generated, ...stored].map(entry)).generatedLooking).toBe(generated.length);
  });

  it('an empty file has nothing to report', () => {
    expect(checkBibKeys([])).toEqual({ duplicates: [], caseDuplicates: [], generatedLooking: 0 });
  });
});
