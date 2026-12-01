import type { App, CompileState, CompilerPort } from '@core/application';
import { toBase64url } from '@core/domain';
import { createWebCrypto, isCollabCryptoAvailable } from '@lib/crypto-web';
import { createIndexedDbStore } from '@lib/storage-local';
import { ConfigError, type RelaySetting } from '../../config';

export type CheckId = 'webassembly' | 'storage' | 'crypto' | 'packageServer' | 'engineDownload' | 'compile' | 'collabCrypto' | 'relay' | 'google';

export interface CheckOutcome {
  ok: boolean;
  /** Plain technical detail (not translated): sizes, versions, error messages. */
  details?: string;
}

export interface Check {
  id: CheckId;
  /** Not part of this version: shown as "not configured", never run. */
  notConfigured?: boolean;
  /** Skipped when any of these failed. */
  needs?: readonly CheckId[];
  run?(): Promise<CheckOutcome>;
}

/** A tiny valid WebAssembly module: the 8-byte header. */
const WASM_HEADER = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

const HELLO = String.raw`\documentclass{article}
\begin{document}
Browser self-test: hello world.
\end{document}
`;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function waitForDone(subscribe: (l: (s: CompileState) => void) => () => void, timeoutMs: number): Promise<Extract<CompileState, { status: 'done' }>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`no result after ${timeoutMs / 1000} s`));
    }, timeoutMs);
    const off = subscribe((s) => {
      if (s.status !== 'done') return;
      clearTimeout(timer);
      off();
      resolve(s);
    });
  });
}

/** What this build is set up with, for the collaboration and Google rows. */
export interface SelftestConfig {
  /** The relays the page's rooms use (VITE_RELAY_URLS, or an end-to-end page's own), or why they are not valid. */
  relays: RelaySetting;
  /** Which Google settings are set; their values are never shown. */
  google: { clientId: boolean; apiKey: boolean; appId: boolean };
}

const RELAY_TIMEOUT_MS = 10_000;
const RESEND_MS = 500;

/**
 * Opens two sockets to a new random room on one relay and passes one frame from
 * the first to the second. Resolves with the time it took; rejects with what went
 * wrong. Both sockets are closed in every case. Nothing readable is sent: the
 * frame is random bytes, and the room is used once.
 */
export function relayRoundTrip(base: string, timeoutMs = RELAY_TIMEOUT_MS): Promise<number> {
  const room = toBase64url(crypto.getRandomValues(new Uint8Array(24)));
  const url = `${base.replace(/\/+$/, '')}/r/${room}`;
  const payload = crypto.getRandomValues(new Uint8Array(32));
  const started = performance.now();
  return new Promise((resolve, reject) => {
    let settled = false;
    let opened = 0;
    let resend: ReturnType<typeof setInterval> | null = null;
    const sockets: WebSocket[] = [];
    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (resend !== null) clearInterval(resend);
      for (const s of sockets) {
        try {
          s.close();
        } catch {
          // Already closed.
        }
      }
      if (error) reject(error);
      else resolve(performance.now() - started);
    };
    const timer = setTimeout(() => finish(new Error(`no frame within ${timeoutMs / 1000} s`)), timeoutMs);
    try {
      for (let i = 0; i < 2; i++) {
        const socket = new WebSocket(url);
        socket.binaryType = 'arraybuffer';
        sockets.push(socket);
      }
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    const [sender, receiver] = sockets as [WebSocket, WebSocket];
    const send = () => {
      if (sender.readyState === WebSocket.OPEN) sender.send(payload);
    };
    for (const socket of sockets) {
      socket.onopen = () => {
        opened++;
        if (opened < 2) return;
        // Sent again until it arrives: the relay may still be adding the second socket to the room.
        send();
        resend = setInterval(send, RESEND_MS);
      };
      socket.onerror = () => finish(new Error('could not connect'));
      socket.onclose = (event) => finish(new Error(`closed by the relay (code ${event.code})`));
    }
    receiver.onmessage = (event) => {
      const data: unknown = event.data;
      if (!(data instanceof ArrayBuffer)) return;
      const got = new Uint8Array(data);
      if (got.length === payload.length && got.every((b, i) => b === payload[i])) finish(null);
    };
  });
}

