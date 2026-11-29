// Check worker. Runs TeXlyre's stock busytex_worker.js, loaded cross-origin
// from the asset server, and answers the engine's missing-file lookups from the
// filename index plus plain GETs of the static tree. Adapted from
// spikes/texlive-hosting/web/static-worker.js; the product version is
// libs/compiler-busytex.
//
// The engine's kpse_remote hook makes a synchronous XMLHttpRequest to
// `${TEXLIVE_REMOTE_ENDPOINT}/<format>/<name>`. The worker's XMLHttpRequest is
// replaced by a subclass that turns that URL into an index miss (instant 404,
// no request) or a sync GET of the file's real path in the tree.
//
// Messages added on top of busytex_worker.js's protocol:
//   { check_config: { manifestUrl, engine } } -> { check_ready: { manifest, names, indexBytes } }
//   { check_bind: true }                      -> { check_bound: true }  (after initialized)
//   { check_stats: true }                     -> { check_stats: { log } }
'use strict';

const MARKER = 'https://static-index.invalid/';
const RealXHR = self.XMLHttpRequest;

// Format number -> suffixes kpathsea tries for a name without one (texlyre-busytex-build
// texlive-server/server.py), so the client gives the reference server's answer.
const KPSE_EXTENSIONS = {
  0: ['.gf'], 1: ['.pk'], 3: ['.tfm'], 4: ['.afm'], 5: ['.base'], 6: ['.bib'], 7: ['.bst'], 8: ['.cnf'],
  10: ['.fmt'], 11: ['.map'], 13: ['.mf'], 16: ['.mp'], 19: ['.ocp'], 20: ['.ofm', '.tfm'], 21: ['.opl'],
  22: ['.otp'], 23: ['.ovf', '.vf'], 24: ['.ovp'],
  26: ['.tex', '.sty', '.cls', '.fd', '.def', '.cfg', '.ltx', '.dtx', '.ldf', '.clo', '.bbx', '.cbx', '.lbx', '.dbx', '.rtx'],
  28: ['.pool'], 30: ['.pro'], 32: ['.pfa', '.pfb'], 33: ['.vf'], 35: ['.ist'], 36: ['.ttf', '.ttc', '.dfont'],
  44: ['.enc'], 46: ['.sfd'], 47: ['.otf'], 49: ['.lig'], 50: ['.lua', '.pl', '.rb', '.py'],
  51: ['.lua', '.luc', '.luatex', '.texlua', '.tlu'], 52: ['.fea'], 53: ['.cid', '.cidmap'],
  54: ['.mlbib', '.bib'], 55: ['.mlbst', '.bst'], 57: ['.ris'], 58: ['.bltxml'],
};
// Tie-break among folders holding the same basename (texmf.cnf search order, simplified).
const TEX_PREF = {
  pdflatex: ['tex/latex/', 'tex/generic/', 'tex/'],
  xelatex: ['tex/xelatex/', 'tex/xetex/', 'tex/latex/', 'tex/generic/', 'tex/'],
  lualatex: ['tex/lualatex/', 'tex/luatex/', 'tex/latex/', 'tex/generic/', 'tex/'],
};
const FORMAT_PREF = {
  3: ['fonts/tfm/'], 6: ['bibtex/bib/'], 7: ['bibtex/bst/'], 11: ['fonts/map/'],
  20: ['fonts/ofm/', 'fonts/tfm/'], 23: ['fonts/ovf/', 'fonts/vf/'], 32: ['fonts/type1/'], 33: ['fonts/vf/'],
  35: ['makeindex/'], 36: ['fonts/truetype/', 'fonts/opentype/'], 44: ['fonts/enc/'], 46: ['fonts/sfd/'],
  47: ['fonts/opentype/', 'fonts/truetype/'], 51: ['tex/luatex/', 'tex/lualatex/', 'tex/generic/', 'scripts/', 'tex/'],
  53: ['fonts/cid/', 'fonts/cmap/'],
};

const state = { texmfBase: null, engineBase: null, engine: 'pdflatex', byName: new Map(), log: [], FS: null };

function choose(paths, format, name) {
  if (!paths || paths.length === 0) return null;
  if (paths.length === 1) return paths[0];
  const exact = paths.filter((p) => p.slice(p.lastIndexOf('/') + 1) === name);
  const pool = exact.length ? exact : paths;
  const prefs = format === 26 ? TEX_PREF[state.engine] : FORMAT_PREF[format];
  if (prefs) for (const pre of prefs) {
    const hit = pool.find((p) => p.startsWith(pre));
    if (hit) return hit;
  }
  return pool[0];
}

function resolveName(name, format) {
  const key = name.toLowerCase();
  let path = choose(state.byName.get(key), format, name);
  if (!path) for (const ext of KPSE_EXTENSIONS[format] || []) {
    path = choose(state.byName.get(key + ext), format, name + ext);
    if (path) break;
  }
  return path;
}

