import { CryptoUnavailableError, DecryptError, type CryptoPort } from '../ports/crypto';

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Plain TypeScript SHA-256 (FIPS 180-4). Slow but dependency-free, for the core's tests. */
export function sha256Hex(bytes: Uint8Array): string {
  const bitLength = bytes.length * 8;
  const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLength / 2 ** 32));
  view.setUint32(padded.length - 4, bitLength >>> 0);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }
    let a = h[0] ?? 0, b = h[1] ?? 0, c = h[2] ?? 0, d = h[3] ?? 0;
    let e = h[4] ?? 0, f = h[5] ?? 0, g = h[6] ?? 0, hh = h[7] ?? 0;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + (K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = ((h[0] ?? 0) + a) >>> 0; h[1] = ((h[1] ?? 0) + b) >>> 0;
    h[2] = ((h[2] ?? 0) + c) >>> 0; h[3] = ((h[3] ?? 0) + d) >>> 0;
    h[4] = ((h[4] ?? 0) + e) >>> 0; h[5] = ((h[5] ?? 0) + f) >>> 0;
    h[6] = ((h[6] ?? 0) + g) >>> 0; h[7] = ((h[7] ?? 0) + hh) >>> 0;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('');
}

const encoder = new TextEncoder();

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  let length = 0;
  for (const p of parts) length += p.length;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function u32(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n >>> 0);
  return out;
}

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function sha256Bytes(bytes: Uint8Array): Uint8Array {
  const hex = sha256Hex(bytes);
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** xorshift128 bytes, seeded from 16 bytes. */
function keystream(seed: Uint8Array, length: number): Uint8Array {
  const view = new DataView(seed.buffer, seed.byteOffset, 16);
  let x = view.getUint32(0) || 1;
  let y = view.getUint32(4) || 2;
  let z = view.getUint32(8) || 3;
  let w = view.getUint32(12) || 4;
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 4) {
    const t = (x ^ (x << 11)) >>> 0;
    x = y;
    y = z;
    z = w;
    w = (w ^ (w >>> 19) ^ (t ^ (t >>> 8))) >>> 0;
    out[i] = w & 0xff;
    if (i + 1 < length) out[i + 1] = (w >>> 8) & 0xff;
    if (i + 2 < length) out[i + 2] = (w >>> 16) & 0xff;
    if (i + 3 < length) out[i + 3] = (w >>> 24) & 0xff;
  }
  return out;
}

const TAG_BYTES = 16;

/** The tag: a hash over key, nonce, associated data (with its length) and ciphertext. */
function tagOf(key: Uint8Array, nonce: Uint8Array, associated: Uint8Array, body: Uint8Array): Uint8Array {
  return sha256Bytes(concat(encoder.encode('fake-aead-tag'), key, nonce, u32(associated.length), associated, body)).subarray(0, TAG_BYTES);
}

/**
 * Device secrets by public key (hex), for every FakeCrypto in this JavaScript
 * realm. Module-private, so a test can make a signature only through the
 * instance that owns the key, as with a real non-extractable key.
 */
const secrets = new Map<string, Uint8Array>();
let instances = 0;

export interface FakeCryptoOptions {
  /** Seed of randomBytes. Default: different for every instance (an instance counter), so two sessions never draw the same nonces. */
  seed?: number;
  /** Names this instance's device key pair. Two instances with the same name share one device key (one device, two tabs). Default: unique per instance. */
  device?: string;
  /** Stands in for a browser without AES-GCM or Ed25519: encrypt, decrypt, deviceKey and sign reject with CryptoUnavailableError, verify answers false. */
  unavailable?: boolean;
}

/**
 * CryptoPort for tests. IT GIVES NO SECURITY: the cipher is an xorshift stream
 * keyed by a SHA-256 of key and nonce, the tag a truncated SHA-256, the
 * signature a SHA-256 keyed by a secret held in this module. What it does give
 * is the port's observable behaviour:
 * - decrypt rejects with DecryptError for another key, nonce or associated
 *   data, and for any changed, added or removed byte of the ciphertext or tag;
 * - verify is true only for the public key of the instance that signed and the
 *   exact bytes signed; it never throws;
 * - each instance has its own device key unless `device` names a shared one;
 * - randomBytes is deterministic per seed, and different across instances by default;
 * - every method settles on microtasks only (no timers), so tests with fake timers do not hang.
 * SHA-256 is real (FIPS 180-4).
 *
 * Inspection: `calls` (sha256Hex), `encryptions`, `decryptions`,
 * `decryptFailures`, `signatures`, `verifications`, and `nonceReuses` (encrypt
 * calls that reused a nonce with the same key, which the protocol must never do).
 */
