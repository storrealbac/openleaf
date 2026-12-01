export class DecryptError extends Error {}
export class CryptoUnavailableError extends Error {}
export interface CryptoPort {
  sha256Hex(bytes: Uint8Array): Promise<string>;
  randomBytes(length: number): Uint8Array;
  encrypt(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array, associated: Uint8Array): Promise<Uint8Array>;
  decrypt(key: Uint8Array, nonce: Uint8Array, ciphertext: Uint8Array, associated: Uint8Array): Promise<Uint8Array>;
  deviceKey(): Promise<Uint8Array>;
  sign(bytes: Uint8Array): Promise<Uint8Array>;
  verify(publicKey: Uint8Array, signature: Uint8Array, bytes: Uint8Array): Promise<boolean>;
}
