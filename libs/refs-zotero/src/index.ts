/*
 * ReferenceSourcePort on the Zotero Web API v3, called from the browser with a read-only key the
 * user pastes. The Zotero simulator every test runs against is `@lib/refs-zotero/testing`, and
 * `testing/server.mjs <port>` serves it for end-to-end tests.
 */
export {
  createZoteroSource,
  DEFAULT_MAX_WAIT_MS,
  MAX_EXPORT_ATTEMPTS,
  MAX_NAME_LENGTH,
  PAGE_SIZE,
  UNSETTLED_RETRY_MS,
  ZOTERO_API,
  type ZoteroSourceOptions,
} from './zotero-source';
export { KEY_DB } from './key-store';
export { MAX_IN_FLIGHT } from './http';
