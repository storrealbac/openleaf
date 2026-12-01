export interface ArchiveEntry { path: string; bytes: Uint8Array }
export interface ArchivePort {
  unzip(bytes: Uint8Array): Promise<ArchiveEntry[]>;
  zip(entries: readonly ArchiveEntry[]): Promise<Uint8Array>;
  gunzip(bytes: Uint8Array): Uint8Array;
  inflate(bytes: Uint8Array): Uint8Array;
}
