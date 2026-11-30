import { CryptoUnavailableError, DecryptError, type CryptoPort } from '@core/application';
import { loadOrCreateDeviceKey, type DeviceKeyPair } from './device-key';

export { DEVICE_KEY_DB } from './device-key';

// References, checked 2026-11-30:
// - AES-GCM encrypt, AesGcmParams { name, iv, additionalData, tagLength (default 128) }, the
//   tag appended to the ciphertext:
//   https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/encrypt
//   https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams
// - AES-GCM decrypt, OperationError when the tag does not match:
//   https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/decrypt
// - importKey: "raw" for AES keys; "Ed25519" or { name: "Ed25519" } as the algorithm:
//   https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/importKey
//   Raw import of a 32-byte Ed25519 public key is the Web Cryptography spec's, which MDN
//   does not spell out: https://w3c.github.io/webcrypto/#ed25519-operations
// - sign / verify with { name: "Ed25519" }; verify resolves to a boolean, rejects with
//   InvalidAccessError for an unsuitable key:
//   https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign#ed25519
//   https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/verify
// - Support (MDN browser-compat-data, api.SubtleCrypto.*.ed25519): Chrome and Edge 137,
//   Firefox 129, Safari 17 (Safari's signatures are randomized, not RFC 8032-deterministic;
//   they still verify everywhere). https://github.com/mdn/browser-compat-data/blob/main/api/SubtleCrypto.json
// - An unknown algorithm fails algorithm normalisation with NotSupportedError:
//   https://w3c.github.io/webcrypto/#algorithm-normalization-normalize-an-algorithm

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
const AES_KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const ED25519_KEY_BYTES = 32;
const ED25519_SIGNATURE_BYTES = 64;
/** getRandomValues fills at most 65,536 bytes per call (QuotaExceededError above). */
const RANDOM_CHUNK = 65_536;
/** Room keys in use at once: the current room and, during a rotation, the next. */
const AES_CACHE_SIZE = 8;
/** Editors' public keys: a room has at most 32 sockets per relay. */
const PUBLIC_KEY_CACHE_SIZE = 64;

const ED25519 = { name: 'Ed25519' } as const;

export interface WebCryptoOptions {
  /** The IndexedDB database that keeps this device's signing key. Default `DEVICE_KEY_DB.name`. */
  databaseName?: string;
  /** The SubtleCrypto to use; null stands for a browser without it. Default `globalThis.crypto.subtle`. */
  subtle?: SubtleCrypto | null;
}

/**
 * The bytes the view covers, as a view WebCrypto accepts. A view on an ArrayBuffer
 * is passed through (WebCrypto copies exactly the view's window when the call
 * starts, so later changes by the caller do not matter); a view on a
 * SharedArrayBuffer is copied, since WebCrypto rejects shared memory.
 */
