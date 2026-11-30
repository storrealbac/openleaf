import { describe, expect, it } from 'vitest';
import { parseOpenWithState } from '../src/index';

// What Google Drive's "Open with" puts on the app's Open URL:
// ?state={"ids":["…"],"action":"open","userId":"…","resourceKeys":{…}}, URL-encoded.
// https://developers.google.com/workspace/drive/api/guides/integrate-open
const q = (state: unknown, extra = ''): string => `?state=${encodeURIComponent(typeof state === 'string' ? state : JSON.stringify(state))}${extra}`;

describe('parseOpenWithState', () => {
  it('reads the file id and the user id of an "open" action, with or without the leading ?', () => {
    const state = { ids: ['1AbC-d_9'], action: 'open', userId: '1234567890' };
    expect(parseOpenWithState(q(state))).toEqual({ fileId: '1AbC-d_9', userId: '1234567890' });
    expect(parseOpenWithState(q(state).slice(1))).toEqual({ fileId: '1AbC-d_9', userId: '1234567890' });
    expect(parseOpenWithState(`?foo=1&${q(state).slice(1)}&bar=2`)).toEqual({ fileId: '1AbC-d_9', userId: '1234567890' });
    expect(parseOpenWithState(q({ ids: ['x1'], action: 'open', resourceKeys: { x1: 'k' } }))).toEqual({ fileId: 'x1', userId: null });
  });

  it('opens the first of several selected files', () => {
    expect(parseOpenWithState(q({ ids: ['a1', 'b2'], action: 'open' }))).toEqual({ fileId: 'a1', userId: null });
  });

  it('answers null for anything else: no state, not JSON, another action, no ids, a Google Docs export, a bad id', () => {
    const bad: string[] = [
      '',
      '?',
      '?id=abc',
      '?state=',
      q('not json'),
      q('[1,2]'),
      q('null'),
      q({ ids: ['a1'], action: 'create' }),
      q({ ids: ['a1'] }),
      q({ action: 'open' }),
      q({ ids: [], action: 'open' }),
      q({ ids: 'a1', action: 'open' }),
      q({ ids: [7], action: 'open' }),
      q({ ids: ['a/b'], action: 'open' }),
      q({ ids: ['../x'], action: 'open' }),
      q({ ids: ['x'.repeat(300)], action: 'open' }),
      q({ exportIds: ['a1'], action: 'open' }),
      q({ ids: ['a1'], action: 'open', userId: 5 }),
    ];
    for (const search of bad) expect(parseOpenWithState(search), search).toBeNull();
  });

  it('never throws on malformed percent-encoding', () => {
    expect(() => parseOpenWithState('?state=%E0%A4%A')).not.toThrow();
    expect(parseOpenWithState('?state=%E0%A4%A')).toBeNull();
  });
});
