// Stand-in destinations for a missing value: the shape that shipped http://localhost:5190/ (9a58c36).
declare const env: Record<string, string | undefined>;
export const ASSETS = import.meta.env['VITE_ASSETS_BASE_URL'] ?? 'http://localhost:5190/';
export const RELAY = (urls: string | undefined) => urls || `ws://127.0.0.1:${8788}`;
export function listen(host = 'localhost'): string {
  return host;
}
export const SOURCE = env['VITE_SOURCE_REPOSITORY_URL'] ?? 'https://github.com/someone/fork';
export const ORIGIN = process.env.SITE || 'https://openleaf.seba.zip';
