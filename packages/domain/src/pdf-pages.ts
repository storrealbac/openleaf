const decoder = new TextDecoder('windows-1252');

export function pdfPageHeights(pdf: Uint8Array, inflate: (zlib: Uint8Array) => Uint8Array): number[] | null {
  try {
    const text = decoder.decode(pdf);
    if (!text.startsWith('%PDF-')) return null;
    const objects = readObjects(pdf, text, inflate);
    const root = rootOf(text, objects);
    if (root === null) return null;
    const pages = ref(objects.get(root) ?? '', 'Pages');
    if (pages === null) return null;
    const heights: number[] = [];
    if (!walk(objects, pages, null, new Set(), heights)) return null;
    return heights.length > 0 ? heights : null;
  } catch {
    return null;
  }
}

function readObjects(pdf: Uint8Array, text: string, inflate: (zlib: Uint8Array) => Uint8Array): Map<number, string> {
  const objects = new Map<number, string>();
  const head = /(\d+)\s+(\d+)\s+obj\b/g;
  let at = 0;
  for (;;) {
    head.lastIndex = at;
    const m = head.exec(text);
    if (!m) break;
    const start = m.index + m[0].length;
    const streamAt = text.indexOf('stream', start);
    const endObj = text.indexOf('endobj', start);
    if (endObj < 0) break;
    if (streamAt >= 0 && streamAt < endObj && !text.startsWith('endstream', streamAt - 3)) {
      const dict = text.slice(start, streamAt);
      let data = streamAt + 'stream'.length;
      if (text.charCodeAt(data) === 13) data++;
      if (text.charCodeAt(data) === 10) data++;
      const length = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
      const end = length ? data + Number(length[1]) : text.indexOf('endstream', data);
      if (end < data) break;
      if (/\/Type\s*\/ObjStm\b/.test(dict)) {
        const bytes = pdf.subarray(data, end);
        const decoded = /\/Filter\s*\/FlateDecode\b/.test(dict) ? inflate(bytes) : /\/Filter\b/.test(dict) ? null : bytes;
        const n = /\/N\s+(\d+)/.exec(dict);
        const first = /\/First\s+(\d+)/.exec(dict);
        if (n && first && decoded) readObjectStream(decoder.decode(decoded), Number(n[1]), Number(first[1]), objects);
      }
      objects.set(Number(m[1]), dict);
      at = text.indexOf('endobj', end) + 'endobj'.length;
      if (at < 'endobj'.length) break;
    } else {
      objects.set(Number(m[1]), text.slice(start, endObj));
      at = endObj + 'endobj'.length;
    }
  }
  return objects;
}

function readObjectStream(data: string, n: number, first: number, objects: Map<number, string>): void {
  const numbers = data.slice(0, first).trim().split(/\s+/).map(Number);
  for (let i = 0; i < n; i++) {
    const num = numbers[2 * i];
    const offset = numbers[2 * i + 1];
    if (num === undefined || offset === undefined || Number.isNaN(num) || Number.isNaN(offset)) return;
    const next = numbers[2 * i + 3];
    const end = i + 1 < n && next !== undefined ? first + next : data.length;
    if (!objects.has(num)) objects.set(num, data.slice(first + offset, end));
  }
}

function rootOf(text: string, objects: Map<number, string>): number | null {
  const all = [...text.matchAll(/\/Root\s+(\d+)\s+\d+\s+R/g)];
  const last = all.at(-1);
  if (last) return Number(last[1]);
  for (const [num, body] of objects) if (/\/Type\s*\/Catalog\b/.test(body)) return num;
  return null;
}

function ref(body: string, key: string): number | null {
  const m = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(body);
  return m ? Number(m[1]) : null;
}

function mediaBox(objects: Map<number, string>, body: string): number[] | null {
  const direct = /\/MediaBox\s*\[([^\]]*)\]/.exec(body);
  const indirect = direct ? null : ref(body, 'MediaBox');
  const inner = direct?.[1] ?? (indirect !== null ? /\[([^\]]*)\]/.exec(objects.get(indirect) ?? '')?.[1] : undefined);
  if (inner === undefined) return null;
  const numbers = inner.trim().split(/\s+/).map(Number);
  return numbers.length === 4 && numbers.every(Number.isFinite) ? numbers : null;
}

function walk(objects: Map<number, string>, node: number, inherited: number[] | null, seen: Set<number>, out: number[]): boolean {
  if (seen.has(node) || seen.size > 1_000_000) return false;
  seen.add(node);
  const body = objects.get(node);
  if (body === undefined) return false;
  const box = mediaBox(objects, body) ?? inherited;
  const kids = /\/Kids\s*\[([^\]]*)\]/.exec(body);
  if (kids) {
    for (const k of kids[1]?.matchAll(/(\d+)\s+\d+\s+R/g) ?? []) if (!walk(objects, Number(k[1]), box, seen, out)) return false;
    return true;
  }
  if (!box) return false;
  out.push(Math.max(box[1] ?? 0, box[3] ?? 0));
  return true;
}
