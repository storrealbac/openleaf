// The share link's file id. Drive file ids are letters, digits, '-' and '_'; anything
// else never reaches a URL.
const FILE_ID = /^[A-Za-z0-9_-]{1,200}$/;

/** The file id of a share link's fragment (`#<id>`), or null. */
export function remoteIdFromHash(hash: string): string | null {
  const id = hash.startsWith('#') ? hash.slice(1) : hash;
  return FILE_ID.test(id) ? id : null;
}
