// The engine's heap ceiling. The build caps its WebAssembly memory at 576 MiB;
// LuaLaTeX with acmart 2.22 peaks right at that, so it failed on most runs
// ("TeX capacity exceeded, sorry [token memory size=1648299]"). engine-patch.ts
// raises the ceiling. This document holds 640 MiB of Lua strings at once: over
// the old ceiling on every run, well under the new one.
import { afterAll, describe, expect, it } from 'vitest';
import type { CompilerPort } from '@core/application';
import { createBusytexCompiler } from '../src/index';
import { ASSETS, files } from './support';

const TIMEOUT = 240_000;
const HOLD_640_MIB = String.raw`\documentclass{article}
\begin{document}
\directlua{
  local held, chunk = {}, string.rep('x', 1048576)
  for i = 1, 640 do held[i] = chunk .. i end
  tex.print('Held ' .. (string.len(held[640]) // 1048576) * 640 .. ' MiB.')
  held = nil
  collectgarbage()
}
\end{document}
`;

let compiler: CompilerPort | null = null;
afterAll(() => compiler?.dispose());

describe('engine memory', () => {
  it(
    'lets one LuaLaTeX run use more than the build\'s 576 MiB',
    async () => {
      compiler = createBusytexCompiler({ assetsBaseUrl: ASSETS });
      const r = await compiler.run({ tool: 'lualatex', mainFile: 'main.tex', files: files({ 'main.tex': HOLD_640_MIB }) });
      expect(r.exitCode, r.log.slice(-3000)).toBe(0);
      expect(r.log).not.toMatch(/not enough memory|capacity exceeded/);
      // The heap is reset between runs: a second run in the same worker has the same room.
      const again = await compiler.run({ tool: 'lualatex', mainFile: 'main.tex', files: files({ 'main.tex': HOLD_640_MIB }) });
      expect(again.exitCode, again.log.slice(-3000)).toBe(0);
    },
    TIMEOUT,
  );
});