export class FakeCrypto implements CryptoPort {
  calls = 0;
  encryptions = 0;
  decryptions = 0;
  decryptFailures = 0;
  signatures = 0;
  verifications = 0;
  nonceReuses = 0;

  private state: number;
  private readonly secret: Uint8Array;
  private readonly publicKey: Uint8Array;
  private readonly unavailable: boolean;
  private readonly usedNonces = new Set<string>();

  constructor(options: FakeCryptoOptions = {}) {
    instances++;
    this.state = (options.seed ?? Math.imul(instances, 0x9e3779b9)) >>> 0 || 1;
    this.secret = sha256Bytes(encoder.encode(`fake-device-secret:${options.device ?? `device-${instances}`}`));
    this.publicKey = sha256Bytes(concat(encoder.encode('fake-device-public:'), this.secret));
    secrets.set(toHex(this.publicKey), this.secret);
    this.unavailable = options.unavailable ?? false;
  }

  async sha256Hex(bytes: Uint8Array): Promise<string> {
    this.calls++;
    return sha256Hex(bytes);
  }

  randomBytes(length: number): Uint8Array {
    const out = new Uint8Array(length);
    let x = this.state;
    for (let i = 0; i < length; i++) {
      x ^= x << 13;
      x >>>= 0;
      x ^= x >>> 17;
      x ^= x << 5;
      x >>>= 0;
      out[i] = x & 0xff;
    }
    this.state = x;
    return out;
  }

  async encrypt(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array, associated: Uint8Array): Promise<Uint8Array> {
    this.available();
    if (key.length !== 32) throw new TypeError(`encrypt: the key must be 32 bytes, not ${key.length}`);
    if (nonce.length !== 12) throw new TypeError(`encrypt: the nonce must be 12 bytes, not ${nonce.length}`);
    this.encryptions++;
    const used = `${toHex(key)}:${toHex(nonce)}`;
    if (this.usedNonces.has(used)) this.nonceReuses++;
    this.usedNonces.add(used);
    const body = this.cipher(key, nonce, plaintext);
    return concat(body, tagOf(key, nonce, associated, body));
  }

  async decrypt(key: Uint8Array, nonce: Uint8Array, ciphertext: Uint8Array, associated: Uint8Array): Promise<Uint8Array> {
    this.available();
    this.decryptions++;
    if (key.length !== 32 || nonce.length !== 12 || ciphertext.length < TAG_BYTES) {
      this.decryptFailures++;
      throw new DecryptError('decrypt: the key, nonce or ciphertext has the wrong length');
    }
    const body = ciphertext.subarray(0, ciphertext.length - TAG_BYTES);
    const tag = ciphertext.subarray(ciphertext.length - TAG_BYTES);
    if (!equalBytes(tag, tagOf(key, nonce, associated, body))) {
      this.decryptFailures++;
      throw new DecryptError('decrypt: the key, nonce, associated data or ciphertext do not match');
    }
    return this.cipher(key, nonce, body);
  }

  async deviceKey(): Promise<Uint8Array> {
    this.available();
    return this.publicKey.slice();
  }

  async sign(bytes: Uint8Array): Promise<Uint8Array> {
    this.available();
    this.signatures++;
    return signatureOf(this.secret, bytes);
  }

  async verify(publicKey: Uint8Array, signature: Uint8Array, bytes: Uint8Array): Promise<boolean> {
    this.verifications++;
    if (this.unavailable) return false;
    try {
      if (publicKey.length !== 32 || signature.length !== 64) return false;
      const secret = secrets.get(toHex(publicKey));
      if (!secret) return false;
      return equalBytes(signature, signatureOf(secret, bytes));
    } catch {
      return false;
    }
  }

  private cipher(key: Uint8Array, nonce: Uint8Array, input: Uint8Array): Uint8Array {
    const stream = keystream(sha256Bytes(concat(encoder.encode('fake-aead-stream'), key, nonce)), input.length);
    const out = new Uint8Array(input.length);
    for (let i = 0; i < input.length; i++) out[i] = (input[i] ?? 0) ^ (stream[i] ?? 0);
    return out;
  }

  private available(): void {
    if (this.unavailable) throw new CryptoUnavailableError('this browser lacks AES-GCM or Ed25519 (FakeCrypto: unavailable)');
  }
}

function signatureOf(secret: Uint8Array, bytes: Uint8Array): Uint8Array {
  const first = sha256Bytes(concat(encoder.encode('fake-signature:'), secret, bytes));
  const second = sha256Bytes(concat(first, secret));
  return concat(first, second);
}
