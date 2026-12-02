import { afterEach, describe, expect, it } from 'vitest';
import type { CompilerPort } from '@core/application';
import { createBusytexCompiler, type TexAssetManifest } from '../src/index';
import packagePrefetch from '../src/package-prefetch.json';
import type { PackagePrefetch } from '../src/predict';
import { ASSETS, clearTexCache, files, resetServerLog, serverLog } from './support';

const TIMEOUT = 180_000;
const DATA: PackagePrefetch = packagePrefetch;

const REPORT = String.raw`\documentclass[letterpaper, 10pt]{article}
\usepackage[utf8]{inputenc}
\usepackage[T1]{fontenc}
\usepackage[spanish]{babel}
\usepackage{amsfonts}
\usepackage{amsmath}
\usepackage{amssymb}
\usepackage{amsthm}
\usepackage{graphicx}
\usepackage{booktabs}
\usepackage{array}
\usepackage{url}
\usepackage{algorithm}
\usepackage{algpseudocode}
\usepackage{tikz}
\usetikzlibrary{babel,arrows.meta,positioning,shapes.geometric,calc,decorations.pathreplacing}
\usepackage[top=3cm,bottom=3cm,left=3.5cm,right=3.5cm]{geometry}
\usepackage[hidelinks]{hyperref}
\newtheorem{proposicion}{Proposición}
\begin{document}
\title{Un informe}\author{Una autora}\maketitle
\begin{abstract}Un resumen con $k$ umbrales.\end{abstract}
\section{Introducción}
\paragraph{Motivación.} Texto con \emph{énfasis}, \textbf{negrita} y \texttt{código} \cite{Otsu79}.
\begin{equation}f(t)=\sum_{j=0}^{k}\omega_j(\mu_j-\mu_T)^2\ \ge 0,\qquad t_i\in\mathbb{Z}.\end{equation}
\begin{proposicion}Una proposición.\end{proposicion}
\begin{proof}Una demostración.\end{proof}
\begin{table}[t]\centering\small
\begin{tabular}{@{}ll@{}}\toprule \textbf{A} & \textbf{B}\\\midrule 1 & 2\\\bottomrule\end{tabular}
\caption{Una tabla.}\end{table}
\begin{figure}[t]\centering
\begin{tikzpicture}[>=Stealth]
\draw[->] (0,0) -- (2,0) node[right] {\small $g$};
\draw[decorate, decoration={brace, mirror, amplitude=4pt}] (0,-0.5) -- (2,-0.5) node[midway, below=5pt, font=\footnotesize] {$C_0$};
\end{tikzpicture}
\caption{Una figura.}\end{figure}
\begin{algorithm}[t]\caption{Un algoritmo}
\begin{algorithmic}[1]\Require $h$ \State $s\gets0$ \Comment{inicio} \For{$j=1$}\State \textsc{Evaluar}$(t)$\EndFor \State \Return $s$\end{algorithmic}
\end{algorithm}
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`;
const BIB = '@article{Otsu79, author = {N. Otsu}, title = {A threshold selection method}, journal = {IEEE Trans.}, year = {1979}}\n';

const LOCAL_STYLE = String.raw`\NeedsTeXFormat{LaTeX2e}
\ProvidesPackage{house}
\RequirePackage{linguex}
\endinput
`;

let compiler: CompilerPort | null = null;
afterEach(() => {
  compiler?.dispose();
  compiler = null;
});

async function fresh(): Promise<CompilerPort> {
  compiler?.dispose();
  await clearTexCache();
  compiler = createBusytexCompiler({ assetsBaseUrl: ASSETS });
  await compiler.warmUp();
  await resetServerLog();
  return compiler;
}

describe('package prefetch', () => {
  it('was recorded from the asset build under test (rerun `bun run package-prefetch` in libs/compiler-busytex if not)', async () => {
    const manifest = (await (await fetch(`${ASSETS}manifest.json`)).json()) as TexAssetManifest;
    expect(DATA.version).toBe(manifest.version);
    for (const key of ['class:article', 'pkg:tikz', 'pkg:babel[spanish]', 'pkg:fontenc[T1]', 'tikz:calc']) {
      expect(DATA.keys[key], key).toBeDefined();
    }
  });

  it(
    'a report with TikZ, Spanish, T1 fonts, algorithms and links reads its tree files in a fresh profile with few one-at-a-time fetches',
    async () => {
      const c = await fresh();
      const r = await c.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': REPORT, 'refs.bib': BIB }) });
      expect(r.exitCode, r.log).toBe(0);
      expect(r.fetchedTexFiles.length).toBeGreaterThan(150);
      expect(r.treeFetches).toBeLessThanOrEqual(3);
      const style = await c.run({ tool: 'bibtex', mainFile: 'main.tex', files: files({ 'main.tex': REPORT, 'refs.bib': BIB, 'main.aux': '\\relax\n\\citation{Otsu79}\n\\bibstyle{plain}\n\\bibdata{refs}\n' }) });
      expect(style.exitCode, style.log).toBe(0);
      expect(style.treeFetches).toBe(0);
    },
    TIMEOUT,
  );

  it(
    'a package the recording does not cover is read for the packages it requires, and those come in the same batch',
    async () => {
      const c = await fresh();
      const main = '\\documentclass{article}\n\\usepackage{house}\n\\begin{document}\nHello.\n\\end{document}\n';
      const r = await c.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': main, 'house.sty': LOCAL_STYLE }) });
      expect(r.exitCode, r.log).toBe(0);
      expect(DATA.keys['pkg:linguex']).toBeUndefined();
      expect(DATA.keys['pkg:cgloss4e']).toBeUndefined();
      expect(r.fetchedTexFiles).toEqual(expect.arrayContaining(['tex/latex/linguex/linguex.sty', 'tex/latex/gb4e/cgloss4e.sty', 'tex/latex/tools/xspace.sty']));
      expect(r.treeFetches).toBe(0);
    },
    TIMEOUT,
  );

  it(
    'asks the server for no tree file twice',
    async () => {
      const c = await fresh();
      const r = await c.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': REPORT, 'refs.bib': BIB }) });
      expect(r.exitCode, r.log).toBe(0);
      const paths = (await serverLog()).filter((q) => q.path.startsWith('/texmf/')).map((q) => q.path);
      expect(paths.length).toBe(new Set(paths).size);
    },
    TIMEOUT,
  );
});
