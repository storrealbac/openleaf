import { describe, expect, it } from 'vitest';
import { patchBusytexSource } from '../src/engine-patch';

/** KPSE_REMOTE.pathFor as busytex.js of texlyre-busytex 1.4.1 has it. */
const PATH_FOR = `pathFor:function (name, format) {
              var safe = name.replace(/[^a-zA-Z0-9._-]/g, '_');
              return KPSE_REMOTE.dir + '/' + format + '_' + safe;
          },`;

describe('patchBusytexSource', () => {
  it('saves fetched files under a folder per format, keeping their own names', () => {
    const made: string[] = [];
    const FS = { mkdir: (d: string) => made.push(d) };
    const build = new Function('FS', `var KPSE_REMOTE = { dir: '/tmp/texlive_remote', ${patchBusytexSource(PATH_FOR)} }; return KPSE_REMOTE;`);
    const remote = build(FS) as { pathFor(name: string, format: number): string };
    expect(remote.pathFor('cmr10', 3)).toBe('/tmp/texlive_remote/3/cmr10');
    expect(remote.pathFor('My Font', 47)).toBe('/tmp/texlive_remote/47/My_Font');
    expect(made).toEqual(['/tmp/texlive_remote/3', '/tmp/texlive_remote/47']);
  });

  it('refuses an engine build without the expected code', () => {
    expect(() => patchBusytexSource('var KPSE_REMOTE = {};')).toThrow(/not the expected build/);
    expect(() => patchBusytexSource(PATH_FOR + PATH_FOR)).toThrow(/not the expected build/);
  });
});
