export interface ArchiveEntry { path: string; bytes: Uint8Array }
export interface ArchivePort {
  unzip(bytes: Uint8Array): Promise<ArchiveEntry[]>;          // files only
  zip(entries: readonly ArchiveEntry[]): Promise<Uint8Array>;
}
