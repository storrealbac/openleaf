const FILE_ID = /^[A-Za-z0-9_-]{1,200}$/;

export function remoteIdFromHash(hash: string): string | null {
  const id = hash.startsWith('#') ? hash.slice(1) : hash;
  return FILE_ID.test(id) ? id : null;
}
