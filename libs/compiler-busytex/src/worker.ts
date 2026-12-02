import type { FailureKind, FromWorker, RunReply, RunRequest, ToWorker, WorkerConfig } from './protocol';
import { patchBusytexSource, wasmMemoryPatchStream } from './engine-patch';
import { BIBER_PERL_ARGS, BIBER_PERL_DIR, BIBER_PERL_MODULE, BIBER_UTF8_MODULE } from './biber-utf8';
import { watchBody } from './watch-body';
import recorded from './package-prefetch.json';
import { prefetchMentioned, type PackagePrefetch } from './predict';
import { REMOTE_DIR, TreeClient, TreeFetchError, extensionAlias, type TexEngine } from './tree-client';

interface EmFS {
  analyzePath(path: string): { exists: boolean; object: { mount: { mountpoint: string } } | null };
  mount(type: unknown, opts: object, mountpoint: string): void;
  unmount(path: string): void;
  mkdir(path: string): void;
  writeFile(path: string, data: Uint8Array | string): void;
  readFile(path: string, opts: { encoding: 'binary' }): Uint8Array<ArrayBuffer>;
  readdir(path: string): string[];
  stat(path: string): { mode: number };
  isDir(mode: number): boolean;
  unlink(path: string): void;
  symlink(target: string, path: string): void;
  lstat(path: string): { mode: number };
  rmdir(path: string): void;
  chdir(path: string): void;
  filesystems: { MEMFS: unknown };
}

interface BusytexModule {
  FS: EmFS;
  ENV: Record<string, string>;
  HEAPU8: Uint8Array;
  callMainWithRedirects(args: string[], print: boolean): { exit_code: number; stdout: string; stderr: string };
  kpse_remote_clear?: () => void;
}

interface BiberModule {
  FS: EmFS;
  callMain(argv: string[]): number;
}

interface BusytexBiber {
  last_output: string;
  assets_promise: Promise<unknown> | null;
  work_dir: string;
  bin_biber: string;
  instantiate(): Promise<BiberModule>;
}

interface Pipeline {
  Module: Promise<BusytexModule>;
  fmt: { pdftex: string; xetex: string; luahbtex: string };
  project_dir: string;
  biber: BusytexBiber | null;
  print: (text: string) => void;
}

interface PipelineClass {
  new (
    busytexJs: string,
    busytexWasm: string,
    dataPackagesJs: string[],
    preloadDataPackagesJs: string[],
    texmfLocal: string[],
    print: (text: string) => void,
    onInitialized: () => void,
    preload: boolean,
    scriptLoader: (src: string) => Promise<void>,
    biberJs: string,
    biberWasm: string,
    biberData: string,
  ): Pipeline;
  locateFile: (name: string) => string | undefined;
}

interface WorkerScope {
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
  XMLHttpRequest: typeof XMLHttpRequest;
  fetch: typeof fetch;
  BusytexPipeline?: PipelineClass;
}

const scope = globalThis as unknown as WorkerScope;
const post = (message: FromWorker, transfer: Transferable[] = []): void => scope.postMessage(message, transfer);

const MARKER = 'https://texlive-lookup.invalid/';
const MEM_HEADER_SIZE = 2 ** 26;

class AssetError extends Error {
  constructor(readonly url: string, detail: string) {
    super(`could not download ${url}: ${detail}`);
    this.name = 'AssetError';
  }
}

const RealXHR = scope.XMLHttpRequest;
const realFetch = scope.fetch.bind(scope);

