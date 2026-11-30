import { describe, expect, it } from 'vitest';
import { CryptoUnavailableError, DecryptError } from '@core/application';
import { createWebCrypto, DEVICE_KEY_DB, isCollabCryptoAvailable } from '../src/index';
import { freshDbName, readRecord } from './databases';

const hex = (s: string): Uint8Array => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/**
 * RFC 8032, section 7.1, "Test Vectors for Ed25519", TEST 1 to 3.
 * https://www.rfc-editor.org/rfc/rfc8032#section-7.1
 * Only verification is checked against them: Safari signs with added randomness
 * (MDN browser-compat-data, SubtleCrypto.sign, Ed25519 note), so a signature made
 * here need not equal the RFC's.
 */
const RFC8032 = [
  {
    name: 'TEST 1',
    publicKey: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
    message: '',
    signature: 'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
  },
  {
    name: 'TEST 2',
    publicKey: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
    message: '72',
    signature: '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
  },
  {
    name: 'TEST 3',
    publicKey: 'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025',
    message: 'af82',
    signature: '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a',
  },
] as const;

/**
 * NIST CAVP, GCM test vectors (gcmtestvectors.zip), file gcmEncryptExtIV256.rsp,
 * section [Keylen = 256] [IVlen = 96] [PTlen = 408] [AADlen = 160] [Taglen = 128], Count = 0.
 * https://csrc.nist.gov/projects/cryptographic-algorithm-validation-program/cavp-testing-block-cipher-modes
 */
const NIST_GCM = {
  key: '24501ad384e473963d476edcfe08205237acfd49b5b8f33857f8114e863fec7f',
  iv: '9ff18563b978ec281b3f2794',
  plaintext: '27f348f9cdc0c5bd5e66b1ccb63ad920ff2219d14e8d631b3872265cf117ee86757accb158bd9abb3868fdc0d0b074b5f01b2c',
  aad: 'adb5ec720ccf9898500028bf34afccbcaca126ef',
  ciphertext: 'eb7cb754c824e8d96f7c6d9b76c7d26fb874ffbf1d65c6f64a698d839b0b06145dae82057ad55994cf59ad7f67c0fa5e85fab8',
  tag: 'bc95c532fecc594c36d1550286a7a3f0',
} as const;

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i);
const NONCE = Uint8Array.from({ length: 12 }, (_, i) => i + 40);
const AD = utf8('room|1');

describe('published vectors', () => {
  for (const v of RFC8032) {
    it(`verifies RFC 8032 ${v.name}, and refuses it with one bit changed`, async () => {
      const c = createWebCrypto({ databaseName: freshDbName() });
      const publicKey = hex(v.publicKey);
      const signature = hex(v.signature);
      const message = hex(v.message);
      expect(await c.verify(publicKey, signature, message)).toBe(true);
      const changed = message.length > 0 ? message.slice() : Uint8Array.of(0);
      if (message.length > 0) changed[0] = (changed[0] ?? 0) ^ 0x01;
      expect(await c.verify(publicKey, signature, changed)).toBe(false);
    });
  }

  it('encrypts the NIST AES-256-GCM vector with associated data to its ciphertext and tag', async () => {
    const c = createWebCrypto({ databaseName: freshDbName() });
    const sealed = await c.encrypt(hex(NIST_GCM.key), hex(NIST_GCM.iv), hex(NIST_GCM.plaintext), hex(NIST_GCM.aad));
    expect(sealed).toEqual(hex(NIST_GCM.ciphertext + NIST_GCM.tag));
    expect(await c.decrypt(hex(NIST_GCM.key), hex(NIST_GCM.iv), sealed, hex(NIST_GCM.aad))).toEqual(hex(NIST_GCM.plaintext));
    await expect(c.decrypt(hex(NIST_GCM.key), hex(NIST_GCM.iv), sealed, new Uint8Array(0))).rejects.toBeInstanceOf(DecryptError);
  });
});

