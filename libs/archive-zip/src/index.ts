import { AsyncZipDeflate, unzip, Zip, ZipDeflate, ZipPassThrough, type UnzipFileInfo, type Unzipped } from 'fflate';
import type { ArchiveEntry, ArchivePort } from '@core/application';

/** Entries at least this large are deflated in a worker instead of on the calling thread. */
const ASYNC_DEFLATE_BYTES = 512 * 1024;
/** Sync work allowed between two yields to the event loop while zipping. */
const ZIP_SLICE_MS = 8;
/** Uncompressed bytes, and entries, read per pass while unzipping; one pass runs without yielding. */
const UNZIP_BATCH_BYTES = 1024 * 1024;
const UNZIP_BATCH_ENTRIES = 500;

/** Already-compressed formats: storing them is as small as deflating them, and much faster. */
const STORED_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'pdf', 'zip', 'gz', 'tgz', 'xz', 'bz2', '7z', 'zst', 'woff', 'woff2', 'mp3', 'mp4',
]);

function isStored(path: string): boolean {
  const dot = path.lastIndexOf('.');
  return dot >= 0 && STORED_EXTENSIONS.has(path.slice(dot + 1).toLowerCase());
}

/** Lets the page paint and handle input. A MessageChannel yields without setTimeout's 4 ms clamp. */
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
      // Zip keeps the chunk until the archive is assembled: copy, so the archive
      // holds only the view's bytes and is immune to later writes by the caller.
      const file = new ZipPassThrough(entry.path);
      zip.add(file);
      file.push(bytes.slice(), true);
    } else if (bytes.length >= ASYNC_DEFLATE_BYTES) {
      // The worker stream transfers (detaches) the buffer it is given: give it a copy.
      const file = new AsyncZipDeflate(entry.path, { level: 6 });
      zip.add(file);
      file.push(bytes.slice(), true);
    } else {
      // Deflated synchronously on push; the input is not kept.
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

/**
 * Reads the archive in passes over its central directory. Each pass takes the
 * next run of entries up to a byte budget, so no single stretch of work on the
 * calling thread grows with the archive's size; the event loop runs between
 * passes. Entries large enough for fflate to inflate in a worker end a pass, so
 * at most one such worker runs at a time.
 */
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
      if (file.name.endsWith('/')) return false; // a directory entry
      if (seen.has(file.name)) {
        // A repeated name would overwrite the first in fflate's result: leave it to the next pass.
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

/**
 * ArchivePort on fflate. Entry names come back exactly as stored (no path
 * cleaning); directory entries are dropped. Callers must not modify the input
 * bytes while a call is pending; the inputs are never modified or detached, and
 * every returned array is the caller's own.
 */
export function createZipArchive(): ArchivePort {
  return { unzip: unzipEntries, zip: zipEntries, gunzip: () => { throw new Error('not implemented (M4d Task 2)'); }, inflate: () => { throw new Error('not implemented (M4d Task 2)'); } };
}
