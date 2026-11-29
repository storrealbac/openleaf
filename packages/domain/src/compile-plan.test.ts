import { describe, expect, it } from 'vitest';
import { nextStep, startPlan } from './compile-plan';
import type { CompilePlan, RunObservation, Tool } from './types';

const utf8 = (s: string) => new TextEncoder().encode(s);
const MAIN = utf8('\\documentclass{article}\\begin{document}x\\end{document}');

type Files = Record<string, string>;
const obs = (tool: Tool, files: Files, exitCode = 0): RunObservation => ({
  tool,
  exitCode,
  log: '',
  files: new Map([['main.tex', MAIN], ...Object.entries(files).map(([k, v]): [string, Uint8Array] => [k, utf8(v)])]),
});

/**
 * Drives the planner like the compile loop does: `world(tool, n)` returns the
 * files the n-th run of that tool writes, merged over the files so far.
 */
function drive(plan: CompilePlan, world: (tool: Tool, runs: number) => { files: Files; exitCode?: number }) {
  const steps: Tool[] = [];
  const counts = new Map<Tool, number>();
  let files: Files = {};
  let { step, plan: p } = nextStep(plan, null);
  while (step) {
    steps.push(step);
    if (steps.length > 50) throw new Error('planner did not terminate');
    const n = (counts.get(step) ?? 0) + 1;
    counts.set(step, n);
    const out = world(step, n);
    files = { ...files, ...out.files };
    ({ step, plan: p } = nextStep(p, obs(step, files, out.exitCode ?? 0)));
  }
  return { steps, plan: p };
}

const ENGINE = 'pdflatex';
const AUX = '\\relax\n\\newlabel{a}{{1}{1}}\n';

