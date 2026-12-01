import { BusyTexRunner, PdfLatex, XeLatex, LuaLatex } from '/lib/texlyre-busytex.js';

const statusEl = document.getElementById('status');
const status = (s) => { statusEl.textContent = s; };

const prints = [];
const NativeWorker = window.Worker;
window.Worker = class extends NativeWorker {
  constructor(...args) {
    super(...args);
    this.addEventListener('message', (e) => {
      if (e.data && typeof e.data.print === 'string') prints.push([performance.now(), e.data.print]);
    });
  }
};

const ENGINES = { pdflatex: PdfLatex, xelatex: XeLatex, lualatex: LuaLatex };
const TEXT_EXT = /\.(tex|bib|sty|cls|bbx|cbx|cfg|def)$/i;
const OUTPUT_EXT = /\.(pdf|log|xdv|synctex\.gz|synctex)$/i;

let runner = null;
let initMs = null;
let initPromise = null;
const projectCache = new Map();
const editCount = new Map();
const auxStore = new Map();

const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function init() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const t0 = performance.now();
    runner = new BusyTexRunner({
      busytexBasePath: '/busytex',
      preloadDataPackages: ['/busytex/texlive-recommended.js'],
      catalogDataPackages: [],
      verbose: false,
    });
    await runner.initialize(true);
    initMs = performance.now() - t0;
    status(`engine ready in ${initMs.toFixed(0)} ms`);
    return { initMs, initDoneAt: performance.now() };
  })();
  return initPromise;
}

async function loadProject(name) {
  if (!projectCache.has(name)) {
    const r = await fetch(`/api/project/${name}`);
    if (!r.ok) throw new Error(`project ${name}: HTTP ${r.status}`);
    const files = (await r.json()).map((f) => {
      const bytes = b64ToBytes(f.b64);
      return { path: f.path, content: TEXT_EXT.test(f.path) ? new TextDecoder().decode(bytes) : bytes };
    });
    projectCache.set(name, files);
  }
  return projectCache.get(name).map((f) => ({ ...f }));
}

function applyEdit(files, project) {
  const n = (editCount.get(project) || 0) + 1;
  editCount.set(project, n);
  const f = files.find((x) => typeof x.content === 'string' && x.content.includes('%EDIT'));
  if (!f) throw new Error(`project ${project} has no %EDIT marker`);
  f.content = f.content.replace('%EDIT', 'x'.repeat(n) + '%EDIT');
  return f.path;
}

function splitCommands(from, to) {
  const ev = prints.filter(([t]) => t >= from && t <= to);
  const cmds = [];
  let cur = null;
  for (const [t, msg] of ev) {
    const m = /^\$ (busytex \S+|biber)\b/.exec(msg);
    if (m) {
      if (cur) cmds.push(cur);
      cur = { cmd: m[1].replace('busytex ', ''), start: t, end: null };
    } else if (cur && msg.startsWith('$ echo $?')) {
      cur.end = t; cmds.push(cur); cur = null;
    }
  }
  if (cur) { cur.end = to; cmds.push(cur); }
  const first = ev.length ? ev[0][0] : to;
  return {
    setupMs: (cmds[0]?.start ?? to) - from,
    commands: cmds.map((c) => ({ cmd: c.cmd, ms: Math.round((c.end ?? to) - c.start) })),
    firstPrintMs: first - from,
  };
}

async function compile({ project, engine = 'pdflatex', edit = false, mode = 'full', remote = true } = {}) {
  const init0 = performance.now();
  const initInfo = await init();
  const waitedForInitMs = performance.now() - init0;
  const files = await loadProject(project);
  const editedFile = edit ? applyEdit(files, project) : null;
  const key = `${project}/${engine}`;
  const main = files.find((f) => f.path === 'main.tex');
  if (!main) throw new Error('no main.tex');
  const additional = files.filter((f) => f !== main);
  const opts = {
    input: main.content,
    additionalFiles: additional,
    remoteEndpoint: remote ? `${location.origin}/remote` : undefined,
  };
  if (mode === 'incremental') {
    const aux = auxStore.get(key) || [];
    const sourcePaths = new Set(files.map((f) => f.path));
    opts.additionalFiles = additional.concat(aux.filter((f) => !sourcePaths.has(f.path)));
    opts.bibtex = false; opts.biber = false; opts.rerun = false; opts.makeindex = false;
  }
  const tool = new ENGINES[engine](runner);
  const t0 = performance.now();
  let result;
  try {
    result = await tool.compile(opts);
  } catch (e) {
    return { ok: false, error: String(e), ms: performance.now() - t0 };
  }
  const t1 = performance.now();
  const ms = t1 - t0;
  let auxReadMs = null, auxFiles = null;
  if (result.success) {
    const r0 = performance.now();
    const out = await runner.readProjectFiles();
    auxReadMs = performance.now() - r0;
    const sourcePaths = new Set(files.map((f) => f.path));
    const aux = out.filter((f) => !sourcePaths.has(f.path) && !OUTPUT_EXT.test(f.path));
    auxStore.set(key, aux);
    auxFiles = aux.map((f) => `${f.path}:${f.content.length}`);
  }
  const lastTexLog = [...(result.logs || [])].reverse().find((l) => /^(pdf|xe|lua|luahb)latex/.test(l.cmd) && l.log)?.log || '';
  const pagesMatch = /Output written on \S+ \((\d+) pages?/.exec(lastTexLog) || /Output written on \S+ \((\d+) pages?/.exec(result.log || '');
  return {
    ok: !!result.success && !!result.pdf && result.pdf.length > 0,
    exitCode: result.exitCode,
    pages: pagesMatch ? Number(pagesMatch[1]) : null,
    log: result.log,
    pdfBytes: result.pdf ? result.pdf.length : 0,
    synctexBytes: result.synctex ? result.synctex.length : 0,
    pdfB64: result.pdf && result.pdf.length ? bytesToB64(result.pdf) : null,
    ms,
    finishedAt: t1,
    initMs: initInfo.initMs,
    waitedForInitMs,
    breakdown: splitCommands(t0, t1),
    editedFile,
    auxReadMs,
    auxFiles,
    crossOriginIsolated: self.crossOriginIsolated,
    userAgent: navigator.userAgent,
  };
}

window.bench = { init, compile, prints, crossOriginIsolated: self.crossOriginIsolated };
status(`page ready; crossOriginIsolated=${self.crossOriginIsolated}`);
