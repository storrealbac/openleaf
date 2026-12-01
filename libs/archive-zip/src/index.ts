import { AsyncZipDeflate, unzip, Zip, ZipDeflate, ZipPassThrough, type UnzipFileInfo, type Unzipped } from 'fflate';
import type { ArchiveEntry, ArchivePort } from '@core/application';
import { gunzip, inflate } from './gzip';

export { CompressedFormatError } from './gzip';

const ASYNC_DEFLATE_BYTES = 512 * 1024;
const ZIP_SLICE_MS = 8;
const UNZIP_BATCH_BYTES = 1024 * 1024;
const UNZIP_BATCH_ENTRIES = 500;

const STORED_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'pdf', 'zip', 'gz', 'tgz', 'xz', 'bz2', '7z', 'zst', 'woff', 'woff2', 'mp3', 'mp4',
]);

function isStored(path: string): boolean {
  const dot = path.lastIndexOf('.');
  return dot >= 0 && STORED_EXTENSIONS.has(path.slice(dot + 1).toLowerCase());
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function zipEntries(entries: readonly ArchiveEntry[]): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let fail: (error: Error) => void = () => undefined;
  let finish: () => void = () => undefined;
  const done = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  let failed = false;
  const zip = new Zip((error, chunk, final) => {
    if (error) {
      failed = true;
      fail(error);
      return;
    }
    chunks.push(chunk);
    if (final) finish();
  });

  let sliceStart = performance.now();
  for (const entry of entries) {
    if (failed) break;
    const bytes = entry.bytes;
    if (isStored(entry.path)) {
      const file = new ZipPassThrough(entry.path);
      zip.add(file);
      file.push(bytes.slice(), true);
    } else if (bytes.length >= ASYNC_DEFLATE_BYTES) {
      const file = new AsyncZipDeflate(entry.path, { level: 6 });
      zip.add(file);
      file.push(bytes.slice(), true);
    } else {
      const file = new ZipDeflate(entry.path, { level: 6 });
      zip.add(file);
      file.push(bytes, true);
    }
    if (performance.now() - sliceStart > ZIP_SLICE_MS) {
      await yieldToEventLoop();
      sliceStart = performance.now();
    }
  }
  if (!failed) zip.end();
  await done;
  return concat(chunks);
}

function unzipPass(bytes: Uint8Array, filter: (file: UnzipFileInfo) => boolean): Promise<Unzipped> {
  return new Promise((resolve, reject) => {
    unzip(bytes, { filter }, (error, files) => (error ? reject(error) : resolve(files)));
  });
}

async function unzipEntries(bytes: Uint8Array): Promise<ArchiveEntry[]> {
  const out: ArchiveEntry[] = [];
  let start = 0;
  for (;;) {
    let index = -1;
    let end = Number.POSITIVE_INFINITY;
    let taken = 0;
    let budget = 0;
    const names: string[] = [];
    const seen = new Set<string>();
    const files = await unzipPass(bytes, (file) => {
      index++;
      if (index < start || index >= end) return false;
      if (file.name.endsWith('/')) return false;
      if (seen.has(file.name)) {
        end = index;
        return false;
      }
      seen.add(file.name);
      names.push(file.name);
      taken++;
      budget += file.originalSize;
      if (budget >= UNZIP_BATCH_BYTES || taken >= UNZIP_BATCH_ENTRIES) end = index + 1;
      return true;
    });
    for (const name of names) {
      const data = files[name];
      if (!data) throw new Error(`zip entry ${name} could not be read`);
      out.push({ path: name, bytes: data });
    }
    if (end >= index + 1) return out;
    start = end;
    await yieldToEventLoop();
  }
}

export function createZipArchive(): ArchivePort {
  return { unzip: unzipEntries, zip: zipEntries, gunzip, inflate };
}
