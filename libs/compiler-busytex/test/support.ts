import { CACHE_PREFIX } from '../src/tree-client';

// Helpers for the browser tests. The asset server (test/global-setup.ts) runs on
// 127.0.0.1:5191; the test page is served by Vitest from another port, so every
// asset request in these tests is cross-origin, as in production.
export const ASSETS = 'http://127.0.0.1:5191/';

export interface ServerRequest {
  method: string;
  path: string;
  status: number;
}

export async function serverLog(): Promise<ServerRequest[]> {
  const res = await fetch(`${ASSETS}__control/log`);
  return (await res.json()) as ServerRequest[];
}

export async function resetServerLog(): Promise<void> {
  await fetch(`${ASSETS}__control/reset`, { method: 'POST' });
}

/** Requests under `prefix` get their connection dropped until `unblock()`. */
export async function block(prefix: string): Promise<void> {
  await fetch(`${ASSETS}__control/block?prefix=${encodeURIComponent(prefix)}`, { method: 'POST' });
}

export async function unblock(): Promise<void> {
  await fetch(`${ASSETS}__control/unblock`, { method: 'POST' });
}

/** Empties the adapter's persistent TeX file cache, as in a fresh browser profile. */
export async function clearTexCache(): Promise<void> {
  for (const name of await caches.keys()) if (name.startsWith(CACHE_PREFIX)) await caches.delete(name);
}

const encoder = new TextEncoder();
export function files(entries: Record<string, string>): Map<string, Uint8Array> {
  return new Map(Object.entries(entries).map(([path, body]) => [path, encoder.encode(body)]));
}