let tree: TreeClient | null = null;
let defaultPrefetch: WorkerConfig['defaultPrefetch'] = {};
let packagePrefetch = false;
let pipeline: Pipeline | null = null;
let memHeader: Uint8Array | null = null;
let currentEngine: TexEngine = 'pdflatex';
let engineFS: EmFS | null = null;
let onAssetFailure: ((error: AssetError) => void) | null = null;
let open = 0;

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function installFetch(config: WorkerConfig): void {
  const totals = config.progressTotals;
  const tracked = [config.busytexWasm, config.coreData, config.indexUrl];
  const loaded = new Map<string, number>(tracked.map((u) => [u, 0]));
  const total = totals ? tracked.reduce((sum, u) => sum + (totals[u] ?? 0), 0) : null;
  let reporting = true;
  const report = (): void => {
    if (!reporting) return;
    let sum = 0;
    for (const [u, n] of loaded) sum += totals?.[u] !== undefined ? Math.min(n, totals[u] ?? n) : n;
    post({ type: 'progress', loadedBytes: sum, totalBytes: total });
  };
  stopProgress = () => {
    reporting = false;
  };
  const started = (): void => {
    open++;
    if (reporting) post({ type: 'downloads', open });
  };
  const over = (): void => {
    open--;
    if (reporting) post({ type: 'downloads', open });
  };
  scope.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = urlOf(input);
    let res: Response;
    const failed = (e: unknown): AssetError => {
      const error = new AssetError(url, e instanceof Error ? e.message : String(e));
      onAssetFailure?.(error);
      return error;
    };
    started();
    try {
      res = await realFetch(input, init);
    } catch (e) {
      over();
      throw failed(e);
    }
    if (!res.ok) {
      over();
      onAssetFailure?.(new AssetError(url, `HTTP ${res.status}`));
      return res;
    }
    const counted = loaded.has(url);
    if (!res.body || (!counted && !reporting && !onAssetFailure)) {
      over();
      return res;
    }
    let body: ReadableStream<Uint8Array> = watchBody(
      res.body,
      (count) => {
        if (counted) {
          loaded.set(url, (loaded.get(url) ?? 0) + count);
          report();
        } else if (reporting) post({ type: 'bytes' });
      },
      (error) => {
        over();
        if (error !== undefined) failed(error);
      },
    );
    const headers = new Headers(res.headers);
    if (url === config.busytexWasm) {
      body = body.pipeThrough(wasmMemoryPatchStream());
      headers.delete('content-length');
    }
    return new Response(body, { status: res.status, statusText: res.statusText, headers });
  };
}
let stopProgress = (): void => {};

let busytexJsUrl: string | null = null;
let biberDataUrl: string | null = null;

async function loadScript(url: string): Promise<void> {
  const res = await scope.fetch(url);
  if (!res.ok) throw new AssetError(url, `HTTP ${res.status}`);
  const text = await res.text();
  const code = url === busytexJsUrl ? patchBusytexSource(text) : text;
  (0, eval)(`${code}\n//# sourceURL=${url}`);
}

function syncGet(url: string): { status: number; body: ArrayBuffer | null } | null {
  const xhr = new RealXHR();
  xhr.open('GET', url, false);
  xhr.responseType = 'arraybuffer';
  try {
    xhr.send();
  } catch {
    return null;
  }
  return { status: xhr.status, body: xhr.response instanceof ArrayBuffer ? xhr.response : null };
}

class LookupXhr extends RealXHR {
  private lookupUrl: string | null = null;

  override open(method: string, url: string | URL, async?: boolean, username?: string | null, password?: string | null): void {
    const href = String(url);
    if (!href.startsWith(MARKER)) {
      super.open(method, href, async ?? true, username, password);
      return;
    }
    this.lookupUrl = href;
    Object.defineProperty(this, 'timeout', { value: 0, writable: true, configurable: true });
    Object.defineProperty(this, 'responseType', { value: 'arraybuffer', writable: true, configurable: true });
  }

  override send(body?: Document | XMLHttpRequestBodyInit | null): void {
    if (this.lookupUrl === null) {
      super.send(body);
      return;
    }
    const rest = this.lookupUrl.slice(MARKER.length);
    const slash = rest.indexOf('/');
    const format = Number(rest.slice(0, slash));
    const name = decodeURIComponent(rest.slice(slash + 1));
    const answer = tree ? tree.lookup(name, format, currentEngine) : { kind: 'failed' as const };
    const status = answer.kind === 'file' ? 200 : answer.kind === 'absent' ? 404 : 0;
    if (answer.kind === 'file') addExtensionAlias(name, format, answer.path);
    Object.defineProperty(this, 'status', { value: status, configurable: true });
    Object.defineProperty(this, 'response', { value: answer.kind === 'file' ? answer.bytes.buffer : null, configurable: true });
  }
}

function addExtensionAlias(name: string, format: number, treePath: string): void {
  const link = extensionAlias(name, format, treePath);
  const FS = engineFS;
  if (!link || !FS) return;
  const dir = link.alias.slice(0, link.alias.lastIndexOf('/'));
  mkdirP(FS, dir);
  try {
    FS.symlink(link.stored, link.alias);
  } catch {}
}

