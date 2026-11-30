// The notices in licenses/ are the packages' own files, byte for byte, for the versions pinned.
import { describe, expect, it } from 'vitest';
import pkg from '../package.json';
import { MATH_LICENSES, MISSING_MATH_NOTICES } from '../src/index';
import copy0 from '../licenses/mathjax-src/LICENSE?raw';
import original0 from '../node_modules/@mathjax/src/LICENSE?raw';

import gfl from '../licenses/new-computer-modern/GUST-FONT-LICENSE.txt?raw';
import lppl from '../licenses/new-computer-modern/lppl-1-3c.txt?raw';

const shipped: [string, string, string][] = [['licenses/mathjax-src/LICENSE', copy0, original0]];
/** Downloaded (see src/licenses.ts): checked by their content, not against a package. */
const downloaded: Record<string, string> = {
  'licenses/new-computer-modern/GUST-FONT-LICENSE.txt': gfl,
  'licenses/new-computer-modern/lppl-1-3c.txt': lppl,
};

describe('licences', () => {
  it('lists every dependency at the version pinned in package.json', () => {
    const deps = pkg.dependencies as Record<string, string>;
    const packages = MATH_LICENSES.filter((l) => l.kind === 'package');
    expect(packages.map((l) => l.package).sort()).toEqual(Object.keys(deps).sort());
    for (const l of packages) expect(l.version, l.package).toBe(deps[l.package]);
  });

  it('every notice listed is a file here, equal to what its package ships', () => {
    const listed = new Set(MATH_LICENSES.flatMap((l) => l.notices ?? []));
    expect([...listed].sort()).toEqual([...shipped.map(([path]) => path), ...Object.keys(downloaded)].sort());
    for (const [path, copy, original] of shipped) {
      expect(copy.length, path).toBeGreaterThan(10_000);
      expect(copy, path).toBe(original);
    }
    expect(copy0).toMatch(/^\s*Apache License\s+Version 2\.0, January 2004/);
  });

  it('the font\'s licence texts, which no package ships, are the GUST Font License and the LPPL 1.3c it grants under', () => {
    expect(downloaded['licenses/new-computer-modern/GUST-FONT-LICENSE.txt']).toMatch(/^% This is version 1\.0, dated 22 June 2009, of the GUST Font License\./);
    expect(downloaded['licenses/new-computer-modern/GUST-FONT-LICENSE.txt']).toMatch(/LaTeX Project Public License, either version 1\.3c/);
    expect(downloaded['licenses/new-computer-modern/lppl-1-3c.txt']).toMatch(/^The LaTeX Project Public License\n=-=/);
    expect(downloaded['licenses/new-computer-modern/lppl-1-3c.txt']).toMatch(/LPPL Version 1\.3c {2}2008-05-04/);
    expect(MATH_LICENSES.find((l) => l.package === 'New Computer Modern')?.declared).toMatch(/^GUST Font License/);
  });

  it('no notice is missing', () => {
    expect(MISSING_MATH_NOTICES).toEqual([]);
    if (MISSING_MATH_NOTICES.length > 0) console.warn(`Notice texts still missing (add before publishing): ${MISSING_MATH_NOTICES.join(', ')}`);
    for (const l of MATH_LICENSES) if (l.notices === null) expect(l.note, l.package).toMatch(/must be added before the site is published/);
  });
});
