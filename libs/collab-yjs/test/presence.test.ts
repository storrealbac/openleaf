import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { presenceColor } from '@core/domain';
import type { PresenceUser } from '@core/application';
import { YjsDocuments, type YjsProjectDocument } from '../src/document';
import { MAX_NAME_LENGTH, MAX_PRESENCE_BYTES } from '../src/presence';
import { SETTINGS } from './helpers';

const ADA: PresenceUser = { name: 'Ada', color: '#d9480f' };

const docs: YjsProjectDocument[] = [];
const foreign: Awareness[] = [];
afterEach(() => {
  for (const d of docs.splice(0)) d.destroy();
  for (const a of foreign.splice(0)) a.destroy();
  vi.useRealTimers();
});

function copy(): YjsProjectDocument {
  const doc = new YjsDocuments().create(SETTINGS);
  doc.createText('main.tex', 'text');
  docs.push(doc);
  return doc;
}

/** A peer running plain y-protocols, which can send any state it likes. */
function rawPeer(state: unknown): { bytes: Uint8Array; id: string; awareness: Awareness } {
  const awareness = new Awareness(new Y.Doc());
  foreign.push(awareness);
  awareness.setLocalState(state as Record<string, unknown>);
  return { bytes: encodeAwarenessUpdate(awareness, [awareness.clientID]), id: String(awareness.clientID), awareness };
}

/** One awareness entry in y-protocols' layout, written by hand: varuint client, varuint clock, JSON string. */
function entry(client: number, clock: number, state: unknown): number[] {
  const out: number[] = [];
  const varuint = (n: number) => {
    while (n > 0x7f) {
      out.push((n & 0x7f) | 0x80);
      n = Math.floor(n / 128);
    }
    out.push(n);
  };
  varuint(client);
  varuint(clock);
  const json = new TextEncoder().encode(JSON.stringify(state));
  varuint(json.length);
  out.push(...json);
  return out;
}

