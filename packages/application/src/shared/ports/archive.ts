export interface ArchiveEntry { path: string; bytes: Uint8Array }
export interface ArchivePort {
  unzip(bytes: Uint8Array): Promise<ArchiveEntry[]>;          // files only
  zip(entries: readonly ArchiveEntry[]): Promise<Uint8Array>;
  /** Undoes gzip (RFC 1952), as of the engine's .synctex.gz; a file of several members gives them all, joined. Throws on bytes that are not gzip, or a bad checksum. */
  gunzip(bytes: Uint8Array): Uint8Array;
  /** Undoes zlib (RFC 1950), as of a PDF's FlateDecode streams, which SyncTeX needs for the page heights. Throws on bytes that are not zlib, or a bad checksum. */
  inflate(bytes: Uint8Array): Uint8Array;
}
