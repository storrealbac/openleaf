import { describe, expect, it } from 'vitest';
import { createZipArchive } from '../src/index';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Compresses with the browser's own compressor: data written by another tool. */
async function compress(bytes: Uint8Array, format: 'gzip' | 'deflate'): Promise<Uint8Array> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** SyncTeX-like text: what the engine gzips, `n` records long. */
function synctexLike(records: number): Uint8Array {
  const parts: string[] = ['SyncTeX Version:1\nInput:1:/home/web_user/project_dir/./main.tex\nContent:\n'];
  for (let i = 0; i < records; i++) parts.push(`h1,${i % 900},${(i * 37) % 4000}:${i * 13},${i * 7}:${i % 300},${i % 77},0\n`);
  return encoder.encode(parts.join(''));
}

function join(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

describe('createZipArchive gunzip', () => {
  const archive = createZipArchive();

  it('undoes gzip of about 21 MB of SyncTeX-like text, twice a 300-page thesis', async () => {
    const text = synctexLike(600_000);
    expect(text.length).toBeGreaterThan(20_000_000);
    const gz = await compress(text, 'gzip');
    const back = archive.gunzip(gz);
    expect(back.length).toBe(text.length);
    expect(back).toEqual(text);
  });

  it('joins every member of a file of several members', async () => {
    const a = encoder.encode('first member\n');
    const b = encoder.encode('second member\n'.repeat(1000));
    const c = new Uint8Array(0);
    const gz = join(await compress(a, 'gzip'), await compress(b, 'gzip'), await compress(c, 'gzip'));
    expect(decoder.decode(archive.gunzip(gz))).toBe(decoder.decode(join(a, b)));
  });

  it('reads the optional header fields (extra, name, comment, header checksum)', async () => {
    const plain = encoder.encode('with a full header\n');
    const gz = await compress(plain, 'gzip');
    const body = gz.subarray(10);
    const extra = [4, 0, 1, 2, 3, 4];
    const name = [...encoder.encode('main.synctex'), 0];
    const comment = [...encoder.encode('a comment'), 0];
    const header = [0x1f, 0x8b, 8, 0b11110, 0, 0, 0, 0, 0, 3, ...extra, ...name, ...comment];
    const crc = crc32(new Uint8Array(header));
    const full = join(new Uint8Array([...header, crc & 0xff, (crc >>> 8) & 0xff]), body);
    expect(archive.gunzip(full)).toEqual(plain);
    // A wrong header checksum is refused.
    const bad = full.slice();
    bad[header.length] = (bad[header.length] ?? 0) ^ 1;
    expect(() => archive.gunzip(bad)).toThrow();
  });

  it('throws on every truncation of a member, and never returns part of the data', async () => {
    const gz = await compress(encoder.encode('truncate me, the whole of me\n'.repeat(40)), 'gzip');
    for (let cut = 0; cut < gz.length; cut++) {
      expect(() => archive.gunzip(gz.subarray(0, cut)), `cut at ${cut} of ${gz.length}`).toThrow();
    }
  });

  it('throws on a wrong CRC, a wrong length, bytes after the last member, and an empty input', async () => {
    const gz = await compress(encoder.encode('checked\n'.repeat(100)), 'gzip');
    for (const at of [gz.length - 8, gz.length - 5, gz.length - 4, gz.length - 1]) {
      const bad = gz.slice();
      bad[at] = (bad[at] ?? 0) ^ 0x10;
      expect(() => archive.gunzip(bad), `byte ${at}`).toThrow();
    }
    expect(() => archive.gunzip(join(gz, new Uint8Array([0])))).toThrow();
    expect(() => archive.gunzip(join(gz, new Uint8Array([0x1f, 0x8b])))).toThrow();
    expect(() => archive.gunzip(new Uint8Array(0))).toThrow();
  });

  it('throws when the compressed data itself is damaged', async () => {
    const gz = await compress(synctexLike(2000), 'gzip');
    let refused = 0;
    for (let at = 10; at < gz.length - 8; at += 7) {
      const bad = gz.slice();
      bad[at] = (bad[at] ?? 0) ^ 0x55;
      try {
        archive.gunzip(bad);
      } catch {
        refused++;
        continue;
      }
      throw new Error(`a damaged byte at ${at} was not noticed`);
    }
    expect(refused).toBeGreaterThan(100);
  });

  it('does not modify its input', async () => {
    const gz = await compress(encoder.encode('keep me\n'), 'gzip');
    const copy = gz.slice();
    archive.gunzip(gz);
    expect(gz).toEqual(copy);
  });
});

describe('createZipArchive inflate', () => {
  const archive = createZipArchive();

  it('undoes zlib of about 21 MB', async () => {
    const text = synctexLike(600_000);
    expect(archive.inflate(await compress(text, 'deflate'))).toEqual(text);
  });

  it('throws on every truncation, a wrong Adler-32, a preset dictionary, and an empty input', async () => {
    const z = await compress(encoder.encode('<< /Type /Page /MediaBox [0 0 612 792] >>\n'.repeat(30)), 'deflate');
    for (let cut = 0; cut < z.length; cut++) {
      expect(() => archive.inflate(z.subarray(0, cut)), `cut at ${cut} of ${z.length}`).toThrow();
    }
    for (const at of [z.length - 4, z.length - 1]) {
      const bad = z.slice();
      bad[at] = (bad[at] ?? 0) ^ 0x10;
      expect(() => archive.inflate(bad), `byte ${at}`).toThrow();
    }
    const dict = z.slice();
    dict[1] = ((dict[1] ?? 0) & 0xc0) | 0x20; // FDICT set, FCHECK cleared
    dict[1] += (31 - ((((dict[0] ?? 0) << 8) | dict[1]) % 31)) % 31;
    expect((dict[1] & 0x20) !== 0 && (((dict[0] ?? 0) << 8) | dict[1]) % 31 === 0).toBe(true);
    expect(() => archive.inflate(dict)).toThrow();
    expect(() => archive.inflate(new Uint8Array(0))).toThrow();
  });

  it('accepts the end-of-line a PDF writer may leave after the checksum, and nothing else', async () => {
    const plain = encoder.encode('stream body\n');
    const z = await compress(plain, 'deflate');
    expect(archive.inflate(join(z, encoder.encode('\r\n')))).toEqual(plain);
    expect(archive.inflate(join(z, encoder.encode('\n')))).toEqual(plain);
    expect(() => archive.inflate(join(z, encoder.encode('xyz')))).toThrow();
  });
});

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}