async function init(config: WorkerConfig): Promise<void> {
  installFetch(config);
  busytexJsUrl = config.busytexJs;
  biberDataUrl = config.biberData;
  const failed = new Promise<never>((_, reject) => {
    onAssetFailure = reject;
  });
  failed.catch(() => {});
  tree = new TreeClient({ texmfBase: config.texmfBase, version: config.version }, syncGet);
  defaultPrefetch = config.defaultPrefetch;
  packagePrefetch = config.packagePrefetch;
  scope.XMLHttpRequest = LookupXhr;

  const treeReady = Promise.all([tree.loadIndex(config.indexUrl), tree.loadPersistent()]);
  treeReady.catch(() => {});
  await Promise.race([Promise.all([loadScript(config.biberLoaderJs), loadScript(config.pipelineJs)]), failed]);
  const Pipeline = scope.BusytexPipeline;
  if (!Pipeline) throw new Error('busytex_pipeline.js did not define BusytexPipeline');
  Pipeline.locateFile = (name) => (name.endsWith('.data') ? config.coreData : name);
  const noop = (): void => {};
  const p = new Pipeline(
    config.busytexJs, config.busytexWasm, [], [config.coreLoader], [], noop, noop, true, loadScript,
    config.biberJs, config.biberWasm, config.biberData,
  );
  p.print = noop;
  p.Module.catch(() => {});
  const module = await Promise.race([p.Module, failed]);
  await Promise.race([treeReady, failed]);
  module.ENV['TEXLIVE_REMOTE_ENDPOINT'] = MARKER;
  pipeline = p;
  onAssetFailure = null;
  stopProgress();
}

const ENGINES: ReadonlySet<string> = new Set(['pdflatex', 'xelatex', 'lualatex']);
const PACKAGE_PREFETCH: PackagePrefetch = recorded;

function dirnameOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

function mkdirP(FS: EmFS, path: string): void {
  let at = '';
  for (const part of path.split('/').filter(Boolean)) {
    at += `/${part}`;
    if (!FS.analyzePath(at).exists) FS.mkdir(at);
  }
}

function writeTree(FS: EmFS, root: string, files: readonly [string, Uint8Array][]): void {
  for (const [path, bytes] of files) {
    const abs = `${root}/${path}`;
    mkdirP(FS, dirnameOf(abs));
    FS.writeFile(abs, bytes);
  }
}

function readTree(FS: EmFS, root: string): Map<string, Uint8Array<ArrayBuffer>> {
  const out = new Map<string, Uint8Array<ArrayBuffer>>();
  const walk = (dir: string): void => {
    for (const name of FS.readdir(dir)) {
      if (name === '.' || name === '..') continue;
      const full = `${dir}/${name}`;
      if (FS.isDir(FS.stat(full).mode)) walk(full);
      else out.set(full.slice(root.length + 1), FS.readFile(full, { encoding: 'binary' }));
    }
  };
  if (FS.analyzePath(root).exists) walk(root);
  return out;
}

function removeTree(FS: EmFS, dir: string): void {
  if (!FS.analyzePath(dir).exists) return;
  for (const name of FS.readdir(dir)) {
    if (name === '.' || name === '..') continue;
    const full = `${dir}/${name}`;
    const st = FS.lstat(full);
    if (FS.isDir(st.mode)) {
      removeTree(FS, full);
      FS.rmdir(full);
    } else FS.unlink(full);
  }
}

