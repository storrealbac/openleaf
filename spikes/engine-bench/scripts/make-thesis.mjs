// Writes projects/thesis/chapters/ch1..ch5.tex (self-written text plus lipsum filler).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'projects', 'thesis', 'chapters');
fs.mkdirSync(dir, { recursive: true });
for (let i = 1; i <= 5; i++) {
  const a = (i - 1) * 30 + 1;
  const opening = i === 1
    ? 'This chapter opens the thesis and cites \\textcite{zzyzx2020}, whose work on desert roads motivates the rest. The benchmark edits this paragraph.%EDIT'
    : 'As shown in Chapter~\\ref{ch:1}, the road matters \\parencite{knuth1984}. See also \\textcite{lamport1994}.';
  const body = [
    `\\chapter{Chapter ${i}}\\label{ch:${i}}`, '', opening, '',
    '\\section{Background}', `\\lipsum[${a}-${a + 9}]`, '',
    '\\section{Method}', '\\begin{equation}', `  f_${i}(x) = \\sum_{k=0}^{\\infty} \\frac{x^k}{k!} = e^x`, '\\end{equation}',
    `\\lipsum[${a + 10}-${a + 19}]`, '',
    '\\section{Results}', `\\lipsum[${a + 20}-${a + 29}]`, '\\lipsum[1-24]', '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, `ch${i}.tex`), body);
}
console.log('wrote', dir);
