// Shared paths and helpers for the infra/texlive scripts.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, gzipSync, constants } from 'node:zlib';

export const PKG = dirname(dirname(fileURLToPath(import.meta.url)));
export const VENDOR = join(PKG, 'vendor');
export const SITE = join(VENDOR, 'site');
export const CACHE = process.env.TEXWASM_CACHE || join(homedir(), '.cache', 'texwasm-spikes');

/** TeXlyre's engine build used by texlyre-busytex 1.4.x ("Wasm assets (texlyre-busytex v1.4.X)"). */
export const ENGINE_TAG = 'build_wasm_46ebb6216a5c1fe63dd1dc885831d1a8cef2dc86_31802832436_1';
/** scheme-full texmf-dist for TeX Live 2026, from the same build repository. */
export const TREE_TAG = 'texlive-full-2026.1.0';
export const GH = 'https://github.com/TeXlyre/texlyre-busytex-build/releases/download';

/** Files served under engine/. */
export const ENGINE_FILES = ['busytex.js', 'busytex.wasm', 'busytex_pipeline.js', 'busytex_worker.js', 'busytex_biber.js'];
/** Files served under biber/. */
export const BIBER_FILES = ['biber.js', 'biber.wasm', 'biber.data'];
/** Stock data bundle: the source of the prebuilt formats and texmf-var files, and the fallback core. */
export const BASIC_FILES = ['texlive-basic.js', 'texlive-basic.data'];
export const TREE_FILES = ['texmf-dist.tar.zst', 'texmf-dist.tar.zst.sha256', 'versions.txt'];

/** Engine downloads, in the cache layout earlier spikes left behind (two folders for one tag). */
export const ENGINE_CACHE_DIRS = [join(CACHE, ENGINE_TAG), join(CACHE, 'texlyre-busytex-build', ENGINE_TAG)];
export const TREE_CACHE_DIR = join(CACHE, TREE_TAG);

export const TREE_DIST = join(VENDOR, 'texmf-dist');
export const TREE_PRUNED = join(VENDOR, 'texmf-pruned');
export const BASIC_EXTRACTED = join(VENDOR, 'texlive-basic');

/** Find a cached engine file in any of the known cache folders. */
export function cachedEngineFile(name) {
  for (const d of ENGINE_CACHE_DIRS) {
    const p = join(d, name);
    if (existsSync(p)) return p;
  }
  return null;
}

export async function sha256File(file) {
  const h = createHash('sha256');
  await pipeline(createReadStream(file), h);
  return h.digest('hex');
}

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function brotli(buf) {
  return brotliCompressSync(buf, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 11,
      [constants.BROTLI_PARAM_LGWIN]: 24,
      [constants.BROTLI_PARAM_SIZE_HINT]: buf.length,
    },
  });
}

export function gzip(buf) {
  return gzipSync(buf, { level: 9 });
}

/** Write atomically: <file>.part then rename. */
export function writeAtomic(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.part`;
  writeFileSync(part, data);
  renameSync(part, file);
}

/**
 * Raw size of a file and its size on the wire when served Brotli-compressed
 * (q11, 16 MiB window). The compressed copy is kept in vendor/.br-cache/,
 * because q11 on 30 MB takes minutes; serve.mjs sends it.
 */
export function sizesOf(file) {
  const raw = statSync(file).size;
  // Already gzip: served as it is, so the wire size is the file size.
  if (file.endsWith('.gz')) return { raw, br: raw };
  const brFile = join(VENDOR, '.br-cache', relative(VENDOR, file) + '.br');
  if (existsSync(brFile) && statSync(brFile).mtimeMs >= statSync(file).mtimeMs) {
    return { raw, br: statSync(brFile).size };
  }
  const br = brotli(readFileSync(file));
  writeAtomic(brFile, br);
  return { raw, br: br.length };
}

export function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

export const mb = (b) => `${(b / 1e6).toFixed(2)} MB`;
