// The TeX Live tree as the engine sees it: a client-side filename index that
// answers "does this file exist, and where?", the bytes of tree files this
// browser already has, and the fetches for the rest. Runs inside the engine
// worker. The engine's lookups are synchronous, so everything a lookup can be
// answered from (index, memory) must be loaded before a run starts; the
// persistent cache (Cache API) is read once, at start-up, into memory.

/** kpathsea format number -> suffixes it tries for a bare name (texlyre-busytex-build/texlive-server/server.py). */
const KPSE_EXTENSIONS: Readonly<Record<number, readonly string[]>> = {
  0: ['.gf'], 1: ['.pk'], 3: ['.tfm'], 4: ['.afm'], 5: ['.base'], 6: ['.bib'], 7: ['.bst'], 8: ['.cnf'],
  10: ['.fmt'], 11: ['.map'], 13: ['.mf'], 16: ['.mp'], 19: ['.ocp'], 20: ['.ofm', '.tfm'], 21: ['.opl'],
  22: ['.otp'], 23: ['.ovf', '.vf'], 24: ['.ovp'],
  26: ['.tex', '.sty', '.cls', '.fd', '.def', '.cfg', '.ltx', '.dtx', '.ldf', '.clo', '.bbx', '.cbx', '.lbx', '.dbx', '.rtx'],
  28: ['.pool'], 30: ['.pro'], 32: ['.pfa', '.pfb'], 33: ['.vf'], 35: ['.ist'], 36: ['.ttf', '.ttc', '.dfont'],
  44: ['.enc'], 46: ['.sfd'], 47: ['.otf'], 49: ['.lig'], 50: ['.lua', '.pl', '.rb', '.py'],
  51: ['.lua', '.luc', '.luatex', '.texlua', '.tlu'], 52: ['.fea'], 53: ['.cid', '.cidmap'],
  54: ['.mlbib', '.bib'], 55: ['.mlbst', '.bst'], 57: ['.ris'], 58: ['.bltxml'],
};

export type TexEngine = 'pdflatex' | 'xelatex' | 'lualatex';

/** Folder preference when one basename exists in several places: kpathsea's search order, simplified. */
const TEX_PREF: Readonly<Record<TexEngine, readonly string[]>> = {
  pdflatex: ['tex/latex/', 'tex/generic/', 'tex/'],
  xelatex: ['tex/xelatex/', 'tex/xetex/', 'tex/latex/', 'tex/generic/', 'tex/'],
  lualatex: ['tex/lualatex/', 'tex/luatex/', 'tex/latex/', 'tex/generic/', 'tex/'],
};
const FORMAT_PREF: Readonly<Record<number, readonly string[]>> = {
  3: ['fonts/tfm/'], 4: ['fonts/afm/'], 6: ['bibtex/bib/'], 7: ['bibtex/bst/'], 11: ['fonts/map/'],
  20: ['fonts/ofm/', 'fonts/tfm/'], 23: ['fonts/ovf/', 'fonts/vf/'], 32: ['fonts/type1/'], 33: ['fonts/vf/'],
  35: ['makeindex/'], 36: ['fonts/truetype/', 'fonts/opentype/'], 44: ['fonts/enc/'], 46: ['fonts/sfd/'],
  47: ['fonts/opentype/', 'fonts/truetype/'], 51: ['tex/luatex/', 'tex/lualatex/', 'tex/generic/', 'scripts/', 'tex/'],
  53: ['fonts/cid/', 'fonts/cmap/'],
};

/** Lowercased basename -> every tree path with that basename. */
export type TexIndex = ReadonlyMap<string, readonly string[]>;

/** Parses the index format of infra/texlive: one line per folder, `<dir>\t<file>\t<file>...`; `#` starts a comment. */
export function parseIndex(text: string): TexIndex {
  const byName = new Map<string, string[]>();
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const parts = line.split('\t');
    const dir = parts[0] ?? '';
    for (let i = 1; i < parts.length; i++) {
      const name = parts[i];
      if (!name) continue;
      const key = name.toLowerCase();
      const full = dir ? `${dir}/${name}` : name;
      const list = byName.get(key);
      if (list) list.push(full);
      else byName.set(key, [full]);
    }
  }
  return byName;
}

function choose(paths: readonly string[] | undefined, format: number, name: string, engine: TexEngine): string | null {
  if (!paths || paths.length === 0) return null;
  if (paths.length === 1) return paths[0] ?? null;
  const exact = paths.filter((p) => p.slice(p.lastIndexOf('/') + 1) === name);
  const pool = exact.length ? exact : paths;
  const prefs = format === 26 ? TEX_PREF[engine] : FORMAT_PREF[format];
  for (const pre of prefs ?? []) {
    const hit = pool.find((p) => p.startsWith(pre));
    if (hit) return hit;
  }
  return [...pool].sort()[0] ?? null;
}

