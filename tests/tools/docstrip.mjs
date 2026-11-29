#!/usr/bin/env node
// node tests/tools/docstrip.mjs <source.dtx> <options> <out.tex> [--bare]
//
// A small reimplementation of LaTeX's docstrip, used to generate an upstream
// sample that CTAN ships only as a .dtx (acmart's samples.dtx). It does what
// docstrip does with the default settings: keeps `%%` lines and plain lines,
// drops other `%` lines, honours `%<*expr>`, `%</expr>`, `%<expr>line`,
// `%<-expr>line`, `%<+expr>line` guards with `|`, `,`, `&`, `!` and parentheses,
// copies `%<<END ... %END` blocks verbatim, and writes docstrip's default
// preamble and postamble, stops at a line holding only `\endinput`, and skips
// the second and later of consecutive empty lines. Trailing spaces are dropped,
// as TeX does on input. --bare writes no preamble or postamble, for a .ins that
// says \usepreamble\emptypreamble \usepostamble\emptypostamble (xeCJK's examples).
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

const [source, optionList, out, flag] = process.argv.slice(2);
const bare = flag === '--bare';
if (!source || optionList === undefined || !out) {
  console.error('usage: docstrip.mjs <source.dtx> <options,comma,separated> <out.tex>');
  process.exit(2);
}
const options = new Set(optionList.split(',').filter(Boolean));

function evaluate(expr) {
  let i = 0;
  const peek = () => expr[i];
  function primary() {
    if (peek() === '!') {
      i++;
      return !primary();
    }
    if (peek() === '(') {
      i++;
      const v = disjunction();
      if (expr[i++] !== ')') throw new Error(`bad guard: ${expr}`);
      return v;
    }
    const m = /^[^|,&!()]+/.exec(expr.slice(i));
    if (!m) throw new Error(`bad guard: ${expr}`);
    i += m[0].length;
    return options.has(m[0].trim());
  }
  function conjunction() {
    let v = primary();
    while (peek() === '&') {
      i++;
      v = primary() && v;
    }
    return v;
  }
  function disjunction() {
    let v = conjunction();
    while (peek() === '|' || peek() === ',') {
      i++;
      v = conjunction() || v;
    }
    return v;
  }
  const v = disjunction();
  if (i !== expr.length) throw new Error(`bad guard: ${expr}`);
  return v;
}

const lines = readFileSync(source, 'utf8').split(/\r?\n/);
if (lines.at(-1) === '') lines.pop();
const output = [];
const stack = []; // { expr, active }
let verbatimEnd = null;
const active = () => stack.every((s) => s.active);

let emptyLines = 0;
for (const raw of lines) {
  const line = raw.replace(/ +$/, '');
  if (verbatimEnd === null) {
    // docstrip stops at a line that is exactly \endinput, and passes on only the
    // first of several empty input lines in a row.
    if (line === '\\endinput') break;
    emptyLines = line === '' ? emptyLines + 1 : 0;
    if (emptyLines >= 2) continue;
  }
  if (verbatimEnd !== null) {
    if (line === `%${verbatimEnd}`) verbatimEnd = null;
    else if (active()) output.push(raw);
    continue;
  }
  let m;
  if ((m = /^%<<(.*)$/.exec(line))) {
    verbatimEnd = m[1];
    continue;
  }
  if ((m = /^%<\*([^>]*)>/.exec(line))) {
    stack.push({ expr: m[1], active: active() && evaluate(m[1]) });
    continue;
  }
  if ((m = /^%<\/([^>]*)>/.exec(line))) {
    const top = stack.pop();
    if (!top || top.expr !== m[1]) throw new Error(`unbalanced guard </${m[1]}> (open: ${top?.expr})`);
    continue;
  }
  if ((m = /^%<([-+]?)([^>]*)>(.*)$/.exec(line))) {
    const value = evaluate(m[2]);
    if (active() && (m[1] === '-' ? !value : value)) output.push(m[3]);
    continue;
  }
  if (!active()) continue;
  if (line.startsWith('%%') || !line.startsWith('%')) output.push(line);
}
if (stack.length) throw new Error(`unclosed guards: ${stack.map((s) => s.expr).join(' ')}`);

const name = basename(out);
const input = basename(source);
const preamble = [
  '%%',
  `%% This is file \`${name}',`,
  '%% generated with the docstrip utility.',
  '%%',
  '%% The original source files were:',
  '%%',
  `%% ${input}  (with options: \`${optionList}')`,
  '%% ',
  '%% IMPORTANT NOTICE:',
  '%% ',
  '%% For the copyright see the source file.',
  '%% ',
  '%% Any modified versions of this file must be renamed',
  `%% with new filenames distinct from ${name}.`,
  '%% ',
  '%% For distribution of the original source see the terms',
  `%% for copying and modification in the file ${input}.`,
  '%% ',
  '%% This generated file may be distributed as long as the',
  '%% original source files, as listed above, are part of the',
  '%% same distribution. (The sources need not necessarily be',
  '%% in the same archive or directory.)',
];
const postamble = ['\\endinput', '%%', `%% End of file \`${name}'.`];
writeFileSync(out, (bare ? output : [...preamble, ...output, ...postamble]).join('\n') + '\n');
