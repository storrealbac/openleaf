import { describe, expect, it } from 'vitest';
import { readStoredZip, writeStoredZip } from '@core/application/testing';
import type { ArchiveEntry } from '@core/application';
import { createZipArchive } from '../src/index';

const encoder = new TextEncoder();

describe('createZipArchive', () => {
  it('round-trips a 5,000-entry archive without blocking the page for long', async () => {
    const archive = createZipArchive();
    const entries: ArchiveEntry[] = Array.from({ length: 5000 }, (_, i) => ({
      path: `dir${i % 50}/file-${i}.tex`,
      bytes: encoder.encode(`% file ${i}\n`.repeat(1 + (i % 20))),
    }));

    // Measure the longest gap between timer ticks while zipping and unzipping.
    let longestGap = 0;
    let last = performance.now();
    const ticker = setInterval(() => {
      const now = performance.now();
      longestGap = Math.max(longestGap, now - last);
      last = now;
    }, 5);
    const started = performance.now();
    let back: ArchiveEntry[];
    try {
      back = await archive.unzip(await archive.zip(entries));
    } finally {
      clearInterval(ticker);
    }
    const total = performance.now() - started;
    longestGap = Math.max(longestGap, performance.now() - last);

    expect(back.length).toBe(5000);
    const byPath = new Map(back.map((e) => [e.path, e.bytes]));
    for (const entry of entries) expect(byPath.get(entry.path), entry.path).toEqual(entry.bytes);
    // Relative, so a slow shared machine does not matter: fflate's zipSync +
    // unzipSync here hold the thread for over 80% of the run in one stretch
    // (measured 108 of 129 ms); this adapter yields every few milliseconds
    // (measured 17 of 320 ms).
    expect(longestGap).toBeLessThan(total / 4);
  });

  it('keeps `a\\b.tex` exactly as given', async () => {
    const archive = createZipArchive();
    const back = await archive.unzip(await archive.zip([{ path: 'a\\b.tex', bytes: encoder.encode('x') }]));
    expect(back.map((e) => e.path)).toEqual(['a\\b.tex']);
  });

  it('zips only the bytes a view covers', async () => {
    const archive = createZipArchive();
    const backing = encoder.encode('..INSIDE..');
    const back = await archive.unzip(await archive.zip([{ path: 'v.txt', bytes: backing.subarray(2, 8) }]));
    expect(back[0]?.bytes).toEqual(encoder.encode('INSIDE'));
  });

  it('reads a zip that sits in a view on a larger buffer', async () => {
    const archive = createZipArchive();
    const zip = writeStoredZip([{ path: 'a.txt', bytes: encoder.encode('a') }]);
    const padded = new Uint8Array(zip.length + 20);
    padded.set(zip, 10);
    const back = await archive.unzip(padded.subarray(10, 10 + zip.length));
    expect(back.map((e) => e.path)).toEqual(['a.txt']);
    expect(back[0]?.bytes).toEqual(encoder.encode('a'));
  });

  it('stores already-compressed formats, in a zip another reader understands', async () => {
    const archive = createZipArchive();
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const pdf = encoder.encode('%PDF-1.5 ...');
    const zipped = await archive.zip([
      { path: 'fig.PNG', bytes: png },
      { path: 'out/paper.pdf', bytes: pdf },
    ]);
    // readStoredZip handles method 0 only and reads sizes from the central directory.
    expect(readStoredZip(zipped)).toEqual([
      { path: 'fig.PNG', bytes: png },
      { path: 'out/paper.pdf', bytes: pdf },
    ]);
  });

  it('leaves its inputs intact, including large entries deflated in a worker', async () => {
    const archive = createZipArchive();
    const big = new Uint8Array(3_000_000).map((_, i) => (i * 7) % 251);
    const image = new Uint8Array(2_000_000).map((_, i) => (i * 13) % 256);
    const expectedBig = big.slice();
    const zipped = await archive.zip([
      { path: 'big.txt', bytes: big },
      { path: 'fig.png', bytes: image },
    ]);
    // A worker transfer would detach the caller's buffer (length 0).
    expect(big).toEqual(expectedBig);
    expect(image.length).toBe(2_000_000);

    const back = await archive.unzip(zipped);
    expect(new Map(back.map((e) => [e.path, e.bytes]))).toEqual(
      new Map([
        ['big.txt', expectedBig],
        ['fig.png', image],
      ]),
    );
    expect(zipped.length).toBeLessThan(big.length); // the text was deflated
  });

  it('keeps a zip independent of later writes to the entries it was given', async () => {
    const archive = createZipArchive();
    const image = encoder.encode('PNG bytes');
    const zipped = await archive.zip([{ path: 'a.png', bytes: image }]);
    image[0] = 0;
    expect((await archive.unzip(zipped))[0]?.bytes).toEqual(encoder.encode('PNG bytes'));
  });

  it('returns entries the caller can modify without affecting each other or a second read', async () => {
    const archive = createZipArchive();
    const zipped = writeStoredZip([
      { path: 'a.txt', bytes: encoder.encode('aaa') },
      { path: 'b.txt', bytes: encoder.encode('bbb') },
    ]);
    const first = await archive.unzip(zipped);
    first[0]?.bytes.fill(0);
    expect(first[1]?.bytes).toEqual(encoder.encode('bbb'));
    expect((await archive.unzip(zipped))[0]?.bytes).toEqual(encoder.encode('aaa'));
  });

  it('returns entries with repeated names separately, in archive order, across read passes', async () => {
    const archive = createZipArchive();
    const many = Array.from({ length: 1200 }, (_, i) => ({ path: `f${i}.txt`, bytes: encoder.encode(String(i)) }));
    const zipped = writeStoredZip([
      { path: 'dup.txt', bytes: encoder.encode('first') },
      ...many,
      { path: 'dup.txt', bytes: encoder.encode('second') },
    ]);
    const back = await archive.unzip(zipped);
    expect(back.map((e) => e.path)).toEqual(['dup.txt', ...many.map((e) => e.path), 'dup.txt']);
    expect(new TextDecoder().decode(back[0]?.bytes)).toBe('first');
    expect(new TextDecoder().decode(back.at(-1)?.bytes)).toBe('second');
  });

  it('rejects a truncated archive', async () => {
    const archive = createZipArchive();
    const zipped = await archive.zip([{ path: 'a.txt', bytes: encoder.encode('hello world') }]);
    await expect(archive.unzip(zipped.subarray(0, zipped.length - 10))).rejects.toThrow();
  });
});
