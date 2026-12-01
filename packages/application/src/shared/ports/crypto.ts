export class DecryptError extends Error {}
export class CryptoUnavailableError extends Error {}   // this browser lacks AES-GCM or Ed25519
export interface CryptoPort {
  sha256Hex(bytes: Uint8Array): Promise<string>;
  randomBytes(length: number): Uint8Array;
  /** AES-256-GCM. key: 32 bytes. nonce: 12 bytes, never reused with one key. The result ends with the 16-byte tag. */
  encrypt(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array, associated: Uint8Array): Promise<Uint8Array>;
  /** Rejects with DecryptError when key, nonce, associated data or ciphertext do not match. */
  decrypt(key: Uint8Array, nonce: Uint8Array, ciphertext: Uint8Array, associated: Uint8Array): Promise<Uint8Array>;
  /** This device's Ed25519 public key, 32 bytes. The pair is made on first use and kept on the device; the private key cannot be read out. */
  deviceKey(): Promise<Uint8Array>;
  sign(bytes: Uint8Array): Promise<Uint8Array>;                                             // 64 bytes, with the device key
  verify(publicKey: Uint8Array, signature: Uint8Array, bytes: Uint8Array): Promise<boolean>; // false for a bad key or signature; never throws
}
