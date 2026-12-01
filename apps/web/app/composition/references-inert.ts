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