function parseIndex(text) {
  for (const line of text.split('\n')) {
    if (!line || line[0] === '#') continue;
    const parts = line.split('\t');
    const dir = parts[0];
    for (let i = 1; i < parts.length; i++) {
      const key = parts[i].toLowerCase();
      const full = dir ? `${dir}/${parts[i]}` : parts[i];
      const list = state.byName.get(key);
      if (list) list.push(full);
      else state.byName.set(key, [full]);
    }
  }
}

class StaticIndexXHR extends RealXHR {
  open(method, url, async) {
    this._url = String(url);
    if (this._url.startsWith(MARKER)) { this._intercept = true; return undefined; }
    return super.open(method, url, async === undefined ? true : async);
  }
  set timeout(v) { if (!this._intercept) super.timeout = v; }
  get timeout() { return this._intercept ? 0 : super.timeout; }
  set responseType(v) { if (!this._intercept) super.responseType = v; }
  get responseType() { return this._intercept ? 'arraybuffer' : super.responseType; }
  setRequestHeader(k, v) { if (!this._intercept) super.setRequestHeader(k, v); }
  send(body) {
    if (!this._intercept) return super.send(body);
    const set = (status, response) => {
      Object.defineProperty(this, 'status', { value: status, configurable: true });
      Object.defineProperty(this, 'response', { value: response, configurable: true });
    };
    set(0, null);
    const rest = this._url.slice(MARKER.length);
    const slash = rest.indexOf('/');
    const format = Number(rest.slice(0, slash));
    const name = decodeURIComponent(rest.slice(slash + 1));
    const path = resolveName(name, format);
    if (!path) {
      set(404, null);
      state.log.push({ kind: 'index-miss', name, format });
      return undefined;
    }
    const real = new RealXHR();
    real.open('GET', state.texmfBase + path.split('/').map(encodeURIComponent).join('/'), false);
    real.responseType = 'arraybuffer';
    const start = performance.now();
    try {
      real.send();
    } catch (e) {
      state.log.push({ kind: 'error', name, format, path, err: String(e) });
      return undefined;
    }
    set(real.status, real.response);
    if (real.status === 200) aliasExtension(name, format, path);
    state.log.push({ kind: 'fetch', name, format, path, status: real.status, bytes: real.response ? real.response.byteLength : 0, ms: performance.now() - start });
    return undefined;
  }
}
self.XMLHttpRequest = StaticIndexXHR;

// The engine stores a fetched file as /tmp/texlive_remote/<format>_<name>, with
// the name as asked. XeTeX asks for some fonts without an extension (the kernel's
// "[lmroman10-regular]"), records that extension-less path in the .xdv, and
// xdvipdfmx then looks for "<that path>.otf" and stops with "Cannot proceed
// without the font". A symlink with the real extension makes both names work.
function aliasExtension(name, format, path) {
  const base = path.slice(path.lastIndexOf('/') + 1);
  if (!state.FS || base.length <= name.length || base.slice(0, name.length).toLowerCase() !== name.toLowerCase()) return;
  const stored = `/tmp/texlive_remote/${format}_${name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  try { state.FS.mkdir('/tmp/texlive_remote'); } catch { /* exists */ }
  try { state.FS.symlink(stored, stored + base.slice(name.length)); } catch { /* exists */ }
}

let busytexOnMessage = null;

self.onmessage = async (ev) => {
  const d = ev.data;
  if (d && d.check_config) {
    try {
      const manifestUrl = new URL(d.check_config.manifestUrl, self.location.href).href;
      const manifest = await (await fetch(manifestUrl)).json();
      const at = (rel) => new URL(rel, manifestUrl).href;
      state.engine = d.check_config.engine;
      state.texmfBase = at(manifest.texmf);
      state.engineBase = at(manifest.engine.dir);
      // busytex_worker.js imports its siblings by relative name; resolve those
      // against the engine folder on the asset origin, not against this worker.
      const realImport = self.importScripts.bind(self);
      self.importScripts = (...urls) => realImport(...urls.map((u) => new URL(u, state.engineBase).href));
      self.importScripts('busytex_worker.js');
      busytexOnMessage = self.onmessage;
      self.onmessage = route;
      const res = await fetch(at(manifest.index));
      const buf = await res.arrayBuffer();
      const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
      parseIndex(await new Response(stream).text());
      postMessage({ check_ready: { manifest, names: state.byName.size, indexBytes: buf.byteLength, coreJs: at(manifest.core.loader), engineBase: state.engineBase } });
    } catch (e) {
      postMessage({ exception: `check_config: ${e}` });
    }
  }
};

function route(ev) {
  const d = ev.data;
  if (d && d.check_bind) {
    // The engine's file system, for aliasExtension(); same Module across compiles.
    self.pipeline.Module.then((M) => { state.FS = M.FS; postMessage({ check_bound: true }); });
    return undefined;
  }
  if (d && d.check_stats) {
    postMessage({ check_stats: { log: state.log } });
    return undefined;
  }
  return busytexOnMessage(ev);
}
