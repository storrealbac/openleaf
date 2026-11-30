// The core's ReferenceSourcePort contract, run on createZoteroSource against the simulator.
// The harness of this package's own tests has the suite's shape already; only what the
// suite reads differently is adapted here.
import { referenceSourceContract, type ReferenceSourceHarness } from '@core/application/testing';
import { createZoteroHarness } from './harness';

referenceSourceContract((): ReferenceSourceHarness => {
  const h = createZoteroHarness();
  return {
    source: h.source,
    make: () => h.make(),
    keys: h.keys,
    libraries: h.libraries,
    refs: h.refs,
    script: {
      libraryWithItems: (n) => h.script.libraryWithItems(n),
      changeLibrary: () => h.script.changeLibrary(),
      deleteCollection: () => h.script.deleteCollection(),
      revokeGoodKey: () => h.script.revokeGoodKey(),
      // The adapter sits out up to 60 s (its default maxWaitMs): Zotero asks for 61.
      busy: () => h.script.wait(429, 61),
      down: (on) => h.script.down(on),
      slow: (ms) => h.script.slow(ms),
    },
    requests: () => h.requests().length,
  };
});
