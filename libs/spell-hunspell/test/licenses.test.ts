// The notices in licenses/ are the packages' own files, byte for byte, for the versions pinned.
import { describe, expect, it } from 'vitest';
import pkg from '../package.json';
import { SPELL_LICENSES } from '../src/index';
import copy0 from '../licenses/hunspell-wasm/COPYING?raw';
import original0 from '../node_modules/hunspell-wasm/COPYING?raw';
import copy1 from '../licenses/hunspell-wasm/COPYING.LESSER?raw';
import original1 from '../node_modules/hunspell-wasm/COPYING.LESSER?raw';
import copy2 from '../licenses/hunspell-wasm/COPYING.MPL?raw';
import original2 from '../node_modules/hunspell-wasm/COPYING.MPL?raw';
import copy3 from '../licenses/dictionary-en/license?raw';
import original3 from '../node_modules/dictionary-en/license?raw';
import copy4 from '../licenses/dictionary-en-gb/license?raw';
import original4 from '../node_modules/dictionary-en-gb/license?raw';
import copy5 from '../licenses/dictionary-es/license?raw';
import original5 from '../node_modules/dictionary-es/license?raw';
import copy6 from '../licenses/dictionary-de/license?raw';
import original6 from '../node_modules/dictionary-de/license?raw';
import copy7 from '../licenses/dictionary-fr/license?raw';
import original7 from '../node_modules/dictionary-fr/license?raw';
import gpl3 from '../licenses/GPL-3.0.txt?raw';

// Each copy beside the file its package ships, both read by Vite as text.
const shipped: [string, string, string][] = [
  ['licenses/hunspell-wasm/COPYING', copy0, original0],
  ['licenses/hunspell-wasm/COPYING.LESSER', copy1, original1],
  ['licenses/hunspell-wasm/COPYING.MPL', copy2, original2],
  ['licenses/dictionary-en/license', copy3, original3],
  ['licenses/dictionary-en-gb/license', copy4, original4],
  ['licenses/dictionary-es/license', copy5, original5],
  ['licenses/dictionary-de/license', copy6, original6],
  ['licenses/dictionary-fr/license', copy7, original7],
];

describe('licences', () => {
  it('lists the engine and every dictionary at the version pinned in package.json', () => {
    const deps = pkg.dependencies as Record<string, string>;
    expect(SPELL_LICENSES.map((l) => l.package).sort()).toEqual(Object.keys(deps).filter((d) => d !== '@core/application').sort());
    for (const l of SPELL_LICENSES) expect(l.version, l.package).toBe(deps[l.package]);
  });

  it('every notice listed is a file here, and each copy equals what its package ships', () => {
    const listed = new Set(SPELL_LICENSES.flatMap((l) => l.notices));
    const copies = new Set(shipped.map(([path]) => path));
    for (const path of listed) expect(copies.has(path) || path === 'licenses/GPL-3.0.txt', path).toBe(true);
    expect([...copies].every((p) => listed.has(p))).toBe(true);
    for (const [path, copy, original] of shipped) {
      expect(copy.length, path).toBeGreaterThan(500);
      expect(copy, path).toBe(original);
    }
    expect(gpl3).toMatch(/^\s*GNU GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007/);
  });

  it('German and Spanish come with the GPL-3.0 text; no dictionary is GPL-2.0-only or non-commercial', () => {
    for (const name of ['dictionary-de', 'dictionary-es']) expect(SPELL_LICENSES.find((l) => l.package === name)?.notices).toContain('licenses/GPL-3.0.txt');
    for (const l of SPELL_LICENSES) {
      expect(l.chosen).not.toMatch(/GPL-2\.0-only|GPL-2\.0$|NC/);
    }
  });
});
