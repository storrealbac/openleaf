import type { ArchiveEntry, ArchivePort } from '../ports/archive';
import { gunzipStored, unzlibStored } from './gzip-format';
import { readStoredZip, writeStoredZip } from './zip-format';

/**
 * ArchivePort that writes real, uncompressed ZIP files and reads ZIPs whose
 * entries are stored (not deflated); gunzip and inflate read stored deflate
 * blocks only (make them with gzipStored and zlibStored). Enough for the
 * core's tests; the real adapter is libs/archive-zip.
 */
export class FakeArchive implements ArchivePort {
  /** Calls of gunzip and inflate, for tests of when the session reads SyncTeX data. */
  gunzipCalls = 0;
  inflateCalls = 0;

  async unzip(bytes: Uint8Array): Promise<ArchiveEntry[]> {
    return readStoredZip(bytes);
  }

  async zip(entries: readonly ArchiveEntry[]): Promise<Uint8Array> {
    return writeStoredZip(entries);
  }

  gunzip(bytes: Uint8Array): Uint8Array {
    this.gunzipCalls++;
    return gunzipStored(bytes);
  }

  inflate(bytes: Uint8Array): Uint8Array {
    this.inflateCalls++;
    return unzlibStored(bytes);
  }
}
