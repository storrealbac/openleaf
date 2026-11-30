import type { ReferenceSourceHarness } from './contracts/reference-source';
import { FAKE_REFERENCE_COLLECTIONS, FAKE_REFERENCE_KEYS, FAKE_REFERENCE_LIBRARIES, FakeReferenceDevice, FakeReferenceService, FakeReferenceSource } from './fake-reference-source';

/** The harness referenceSourceContract drives FakeReferenceSource with: a fresh service and device. */
export function fakeReferenceHarness(): ReferenceSourceHarness & { service: FakeReferenceService; device: FakeReferenceDevice } {
  const service = new FakeReferenceService();
  const device = new FakeReferenceDevice();
  const make = (): FakeReferenceSource => new FakeReferenceSource({ service, device });
  const L = FAKE_REFERENCE_LIBRARIES;
  return {
    service,
    device,
    source: make(),
    make,
    keys: { good: FAKE_REFERENCE_KEYS.good, wrong: FAKE_REFERENCE_KEYS.wrong, noGroupAccess: FAKE_REFERENCE_KEYS.noGroups, someGroups: FAKE_REFERENCE_KEYS.someGroups, noLibraryAccess: FAKE_REFERENCE_KEYS.groupsOnly },
    libraries: { user: L.user, engine: L.engine, babbage: L.babbage, forbidden: L.forbidden, missing: L.missing },
    refs: {
      library: (format = 'bibtex') => ({ libraryId: L.user, collectionId: null, format }),
      collection: (format = 'bibtex') => ({ libraryId: L.user, collectionId: FAKE_REFERENCE_COLLECTIONS.thesis, format }),
      nested: () => ({ libraryId: L.user, collectionId: FAKE_REFERENCE_COLLECTIONS.chapter2, format: 'bibtex' }),
      forbidden: () => ({ libraryId: L.forbidden, collectionId: null, format: 'bibtex' }),
      missingGroup: () => ({ libraryId: L.missing, collectionId: null, format: 'bibtex' }),
    },
    script: {
      libraryWithItems: (n) => service.libraryWithItems(n),
      changeLibrary: () => service.changeLibrary(),
      deleteCollection: () => service.deleteCollection(),
      revokeGoodKey: () => service.revokeKey(FAKE_REFERENCE_KEYS.good),
      busy: () => service.busy(61_000),
      down: (on) => service.down(on),
      slow: (ms) => service.slow(ms),
    },
    requests: () => service.requests,
  };
}
