import type { TexAssetManifest } from '../src/index';

export const MANIFEST: TexAssetManifest = {
  version: 'test',
  engine: { dir: 'engine/' },
  core: { data: 'core/core.data', loader: 'core/core.js' },
  biber: { dir: 'biber/' },
  index: 'index/texmf-index.txt',
  texmf: 'texmf/',
};

const BUSYTEX_JS = `/*
return KPSE_REMOTE.dir + '/' + format + '_' + safe;
      603979776;
  var _emscripten_get_heap_max = () => getHeapMax();
*/`;

const PIPELINE_JS = `self.BusytexPipeline = class {
  constructor(busytexJs, busytexWasm, _data, [coreJs], _local, _print, _ready, _preload, load, biberJs, biberWasm, biberData) {
    this.project_dir = '/project';
    this.fmt = {};
    this.biber = new self.BusytexBiber(biberJs, biberWasm, biberData, load);
    const wasm = fetch(busytexWasm).then((res) => WebAssembly.compileStreaming(res));
    const started = Promise.all([wasm, load(busytexJs), load(coreJs)]);
    const withCore = async () => {
      await self.coreData;
      return { FS: {}, ENV: {} };
    };
    this.Module = started.then(() => new Promise((resolve) => void withCore().then(resolve, () => {})));
  }
};`;

const CORE_JS = `self.coreData = fetch(self.BusytexPipeline.locateFile('core.data')).then((res) => res.arrayBuffer());
self.coreData.catch(() => {});`;

const BIBER_LOADER_JS = `self.BusytexBiber = class {
  constructor(js, wasm, data, load) {
    Object.assign(this, { js, wasm, data, load, assets_promise: null, last_output: '', work_dir: '/biber', bin_biber: 'biber' });
  }
  _assets() {
    this.assets_promise ??= Promise.all([this.load(this.js), fetch(this.wasm).then((res) => res.arrayBuffer().then(WebAssembly.compile))]);
    return this.assets_promise;
  }
  async instantiate() {
    await this._assets();
    return await self.biber(this.data);
  }
};`;

const BIBER_JS = `self.biber = (data) => new Promise((resolve) => {
  const get = async () => {
    const reader = (await fetch(data)).body.getReader();
    while (!(await reader.read()).done);
  };
  const start = async () => {
    try {
      await get();
    } catch {
      await get();
    }
    const FS = { analyzePath: () => ({ exists: false }), mkdir() {}, writeFile() {}, chdir() {} };
    resolve({ FS, callMain: () => 0 });
  };
  start().catch(() => {});
});`;

const BUSYTEX_WASM = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x05, 0x05, 0x01, 0x01, 0x01, 0x80, 0x48];
const EMPTY_WASM = BUSYTEX_WASM.slice(0, 8);

const FILES = {
  '/engine/busytex.js': BUSYTEX_JS,
  '/engine/busytex.wasm': BUSYTEX_WASM,
  '/engine/busytex_pipeline.js': PIPELINE_JS,
  '/engine/busytex_biber.js': BIBER_LOADER_JS,
  '/core/core.js': CORE_JS,
  '/core/core.data': 'the formats and the configuration',
  '/index/texmf-index.txt': '# an empty tree',
  '/biber/biber.js': BIBER_JS,
  '/biber/biber.wasm': EMPTY_WASM,
  '/biber/biber.data': 'the perl tree',
};
export type AssetPath = keyof typeof FILES;

export type Broken = 'cut' | 'offline';
export type Network = Partial<Record<AssetPath, readonly Broken[]>>;

const blob = (code: string): string => URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));

function fetchOf(network: Network): string {
  return `const files = ${JSON.stringify(FILES)};
const broken = ${JSON.stringify(network)};
self.fetch = async (url) => {
  const path = new URL(url).pathname;
  const file = files[path];
  if (file === undefined) return new Response('', { status: 404 });
  const how = broken[path]?.shift();
  if (how === 'offline') throw new TypeError('Failed to fetch');
  const bytes = typeof file === 'string' ? new TextEncoder().encode(file) : Uint8Array.from(file);
  const parts = [bytes.slice(0, 4), bytes.slice(4)];
  const body = new ReadableStream({
    pull(controller) {
      const part = parts.shift();
      if (!part) controller.close();
      else if (how === 'cut' && parts.length === 0) controller.error(new TypeError('network error'));
      else controller.enqueue(part);
    },
  }, { highWaterMark: 0 });
  return new Response(body, { headers: { 'content-type': path.endsWith('.wasm') ? 'application/wasm' : 'text/plain' } });
};`;
}

export function standInWorker(network: () => Network): typeof Worker {
  const RealWorker = Worker;
  return class extends RealWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      const script = JSON.stringify(new URL(url, location.href).href);
      super(blob(`import ${JSON.stringify(blob(fetchOf(network())))};\nimport ${script};`), options);
    }
  };
}