/**
 * The relay row. Absent: "not configured", as before. A ConfigError: the row fails with the error,
 * and no relay is contacted, not even the list's valid entries. Otherwise a round trip through each.
 */
export function relayCheck(relays: RelaySetting, roundTrip: (relay: string) => Promise<number> = relayRoundTrip): Check {
  if (relays instanceof ConfigError) return { id: 'relay', run: () => Promise.resolve({ ok: false, details: String(relays) }) };
  if (relays.kind === 'absent') return { id: 'relay', notConfigured: true };
  const urls = relays.urls;
  return {
    id: 'relay',
    async run() {
      const results = await Promise.all(
        urls.map((relay) =>
          roundTrip(relay).then(
            (ms) => ({ ok: true, text: `${relay}: ${Math.round(ms)} ms` }),
            (error: unknown) => ({ ok: false, text: `${relay}: ${message(error)}` }),
          ),
        ),
      );
      return { ok: results.every((r) => r.ok), details: results.map((r) => r.text).join('; ') };
    },
  };
}

/**
 * The checks `/selftest` runs in the visitor's browser. `app` stores projects in
 * memory (composition/selftest.ts), so the visitor's projects are never touched;
 * the storage check uses its own throwaway database.
 */
export function browserChecks({
  app,
  compiler,
  assetsBaseUrl,
  config = { relays: { kind: 'absent' }, google: { clientId: false, apiKey: false, appId: false } },
}: {
  app: App;
  compiler: CompilerPort;
  /** A ConfigError fails the TeX files' row with it, and nothing is fetched. */
  assetsBaseUrl: string | ConfigError;
  config?: SelftestConfig;
}): Check[] {
  return [
    {
      id: 'webassembly',
      async run() {
        if (typeof WebAssembly !== 'object') return { ok: false, details: 'WebAssembly is not available' };
        const ok = WebAssembly.validate(WASM_HEADER);
        return { ok, details: ok ? undefined : 'WebAssembly.validate failed' };
      },
    },
    {
      id: 'storage',
      async run() {
        const store = createIndexedDbStore('browser-check');
        const id = `check-${Date.now()}`;
        const state = new Uint8Array([1, 2, 3]);
        await store.save({ meta: { id, name: 'check', updatedAt: Date.now(), sizeBytes: 3, remoteId: null }, state, blobs: new Map(), aux: new Map(), prefetch: [], remote: null, access: null, compile: { stopOnFirstError: false, draft: false } });
        const back = await store.load(id);
        await store.remove(id);
        const ok = back !== null && back.state.length === 3 && back.state[2] === 3;
        let quota = '';
        try {
          const estimate = await navigator.storage?.estimate?.();
          if (estimate?.quota) quota = `quota ${Math.round(estimate.quota / 1e6)} MB, used ${Math.round((estimate.usage ?? 0) / 1e6)} MB`;
        } catch {
          // Not every browser reports an estimate.
        }
        return { ok, details: quota || undefined };
      },
    },
    {
      id: 'crypto',
      async run() {
        const hex = await createWebCrypto().sha256Hex(new TextEncoder().encode('abc'));
        const ok = hex === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
        return { ok, details: ok ? 'SHA-256' : `unexpected digest ${hex}` };
      },
    },
    {
      id: 'packageServer',
      async run() {
        if (assetsBaseUrl instanceof ConfigError) return { ok: false, details: String(assetsBaseUrl) };
        const base = new URL(assetsBaseUrl, location.href);
        const started = performance.now();
        const res = await fetch(new URL('manifest.json', base), { cache: 'no-cache' });
        if (!res.ok) return { ok: false, details: `${base.origin}: HTTP ${res.status}` };
        const manifest = (await res.json()) as { version?: string; texmf?: string };
        return { ok: typeof manifest.version === 'string', details: `${base.origin} ${manifest.version ?? '?'} (${Math.round(performance.now() - started)} ms)` };
      },
    },
    {
      id: 'engineDownload',
      needs: ['webassembly', 'packageServer'],
      async run() {
        let loaded = 0;
        await compiler.warmUp((p) => {
          loaded = p.loadedBytes;
        });
        return { ok: true, details: loaded > 0 ? `${(loaded / 1e6).toFixed(1)} MB` : 'from the browser cache' };
      },
    },
    {
      id: 'compile',
      needs: ['engineDownload'],
      async run() {
        const id = await app.createProject('Browser check');
        const session = await app.openProject(id);
        try {
          session.document.createText('main.tex', HELLO);
          session.setAutoCompile(false);
          const done = waitForDone((l) => session.onCompileState(l), 120_000);
          session.compileNow();
          const result = await done;
          const pdfOk = result.pdf !== null && new TextDecoder().decode(result.pdf.slice(0, 5)) === '%PDF-';
          return {
            ok: result.outcome === 'ok' && pdfOk,
            details: result.outcome === 'ok' ? `${result.passes} pass(es), ${Math.round(result.ms)} ms, ${result.pdf?.length ?? 0} bytes` : `${result.outcome}: ${result.diagnostics[0]?.message ?? result.log.slice(-200)}`,
          };
        } finally {
          await session.close();
          await app.removeProject(id);
        }
      },
    },
    {
      id: 'collabCrypto',
      async run() {
        const ok = await isCollabCryptoAvailable();
        return { ok, details: ok ? 'AES-256-GCM, Ed25519' : 'AES-GCM or Ed25519 is missing: live editing is off in this browser' };
      },
    },
    relayCheck(config.relays),
    config.google.clientId
      ? {
          id: 'google',
          async run() {
            // Nothing is asked of Google here: the page only says what this build is set up with.
            const picker = config.google.apiKey && config.google.appId ? 'set' : `missing ${[config.google.apiKey ? null : 'API key', config.google.appId ? null : 'app id'].filter(Boolean).join(' and ')}`;
            return { ok: true, details: `client id set; Picker (approving files shared with you): ${picker}` };
          },
        }
      : { id: 'google', notConfigured: true },
  ];
}