describe('compile planner', () => {
  it('starts with the engine', () => {
    const plan = startPlan('xelatex', 'main.tex');
    expect(plan.engine).toBe('xelatex');
    expect(plan.mainFile).toBe('main.tex');
    expect(nextStep(plan, null).step).toBe('xelatex');
  });

  it('runs the engine again only while an aux-type file changes', () => {
    // Run 1 writes main.aux (new), run 2 writes the same: stop after 2.
    const { steps } = drive(startPlan(ENGINE, 'main.tex'), () => ({ files: { 'main.aux': AUX } }));
    expect(steps).toEqual(['pdflatex', 'pdflatex']);
  });

  it.each(['main.toc', 'main.lof', 'main.lot', 'main.out', 'main.nav', 'main.snm', 'main.bbl', 'main.ind', 'chapters/one.aux'])(
    'treats a change to %s as a reason to rerun',
    (path) => {
      const { steps } = drive(startPlan(ENGINE, 'main.tex'), (_t, n) => ({
        files: { 'main.aux': AUX, [path]: n === 1 ? 'first' : 'second' },
      }));
      // run 1: everything new; run 2: the file changed again; run 3: stable.
      expect(steps).toEqual(['pdflatex', 'pdflatex', 'pdflatex']);
    },
  );

  it('ignores files that are not aux-type, such as the log or the PDF', () => {
    const plan = drive(startPlan(ENGINE, 'main.tex'), () => ({ files: { 'main.aux': AUX } })).plan;
    const { steps } = drive(startPlan(ENGINE, 'main.tex', plan), (_t, n) => ({
      files: { 'main.aux': AUX, 'main.log': `log ${n}`, 'main.pdf': `pdf ${n}`, 'main.synctex.gz': `s ${n}` },
    }));
    expect(steps).toEqual(['pdflatex']);
  });

  it('ends the plan on a non-zero engine exit', () => {
    const { steps } = drive(startPlan(ENGINE, 'main.tex'), () => ({ files: { 'main.aux': AUX }, exitCode: 1 }));
    expect(steps).toEqual(['pdflatex']);
  });

  it('stops at 5 engine runs when references never settle', () => {
    const { steps } = drive(startPlan(ENGINE, 'main.tex'), (_t, n) => ({ files: { 'main.aux': `\\relax % run ${n}` } }));
    expect(steps).toEqual(['pdflatex', 'pdflatex', 'pdflatex', 'pdflatex', 'pdflatex']);
  });

  it('runs biber when the .bcf is new, then the engine', () => {
    const bcf = '<bcf:datasource type="file">refs.bib</bcf:datasource><bcf:citekey>k</bcf:citekey>';
    const { steps } = drive(startPlan(ENGINE, 'main.tex'), (tool) => ({
      files: { 'main.aux': AUX, 'main.bcf': bcf, 'refs.bib': '@book{k,}', ...(tool === 'biber' ? { 'main.bbl': 'bbl' } : {}) },
    }));
    // engine (aux+bcf new) -> biber -> engine (bbl is an input, aux stable) -> done
    expect(steps).toEqual(['pdflatex', 'biber', 'pdflatex']);
  });

  it('runs biber again only when the .bcf fingerprint changes', () => {
    const bcf1 = '<bcf:citekey>a</bcf:citekey>';
    const bcf2 = '<bcf:citekey>a</bcf:citekey><bcf:citekey>b</bcf:citekey>';
    const world = (bcf: string) => () => ({ files: { 'main.aux': AUX, 'main.bcf': bcf, 'main.bbl': 'bbl' } });
    const first = drive(startPlan(ENGINE, 'main.tex'), world(bcf1));
    expect(first.steps).toContain('biber');
    const same = drive(startPlan(ENGINE, 'main.tex', first.plan), world(bcf1));
    expect(same.steps).toEqual(['pdflatex']);
    const changed = drive(startPlan(ENGINE, 'main.tex', same.plan), world(bcf2));
    expect(changed.steps).toEqual(['pdflatex', 'biber', 'pdflatex']);
  });

  it('runs biber again when a .bib file the .bcf names changes', () => {
    const bcf = '<bcf:datasource type="file" datatype="bibtex">refs.bib</bcf:datasource>';
    const world = (bib: string) => () => ({ files: { 'main.aux': AUX, 'main.bcf': bcf, 'main.bbl': 'bbl', 'refs.bib': bib } });
    const first = drive(startPlan(ENGINE, 'main.tex'), world('@book{a,}'));
    const changed = drive(startPlan(ENGINE, 'main.tex', first.plan), world('@book{a, title={T}}'));
    expect(changed.steps).toEqual(['pdflatex', 'biber', 'pdflatex']);
  });

  it('runs bibtex when the main .aux has \\bibdata and new citations', () => {
    const aux = (cites: string[]) => `\\relax\n${cites.map((c) => `\\citation{${c}}`).join('\n')}\n\\bibstyle{plain}\n\\bibdata{refs}\n`;
    const world = (cites: string[]) => () => ({
      files: { 'main.aux': aux(cites), 'refs.bib': '@book{a,}', 'main.bbl': cites.join() },
    });
    const first = drive(startPlan(ENGINE, 'main.tex'), world(['a']));
    expect(first.steps).toEqual(['pdflatex', 'bibtex', 'pdflatex']);
    const same = drive(startPlan(ENGINE, 'main.tex', first.plan), world(['a']));
    expect(same.steps).toEqual(['pdflatex']);
    const more = drive(startPlan(ENGINE, 'main.tex', same.plan), world(['a', 'b']));
    expect(more.steps[1]).toBe('bibtex');
  });

  it('runs bibtex again when a .bib input changes', () => {
    const aux = '\\relax\n\\citation{a}\n\\bibdata{refs}\n';
    const world = (bib: string) => () => ({ files: { 'main.aux': aux, 'refs.bib': bib, 'main.bbl': 'bbl' } });
    const first = drive(startPlan(ENGINE, 'main.tex'), world('@book{a,}'));
    const changed = drive(startPlan(ENGINE, 'main.tex', first.plan), world('@book{a, year=2026}'));
    expect(changed.steps).toEqual(['pdflatex', 'bibtex', 'pdflatex']);
  });

  it('does not run bibtex without \\bibdata in the main .aux', () => {
    const { steps } = drive(startPlan(ENGINE, 'main.tex'), () => ({ files: { 'main.aux': '\\citation{a}\n' } }));
    expect(steps).not.toContain('bibtex');
  });

  it('runs makeindex when the .idx changes, then the engine', () => {
    const world = (idx: string) => () => ({
      files: { 'main.aux': AUX, 'main.idx': idx, 'main.ind': `ind for ${idx}` },
    });
    const first = drive(startPlan(ENGINE, 'main.tex'), world('\\indexentry{a}{1}'));
    expect(first.steps).toEqual(['pdflatex', 'makeindex', 'pdflatex']);
    const same = drive(startPlan(ENGINE, 'main.tex', first.plan), world('\\indexentry{a}{1}'));
    expect(same.steps).toEqual(['pdflatex']);
    const changed = drive(startPlan(ENGINE, 'main.tex', same.plan), world('\\indexentry{b}{1}'));
    expect(changed.steps).toEqual(['pdflatex', 'makeindex', 'pdflatex']);
  });

  it('runs every needed helper before the engine again', () => {
    const { steps } = drive(startPlan(ENGINE, 'main.tex'), () => ({
      files: { 'main.aux': AUX, 'main.bcf': '<bcf/>', 'main.idx': 'x', 'main.bbl': 'b', 'main.ind': 'i' },
    }));
    expect(steps).toEqual(['pdflatex', 'biber', 'makeindex', 'pdflatex']);
  });

  it('carries memory over: a body edit that changes no aux file is exactly one engine run', () => {
    const files = { 'main.aux': AUX, 'main.toc': 'toc' };
    const first = drive(startPlan(ENGINE, 'main.tex'), () => ({ files }));
    expect(first.steps).toEqual(['pdflatex', 'pdflatex']);
    const second = drive(startPlan(ENGINE, 'main.tex', first.plan), () => ({ files }));
    expect(second.steps).toEqual(['pdflatex']);
    const third = drive(startPlan(ENGINE, 'main.tex', second.plan), () => ({ files }));
    expect(third.steps).toEqual(['pdflatex']);
  });

  it('carries memory over after a failed compile too', () => {
    const files = { 'main.aux': AUX };
    const first = drive(startPlan(ENGINE, 'main.tex'), () => ({ files }));
    const failed = drive(startPlan(ENGINE, 'main.tex', first.plan), () => ({ files, exitCode: 1 }));
    expect(failed.steps).toEqual(['pdflatex']);
    const fixed = drive(startPlan(ENGINE, 'main.tex', failed.plan), () => ({ files }));
    expect(fixed.steps).toEqual(['pdflatex']);
  });

  it('forgets memory when the main file or the engine changes', () => {
    const files = { 'main.aux': AUX };
    const first = drive(startPlan(ENGINE, 'main.tex'), () => ({ files }));
    expect(drive(startPlan('lualatex', 'main.tex', first.plan), () => ({ files })).steps).toHaveLength(2);
    expect(drive(startPlan(ENGINE, 'other.tex', first.plan), () => ({ files })).steps).toHaveLength(2);
  });

  it('ignores a previous plan whose memory it does not recognise', () => {
    const bogus: CompilePlan = { engine: ENGINE, mainFile: 'main.tex', memory: { nonsense: true } };
    expect(nextStep(startPlan(ENGINE, 'main.tex', bogus), null).step).toBe('pdflatex');
  });

  it('returns null forever once the plan has ended', () => {
    const { plan } = drive(startPlan(ENGINE, 'main.tex'), () => ({ files: { 'main.aux': AUX } }));
    expect(nextStep(plan, null).step).toBeNull();
  });

  it('uses the base name of a main file in a folder', () => {
    const { steps } = drive(startPlan(ENGINE, 'src/paper.tex'), (tool) => ({
      files: { 'src/paper.aux': AUX, 'src/paper.bcf': '<bcf/>', ...(tool === 'biber' ? { 'src/paper.bbl': 'b' } : {}) },
    }));
    expect(steps).toEqual(['pdflatex', 'biber', 'pdflatex']);
  });
});
