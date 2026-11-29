import type { ArchiveEntry, ArchivePort } from '../ports/archive';
import { readStoredZip, writeStoredZip } from './zip-format';

/**
 * ArchivePort that writes real, uncompressed ZIP files and reads ZIPs whose
 * entries are stored (not deflated). Enough for the core's tests; the real
 * adapter is libs/archive-zip.
 */
export class FakeArchive implements ArchivePort {
  async unzip(bytes: Uint8Array): Promise<ArchiveEntry[]> {
    return readStoredZip(bytes);
  }

  async zip(entries: readonly ArchiveEntry[]): Promise<Uint8Array> {
    return writeStoredZip(entries);
  }
}
