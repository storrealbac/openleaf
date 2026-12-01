// A reference manager stand-in that does nothing (M4c), for the in-app self-test
// page (selftest.ts), which must not reach Zotero, and for an end-to-end page whose
// `__zoteroSimulator` is not valid (references.ts): nothing is remembered, no
// request leaves the page, connecting is refused as a network failure and every
// other call as "no key". The app itself uses references.ts.
import { ReferenceAuthError, ReferenceNetworkError, type ReferenceSourcePort } from '@core/application';

const noKey = (): Promise<never> => Promise.reject(new ReferenceAuthError('Zotero is not available in this build'));

export const inertReferences: ReferenceSourcePort = {
  provider: 'zotero',
  connect: () => Promise.reject(new ReferenceNetworkError('Zotero is not available in this build')),
  restore: () => Promise.resolve(null),
  remembered: () => Promise.resolve(false),
  account: () => null,
  onAccount: () => () => {},
  forget: () => Promise.resolve(),
  libraries: noKey,
  collections: noKey,
  export: noKey,
};