/** The tree path the engine's lookup `(name, format)` means, or null when the tree has no such file. */
export function resolveTexFile(index: TexIndex, name: string, format: number, engine: TexEngine): string | null {
  const key = name.toLowerCase();
  const direct = choose(index.get(key), format, name, engine);
  if (direct) return direct;
  for (const ext of KPSE_EXTENSIONS[format] ?? []) {
    const hit = choose(index.get(key + ext), format, name + ext, engine);
    if (hit) return hit;
  }
  return null;
}

/** Where the engine saves a file its lookup hook returned (KPSE_REMOTE.pathFor in busytex.js, as engine-patch.ts changes it). */
export const REMOTE_DIR = '/tmp/texlive_remote';
export function remotePath(name: string, format: number): string {
  return `${REMOTE_DIR}/${format}/${name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
}

/**
 * The engine saves a fetched file under the name it asked for. XeTeX asks for
 * some fonts without an extension (the kernel's `[lmroman10-regular]`) and
 * writes that saved path into the `.xdv`; xdvipdfmx then looks for the path
 * plus `.otf` and stops with "Cannot proceed without the font". When the tree
 * file's name is the asked name plus a suffix, this gives the link to add,
 * from the suffixed name to the saved file, so both names work.
 */
export function extensionAlias(name: string, format: number, treePath: string): { stored: string; alias: string } | null {
  const base = treePath.slice(treePath.lastIndexOf('/') + 1);
  if (base.length <= name.length || base.slice(0, name.length).toLowerCase() !== name.toLowerCase()) return null;
  const stored = remotePath(name, format);
  return { stored, alias: stored + base.slice(name.length).replace(/[^a-zA-Z0-9._-]/g, '_') };
}

/** A download from the tree failed (connection error or a status other than 200). */
export class TreeFetchError extends Error {
  constructor(readonly path: string, detail: string) {
    super(`could not download TeX file ${path}: ${detail}`);
    this.name = 'TreeFetchError';
  }
}

export interface TreeClientOptions {
  /** Absolute URL of the tree root, ending in `/`. */
  texmfBase: string;
  /** Manifest `version`; the persistent cache is keyed by it. */
  version: string;
  /** Parallel downloads during a prefetch. */
  concurrency?: number;
}

/** Cache API name prefix; the manifest version follows it. Neutral, with no product name. */
export const CACHE_PREFIX = 'texlive-files:';

/** Per-run accounting, reset by `beginRun()`. */
interface RunStats {
  used: Set<string>;
  networkFetches: number;
  failure: TreeFetchError | null;
  fresh: Set<string>;
}

export type LookupResult = { kind: 'file'; path: string; bytes: Uint8Array<ArrayBuffer> } | { kind: 'absent' } | { kind: 'failed' };

/** Synchronous GET of an absolute URL, as the engine's lookup hook needs. Returns null on a connection error. */
export type SyncGet = (url: string) => { status: number; body: ArrayBuffer | null } | null;

export class TreeClient {
  private index: TexIndex = new Map();
  private readonly files = new Map<string, Uint8Array<ArrayBuffer>>();
  /** Optional prefetch entries the tree answered with an HTTP error: not asked for again by this worker. */
  private readonly gone = new Set<string>();
  private run: RunStats = { used: new Set(), networkFetches: 0, failure: null, fresh: new Set() };
  private readonly texmfBase: string;
  private readonly cacheName: string;
  private readonly concurrency: number;

  constructor(opts: TreeClientOptions, private readonly syncGet: SyncGet) {
    this.texmfBase = opts.texmfBase;
    this.cacheName = CACHE_PREFIX + opts.version;
    this.concurrency = opts.concurrency ?? 16;
  }

  urlOf(path: string): string {
    return this.texmfBase + path.split('/').map(encodeURIComponent).join('/');
  }

  /** Downloads and parses the index (`.gz` is gunzipped here, not by HTTP). */
  async loadIndex(indexUrl: string): Promise<void> {
    let res: Response;
    try {
      res = await fetch(indexUrl);
    } catch (e) {
      throw new TreeFetchError(indexUrl, String(e));
    }
    if (!res.ok || !res.body) throw new TreeFetchError(indexUrl, `HTTP ${res.status}`);
    const body = indexUrl.endsWith('.gz') ? res.body.pipeThrough(new DecompressionStream('gzip')) : res.body;
    try {
      this.index = parseIndex(await new Response(body).text());
    } catch (e) {
      throw new TreeFetchError(indexUrl, String(e));
    }
  }

  /** Loads every file the persistent cache holds for this version, and drops caches of other versions. */
  async loadPersistent(): Promise<number> {
    if (typeof caches === 'undefined') return 0;
    try {
      for (const name of await caches.keys()) {
        if (name.startsWith(CACHE_PREFIX) && name !== this.cacheName) await caches.delete(name);
      }
      const cache = await caches.open(this.cacheName);
      const requests = await cache.keys();
      await Promise.all(
        requests.map(async (req) => {
          if (!req.url.startsWith(this.texmfBase)) return;
          const res = await cache.match(req);
          if (!res) return;
          const path = req.url.slice(this.texmfBase.length).split('/').map(decodeURIComponent).join('/');
          this.files.set(path, new Uint8Array(await res.arrayBuffer()));
        }),
      );
      return requests.length;
    } catch {
      // A cache that cannot be read (private mode, quota) only costs downloads.
      return 0;
    }
  }

  /** Starts the accounting for one tool run. */
  beginRun(): void {
    this.run = { used: new Set(), networkFetches: 0, failure: null, fresh: new Set() };
  }

  /** Fetches, in parallel, the listed tree files this worker does not hold yet. Throws TreeFetchError. */
  async prefetch(paths: readonly string[]): Promise<void> {
    const wanted = [...new Set(paths)].filter((p) => this.isTreePath(p));
    for (const p of wanted) this.run.used.add(p);
    const missing = wanted.filter((p) => !this.files.has(p));
    let next = 0;
    let failure: TreeFetchError | null = null;
    const lane = async (): Promise<void> => {
      while (next < missing.length && !failure) {
        const path = missing[next++] as string;
        try {
          const res = await fetch(this.urlOf(path));
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          this.files.set(path, new Uint8Array(await res.arrayBuffer()));
          this.run.fresh.add(path);
        } catch (e) {
          failure ??= new TreeFetchError(path, e instanceof Error ? e.message : String(e));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, missing.length) }, lane));
    if (failure) throw failure;
  }

  /**
   * Best-effort prefetch, for lists not made from this project (the default
   * per engine): fetches in parallel what this worker does not hold yet, and
   * never fails. An entry the index lacks is skipped; one the tree answers with
   * an HTTP error is not asked for again; a connection failure is left for the
   * run's own lookups to report. Entries count as read only when a lookup
   * reads them.
   */
  async prefetchOptional(paths: readonly string[]): Promise<void> {
    const missing = [...new Set(paths)].filter((p) => !this.files.has(p) && !this.gone.has(p) && this.isTreePath(p));
    let next = 0;
    let offline = false;
    const lane = async (): Promise<void> => {
      while (next < missing.length && !offline) {
        const path = missing[next++] as string;
        let res: Response;
        try {
          res = await fetch(this.urlOf(path));
        } catch {
          offline = true;
          return;
        }
        if (!res.ok) {
          this.gone.add(path);
          continue;
        }
        try {
          this.files.set(path, new Uint8Array(await res.arrayBuffer()));
          this.run.fresh.add(path);
        } catch {
          offline = true;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, missing.length) }, lane));
  }

  /** A prefetch entry must name a file of this tree; anything else is ignored. */
  private isTreePath(path: string): boolean {
    const slash = path.lastIndexOf('/');
    const list = this.index.get(path.slice(slash + 1).toLowerCase());
    return !!list && list.includes(path);
  }

  /**
   * Answers one engine lookup, synchronously. `absent`: the tree has no such
   * file, decided from the index without a request. `failed`: the file exists
   * but its download failed (recorded; see `failure`).
   */
  lookup(name: string, format: number, engine: TexEngine): LookupResult {
    const path = resolveTexFile(this.index, name, format, engine);
    if (!path) return { kind: 'absent' };
    const held = this.files.get(path);
    if (held) {
      this.run.used.add(path);
      return { kind: 'file', path, bytes: held };
    }
    // After one failed download the run is lost; fail the rest fast.
    if (this.run.failure) return { kind: 'failed' };
    this.run.networkFetches++;
    const res = this.syncGet(this.urlOf(path));
    if (!res || res.status !== 200 || !res.body) {
      this.run.failure = new TreeFetchError(path, res ? `HTTP ${res.status}` : 'connection failed');
      return { kind: 'failed' };
    }
    const bytes = new Uint8Array(res.body);
    this.files.set(path, bytes);
    this.run.used.add(path);
    this.run.fresh.add(path);
    return { kind: 'file', path, bytes };
  }

  /** The first failed download of this run, if any. */
  get failure(): TreeFetchError | null {
    return this.run.failure;
  }

  /** Tree files this run read, wherever they came from. */
  get used(): readonly string[] {
    return [...this.run.used];
  }

  /** Downloads made one at a time by the engine during this run (not the prefetch). */
  get networkFetches(): number {
    return this.run.networkFetches;
  }

  /** Writes the files downloaded during this run to the persistent cache. */
  async persistRun(): Promise<void> {
    if (typeof caches === 'undefined' || this.run.fresh.size === 0) return;
    try {
      const cache = await caches.open(this.cacheName);
      await Promise.all(
        [...this.run.fresh].map((path) => {
          const bytes = this.files.get(path);
          if (!bytes) return Promise.resolve();
          return cache.put(this.urlOf(path), new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }));
        }),
      );
    } catch {
      // Quota or private mode: the files stay in memory for this worker's life.
    }
  }
}
