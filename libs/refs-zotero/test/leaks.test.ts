import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIM_FIXTURE } from '../testing/simulator';
import { databaseNames, dumpDatabase } from './databases';
import { createZoteroHarness } from './harness';

// The key is a credential: after any failure of any call it must be in no thrown error and no
// console output; after forget(), nowhere on the device. (Plan M4c, Review Focus 1; Task 2, Step 3.)

const CONSOLE = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function texts(error: unknown): string[] {
  const out: string[] = [String(error)];
  if (error instanceof Error) {
    out.push(error.message, error.stack ?? '', String(error.cause ?? ''));
    out.push(JSON.stringify(error, Object.getOwnPropertyNames(error)));
    for (const name of Object.getOwnPropertyNames(error)) out.push(String((error as unknown as Record<string, unknown>)[name]));
  }
  return out;
}

describe('the key never leaks', () => {
  it('is in no error and no console output, whatever fails', async () => {
    const consoleText: string[] = [];
    for (const m of CONSOLE) vi.spyOn(console, m).mockImplementation((...args: unknown[]) => void consoleText.push(args.map((a) => (a instanceof Error ? texts(a).join(' ') : String(a))).join(' ')));
    const h = createZoteroHarness({ userItems: 250 });
    const good = h.keys.good;
    const errors: unknown[] = [];
    const fail = async (p: Promise<unknown>): Promise<void> => {
      try {
        await p;
        errors.push(new Error('did not fail'));
      } catch (e) {
        errors.push(e);
      }
    };
    // Connecting: a wrong key, a dropped connection, a server that echoes the key in its answer.
    await fail(h.source.connect(h.keys.wrong, { remember: true }));
    h.script.drop();
    await fail(h.source.connect(good, { remember: true }));
    h.script.fail(500, 1, `internal error for key ${good}`);
    await fail(h.source.connect(good, { remember: true }));
    h.script.fail(403, 1, `Key '${good}' not valid`);
    await fail(h.source.connect(good, { remember: true }));
    h.script.fail(400, 1, `bad request ${good}`);
    await fail(h.source.connect(good, { remember: true }));
    await h.source.connect(good, { remember: true });
    // Every other call, failing every way.
    h.script.fail(500, 1, `oops ${good}`);
    await fail(h.source.libraries());
    h.script.fail(404, 1, `no ${good}`);
    await fail(h.source.collections(h.libraries.user));
    await fail(h.source.collections(h.libraries.forbidden));
    await fail(h.source.collections(h.libraries.missing));
    await fail(h.source.collections('not-an-id'));
    await fail(h.source.export(h.refs.forbidden()));
    await fail(h.source.export(h.refs.missingGroup()));
    // A wait longer than the adapter sits out (on its own source: the wait holds for that source).
    const busy = h.make();
    await busy.connect(good, { remember: false });
    h.script.wait(429, 600);
    await fail(busy.export(h.refs.library()));
    h.script.drop();
    await fail(h.source.export(h.refs.library()));
    const ac = new AbortController();
    const p = h.source.export(h.refs.library(), { signal: ac.signal });
    ac.abort();
    await fail(p);
    h.script.deleteCollection();
    await fail(h.source.export(h.refs.collection()));
    // A remembered key that the service now refuses.
    h.script.revokeGoodKey();
    const reloaded = h.make();
    await reloaded.restore();
    await fail(h.source.export(h.refs.library()));
    expect(errors).toHaveLength(17);
    for (const e of errors) {
      for (const t of texts(e)) {
        expect(t).not.toContain(good);
        expect(t).not.toContain(h.keys.wrong);
      }
    }
    for (const t of consoleText) {
      expect(t).not.toContain(good);
      expect(t).not.toContain(h.keys.wrong);
    }
  });

  it('is never put in a URL, and sent only in Zotero-API-Key', async () => {
    const h = createZoteroHarness({ userItems: 150 });
    await h.connected();
    await h.source.libraries();
    await h.source.collections(h.libraries.user);
    await h.source.export(h.refs.library());
    for (const r of h.requests()) {
      expect(r.query).not.toContain(h.keys.good);
      expect(r.path).not.toContain(h.keys.good);
      expect(r.key).toBe(h.keys.good);
    }
  });

  it('is on the device only as the one remembered record, and nowhere after forget', async () => {
    const h = createZoteroHarness();
    await h.source.connect(h.keys.good, { remember: true });
    await h.source.libraries();
    await h.source.export(h.refs.library());
    expect(await dumpDatabase(h.dbName)).toEqual([{ key: h.keys.good, id: expect.any(String) }]);
    const stored = async (): Promise<string> => {
      const all: unknown[] = [];
      for (const name of await databaseNames()) all.push(...(await dumpDatabase(name)));
      let storage = '';
      for (let i = 0; i < localStorage.length; i++) storage += `${localStorage.key(i)}=${localStorage.getItem(localStorage.key(i) ?? '')}`;
      for (let i = 0; i < sessionStorage.length; i++) storage += `${sessionStorage.key(i)}=${sessionStorage.getItem(sessionStorage.key(i) ?? '')}`;
      return JSON.stringify(all) + storage + document.cookie;
    };
    expect((await stored()).split(h.keys.good)).toHaveLength(2);
    await h.source.forget();
    expect(await stored()).not.toContain(h.keys.good);
  });

  it('a page that reads the account sees no key in it', async () => {
    const h = createZoteroHarness();
    const account = await h.source.connect(SIM_FIXTURE.keys.good, { remember: false });
    expect(JSON.stringify(account)).not.toContain(SIM_FIXTURE.keys.good);
    expect(JSON.stringify(h.source.account())).not.toContain(SIM_FIXTURE.keys.good);
  });
});
