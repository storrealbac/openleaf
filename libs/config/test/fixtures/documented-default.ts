// Look-alikes that are not a stand-in destination: an adapter's own service address as the default
// of its option (storage-gdrive, refs-zotero), a base for parsing a path, a named default, a
// listening address, and a missing configuration value turned into an error.
const ZOTERO_API = 'https://api.zotero.org';
const DEFAULT_SOURCE = 'https://github.com/storrealbac/openleaf';
declare class ConfigError extends Error {}
export function googleBase(opts: { baseUrl?: string }): string {
  return (opts.baseUrl ?? 'https://www.googleapis.com').replace(/\/+$/, '');
}
export function zoteroBase(opts: { baseUrl?: string }, fallback = 'https://api.zotero.org'): string {
  return opts.baseUrl ?? fallback ?? ZOTERO_API;
}
export const path = (url: string | undefined) => new URL(url ?? '/', 'http://relay').pathname;
export const source = (value: unknown) => (value === undefined ? DEFAULT_SOURCE : value);
export const host = (value: string | undefined) => value ?? '0.0.0.0';
export const assets = (value: string | undefined) => value ?? new ConfigError('VITE_ASSETS_BASE_URL is not set');
