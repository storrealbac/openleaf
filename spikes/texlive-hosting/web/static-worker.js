// Worker that runs TeXlyre's stock busytex_worker.js unchanged, but answers the
// engine's missing-file requests from a client-side filename index plus plain
// static fetches. No WASM or glue patch: the engine's kpse_remote hook makes a
// synchronous XMLHttpRequest to `${TEXLIVE_REMOTE_ENDPOINT}/<format>/<name>`;
// we replace the worker's global XMLHttpRequest with a class that turns that
// URL into either an index miss (instant 404, no network) or a sync GET of the
// file's real path in the static tree.
//
// Messages added on top of busytex_worker.js's protocol:
//   { spike_config: { texmfBase, indexUrl, engine } }  -> { spike_ready: { ... } }
//   { spike_prefetch: [{ name, format, path }] }       -> { spike_prefetched: { ... } }
//   { spike_stats: true }                              -> { spike_stats: { ... } }
//   { spike_reset_stats: true }                        -> { spike_stats_reset: true }
'use strict';

const MARKER = 'https://static-index.invalid/';
const RealXHR = self.XMLHttpRequest;

// Format number -> suffixes kpathsea tries for a name without one. Copied from
// texlyre-busytex-build/texlive-server/server.py (the reference lookup server),
// so the client reproduces the server's answer.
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

// Where kpathsea would look first for each format (texmf.cnf search paths,
// simplified). Used only to break ties when one basename exists in several
// folders; the first matching prefix wins, then the path that sorts first.
const TEX_PREF = {
  pdflatex: ['tex/latex/', 'tex/generic/', 'tex/'],
  xelatex: ['tex/xelatex/', 'tex/xetex/', 'tex/latex/', 'tex/generic/', 'tex/'],
  lualatex: ['tex/lualatex/', 'tex/luatex/', 'tex/latex/', 'tex/generic/', 'tex/'],
};
const FORMAT_PREF = {
  3: ['fonts/tfm/'], 4: ['fonts/afm/'], 6: ['bibtex/bib/'], 7: ['bibtex/bst/'], 11: ['fonts/map/'],
  20: ['fonts/ofm/', 'fonts/tfm/'], 23: ['fonts/ovf/', 'fonts/vf/'], 32: ['fonts/type1/'], 33: ['fonts/vf/'],
  35: ['makeindex/'], 36: ['fonts/truetype/', 'fonts/opentype/'], 44: ['fonts/enc/'], 46: ['fonts/sfd/'],
  47: ['fonts/opentype/', 'fonts/truetype/'], 51: ['tex/luatex/', 'tex/lualatex/', 'tex/generic/', 'scripts/', 'tex/'],
  53: ['fonts/cid/', 'fonts/cmap/'],
};

const state = {
  texmfBase: null,
  engine: 'pdflatex',
  byName: new Map(), // lowercased basename -> [relative paths]
  indexBytes: 0,
  indexMs: 0,
  log: [], // one entry per engine lookup that reached us
};

function choose(paths, format, name) {
  if (!paths || paths.length === 0) return null;
  if (paths.length === 1) return paths[0];
  const exact = paths.filter(p => p.slice(p.lastIndexOf('/') + 1) === name);
  const pool = exact.length ? exact : paths;
  const prefs = format === 26 ? TEX_PREF[state.engine] : FORMAT_PREF[format];
  if (prefs) for (const pre of prefs) {
    const hit = pool.find(p => p.startsWith(pre));
    if (hit) return hit;
  }
  return pool[0];
}

function resolve(name, format) {
  const key = name.toLowerCase();
  let path = choose(state.byName.get(key), format, name);
  if (!path) for (const ext of KPSE_EXTENSIONS[format] || []) {
    path = choose(state.byName.get(key + ext), format, name + ext);
    if (path) break;
  }
  return path;
}

function parseIndex(text) {
  // One line per directory: "<dir>\t<file>\t<file>..." (see scripts/build-index.mjs).
  for (const line of text.split('\n')) {
    if (!line || line[0] === '#') continue;
    const parts = line.split('\t');
    const dir = parts[0];
    for (let i = 1; i < parts.length; i++) {
      const key = parts[i].toLowerCase();
      const full = dir ? dir + '/' + parts[i] : parts[i];
      const list = state.byName.get(key);
      if (list) list.push(full); else state.byName.set(key, [full]);
    }
  }
}