function source(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function defaultSubtle(): SubtleCrypto | null {
  return (globalThis.crypto as Crypto | undefined)?.subtle ?? null;
}

/** Whether a WebCrypto error says "this browser does not have that algorithm". */
function isNotSupported(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'NotSupportedError';
}

function unavailable(what: string, cause?: unknown): CryptoUnavailableError {
  return new CryptoUnavailableError(`this browser has no ${what} in WebCrypto`, cause === undefined ? undefined : { cause });
}

function toKeyString(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += HEX[byte] ?? '';
  return out;
}

/** A small least-recently-used cache of key imports. A failed import is not kept. */
class KeyCache {
  private readonly entries = new Map<string, Promise<CryptoKey>>();

  constructor(private readonly size: number) {}

  get(bytes: Uint8Array, load: () => Promise<CryptoKey>): Promise<CryptoKey> {
    const id = toKeyString(bytes);
    const hit = this.entries.get(id);
    if (hit) {
      this.entries.delete(id);
      this.entries.set(id, hit);
      return hit;
    }
    const pending = load();
    this.entries.set(id, pending);
    pending.catch(() => {
      if (this.entries.get(id) === pending) this.entries.delete(id);
    });
    if (this.entries.size > this.size) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    return pending;
  }
}

/**
 * CryptoPort on WebCrypto (crypto.subtle): SHA-256, AES-256-GCM with a 16-byte
 * tag, and an Ed25519 device key kept non-extractable in IndexedDB.
 */
export function createWebCrypto(options: WebCryptoOptions = {}): CryptoPort {
  const subtle = options.subtle === undefined ? defaultSubtle() : options.subtle;
  const databaseName = options.databaseName;
  const aesKeys = new KeyCache(AES_CACHE_SIZE);
  const publicKeys = new KeyCache(PUBLIC_KEY_CACHE_SIZE);
  let device: Promise<DeviceKeyPair> | null = null;

  function need(what: string): SubtleCrypto {
    if (subtle === null) throw unavailable(what);
    return subtle;
  }

  /** The room key as a CryptoKey: imported once, non-extractable, for encrypt and decrypt. */
  async function aesKey(s: SubtleCrypto, key: Uint8Array): Promise<CryptoKey> {
    try {
      return await aesKeys.get(key, () => s.importKey('raw', source(key).slice(), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']));
    } catch (error) {
      if (isNotSupported(error)) throw unavailable('AES-GCM', error);
      throw error;
    }
  }

  function deviceKeyPair(): Promise<DeviceKeyPair> {
    const s = subtle;
    if (s === null) return Promise.reject(unavailable('Ed25519'));
    if (device === null) {
      const loading = loadOrCreateDeviceKey(databaseName, async () => {
        try {
          // extractable false: the private key can never be read out. The public key of a
          // pair is always extractable (MDN generateKey), and is exported raw once here.
          // https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/generateKey
          const pair = await s.generateKey(ED25519, false, ['sign', 'verify']);
          const publicKey = new Uint8Array(await s.exportKey('raw', pair.publicKey));
          return { privateKey: pair.privateKey, publicKey };
        } catch (error) {
          if (isNotSupported(error)) throw unavailable('Ed25519', error);
          throw error;
        }
      });
      device = loading;
      // A failure (no IndexedDB, no Ed25519) is not remembered: a later call tries again.
      loading.catch(() => {
        if (device === loading) device = null;
      });
    }
    return device;
  }

  return {
    async sha256Hex(bytes: Uint8Array): Promise<string> {
      const digest = new Uint8Array(await need('SHA-256').digest('SHA-256', source(bytes)));
      let out = '';
      for (const byte of digest) out += HEX[byte] ?? '';
      return out;
    },

    randomBytes(length: number): Uint8Array {
      const out = new Uint8Array(length);
      for (let offset = 0; offset < length; offset += RANDOM_CHUNK) {
        crypto.getRandomValues(out.subarray(offset, Math.min(length, offset + RANDOM_CHUNK)));
      }
      return out;
    },

    async encrypt(key, nonce, plaintext, associated) {
      const s = need('AES-GCM');
      if (key.byteLength !== AES_KEY_BYTES) throw new RangeError(`an AES-256 key is ${AES_KEY_BYTES} bytes, not ${key.byteLength}`);
      if (nonce.byteLength !== NONCE_BYTES) throw new RangeError(`a nonce is ${NONCE_BYTES} bytes, not ${nonce.byteLength}`);
      const cryptoKey = await aesKey(s, key);
      const sealed = await s.encrypt(
        { name: 'AES-GCM', iv: source(nonce), additionalData: source(associated), tagLength: TAG_BYTES * 8 },
        cryptoKey,
        source(plaintext),
      );
      return new Uint8Array(sealed);
    },

    async decrypt(key, nonce, ciphertext, associated) {
      const s = need('AES-GCM');
      if (key.byteLength !== AES_KEY_BYTES || nonce.byteLength !== NONCE_BYTES || ciphertext.byteLength < TAG_BYTES) {
        throw new DecryptError('key, nonce or ciphertext has the wrong length');
      }
      let cryptoKey: CryptoKey;
      try {
        cryptoKey = await aesKey(s, key);
      } catch (error) {
        if (error instanceof CryptoUnavailableError) throw error;
        throw new DecryptError('the key could not be used', { cause: error });
      }
      try {
        const plain = await s.decrypt(
          { name: 'AES-GCM', iv: source(nonce), additionalData: source(associated), tagLength: TAG_BYTES * 8 },
          cryptoKey,
          source(ciphertext),
        );
        return new Uint8Array(plain);
      } catch (error) {
        throw new DecryptError('the frame does not decrypt with this key, nonce and associated data', { cause: error });
      }
    },

    async deviceKey() {
      return (await deviceKeyPair()).publicKey.slice();
    },

    async sign(bytes) {
      const { privateKey } = await deviceKeyPair();
      const s = need('Ed25519');
      try {
        return new Uint8Array(await s.sign(ED25519, privateKey, source(bytes)));
      } catch (error) {
        if (isNotSupported(error)) throw unavailable('Ed25519', error);
        throw error;
      }
    },

    async verify(publicKey, signature, bytes) {
      const s = need('Ed25519');
      if (publicKey.byteLength !== ED25519_KEY_BYTES || signature.byteLength !== ED25519_SIGNATURE_BYTES) return false;
      let key: CryptoKey;
      try {
        key = await publicKeys.get(publicKey, () => s.importKey('raw', source(publicKey).slice(), ED25519, true, ['verify']));
      } catch (error) {
        if (isNotSupported(error)) throw unavailable('Ed25519', error);
        return false;   // not a valid public key
      }
      try {
        return await s.verify(ED25519, key, source(signature), source(bytes));
      } catch (error) {
        if (isNotSupported(error)) throw unavailable('Ed25519', error);
        return false;
      }
    },
  };
}

/**
 * Whether this browser has what collaboration needs: AES-GCM and Ed25519 in
 * WebCrypto. Never throws. For the app's self-test page; it makes a throwaway
 * key pair and stores nothing.
 */
export async function isCollabCryptoAvailable(subtle: SubtleCrypto | null = defaultSubtle()): Promise<boolean> {
  if (subtle === null) return false;
  try {
    const aes = await subtle.importKey('raw', new Uint8Array(AES_KEY_BYTES), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    const iv = new Uint8Array(NONCE_BYTES);
    const sealed = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new Uint8Array(1) }, aes, new Uint8Array(1));
    await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: new Uint8Array(1) }, aes, sealed);
    const pair = await subtle.generateKey(ED25519, false, ['sign', 'verify']);
    const message = new Uint8Array(1);
    const signature = await subtle.sign(ED25519, pair.privateKey, message);
    const raw = await subtle.exportKey('raw', pair.publicKey);
    const imported = await subtle.importKey('raw', raw, ED25519, true, ['verify']);
    return await subtle.verify(ED25519, imported, signature, message);
  } catch {
    return false;
  }
}