describe('the device key', () => {
  it('survives a reload: a new instance on the same database has the same key and signs with it', async () => {
    const db = freshDbName();
    const before = createWebCrypto({ databaseName: db });
    const publicKey = await before.deviceKey();
    const afterReload = createWebCrypto({ databaseName: db });
    expect(await afterReload.deviceKey()).toEqual(publicKey);
    const bytes = utf8('signed after a reload');
    expect(await before.verify(publicKey, await afterReload.sign(bytes), bytes)).toBe(true);
  });

  it('another database is another device', async () => {
    const a = await createWebCrypto({ databaseName: freshDbName() }).deviceKey();
    const b = await createWebCrypto({ databaseName: freshDbName() }).deviceKey();
    expect(a).not.toEqual(b);
  });

  it('keeps a private key that cannot be exported, and a raw 32-byte public key', async () => {
    const db = freshDbName();
    const publicKey = await createWebCrypto({ databaseName: db }).deviceKey();
    const record = (await readRecord(db, DEVICE_KEY_DB.store, DEVICE_KEY_DB.key)) as { privateKey: CryptoKey; publicKey: Uint8Array };
    expect(record.privateKey).toBeInstanceOf(CryptoKey);
    expect(record.privateKey.type).toBe('private');
    expect(record.privateKey.extractable).toBe(false);
    expect(record.privateKey.algorithm.name).toBe('Ed25519');
    expect(record.privateKey.usages).toEqual(['sign']);
    for (const format of ['pkcs8', 'jwk'] as const) {
      await expect(crypto.subtle.exportKey(format, record.privateKey), format).rejects.toMatchObject({ name: 'InvalidAccessError' });
    }
    expect(new Uint8Array(record.publicKey)).toEqual(publicKey);
  });

  it('two tabs that start at the same moment end with the same key', async () => {
    const db = freshDbName();
    let generated = 0;
    let release: () => void = () => undefined;
    const allGenerating = new Promise<void>((resolve) => {
      release = resolve;
    });
    // No pair is finished before every tab has started making one, so no tab can
    // find another's pair on its first read: each one takes the racing path.
    const counting = proxySubtle({
      generateKey: async (...args) => {
        generated++;
        if (generated === 4) release();
        await Promise.race([allGenerating, new Promise((resolve) => setTimeout(resolve, 2_000))]);
        return crypto.subtle.generateKey(...args);
      },
    });
    const tabs = Array.from({ length: 4 }, () => createWebCrypto({ databaseName: db, subtle: counting }));
    const keys = await Promise.all(tabs.map((t) => t.deviceKey()));
    // Every tab found the database empty and made a pair: the race really happened.
    expect(generated).toBe(4);
    for (const k of keys) expect(k).toEqual(keys[0]);
    // And every tab signs with the one stored pair.
    const bytes = utf8('race');
    for (const t of tabs) expect(await t.verify(keys[0] as Uint8Array, await t.sign(bytes), bytes)).toBe(true);
    expect(await createWebCrypto({ databaseName: db }).deviceKey()).toEqual(keys[0]);
  });

  it('one instance asked many times at once makes one pair', async () => {
    let generated = 0;
    const counting = proxySubtle({
      generateKey: (...args) => {
        generated++;
        return crypto.subtle.generateKey(...args);
      },
    });
    const c = createWebCrypto({ databaseName: freshDbName(), subtle: counting });
    const keys = await Promise.all([c.deviceKey(), c.sign(utf8('x')), c.deviceKey()]);
    expect(generated).toBe(1);
    expect(keys[0]).toEqual(keys[2]);
  });
});

describe('encryption', () => {
  it('round-trips a 1 MB frame', async () => {
    const c = createWebCrypto({ databaseName: freshDbName() });
    const frame = Uint8Array.from({ length: 1024 * 1024 }, (_, i) => (i * 31 + (i >> 8)) & 0xff);
    const sealed = await c.encrypt(KEY, NONCE, frame, AD);
    expect(sealed.length).toBe(frame.length + 16);
    expect(await c.decrypt(KEY, NONCE, sealed, AD)).toEqual(frame);
  });

  it('imports a room key once, however many frames use it', async () => {
    let imports = 0;
    const counting = proxySubtle({
      importKey: (...args) => {
        imports++;
        return crypto.subtle.importKey(...args);
      },
    });
    const c = createWebCrypto({ databaseName: freshDbName(), subtle: counting });
    const sealed = await Promise.all(Array.from({ length: 20 }, (_, i) => c.encrypt(KEY, NONCE, Uint8Array.of(i), AD)));
    for (const s of sealed) await c.decrypt(KEY.slice(), NONCE, s, AD);
    expect(imports).toBe(1);
    await c.encrypt(KEY.map((b) => b ^ 1), NONCE, Uint8Array.of(1), AD);
    expect(imports).toBe(2);
  });

  it('decrypt rejects with DecryptError alone, whatever is wrong with its inputs', async () => {
    const c = createWebCrypto({ databaseName: freshDbName() });
    const sealed = await c.encrypt(KEY, NONCE, utf8('x'), AD);
    const cases: [string, Promise<Uint8Array>][] = [
      ['16-byte key', c.decrypt(new Uint8Array(16), NONCE, sealed, AD)],
      ['empty key', c.decrypt(new Uint8Array(0), NONCE, sealed, AD)],
      ['empty nonce', c.decrypt(KEY, new Uint8Array(0), sealed, AD)],
      ['16-byte nonce', c.decrypt(KEY, new Uint8Array(16), sealed, AD)],
      ['empty ciphertext', c.decrypt(KEY, NONCE, new Uint8Array(0), AD)],
      ['tag only', c.decrypt(KEY, NONCE, sealed.subarray(1), AD)],
    ];
    for (const [name, promise] of cases) await expect(promise, name).rejects.toBeInstanceOf(DecryptError);
  });

  it('encrypt refuses a key or nonce of the wrong length', async () => {
    const c = createWebCrypto({ databaseName: freshDbName() });
    await expect(c.encrypt(new Uint8Array(16), NONCE, utf8('x'), AD)).rejects.toBeInstanceOf(RangeError);
    await expect(c.encrypt(KEY, new Uint8Array(8), utf8('x'), AD)).rejects.toBeInstanceOf(RangeError);
  });

  it('randomBytes fills more than one getRandomValues call can', () => {
    const c = createWebCrypto({ databaseName: freshDbName() });
    const big = c.randomBytes(200_000);
    expect(big.length).toBe(200_000);
    expect(big.subarray(150_000, 150_032)).not.toEqual(new Uint8Array(32));
  });
});

