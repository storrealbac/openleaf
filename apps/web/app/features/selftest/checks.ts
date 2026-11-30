import type { App, CompileState, CompilerPort } from '@core/application';
import { createWebCrypto } from '@lib/crypto-web';
import { createIndexedDbStore } from '@lib/storage-local';

export type CheckId = 'webassembly' | 'storage' | 'crypto' | 'packageServer' | 'engineDownload' | 'compile' | 'relay' | 'google';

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

/**
 * The checks `/selftest` runs in the visitor's browser. `app` stores projects in
 * memory (composition/selftest.ts), so the visitor's projects are never touched;
 * the storage check uses its own throwaway database.
 */
export function browserChecks({ app, compiler, assetsBaseUrl }: { app: App; compiler: CompilerPort; assetsBaseUrl: string }): Check[] {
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
        await store.save({ meta: { id, name: 'check', updatedAt: Date.now(), sizeBytes: 3, remoteId: null }, state, blobs: new Map(), aux: new Map(), prefetch: [], remote: null, access: null });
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
    { id: 'relay', notConfigured: true },
    { id: 'google', notConfigured: true },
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
