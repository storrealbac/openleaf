// ALLOWED_ORIGINS is the Worker's one setting. These tests call the Worker's own fetch with
// an environment the test chooses, and a room namespace that records every call, so a
// request that would reach a room shows up as a call.
import { exports } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { RELAY_HOST, RELAY_ORIGIN } from './worker-relay';

const SITE = 'https://openleaf.seba.zip';
const ROOM_ID = 'config-test-room-0000000000';

interface Recorded { env: Env; rooms: string[] }

/** An environment with the given ALLOWED_ORIGINS (absent when undefined) and a recording ROOM. */
function environment(allowedOrigins: string | undefined): Recorded {
  const rooms: string[] = [];
  const ROOM = {
    getByName(name: string) {
      rooms.push(name);
      return { fetch: async () => new Response('reached the room') };
    },
  };
  const env = (allowedOrigins === undefined ? { ROOM } : { ROOM, ALLOWED_ORIGINS: allowedOrigins }) as unknown as Env;
  return { env, rooms };
}

function request(path: string, origin = SITE): Request {
  return new Request(`http://${RELAY_HOST}${path}`, { headers: { Origin: origin, Upgrade: 'websocket' } });
}

async function call(env: Env, path: string, origin?: string): Promise<{ status: number; body: string }> {
  const response = await worker.fetch(request(path, origin) as Parameters<typeof worker.fetch>[0], env);
  return { status: response.status, body: await response.text() };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Worker configuration', () => {
  it.each([
    ['missing', undefined, /ALLOWED_ORIGINS is not set/],
    ['empty', '', /ALLOWED_ORIGINS is empty/],
    ['only blanks', ' , ', /ALLOWED_ORIGINS entry 1 is blank/],
    ['a blank entry', `${SITE},,http://localhost:5200`, /ALLOWED_ORIGINS entry 2 is blank/],
    ['a trailing slash', `${SITE}/`, /ALLOWED_ORIGINS entry 1 "https:\/\/openleaf.seba.zip\/" is not a bare origin/],
    ['a path', `${SITE}/app`, /ALLOWED_ORIGINS entry 1 .* is not a bare origin/],
  ])('answers every request with 500 naming ALLOWED_ORIGINS when it is %s, and reaches no room', async (_case, value, message) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The files share one runtime (vitest.config.ts): start from no recorded call.
    logged.mockClear();
    const { env, rooms } = environment(value);

    const health = await call(env, '/health');
    const room = await call(env, `/r/${ROOM_ID}`);
    const other = await call(env, '/');

    for (const answer of [health, room, other]) {
      expect(answer.status).toBe(500);
      expect(answer.body).toMatch(message);
    }
    expect(rooms).toEqual([]);
    // Logged once for this configuration, not once per request.
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0]?.[0])).toMatch(message);
  });

  it('with the release value, sends the site to its room and refuses a local build', async () => {
    const { env, rooms } = environment(SITE);
    expect(await call(env, '/health')).toEqual({ status: 200, body: 'ok' });
    expect(await call(env, `/r/${ROOM_ID}`)).toEqual({ status: 200, body: 'reached the room' });
    expect(rooms).toEqual([ROOM_ID]);
    expect((await call(env, `/r/${ROOM_ID}`, RELAY_ORIGIN)).status).toBe(403);
    expect(rooms).toEqual([ROOM_ID]);
  });

  it('with the development file (wrangler.jsonc), answers /health and refuses an origin it does not list', async () => {
    const health = await exports.default.fetch(`http://${RELAY_HOST}/health`);
    expect(health.status).toBe(200);
    expect(await health.text()).toBe('ok');
    const refused = await exports.default.fetch(`http://${RELAY_HOST}/r/${ROOM_ID}`, { headers: { Origin: SITE, Upgrade: 'websocket' } });
    expect(refused.status).toBe(403);
    await refused.body?.cancel();
  });
});
