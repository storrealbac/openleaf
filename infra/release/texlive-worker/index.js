// DRAFT, not deployed. Serves the TeX files (infra/texlive/vendor/site, uploaded to the R2 bucket
// `openleaf-texlive` under <version>/) at https://openleaf-texlive.<account-subdomain>.workers.dev/.
// Why a Worker: seba.zip's DNS is not on Cloudflare, so the bucket cannot have a custom domain
// (infra/release/README.md). What the engine needs from this host, taken from what the local
// server infra/texlive/scripts/serve.mjs does and what the spike measured:
//   - plain GET and HEAD by path, a 404 for a missing file (the index answers most misses);
//   - Access-Control-Allow-Origin for the site's origin: the files are fetched cross-origin, with
//     no custom request header, so no preflight (spikes/texlive-hosting/RESULT.md); OPTIONS is
//     answered anyway, as serve.mjs does;
//   - Content-Type application/wasm for .wasm (WebAssembly.compileStreaming), from the object's
//     stored metadata (set at upload);
//   - Cache-Control immutable: every path is under a version that changes with any asset;
//   - Content-Encoding br for the objects stored Brotli-compressed (the .data files), passed
//     through as stored (encodeBody: 'manual').
// R2 binding API: https://developers.cloudflare.com/r2/api/workers/workers-api-reference/ (get with
// onlyIf and range; writeHttpMetadata; httpEtag). Cache API: https://developers.cloudflare.com/workers/runtime-apis/cache/
// (whether it works on workers.dev is not stated there; a miss just reads R2).

const CORS_BASE = {
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-expose-headers': 'Content-Length, Content-Encoding',
  'access-control-max-age': '86400',
};

/** @param {Request} request @param {{ ALLOWED_ORIGINS?: string }} env */
function corsHeaders(request, env) {
  const origin = request.headers.get('origin');
  const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const headers = new Headers({ vary: 'Origin' });
  if (origin && allowed.includes(origin)) {
    headers.set('access-control-allow-origin', origin);
    for (const [k, v] of Object.entries(CORS_BASE)) headers.set(k, v);
  }
  return headers;
}

/** The object key for a URL path, or null when the path is not a plain relative file path. */
function keyOf(pathname) {
  let key;
  try {
    key = decodeURIComponent(pathname).replace(/^\/+/, '');
  } catch {
    return null;
  }
  if (!key || key.endsWith('/') || key.split('/').some((part) => part === '..' || part === '.')) return null;
  return key;
}

// eslint-disable-next-line no-restricted-syntax -- the Workers runtime finds a Worker's handlers on its module's default export
export default {
  /** @param {Request} request @param {{ TEXLIVE: R2Bucket, ALLOWED_ORIGINS?: string }} env @param {ExecutionContext} ctx */
  async fetch(request, env, ctx) {
    const headers = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers });
    const key = keyOf(new URL(request.url).pathname);
    if (!key) return new Response(null, { status: 404, headers });

    // Edge cache first (keyed without the Origin header; CORS is added per request).
    const cache = typeof caches === 'undefined' ? null : caches.default;
    const cacheKey = new Request(new URL(request.url).toString(), { method: 'GET' });
    const ranged = request.headers.has('range');
    if (cache && !ranged) {
      const hit = await cache.match(cacheKey).catch(() => undefined);
      if (hit) return withCors(hit, headers, request.method);
    }

    const object = await env.TEXLIVE.get(key, { onlyIf: request.headers, range: request.headers });
    if (object === null) {
      headers.set('cache-control', 'public, max-age=300');
      return new Response(null, { status: 404, headers });
    }
    object.writeHttpMetadata(headers);
    headers.set('etag', object.httpEtag);
    if (!headers.has('cache-control')) headers.set('cache-control', 'public, max-age=31536000, immutable');
    // A failed precondition (If-None-Match matched): no body.
    if (!('body' in object) || !object.body) return new Response(null, { status: 304, headers });
    const status = ranged && object.range ? 206 : 200;
    if (status === 206 && object.range && 'offset' in object.range) {
      const end = object.range.offset + (object.range.length ?? object.size - object.range.offset) - 1;
      headers.set('content-range', `bytes ${object.range.offset}-${end}/${object.size}`);
    }
    const manual = headers.get('content-encoding') === 'br';
    const response = new Response(request.method === 'HEAD' ? null : object.body, { status, headers, ...(manual ? { encodeBody: 'manual' } : {}) });
    if (cache && status === 200 && request.method === 'GET') {
      const stored = new Response(response.clone().body, response);
      for (const k of [...stored.headers.keys()]) if (k.startsWith('access-control-') || k === 'vary') stored.headers.delete(k);
      ctx.waitUntil(cache.put(cacheKey, stored).catch(() => undefined));
    }
    return response;
  },
};

/** A cached response with this request's CORS headers. */
function withCors(cached, cors, method) {
  const headers = new Headers(cached.headers);
  for (const [k, v] of cors) headers.set(k, v);
  const manual = headers.get('content-encoding') === 'br';
  return new Response(method === 'HEAD' ? null : cached.body, { status: cached.status, headers, ...(manual ? { encodeBody: 'manual' } : {}) });
}