// Subclass so every other XHR (Emscripten's async .data download, for one)
// behaves exactly as before. Only URLs under MARKER are intercepted; for those
// status/response are set as own properties that shadow the prototype getters.
class StaticIndexXHR extends RealXHR {
  open(method, url, async) {
    this._spikeUrl = String(url);
    if (this._spikeUrl.startsWith(MARKER)) { this._spike = true; return; }
    return super.open(method, url, async === undefined ? true : async);
  }
  set timeout(v) { if (!this._spike) super.timeout = v; }
  get timeout() { return this._spike ? 0 : super.timeout; }
  set responseType(v) { if (!this._spike) super.responseType = v; }
  get responseType() { return this._spike ? 'arraybuffer' : super.responseType; }
  send(body) {
    if (!this._spike) return super.send(body);
    const set = (status, response) => {
      Object.defineProperty(this, 'status', { value: status, configurable: true });
      Object.defineProperty(this, 'response', { value: response, configurable: true });
    };
    set(0, null);
    const rest = this._spikeUrl.slice(MARKER.length);
    const slash = rest.indexOf('/');
    const format = Number(rest.slice(0, slash));
    const name = decodeURIComponent(rest.slice(slash + 1));
    const t0 = performance.now();
    const path = resolve(name, format);
    if (!path) {
      set(404, null);
      state.log.push({ kind: 'index-miss', name, format, ms: performance.now() - t0 });
      return;
    }
    // A plain static GET of the file at its real place in the tree.
    const real = new RealXHR();
    real.open('GET', state.texmfBase + path.split('/').map(encodeURIComponent).join('/'), false);
    real.responseType = 'arraybuffer';
    const start = performance.now();
    try { real.send(); } catch (e) { state.log.push({ kind: 'error', name, format, path, err: String(e) }); return; }
    const end = performance.now();
    set(real.status, real.response);
    state.log.push({ kind: 'fetch', name, format, path, status: real.status, bytes: real.response ? real.response.byteLength : 0, start, end });
  }
  setRequestHeader(k, v) { if (!this._spike) super.setRequestHeader(k, v); }
}
self.XMLHttpRequest = StaticIndexXHR;

importScripts('busytex_worker.js');
const busytexOnMessage = self.onmessage;

self.onmessage = async (ev) => {
  const d = ev.data;
  if (d && d.spike_config) {
    state.texmfBase = d.spike_config.texmfBase;
    state.engine = d.spike_config.engine || 'pdflatex';
    const t0 = performance.now();
    const res = await fetch(d.spike_config.indexUrl);
    const buf = await res.arrayBuffer();
    let text;
    if (d.spike_config.indexUrl.endsWith('.gz')) {
      const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
      text = await new Response(stream).text();
    } else text = new TextDecoder().decode(buf);
    parseIndex(text);
    state.indexBytes = buf.byteLength;
    state.indexMs = performance.now() - t0;
    postMessage({ spike_ready: { names: state.byName.size, indexBytes: state.indexBytes, indexMs: state.indexMs } });
    return;
  }
  if (d && d.spike_prefetch) {
    const t0 = performance.now();
    const list = d.spike_prefetch;
    let bytes = 0;
    const CONCURRENCY = d.concurrency || 16;
    const files = new Array(list.length);
    let next = 0;
    const timings = [];
    async function lane() {
      while (next < list.length) {
        const i = next++;
        const { name, format, path } = list[i];
        const start = performance.now();
        const r = await fetch(state.texmfBase + path.split('/').map(encodeURIComponent).join('/'));
        const contents = new Uint8Array(await r.arrayBuffer());
        timings.push({ path, start, end: performance.now(), bytes: contents.byteLength });
        bytes += contents.byteLength;
        files[i] = { name, format, contents };
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, lane));
    await self.pipeline.write_texlive_remote_files(files);
    postMessage({ spike_prefetched: { count: list.length, bytes, ms: performance.now() - t0, concurrency: CONCURRENCY, timings } });
    return;
  }
  if (d && d.spike_stats) { postMessage({ spike_stats: { log: state.log } }); return; }
  if (d && d.spike_reset_stats) { state.log = []; postMessage({ spike_stats_reset: true }); return; }
  return busytexOnMessage(ev);
};
