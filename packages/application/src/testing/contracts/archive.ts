import { describe, expect, it } from 'vitest';
import type { ArchiveEntry, ArchivePort } from '../../ports/archive';
import { writeStoredZip } from '../zip-format';
import { bytesOf, pseudoRandomBytes, text, utf8 } from './helpers';

export interface ArchiveContractOptions {
  /**
   * Also check reading a ZIP made by a common tool (Python's zipfile) with
   * deflated entries. Default true; only the core's stored-only fake turns it off.
   */
  deflate?: boolean;
}

/** A 652-byte ZIP written by Python's zipfile: a `proj/` directory entry and two deflated files. */
const DEFLATED_ZIP_HEX =
  '504b0304140000000000000021000000000000000000000000000500000070726f6a2f504b0304140000000800728e7d5d18' +
  'c182353e000000200100000d00000070726f6a2f6d61696e2e7465788b49c94f2ecd4dcd2b49ce492c2eae4e2c2ac94cce49' +
  'ade58a494a4dcfccab86c9d67279a4e6e4e4eb28a4a4a6e52496a4ea71c5a4e6a52049c70c537300504b0304140000000800' +
  '728e7d5d264c0bb718010000000400000c00000070726f6a2f6669672e62696e6360646266616563e7e0e4e2e6e1e5e31710' +
  '14121611151397909492969195935750545256515553d7d0d4d2d6d1d5d33730343236313533b7b0b4b2b6b1b5b377707472' +
  '76717573f7f0f4f2f6f1f5f30f080c0a0e090d0b8f888c8a8e898d8b4f484c4a4e494d4bcfc8cccacec9cdcb2f282c2a2e29' +
  '2d2bafa8acaaaea9adab6f686c6a6e696d6befe8eceaeee9edeb9f3071d2e42953a74d9f3173d6ec3973e7cd5fb070d1e225' +
  '4b972d5fb172d5ea356bd7addfb071d3e62d5bb76ddfb173d7ee3d7bf7ed3f70f0d0e123478f1d3f71f2d4e93367cf9dbf70' +
  'f1d2e52b57af5dbf71f3d6ed3b77efdd7ff0f0d1e3274f9f3d7ff1f2d5eb376fdfbdfff0f1d3e72f5fbf7dfff1f3d7ef3f7f' +
  'fffd6718f5ffa8ff47b0ff01504b010214031400000000000000210000000000000000000000000005000000000000000000' +
  '000080010000000070726f6a2f504b01021403140000000800728e7d5d18c182353e000000200100000d0000000000000000' +
  '00000080012300000070726f6a2f6d61696e2e746578504b01021403140000000800728e7d5d264c0bb71801000000040000' +
  '0c000000000000000000000080018c00000070726f6a2f6669672e62696e504b05060000000003000300a8000000ce010000' +
  '0000';

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function asMap(entries: readonly ArchiveEntry[]): Map<string, Uint8Array> {
  return new Map(entries.map((e) => [e.path, e.bytes]));
}

/**
 * Registers the ArchivePort contract. Every ArchivePort adapter must pass it.
 * `factory` is called once per test.
 */
export function archiveContract(
  factory: () => ArchivePort | Promise<ArchivePort>,
  options: ArchiveContractOptions = {},
): void {
  const deflate = options.deflate ?? true;

  describe('ArchivePort contract', () => {
    it('round-trips paths and bytes exactly', async () => {
      const archive = await factory();
      const entries: ArchiveEntry[] = [
        { path: 'main.tex', bytes: utf8('\\documentclass{article}\n\\begin{document}\nHi\n\\end{document}\n') },
        { path: 'sections/intro/a.tex', bytes: utf8('Intro') },
        { path: 'empty.txt', bytes: new Uint8Array(0) },
        { path: 'all-bytes.bin', bytes: bytesOf(Array.from({ length: 256 }, (_, i) => i)) },
        { path: 'ünï/ñame.tex', bytes: utf8('Grüße') },
        { path: 'big.bin', bytes: pseudoRandomBytes(1_000_000, 7) },
      ];
      const zipped = await archive.zip(entries);
      expect(zipped).toBeInstanceOf(Uint8Array);
      expect(text(zipped.subarray(0, 2))).toBe('PK');
      const back = asMap(await archive.unzip(zipped));
      expect([...back.keys()].sort()).toEqual(entries.map((e) => e.path).sort());
      for (const entry of entries) expect(back.get(entry.path), entry.path).toEqual(entry.bytes);
    });

    it('keeps an entry name exactly as given, backslashes included (normalizing is the core’s job)', async () => {
      const archive = await factory();
      const back = await archive.unzip(await archive.zip([{ path: 'a\\b.tex', bytes: utf8('x') }]));
      expect(back.map((e) => e.path)).toEqual(['a\\b.tex']);
    });

    it('zips an empty list into an archive that unzips to nothing', async () => {
      const archive = await factory();
      expect(await archive.unzip(await archive.zip([]))).toEqual([]);
    });

    it('returns files only, never directory entries', async () => {
      const archive = await factory();
      const zip = writeStoredZip([
        { path: 'proj/', bytes: new Uint8Array(0) },
        { path: 'proj/sub/', bytes: new Uint8Array(0) },
        { path: 'proj/sub/a.txt', bytes: utf8('a') },
      ]);
      const back = await archive.unzip(zip);
      expect(back.map((e) => e.path)).toEqual(['proj/sub/a.txt']);
      expect(text(back[0]?.bytes ?? new Uint8Array())).toBe('a');
    });

    if (deflate) {
      it('reads deflated entries written by another tool', async () => {
        const archive = await factory();
        const back = asMap(await archive.unzip(hexToBytes(DEFLATED_ZIP_HEX)));
        expect([...back.keys()].sort()).toEqual(['proj/fig.bin', 'proj/main.tex']);
        const main = text(back.get('proj/main.tex') ?? new Uint8Array());
        expect(main.startsWith('\\documentclass{article}\n\\begin{document}\nHello, deflate.')).toBe(true);
        expect(main.length).toBe(288);
        const fig = back.get('proj/fig.bin') ?? new Uint8Array();
        expect(fig.length).toBe(1024);
        expect(fig[255]).toBe(255);
        expect(fig[256]).toBe(0);
      });
    }

    it('rejects bytes that are not a zip archive', async () => {
      const archive = await factory();
      await expect(archive.unzip(utf8('this is not a zip file at all, just some text'))).rejects.toThrow();
    });
  });
}
