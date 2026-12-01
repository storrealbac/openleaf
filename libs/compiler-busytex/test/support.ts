import { CACHE_PREFIX } from '../src/tree-client';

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

export async function stall(prefix: string): Promise<void> {
  await fetch(`${ASSETS}__control/stall?prefix=${encodeURIComponent(prefix)}`, { method: 'POST' });
}

export async function cut(prefix: string): Promise<void> {
  await fetch(`${ASSETS}__control/cut?prefix=${encodeURIComponent(prefix)}`, { method: 'POST' });
}

export async function block(prefix: string): Promise<void> {
  await fetch(`${ASSETS}__control/block?prefix=${encodeURIComponent(prefix)}`, { method: 'POST' });
}

export async function unblock(): Promise<void> {
  await fetch(`${ASSETS}__control/unblock`, { method: 'POST' });
}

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

export async function pdfFontNames(pdf: Uint8Array): Promise<string[]> {
  const latin1 = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);
  const raw = latin1(pdf);
  const texts = [raw];
  const re = /stream\r?\n/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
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