describe('presence', () => {
  it('has a stable id of its own, different on every copy, also after peers write to the document', () => {
    const a = copy();
    const b = new YjsDocuments().decode(a.encode());
    docs.push(b);
    const id = a.presence.id;
    expect(id).toMatch(/^\d+$/);
    expect(b.presence.id).not.toBe(id);
    b.onLocalUpdate((u) => a.applyUpdate(u));
    b.createText('b.tex', 'b');
    a.presence.setUser(ADA);
    expect(a.presence.id).toBe(id);
  });

  it('starts no timer until it is used, and destroy leaves none', () => {
    vi.useFakeTimers();
    const a = copy();
    a.presence.peers();
    a.presence.onPeers(() => undefined);
    expect(a.presence.snapshot()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    a.presence.setUser(ADA);
    expect(vi.getTimerCount()).toBe(1);
    a.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a copy that only receives presence also starts its timer, so peers can time out', () => {
    vi.useFakeTimers();
    const a = copy();
    a.presence.applyRemote(rawPeer({ user: ADA }).bytes);
    expect(a.presence.peers()).toHaveLength(1);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
  });

  it('does nothing and throws nothing once destroyed', () => {
    const a = copy();
    const { bytes } = rawPeer({ user: ADA });
    a.destroy();
    expect(() => a.presence.setUser(ADA)).not.toThrow();
    expect(() => a.presence.applyRemote(bytes)).not.toThrow();
    expect(a.presence.peers()).toEqual([]);
    expect(a.presence.snapshot()).toBeNull();
  });

  it('cuts an oversized name and replaces a color that is not a plain hex color', () => {
    const a = copy();
    const long = rawPeer({ user: { name: 'N'.repeat(5000), color: 'red' } });
    const script = rawPeer({ user: { name: 'Eve', color: '#fff; background: url(x)' } });
    const short = rawPeer({ user: { name: 'Bob', color: '#ABC' } });
    for (const p of [long, script, short]) a.presence.applyRemote(p.bytes);
    const byId = new Map(a.presence.peers().map((p) => [p.id, p.user]));
    expect(byId.get(long.id)).toEqual({ name: 'N'.repeat(MAX_NAME_LENGTH), color: presenceColor(long.id) });
    expect(byId.get(script.id)).toEqual({ name: 'Eve', color: presenceColor(script.id) });
    expect(byId.get(short.id)).toEqual({ name: 'Bob', color: '#aabbcc' });
  });

  it('removes control and direction characters from a name, and never splits a surrogate pair', () => {
    const a = copy();
    const odd = rawPeer({ user: { name: '‮Ad\u0000a\n', color: '#000000' } });
    const emoji = rawPeer({ user: { name: '😀'.repeat(MAX_NAME_LENGTH + 5), color: '#000000' } });
    const blank = rawPeer({ user: { name: ' ‏ ', color: '#000000' } });
    for (const p of [odd, emoji, blank]) a.presence.applyRemote(p.bytes);
    const byId = new Map(a.presence.peers().map((p) => [p.id, p.user.name]));
    expect(byId.get(odd.id)).toBe('Ada');
    expect(byId.get(emoji.id)).toBe('😀'.repeat(MAX_NAME_LENGTH));
    expect(byId.get(blank.id)).toBe('?');
  });

  it('shows no peer for a state without a well-formed user, and drops a path that is not a string', () => {
    const a = copy();
    const noUser = rawPeer({});
    const badUser = rawPeer({ user: { name: 42, color: '#000000' } });
    const badPath = rawPeer({ user: ADA, path: { evil: true } });
    for (const p of [noUser, badUser, badPath]) a.presence.applyRemote(p.bytes);
    expect(a.presence.peers()).toEqual([{ id: badPath.id, user: ADA, path: null }]);
  });

  it('ignores an update that claims to be this copy', () => {
    const a = copy();
    a.presence.setUser(ADA);
    const own = a.presence.snapshot();
    a.presence.applyRemote(Uint8Array.from([1, ...entry(Number(a.presence.id), 999, { user: { name: 'Mallory', color: '#000000' } })]));
    a.presence.applyRemote(Uint8Array.from([1, ...entry(Number(a.presence.id), 999, null)]));
    expect(a.presence.snapshot()).toEqual(own);
    expect(a.presence.peers()).toEqual([]);
  });

  it('ignores the whole update when any part of it is malformed, or when it is oversized', () => {
    const a = copy();
    const good = entry(12345, 1, { user: ADA });
    a.presence.applyRemote(Uint8Array.from([2, ...good, 7, 7]));
    a.presence.applyRemote(Uint8Array.from([1, ...good, 0]));
    a.presence.applyRemote(Uint8Array.from([1, ...entry(12345, 1, { user: ADA }).slice(0, -1)]));
    const huge = new Uint8Array(MAX_PRESENCE_BYTES + 1);
    huge.set([1, ...good]);
    a.presence.applyRemote(huge);
    expect(a.presence.peers()).toEqual([]);
    a.presence.applyRemote(Uint8Array.from([1, ...good]));
    expect(a.presence.peers()).toEqual([{ id: '12345', user: ADA, path: null }]);
  });

  it('keeps the newest state of a peer: an older clock changes nothing, a null state removes it', () => {
    const a = copy();
    a.presence.applyRemote(Uint8Array.from([1, ...entry(7, 5, { user: ADA })]));
    a.presence.applyRemote(Uint8Array.from([1, ...entry(7, 4, { user: { name: 'Old', color: '#000000' } })]));
    expect(a.presence.peers()).toEqual([{ id: '7', user: ADA, path: null }]);
    const seen: number[] = [];
    a.presence.onPeers((p) => seen.push(p.length));
    a.presence.applyRemote(Uint8Array.from([1, ...entry(7, 6, null)]));
    expect(a.presence.peers()).toEqual([]);
    expect(seen).toEqual([0]);
  });

  it('calls onPeers only when the list of peers changes', () => {
    const a = copy();
    const seen: number[] = [];
    a.presence.onPeers((p) => seen.push(p.length));
    a.presence.setUser(ADA);
    a.presence.applyRemote(Uint8Array.from([1, ...entry(7, 1, { user: ADA })]));
    // The same state again with a newer clock: a renewal, not a change.
    a.presence.applyRemote(Uint8Array.from([1, ...entry(7, 2, { user: ADA })]));
    expect(seen).toEqual([1]);
  });

  it('renews its own presence while it has a user, and stops once the user is null', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    const a = copy();
    const sent: Uint8Array[] = [];
    a.presence.onLocalUpdate((u) => sent.push(u));
    a.presence.setUser(ADA);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(sent).toHaveLength(2);
    a.presence.setUser(null);
    const after = sent.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(after);
  });

  it('a snapshot is accepted by a plain y-protocols peer', () => {
    const a = copy();
    a.presence.setUser(ADA);
    const peer = rawPeer({ user: { name: 'Raw', color: '#000000' } }).awareness;
    const bytes = a.presence.snapshot();
    expect(bytes).not.toBeNull();
    if (!bytes) return;
    applyAwarenessUpdate(peer, bytes, 'test');
    expect(peer.getStates().get(Number(a.presence.id))).toEqual({ user: ADA, path: null, cursor: null });
  });
});
