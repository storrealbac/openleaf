import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

const CHUNK_SIZE = 2048;

function objectAt(text, at) {
  let depth = 0;
  let inString = false;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return JSON.parse(text.slice(at, i + 1));
  }
  throw new Error('unterminated object');
}

export function readLoader(loaderFile) {
  const js = readFileSync(loaderFile, 'utf8');
  const metaAt = js.lastIndexOf('loadPackage({');
  const metadata = objectAt(js, metaAt + 'loadPackage('.length);
  const cdAt = js.indexOf('var compressedData = {');
  const compressed = cdAt >= 0 ? objectAt(js, cdAt + 'var compressedData = '.length) : null;
  const provides = [...js.matchAll(/^\/\/.*$/gm)].map((m) => m[0]);
  return { metadata, compressed, provides };
}

function lz4Block(input, output) {
  let j = 0;
  for (let i = 0; i < input.length; ) {
    const token = input[i++];
    let lit = token >> 4;
    if (lit > 0) {
      let l = lit + 240;
      while (l === 255) { l = input[i++]; lit += l; }
      const end = i + lit;
      while (i < end) output[j++] = input[i++];
      if (i === input.length) return j;
    }
    const offset = input[i++] | (input[i++] << 8);
    if (offset === 0 || offset > j) throw new Error(`bad LZ4 offset at ${i}`);
    let ml = token & 0xf;
    let l = ml + 240;
    while (l === 255) { l = input[i++]; ml += l; }
    let pos = j - offset;
    const end = j + ml + 4;
    while (j < end) output[j++] = output[pos++];
  }
  return j;
}

export function decodeData(data, compressed, totalSize) {
  if (!compressed) return data;
  const out = new Uint8Array(totalSize);
  const chunk = new Uint8Array(CHUNK_SIZE);
  const n = compressed.successes.length;
  for (let c = 0; c < n; c++) {
    const start = compressed.offsets[c];
    const want = Math.min(CHUNK_SIZE, totalSize - c * CHUNK_SIZE);
    if (compressed.successes[c]) {
      const got = lz4Block(data.subarray(start, start + compressed.sizes[c]), chunk);
      if (got !== want) throw new Error(`chunk ${c}: ${got} bytes, expected ${want}`);
      out.set(chunk.subarray(0, want), c * CHUNK_SIZE);
    } else {
      out.set(data.subarray(start, start + want), c * CHUNK_SIZE);
    }
  }
  return out;
}

export function extractBundle(loaderFile, dataFile, outDir) {
  const { metadata, compressed } = readLoader(loaderFile);
  const total = metadata.files.reduce((a, f) => Math.max(a, f.end), 0);
  const stampFile = join(outDir, '.package_uuid');
  if (existsSync(stampFile) && readFileSync(stampFile, 'utf8') === metadata.package_uuid) {
    return metadata.files.map((f) => ({ filename: f.filename, size: f.end - f.start }));
  }
  const bytes = decodeData(new Uint8Array(readFileSync(dataFile)), compressed, total);
  for (const f of metadata.files) {
    const to = join(outDir, f.filename);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, bytes.subarray(f.start, f.end));
  }
  writeFileSync(stampFile, metadata.package_uuid);
  return metadata.files.map((f) => ({ filename: f.filename, size: f.end - f.start }));
}
