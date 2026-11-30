// A reference manager stand-in that does nothing (M4c), until the screens task
// plugs in @lib/refs-zotero's createZoteroSource() (which needs the package as a
// dependency of this app): nothing is remembered, no request leaves the page,
// connecting is refused as a network failure and every other call as "no key".
import { ReferenceAuthError, ReferenceNetworkError, type ReferenceSourcePort } from '@core/application';

const noKey = (): Promise<never> => Promise.reject(new ReferenceAuthError('Zotero is not available in this build'));

export const inertReferences: ReferenceSourcePort = {
  provider: 'zotero',
  connect: () => Promise.reject(new ReferenceNetworkError('Zotero is not available in this build')),
  restore: () => Promise.resolve(null),
  account: () => null,
  onAccount: () => () => {},
  forget: () => Promise.resolve(),
  libraries: noKey,
  collections: noKey,
  export: noKey,
};