describe('verify never throws', () => {
  it('is false for keys that are not points, and for signatures of any wrong shape', async () => {
    const c = createWebCrypto({ databaseName: freshDbName() });
    const v = RFC8032[1];
    const message = hex(v.message);
    expect(await c.verify(new Uint8Array(32).fill(0xff), hex(v.signature), message)).toBe(false);
    expect(await c.verify(hex(v.publicKey), new Uint8Array(65), message)).toBe(false);
    expect(await c.verify(hex(v.publicKey), new Uint8Array(64).fill(0xff), message)).toBe(false);
    expect(await c.verify(new Uint8Array(33), hex(v.signature), message)).toBe(false);
  });
});

describe('a browser without Ed25519 or AES-GCM', () => {
  const notSupported = (): Promise<never> => Promise.reject(new DOMException('Algorithm: Unrecognized name', 'NotSupportedError'));
  const isEd = (algorithm: unknown): boolean =>
    (typeof algorithm === 'string' ? algorithm : (algorithm as { name?: string }).name) === 'Ed25519';
  const noEd = proxySubtle({
    generateKey: (algorithm, ...rest) => (isEd(algorithm) ? notSupported() : crypto.subtle.generateKey(algorithm, ...rest)),
    importKey: (format, data, algorithm, ...rest) => (isEd(algorithm) ? notSupported() : crypto.subtle.importKey(format, data, algorithm, ...rest)),
  });
  const noGcm = proxySubtle({
    importKey: (format, data, algorithm, ...rest) => (isEd(algorithm) ? crypto.subtle.importKey(format, data, algorithm, ...rest) : notSupported()),
  });

  it('without Ed25519: deviceKey, sign and verify reject with CryptoUnavailableError; encryption still works', async () => {
    const c = createWebCrypto({ databaseName: freshDbName(), subtle: noEd });
    await expect(c.deviceKey()).rejects.toBeInstanceOf(CryptoUnavailableError);
    await expect(c.sign(utf8('x'))).rejects.toBeInstanceOf(CryptoUnavailableError);
    const v = RFC8032[0];
    await expect(c.verify(hex(v.publicKey), hex(v.signature), new Uint8Array(0))).rejects.toBeInstanceOf(CryptoUnavailableError);
    const sealed = await c.encrypt(KEY, NONCE, utf8('x'), AD);
    expect(await c.decrypt(KEY, NONCE, sealed, AD)).toEqual(utf8('x'));
    expect(await isCollabCryptoAvailable(noEd)).toBe(false);
  });

  it('without AES-GCM: encrypt and decrypt reject with CryptoUnavailableError', async () => {
    const c = createWebCrypto({ databaseName: freshDbName(), subtle: noGcm });
    await expect(c.encrypt(KEY, NONCE, utf8('x'), AD)).rejects.toBeInstanceOf(CryptoUnavailableError);
    await expect(c.decrypt(KEY, NONCE, new Uint8Array(17), AD)).rejects.toBeInstanceOf(CryptoUnavailableError);
    expect(await isCollabCryptoAvailable(noGcm)).toBe(false);
  });

  it('without crypto.subtle at all (a page that is not a secure context)', async () => {
    const c = createWebCrypto({ databaseName: freshDbName(), subtle: null });
    await expect(c.encrypt(KEY, NONCE, utf8('x'), AD)).rejects.toBeInstanceOf(CryptoUnavailableError);
    await expect(c.decrypt(KEY, NONCE, new Uint8Array(17), AD)).rejects.toBeInstanceOf(CryptoUnavailableError);
    await expect(c.deviceKey()).rejects.toBeInstanceOf(CryptoUnavailableError);
    expect(await isCollabCryptoAvailable(null)).toBe(false);
  });

  it('this test browser has both', async () => {
    expect(await isCollabCryptoAvailable()).toBe(true);
  });
});

type Subtle = SubtleCrypto;

/** crypto.subtle with some methods replaced. */
function proxySubtle(overrides: {
  generateKey?: (...args: Parameters<Subtle['generateKey']>) => ReturnType<Subtle['generateKey']>;
  importKey?: (...args: Parameters<Subtle['importKey']>) => ReturnType<Subtle['importKey']>;
}): Subtle {
  return new Proxy(crypto.subtle, {
    get(target, prop: string | symbol) {
      const override = overrides[prop as keyof typeof overrides];
      if (override) return override;
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}
