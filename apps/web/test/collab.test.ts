import type { SaveState, SyncState } from '@core/application';
import { describe, expect, it } from 'vitest';
import { collabServices, relayUrlsFrom, shareLink } from '../app/composition/collab';
import { inertTransport } from '../app/composition/collab-inert';
import { MemoryStore } from '../app/composition/fakes';
import { driveServices } from '../app/composition/drive';
import { remoteIdFromHash } from '../app/features/collab/links';
import { MAX_NAME_LENGTH, displayName, initials, safeColor } from '../app/features/collab/names';
import { hasChangesNotInDrive } from '../app/features/workspace/unsaved';

describe('relay configuration', () => {
  it('takes ws:// and wss:// base URLs from a comma-separated list, each once, without trailing slashes', () => {
    expect(relayUrlsFrom(' wss://a.example.test/ , ws://127.0.0.1:8788,wss://a.example.test')).toEqual(['wss://a.example.test', 'ws://127.0.0.1:8788']);
  });

  it('leaves out anything that is not a relay URL', () => {
    expect(relayUrlsFrom('https://a.example.test, not a url, ,ftp://x')).toEqual([]);
    expect(relayUrlsFrom(undefined)).toEqual([]);
    expect(relayUrlsFrom('')).toEqual([]);
  });

  it('offers collaboration only with Drive and at least one relay', () => {
    expect(collabServices(true, inertTransport)).toBeNull();
    const withRelay = { ...inertTransport, relayCount: 2 };
    expect(collabServices(false, withRelay)).toBeNull();
    expect(collabServices(true, withRelay)?.relayCount).toBe(2);
  });
});

describe('share links', () => {
  it('put the file id in the fragment', () => {
    expect(shareLink('https://site.example', '1AbC_d-9')).toBe('https://site.example/join#1AbC_d-9');
  });

  it('read back only a Drive file id', () => {
    expect(remoteIdFromHash('#1AbC_d-9')).toBe('1AbC_d-9');
    expect(remoteIdFromHash('1AbC_d-9')).toBe('1AbC_d-9');
    expect(remoteIdFromHash('')).toBeNull();
    expect(remoteIdFromHash('#a/b')).toBeNull();
    expect(remoteIdFromHash('#<script>')).toBeNull();
  });
});

describe('names from other browsers', () => {
  it('drop hidden and direction-changing characters and cut long names', () => {
    expect(displayName('‮Gil‬ Ortega\u0007', '?')).toBe('Gil Ortega');
    expect(Array.from(displayName('x'.repeat(100), '?'))).toHaveLength(MAX_NAME_LENGTH);
    expect(displayName('  ‎ ', 'Someone')).toBe('Someone');
    expect(displayName(null, 'Someone')).toBe('Someone');
  });

  it('give initials, and only plain hex colors', () => {
    expect(initials('Bob Babbage')).toBe('BB');
    expect(initials('cy.young@example.test')).toBe('CY');
    expect(initials('ñandú')).toBe('Ñ');
    expect(safeColor('#1c7ed6')).toBe('#1c7ed6');
    expect(safeColor('red; background: url(x)')).toBe('#868e96');
  });
});

describe('the warning before the tab closes', () => {
  const saved: SaveState = { status: 'saved' };
  const unsaved: SaveState = { status: 'unsaved' };
  const cases: [SaveState, SyncState, boolean][] = [
    [unsaved, { status: 'local-only' }, false],
    [saved, { status: 'local-only' }, false],
    [saved, { status: 'synced', at: 1 }, false],
    [unsaved, { status: 'synced', at: 1 }, true],
    [saved, { status: 'syncing' }, false],
    [saved, { status: 'pending' }, true],
    [saved, { status: 'offline' }, true],
    [saved, { status: 'needs-sign-in' }, true],
    [saved, { status: 'error', reason: 'remote-full', message: '' }, true],
    [saved, { status: 'error', reason: 'remote-gone', message: '' }, false],
  ];
  it.each(cases)('save %o, sync %o: %s', (save, sync, warn) => {
    expect(hasChangesNotInDrive(save, sync)).toBe(warn);
  });
});

describe('which projects are in Drive', () => {
  it('comes from the listing: the store derives remoteId from the link on every save', async () => {
    const store = new MemoryStore();
    const base = { state: new Uint8Array([1]), blobs: new Map(), aux: new Map(), prefetch: [], access: null, compile: { stopOnFirstError: false, draft: false } };
    await store.save({ ...base, meta: { id: 'a', name: 'A', updatedAt: 2, sizeBytes: 1, remoteId: 'stale' }, remote: null });
    await store.save({ ...base, meta: { id: 'b', name: 'B', updatedAt: 1, sizeBytes: 1, remoteId: null }, remote: { remoteId: 'file-b', revision: 'r1', syncedAt: 1, syncedFingerprint: 'f', canEdit: true } });
    expect((await store.list()).map((m) => [m.id, m.remoteId])).toEqual([
      ['a', null],
      ['b', 'file-b'],
    ]);
    // No project is loaded to find out.
    store.load = () => Promise.reject(new Error('loaded'));
    expect([...(await driveServices(store).linkedProjects())]).toEqual(['b']);
  });
});
