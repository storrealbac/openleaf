import type { ArchiveEntry, ArchivePort } from '../ports/archive';
import { gunzipStored, unzlibStored } from './gzip-format';
import { readStoredZip, writeStoredZip } from './zip-format';

export class FakeArchive implements ArchivePort {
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
