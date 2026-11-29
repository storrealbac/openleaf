export interface CryptoPort { sha256Hex(bytes: Uint8Array): Promise<string> }
