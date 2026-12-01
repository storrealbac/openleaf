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

/** Requests under `prefix` get the first bytes and then nothing, the connection staying open, until `unblock()`. */
export async function stall(prefix: string): Promise<void> {
  await fetch(`${ASSETS}__control/stall?prefix=${encodeURIComponent(prefix)}`, { method: 'POST' });
}

/** Requests under `prefix` get the first half and then their connection dropped, until `unblock()`. */
export async function cut(prefix: string): Promise<void> {
  await fetch(`${ASSETS}__control/cut?prefix=${encodeURIComponent(prefix)}`, { method: 'POST' });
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

async function inflate(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const stream = new Blob([bytes.slice()]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * The font names a PDF embeds (`/BaseFont /ABCDEF+Name` gives `Name`), looking
 * inside Flate-compressed object streams too, where LuaTeX and xdvipdfmx put them.
 */
export async function pdfFontNames(pdf: Uint8Array): Promise<string[]> {
  const latin1 = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);
  const raw = latin1(pdf);
  const texts = [raw];
  const re = /stream\r?\n/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    // The end-of-line before `endstream` is not data, and the decoder rejects trailing bytes.
    for (const eol of [0, 1, 2]) {
      const inflated = await inflate(pdf.subarray(start, end - eol));
      if (inflated) {
        texts.push(latin1(inflated));
        break;
      }
    }
    re.lastIndex = end + 'endstream'.length;
  }
  const names = new Set<string>();
  for (const t of texts) {
    for (const m of t.matchAll(/\/BaseFont\s*\/(?:[A-Z]{6}\+)?([^\s/<>[\]()]+)/g)) if (m[1]) names.add(m[1]);
  }
  return [...names];
}