function readText(FS: EmFS, path: string): string {
  return FS.analyzePath(path).exists ? new TextDecoder().decode(FS.readFile(path, { encoding: 'binary' })) : '';
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

function changedOutputs(
  after: Map<string, Uint8Array<ArrayBuffer>>,
  before: ReadonlyMap<string, Uint8Array>,
  skip: ReadonlySet<string>,
): [string, Uint8Array<ArrayBuffer>][] {
  const out: [string, Uint8Array<ArrayBuffer>][] = [];
  for (const [path, bytes] of after) {
    if (skip.has(path) || path.endsWith('missfont.log') || path.endsWith('texput.log')) continue;
    const old = before.get(path);
    if (old && sameBytes(old, bytes)) continue;
    out.push([path, bytes]);
  }
  return out;
}

function engineInput(texName: string, stem: string, draft: boolean): string[] {
  if (!draft || /[%#{}\\^~$&"]/.test(texName)) return [texName];
  const name = texName.includes(' ') ? `"${texName}"` : texName;
  return [`-jobname=${stem}`, `\\AddToHook{package/graphics/after}{\\csname Gin@drafttrue\\endcsname}\\input ${name}`];
}

class RunFailure extends Error {
  constructor(readonly kind: FailureKind, message: string, readonly broken: boolean) {
    super(message);
  }
}

async function runTool(req: RunRequest): Promise<RunReply> {
  if (!pipeline || !tree) throw new RunFailure('internal', 'engine not initialized', true);
  const p = pipeline;
  const t = tree;
  const module = await p.Module;
  const { FS } = module;
  engineFS = FS;
  t.beginRun();
  currentEngine = ENGINES.has(req.tool) ? (req.tool as TexEngine) : 'pdflatex';
  if (ENGINES.has(req.tool)) {
    const defaults = defaultPrefetch[currentEngine] ?? [];
    if (packagePrefetch) await prefetchMentioned(t, PACKAGE_PREFETCH, req.files, currentEngine, defaults);
    else await t.prefetchOptional(defaults);
  }
  try {
    await t.prefetch(req.prefetch);
  } catch (e) {
    await t.persistRun();
    throw new RunFailure('network', e instanceof Error ? e.message : String(e), false);
  }

  const mainDir = dirnameOf(req.mainFile);
  const texName = req.mainFile.slice(mainDir ? mainDir.length + 1 : 0);
  const dot = texName.lastIndexOf('.');
  const stem = dot > 0 ? texName.slice(0, dot) : texName;
  const rel = (file: string): string => (mainDir ? `${mainDir}/${file}` : file);
  const before = new Map(req.files);
  let exitCode: number;
  let log: string;
  let outputs: [string, Uint8Array<ArrayBuffer>][];

  if (req.tool === 'biber') {
    ({ exitCode, log, outputs } = await runBiber(p, req, mainDir, stem, before));
  } else {
    module.kpse_remote_clear?.();
    removeTree(FS, REMOTE_DIR);
    const root = p.project_dir;
    FS.chdir('/');
    if (FS.analyzePath(root).object?.mount.mountpoint === root) FS.unmount(root);
    FS.mount(FS.filesystems.MEMFS, {}, root);
    writeTree(FS, root, req.files);
    mkdirP(FS, mainDir ? `${root}/${mainDir}` : root);
    FS.chdir(mainDir ? `${root}/${mainDir}` : root);
    memHeader ??= module.HEAPU8.slice(0, MEM_HEADER_SIZE);
    const header = memHeader;
    const exec = (cmd: string[]): { exit_code: number; stdout: string; stderr: string } => {
      try {
        return module.callMainWithRedirects(cmd, false);
      } catch (e) {
        throw new RunFailure('internal', `engine crashed running ${cmd[0]}: ${String(e)}`, true);
      } finally {
        module.HEAPU8.fill(0);
        module.HEAPU8.set(header);
      }
    };
    const halt = req.options.haltOnError;
    const tex = ['-synctex=1', '--no-shell-escape', '--interaction=nonstopmode', ...(halt ? ['--halt-on-error'] : [])];
    const input = engineInput(texName, stem, req.options.draft);
    let logFile: string;
    let second: string[] | null = null;
    let cmd: string[];
    switch (req.tool) {
      case 'pdflatex':
        cmd = ['pdflatex', ...tex, '-translate-file=cp227.tcx','--output-format=pdf', '--fmt', p.fmt.pdftex, ...input];
        logFile = `${stem}.log`;
        break;
      case 'lualatex':
        cmd = ['luahblatex', ...tex, '--output-format=pdf', '--fmt', p.fmt.luahbtex, '--nosocket', ...input];
        logFile = `${stem}.log`;
        break;
      case 'xelatex':
        cmd = ['xelatex', ...tex, '--no-pdf', '--fmt', p.fmt.xetex, ...input];
        second = ['xdvipdfmx', '-o', `${stem}.pdf`, `${stem}.xdv`];
        logFile = `${stem}.log`;
        break;
      case 'bibtex':
        cmd = ['bibtex8', '--8bit', `${stem}.aux`];
        logFile = `${stem}.blg`;
        break;
      case 'makeindex':
        cmd = ['makeindex', `${stem}.idx`];
        logFile = `${stem}.ilg`;
        break;
    }
    const first = exec(cmd);
    exitCode = first.exit_code;
    log = readText(FS, logFile) || `${first.stdout}${first.stderr}`;
    const xdv = mainDir ? `${root}/${mainDir}/${stem}.xdv` : `${root}/${stem}.xdv`;
    if (second && (exitCode === 0 || (!halt && FS.analyzePath(xdv).exists))) {
      const dvi = exec(second);
      if (exitCode === 0) exitCode = dvi.exit_code;
      const out = `${dvi.stdout}${dvi.stderr}`.trim();
      if (out) log += `\n\n$ ${second.join(' ')}\n${out}\n`;
      const pdf = mainDir ? `${root}/${mainDir}/${stem}.pdf` : `${root}/${stem}.pdf`;
      if (dvi.exit_code !== 0 && FS.analyzePath(pdf).exists) FS.unlink(pdf);
    }
    const skip = new Set([rel(`${stem}.log`), rel(`${stem}.blg`), rel(`${stem}.ilg`), rel(`${stem}.xdv`)]);
    outputs = changedOutputs(readTree(FS, root), before, skip);
  }

  await t.persistRun();
  const failure: TreeFetchError | null = t.failure;
  if (failure) throw new RunFailure('network', failure.message, false);
  return { exitCode, log, outputs, fetchedTexFiles: [...t.used], treeFetches: t.networkFetches };
}

async function runBiber(
  p: Pipeline,
  req: RunRequest,
  mainDir: string,
  stem: string,
  before: ReadonlyMap<string, Uint8Array>,
): Promise<{ exitCode: number; log: string; outputs: [string, Uint8Array<ArrayBuffer>][] }> {
  const biber = p.biber;
  if (!biber) throw new RunFailure('internal', 'biber is not configured', false);
  biber.last_output = '';
  let module: BiberModule;
  const failures: AssetError[] = [];
  const withoutData = new Promise<never>((_, reject) => {
    onAssetFailure = (error) => {
      failures.push(error);
      if (error.url === biberDataUrl) setTimeout(() => open === 0 && reject(error));
    };
  });
  withoutData.catch(() => {});
  try {
    module = await Promise.race([biber.instantiate(), withoutData]);
  } catch (e) {
    const network = failures.length > 0 || e instanceof AssetError || (e instanceof Error && /fetch|network|HTTP/i.test(e.message));
    if (network) biber.assets_promise = null;
    const waits = e instanceof AssetError && e.url === biberDataUrl;
    throw new RunFailure(network ? 'network' : 'internal', `biber failed to start: ${String(e)}`, waits);
  } finally {
    onAssetFailure = null;
  }
  const { FS } = module;
  mkdirP(FS, BIBER_PERL_DIR);
  FS.writeFile(`${BIBER_PERL_DIR}/${BIBER_PERL_MODULE}.pm`, BIBER_UTF8_MODULE);
  const root = `${biber.work_dir}/project`;
  mkdirP(FS, root);
  writeTree(FS, root, req.files);
  const cwd = mainDir ? `${root}/${mainDir}` : root;
  mkdirP(FS, cwd);
  FS.chdir(cwd);
  const biberArgs = ['--output-format=bbl', `--outfile=${stem}.bbl`, '--nolog', `${stem}.bcf`];
  const argv = [...BIBER_PERL_ARGS, biber.bin_biber, ...biberArgs];
  biber.last_output += `$ biber ${biberArgs.join(' ')}\n`;
  let exitCode: number;
  try {
    exitCode = module.callMain(argv);
  } catch (e) {
    const status = (e as { status?: unknown }).status;
    exitCode = typeof status === 'number' ? status : 1;
  }
  const outputs: [string, Uint8Array<ArrayBuffer>][] = [];
  const bblRel = mainDir ? `${mainDir}/${stem}.bbl` : `${stem}.bbl`;
  const bblAbs = `${cwd}/${stem}.bbl`;
  if (FS.analyzePath(bblAbs).exists) {
    const bbl = FS.readFile(bblAbs, { encoding: 'binary' });
    const old = before.get(bblRel);
    if (!old || !sameBytes(old, bbl)) outputs.push([bblRel, bbl]);
  }
  return { exitCode, log: biber.last_output, outputs };
}

let queue: Promise<void> = Promise.resolve();

scope.onmessage = (event: MessageEvent<ToWorker>): void => {
  const msg = event.data;
  queue = queue.then(async () => {
    if (msg.type === 'init') {
      try {
        await init(msg.config);
        post({ type: 'ready' });
      } catch (e) {
        const kind: FailureKind = e instanceof AssetError || e instanceof TreeFetchError ? 'network' : 'internal';
        post({ type: 'init-failed', kind, message: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
    try {
      const reply = await runTool(msg.req);
      post({ type: 'result', id: msg.id, reply }, reply.outputs.map(([, bytes]) => bytes.buffer));
    } catch (e) {
      if (e instanceof RunFailure) post({ type: 'run-failed', id: msg.id, kind: e.kind, message: e.message, broken: e.broken });
      else post({ type: 'run-failed', id: msg.id, kind: 'internal', message: e instanceof Error ? e.message : String(e), broken: true });
    }
  });
};
