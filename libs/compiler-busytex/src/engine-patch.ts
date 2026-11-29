// One change to the engine's JavaScript (busytex.js of texlyre-busytex 1.4.1),
// applied as the worker loads it.
//
// The engine saves a file its lookup hook fetched as
// `/tmp/texlive_remote/<format>_<name>` and hands that path to kpathsea. LuaTeX
// names a TFM font after the file it read, so `cmr10` became the font
// `3_cmr10`, which no font map lists: any LuaLaTeX document with math stopped
// with "font 3_cmr10 at 600 not found". The patch saves the file as
// `/tmp/texlive_remote/<format>/<name>` instead, keeping its own name.

const ORIGINAL = "return KPSE_REMOTE.dir + '/' + format + '_' + safe;";
const PATCHED =
  "var formatDir = KPSE_REMOTE.dir + '/' + format; try { FS.mkdir(formatDir); } catch (e) { } return formatDir + '/' + safe;";

/** busytex.js with fetched files saved under their own names. Throws when the engine's code is not the expected build. */
export function patchBusytexSource(code: string): string {
  const at = code.indexOf(ORIGINAL);
  if (at < 0 || code.indexOf(ORIGINAL, at + 1) >= 0) {
    throw new Error('busytex.js is not the expected build: its remote file path (KPSE_REMOTE.pathFor) was not found once');
  }
  return code.slice(0, at) + PATCHED + code.slice(at + ORIGINAL.length);
}