export type CheckStatus = 'pending' | 'running' | 'pass' | 'fail' | 'notConfigured' | 'skipped';
export interface CheckRow {
  id: CheckId;
  status: CheckStatus;
  ms: number | null;
  details: string | null;
}

export function initialRows(checks: readonly Check[]): CheckRow[] {
  return checks.map((c) => ({ id: c.id, status: c.notConfigured ? 'notConfigured' : 'pending', ms: null, details: null }));
}

/** Runs the checks in order, reporting every row change. */
export async function runChecks(checks: readonly Check[], onRows: (rows: CheckRow[]) => void): Promise<CheckRow[]> {
  let rows = initialRows(checks);
  const set = (id: CheckId, patch: Partial<CheckRow>) => {
    rows = rows.map((r) => (r.id === id ? { ...r, ...patch } : r));
    onRows(rows);
  };
  onRows(rows);
  const failed = new Set<CheckId>();
  for (const check of checks) {
    if (check.notConfigured || !check.run) continue;
    if (check.needs?.some((n) => failed.has(n))) {
      failed.add(check.id);
      set(check.id, { status: 'skipped' });
      continue;
    }
    set(check.id, { status: 'running' });
    const started = performance.now();
    try {
      const outcome = await check.run();
      if (!outcome.ok) failed.add(check.id);
      set(check.id, { status: outcome.ok ? 'pass' : 'fail', ms: performance.now() - started, details: outcome.details ?? null });
    } catch (error) {
      failed.add(check.id);
      set(check.id, { status: 'fail', ms: performance.now() - started, details: message(error) });
    }
  }
  return rows;
}
