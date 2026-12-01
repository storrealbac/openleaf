# @app/relay: the relay on Cloudflare Workers

A Worker and one Durable Object class (`Room`, one object per room id). It forwards opaque
binary frames between the browsers in a room and stores nothing. The room rules live in
`@core/relay-core`; `apps/relay-node` runs the same rules on Node.

| Request | Answer |
|---|---|
| any request, while `ALLOWED_ORIGINS` is missing, empty or has a wrong entry | `500 relay misconfigured: ALLOWED_ORIGINS ...` |
| `GET /health` | `200 ok` |
| `GET /r/<roomId>` with a WebSocket upgrade, allowed `Origin` | joins the room |
| room id not 22 to 64 characters of `A-Z a-z 0-9 - _` | `400` |
| `Origin` not in `ALLOWED_ORIGINS` (or missing) | `403` |
| no upgrade | `426` |
| any other path | `404` |

`ALLOWED_ORIGINS` (the `vars` of `wrangler.jsonc`) is required and has no default in the code.
Each comma-separated entry is a bare origin as a browser sends it (`https://openleaf.seba.zip`:
lower case, no path, no trailing slash) or `*`. Without a valid value the Worker reaches no
room, answers every request with the 500 above, `/health` included, so a deploy's health check
fails, and logs that line once with `console.error`. The development file lists the three
`http://localhost` origins for `wrangler dev` and the tests; the release file
(`infra/release/proposed/relay.wrangler.jsonc`) lists the site only.

Inside a room: binary frames only, at most 262,144 bytes and 50 per second per socket, 32
sockets per room and 8 per address. A refused join or a broken rule closes the socket with
4001 (room full), 4002 (too large), 4003 (rate), 4004 (address) or 1003 (text other than
the heartbeat). The text `ping` is answered `pong` by the runtime's automatic response.

A socket whose network vanished without a close stays open here until Cloudflare notices. So that
it does not hold a place, each join first closes (1001) the sockets that gave no sign of life for
5 minutes: no frame, no `ping` answered, and joined longer ago than that. A client that is in fact
alive takes 1001 as a lost connection and connects again.

## How it stays cheap and stores nothing

- No storage call, no `console` call (except the one line above about a wrong
  `ALLOWED_ORIGINS`, which holds no room id or address), Workers Logs and traces off (`observability` in
  `wrangler.jsonc`). The class is SQLite-backed only because the Free plan offers no other
  kind; the database stays empty.
- Each socket's id, address, join time and recent message times are in its attachment; the peer list
  is rebuilt from `ctx.getWebSockets()` on every event. An idle room can hibernate and loses
  nothing that matters.
- The heartbeat never wakes the object (`setWebSocketAutoResponse`). Silent sockets are looked for
  only when a join has woken it anyway (`getWebSocketAutoResponseTimestamp`): no alarm, no timer.
- Cloudflare itself still sees request URLs, which contain the room id, in its own request
  analytics. The room id is not the room key, and frames are encrypted by the client.

Docs this relies on (read 2026-11-29):
- https://developers.cloudflare.com/durable-objects/best-practices/websockets/
- https://developers.cloudflare.com/durable-objects/api/state/
- https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/
- https://developers.cloudflare.com/durable-objects/platform/pricing/
- https://developers.cloudflare.com/workers/testing/vitest-integration/

## Run locally

```sh
bun install                           # trustedDependencies in package.json allows the workerd build
cd apps/relay
bun run test                          # tests in the Workers runtime (Miniflare); no network
bun run typecheck
bun run dev                           # wrangler dev on http://localhost:8787
```

`bun run types` (in `apps/relay`) regenerates `src/worker-configuration.d.ts` after a change
to `wrangler.jsonc`. Wrangler's usage data is off (`send_metrics: false` and
`WRANGLER_SEND_METRICS=false` in every script).

## Deploy and read usage (for the owner of the Cloudflare account; NOT RUN)

None of these commands has been run from this repository. They need your Cloudflare account.

```sh
cd apps/relay
bun x wrangler login
# Set the deployed site's origin(s), comma-separated:
bun x wrangler deploy --var ALLOWED_ORIGINS:https://<your-site>
# Note the printed URL, for example https://openleaf-relay.<your-subdomain>.workers.dev.
curl https://openleaf-relay.<your-subdomain>.workers.dev/health    # expect: ok
```

Usage: the dashboard (Workers & Pages, `openleaf-relay`, Metrics, Durable Objects:
requests, WebSocket messages, duration), or the GraphQL Analytics API with a token that has
Account Analytics Read:

```sh
curl -s https://api.cloudflare.com/client/v4/graphql \
  -H "Authorization: Bearer $CF_API_TOKEN" -H 'Content-Type: application/json' \
  -d '{"query":"{ viewer { accounts(filter:{accountTag:\"<ACCOUNT_ID>\"}) { durableObjectsInvocationsAdaptiveGroups(limit:100, filter:{date_geq:\"<YYYY-MM-DD>\"}) { sum { requests } dimensions { datetimeHour } } } } }"}'
```

To remove it: `bun x wrangler delete`.
