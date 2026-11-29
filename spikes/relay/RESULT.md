# Spike: relay
**Verdict:** GO, with four design changes (listed under "What surprised us"). Two items are still estimates and need a deployed run (see "Steps only the user can do"): whether Cloudflare bills the room's whole hour or only handler time, and real network latency.

The verdict rule, checked item by item:

| Rule | Result |
|---|---|
| Every run converges | Yes. 30 of 30 matrix runs, 3 extra 5-client runs, Firefox, the late-join runs, and all failover runs except the 429 run that added the "existing sockets stay open" condition in single-socket mode. That run split the room; the send-to-all-relays mode fixes it (change 1). |
| Tamper and unknown-key tests pass | Yes: unknown signing key, flipped ciphertext bit, spliced signature, wrong room key |
| Failover reconverges within 10 s | Yes. Relay killed: 112 ms. 429 with sockets closed: 122 ms. Relay frozen (no TCP close): 4,953 ms, which needs the heartbeat (change 2). 429 with existing sockets left open: never in single-socket mode, 120 ms in send-to-all mode. |
| Late joiner gets the 1 MB document | Yes: 124 ms locally with one peer, 273 ms with three peers |
| Some window with added latency ≤ 200 ms projects to ≤ 4,000 requests per 5-typist room-hour | Yes, but only just: the **200 ms** window adds 199.4 ms (p50) and projects to **2,305** requests. The 50 and 100 ms windows project to about 4,650, which fails. |

## Question
Can a relay that stores nothing carry end-to-end encrypted, signed Yjs sync between browsers? What does an hour of typing cost against the Durable Objects free plan? Does failover to a second relay work?

## Method

**Platform facts (Cloudflare docs, read 2026-11-29):**

| Fact | Value | Source |
|---|---|---|
| Free plan requests | 100,000 per day, reset 00:00 UTC; "if you exceed any one of the free tier limits, further operations of that type will fail with an error" | https://developers.cloudflare.com/durable-objects/platform/pricing/ |
| Free plan duration | 13,000 GB-s per day; only SQLite-backed classes allowed | same page |
| WebSocket billing | "A request is needed to create a WebSocket connection." Incoming messages are billed at 20:1. Outgoing messages are free. The ratio does not change the metrics. | same page, footnote 2 |
| Duration | Wall clock × 128 MB "while actively running or idle in memory but unable to hibernate". "Durable Objects that are idle and eligible for hibernation are not billed for duration, even before the runtime has hibernated them." `setWebSocketAutoResponse` replies are not charged duration. Cloudflare's own example: 128 MB / 1 GB = 0.128. | same page, footnotes 3 to 5 |
| When hibernation happens | After about 10 s idle, with no `setTimeout` or `setInterval`, no pending I/O, and no standard `accept()` WebSockets. In-memory state is reset on wake. | https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/ and https://developers.cloudflare.com/durable-objects/best-practices/websockets/ |
| WebSocket message size | 32 MiB, received messages only | https://developers.cloudflare.com/durable-objects/platform/limits/ |
| Hibernatable sockets per object | 32,768. Tags up to 256 characters, at most 10 per socket. | https://developers.cloudflare.com/durable-objects/api/state/ |
| Workers free plan | 100,000 requests per day, a separate counter. Over the limit, Cloudflare returns **Error 1027** (not necessarily a plain 429). 10 ms CPU per request. | https://developers.cloudflare.com/workers/platform/limits/ |

The earlier research leads were all correct. The docs do not say whether Durable Object requests count toward the Workers request counter, or whether auto-response pings count as incoming messages.

**Versions:** yjs 13.6.33, y-protocols 1.0.7, lib0 0.2.120, ws 8.23.1, wrangler 4.169.1 (workerd 1.20261127.1, `compatibility_date` 2026-11-20), esbuild 0.28.2, playwright 1.65.1 (Chromium 159.0.8154.6 headless shell, Firefox 159.0), Node 24.14.1, pnpm 11.0.9.

**What was built:**
- `worker/src/index.ts`: a Worker plus one SQLite-backed Durable Object class `Room`, using the Hibernation API (`acceptWebSocket`, `getWebSockets`, `serializeAttachment`). It makes no storage calls. Each socket's id lives in its attachment, and broadcast uses `getWebSockets()`, so nothing depends on memory that hibernation clears. Limits: 32 peers (HTTP 503), 256 KiB per message (close 1009), 50 messages per second per socket (close 1008), binary only. A `ping` → `pong` auto-response is set. Debug routes (`/__debug/room/<id>`, `/__debug/overcap`) are gated by the `DEBUG_ENDPOINTS` var.
- `node-relay/server.mjs`: the same wire behavior on Node with `ws`. The room is deleted when its last socket closes. It also measures per-message handler time.
- `client/provider.js` with `client/index.html`, bundled with esbuild:
  - Wire frame: `iv(12) ‖ AES-GCM-256(pub(32) ‖ Ed25519 sig(64) ‖ body)`. The signature covers `"relay-spike/v1" ‖ roomId ‖ body`. The order is sign, then encrypt. Overhead is 124 B per frame.
  - A receiver drops any frame that fails to decrypt, carries a key that is not on its allowed list, or has a bad signature.
  - Body: an envelope of y-protocols messages (sync, awareness, HELLO), or a chunk. Envelopes over 192 KiB are split into chunks, and each chunk is signed and encrypted on its own.
  - Handshake: on connect, a peer broadcasts HELLO, which carries a sync step 1. Every receiver answers with step 2, its own step 1, and its awareness state.
  - Batching: a trailing timer starts at the first pending change and fires after the window. Pending Yjs updates are merged with `Y.mergeUpdates`, and the latest awareness state is attached. A window of 0 means no batching: each doc update and each awareness update goes out as its own frame.
  - Relay URL list with two modes. `failover`: one socket, which moves to the next relay on any close. `all`: one socket per relay; local changes go to every relay and nothing is forwarded on.
  - Optional heartbeat: a ping every 3 s; a relay counts as dead after 4.5 s with no traffic. There is also a connect timeout.
- `sim.mjs`: Playwright, one browser context per client. The client types 5 characters per second at its own caret (a Yjs relative position) and moves its cursor in awareness after every keystroke. The script starts its own static server (5183), the Node relay (8788) and `wrangler dev` (8787).

**Runs:**
- Matrix: 2 and 5 clients × windows 0, 50, 100, 200 and 500 ms × 3 repetitions, all through the Worker relay (`wrangler dev`). **I shortened the runs to 2 minutes and ran the five windows at the same time in separate rooms**, so one batch held 5 rooms (10 or 25 browser contexts). After each run, all documents had to have identical SHA-256 hashes, and each client's letter count had to equal the number of characters it typed.
- One extra 5-client batch on the Worker relay with connection logging, and one on the Node relay, both on a quiet machine.
- Latency: each envelope carries the wall-clock time of every keystroke it contains. The receiver records apply time minus keystroke time, so batching delay is included. All contexts share the machine's clock.
- Messages and bytes: client-side counters, diffed between the start and end of typing. Gaps: every send time in the room, merged and sorted. This is the stream of messages arriving at the relay.
- Handler cost: the Node relay sums `process.hrtime` per message. workerd freezes clocks inside handlers, so a local Worker cannot be timed.
- **Machine load:** shared with three other agents. Load average was 5 to 14 during the matrix and failover runs, and about 1 during the two quiet reruns. All timings were taken under that load.

## Numbers

### Measured: typing cost per client (2-minute runs, mean of 3 reps, Worker relay via `wrangler dev`)

| Window | Frames/client/min (2 clients) | Bytes/client/min (2) | Frames/client/min (5 clients) | Bytes/client/min (5) | p50 latency, 5 clients | Added p50 vs window 0 | Room gap p90 / max (5 clients) |
|---|---|---|---|---|---|---|---|
| 0 ms | 600.7 | 112,158 | 609.1 | 116,305 | 3.3 ms | — | 1 ms / 460 ms |
| 50 ms | 300.3 | 73,891 | 310.0 | 77,573 | 52.7 ms | 49.4 ms | 199 ms / 410 ms |
| 100 ms | 300.5 | 74,035 | 309.8 | 77,399 | 102.7 ms | 99.4 ms | 199 ms / 559 ms |
| 200 ms | 150.5 | 39,735 | 153.3 | 40,956 | 202.7 ms | **199.4 ms** | 399 ms / 456 ms |
| 500 ms | 100.0 | 28,190 | 102.7 | 28,858 | 374.3 ms | 371 ms | 599 ms / 822 ms |

- The quiet rerun (5 clients, Worker relay, `results/matrix-worker-conn.json`) gave p50/p95 latency of 6/12, 54/56, 105/107, 201/208 and 304/505 ms for windows 0, 50, 100, 200 and 500. Frames per client per minute were exactly 600, 300, 300, 150 and 100.
- p95 under load was 7 to 26 s in 3 of the 6 batches. Every room in a batch, window 0 included, had nearly the same maximum latency, while send gaps stayed under 1 s. Delivery stalled, but the senders kept their schedule. I put this down to local workerd or browser starvation under load: the quiet Worker rerun and the Node relay run (`results/matrix-node.json`) had no tail. It is not evidence about Cloudflare.
- The room gap p50 is 0 to 2 ms, and no gap was over 10 s in any run (`over10s` = 0). While people type, the object is never idle long enough to hibernate.
- Largest frame while typing: 215 to 779 B. Crypto and framing take 124 B of every frame, about half of a 200 ms-window frame.
- Relay handler time (Node, 5-peer fan-out): 48, 56 and 67 µs per message at windows 0, 100 and 200 (`results/handler.json`).

### Measured: security, late join, failover, Firefox, hibernation

| Test | Result |
|---|---|
| Unknown signing key (holds the room key, not on the allowed list) inserts `EVIL1` | Dropped by both honest peers (`unknownKey`). Not visible. |
| Ciphertext bit flip | Dropped (`decrypt`) |
| Room-key holder puts A's pub and signature on her own `EVIL2` payload | Dropped by both (`badSig`). Not visible. |
| Wrong room key inserts `EVIL3` | Dropped (`decrypt`). Not visible. |
| Replay of a valid frame from A | Accepted, document unchanged (Yjs updates are idempotent). See surprise 7. |
| Late joiner, 1 MiB document, 1 existing peer | Full document after 124 ms (page open included). 6 frames, 1,049,631 B received. Identical. |
| Late joiner, 1 MiB document, 3 existing peers | 273 ms. **The joiner received 3,149,691 B** (three full copies), **and each existing peer received 2,100,338 B** of other peers' replies. Identical. |
| Worker relay killed (SIGKILL), single-socket mode | All 5 on the Node relay 61 to 63 ms after the kill. Reconverged 112 ms after. A new joiner connected in 118 ms. Final documents identical. |
| Worker returns 429 to new connections and closes existing ones (1013), single-socket mode | Reconverged 122 ms after. A new joiner was refused by the Worker, went to Node, connected in 124 ms and caught up. Identical. |
| Worker frozen (SIGSTOP: sockets stay open, no close ever arrives), single-socket mode with 3 s heartbeat | Heartbeat timeout after 4.5 to 4.9 s. **Reconverged 4,953 ms after.** A new joiner hit the 3 s connect timeout, then reached Node. Identical. Without a heartbeat, clients would wait until TCP times out. |
| Worker returns 429 to new connections but existing sockets stay open, single-socket mode | **The room split.** The 5 existing clients stayed on the Worker, and the new joiner went to Node and never received anything (`finalConverged: false` after 15 s). |
| The same four cases in `mode=all` (each client keeps a socket to both relays) | Killed: 113 ms. 429 with close: 117 ms. Frozen: 106 ms. **429 with sockets left open: 120 ms, and the joiner caught up 103 ms after connecting.** Identical in all four. |
| Firefox 159, 2 clients, 100 ms window, 60 s | Converged. 0 drops. p50 latency 105 ms. AES-GCM and Ed25519 (import pkcs8 and raw, sign, verify) work. Chromium 159 works too. |
| Hibernation (local workerd): 2 sockets, idle 20 s, then send | The object **was re-created** (new `instanceId`). `getWebSockets()` still returned 2 sockets, and the message reached the other socket. |

### Projected: free-plan cost per active 5-typist room-hour

Assumptions:
1. Five people type 5 characters per second for the whole hour; the measured 2-minute rates scale linearly to an hour.
2. Each typist opens one socket per hour: 5 connection requests.
3. Incoming messages / 20 count as requests. Outgoing fan-out is free.
4. Duration is 0.128 GB per second of billed time.
5. Heartbeat pings are not counted. During typing the room never goes quiet, and a client only needs to ping when it has heard nothing (surprise 2). If every client pinged every 3 s anyway, add 300 requests per room-hour.
6. No reconnects. The 100,000 per day Workers counter is separate, and each socket costs it 1 request.

Duration, three cases:
- **Upper bound:** the object is billed for every second it is in memory. It never sits idle for 10 s, so that is 3,600 s per hour, or 460.8 GB-s.
- **Docs reading:** an idle hibernatable object is not billed, so only handler time counts. Using the Node proxy of 67 µs per message, that is under 2 GB-s.
- **Middle case:** 1 ms billed per message.

| Window | Incoming msgs per room-hour | Billable requests per room-hour | Room-hours/day by requests (100k) | GB-s per room-hour (upper / 1 ms-per-msg / handler proxy) | Room-hours/day by duration (upper / 1 ms) | Binding limit |
|---|---|---|---|---|---|---|
| 0 ms | 182,732 | 9,142 | 10.9 | 460.8 / 23.4 / 1.56 | 28.2 / 556 | requests (10.9) |
| 50 ms | 92,988 | 4,654 | 21.5 | 460.8 / 11.9 / 0.80 | 28.2 / 1,092 | requests (21.5) |
| 100 ms | 92,938 | 4,652 | 21.5 | 460.8 / 11.9 / 0.79 | 28.2 / 1,093 | requests (21.5) |
| **200 ms** | **45,994** | **2,305** | **43.4** | 460.8 / 5.9 / 0.39 | **28.2** / 2,208 | **duration if the whole hour is billed (28.2); requests otherwise (43.4)** |
| 500 ms | 30,798 | 1,545 | 64.7 | 460.8 / 3.9 / 0.26 | 28.2 / 3,298 | duration if the whole hour is billed (28.2); requests otherwise (64.7) |

In short: with the 200 ms window, the free plan carries about **28 to 43 fully active 5-typist room-hours per day** across the whole account. Which limit binds depends on how Cloudflare actually bills a hibernatable object that receives a message every ~100 ms; only a deployed run can tell. Real rooms are idle much of the time, and idle hibernated rooms cost nothing. When the cap is hit, everyone fails over to the home relay until 00:00 UTC.

## What surprised us
1. **Partial over-cap splits the room unless each client listens on every relay (design change 1).** If the Worker refuses new connections while existing sockets keep working, plain "move down the list on failure" strands every newcomer on the home relay. That can happen when the Workers request counter (Error 1027) runs out before the Durable Objects counter. A browser cannot read why an upgrade failed, so the client cannot tell 429 or 1027 from a dead host. The fix tested here: keep one socket per relay, send local changes to all of them, and never forward what arrives. This leaves the Worker's incoming traffic unchanged, because each client still sends each change to the Worker once. The home relay then carries all traffic. It fixed every case. Next to settle: whether the home relay can take that load, or whether clients should join the secondary only once someone in the room has failed over.
2. **A silent relay failure needs a heartbeat (design change 2).** Killing the process closes TCP and failover takes about 100 ms, but a frozen relay leaves sockets open forever. A ping answered by `setWebSocketAutoResponse` (no wake, no duration per the docs), with a 4.5 s timeout, reconverged in under 5 s. Cost: during typing, traffic already proves the relay is alive, so a client should ping only after hearing nothing for a while. Otherwise, at 5 clients pinging every 3 s, pings are 6,000 messages, which may or may not count as requests (the docs do not say). Also, the 1.5× margin gave one false positive at startup under heavy load: all 5 clients left the Worker early, and they reconverged only because they all moved together. Use a wider margin.
3. **Batching only pays when the window exceeds the gap between keystrokes.** The timer starts at the first change, so the effective send period is the window rounded up to the next keystroke. At 5 characters per second, 50 and 100 ms windows still send every keystroke (300 frames/min), only merging the cursor update into the same frame; 200 ms sends every other keystroke (150 per minute). A window between 0 and 200 ms buys nothing. Choose 200 to 250 ms, or make it adaptive (for example, send immediately after 1 s of quiet, then batch at 250 ms while typing continues). The 200 ms window passes the 200 ms latency budget by 0.6 ms at p50. Real network round trips come on top.
4. **Late joins multiply by the number of peers (design change 3).** Every peer answers a HELLO with a full step 2, and the relay broadcasts each answer to everyone. With 3 peers and a 1 MB document, the joiner downloaded 3.1 MB and every bystander 2.1 MB. In incoming messages this is cheap (18 chunk messages), but it is bandwidth on every student's connection, and it grows as N². Fix: only one peer answers, for example the elected Drive saver (lowest client id), with the others answering only if no answer arrives within about 1 s. Or tag a reply with its target so bystanders can skip decrypting it.
5. **Large updates must be chunked (design change 4).** Cloudflare accepts 32 MiB, but our relay's 256 KiB cap means a 1 MB step 2 needs about 6 chunks. Each chunk is signed on its own and reassembled per signer; the chunking code is in `provider.js`.
6. **Viewers break the "every message signed by a listed key" rule.** To receive the document, a viewer must send a HELLO (step 1) and awareness. If receivers drop everything not signed by a listed editor key, a viewer never gets the document. The design needs either viewer keys listed with a role (accept HELLO, step 1 and awareness; reject updates and step 2), or a rule that only messages carrying document content need an editor signature. Not tested.
7. **Replays are accepted.** A room-key holder can resend an old valid frame. That is harmless for Yjs content (idempotent) and briefly resets a cursor via awareness. No sequence numbers were added; this is acceptable for now, but record it.
8. **Hibernation behaved as documented, even locally.** Local workerd re-created the object after 20 s idle, and broadcast through `getWebSockets()` plus attachments still worked. Any per-socket state the relay needs (rate counters, ids) must live in attachments or be safe to lose. In this spike the rate counter is lost on wake, which is harmless.
9. **WebCrypto needs a secure context.** `crypto.subtle` is undefined on `about:blank` and plain-http non-localhost pages. Production must be https; dev on `localhost` works. Ed25519 works in Chromium 159 and Firefox 159.
10. `performance.timeOrigin + performance.now()` gave cross-context skew of several seconds in Firefox, so the latency instrumentation uses `Date.now()`. This affects only the measurement, not the design.
11. pnpm 11 ignores `pnpm.onlyBuiltDependencies` in package.json. Build approval for `esbuild` and `workerd` goes in `pnpm-workspace.yaml` (`allowBuilds`). `pnpm exec esbuild` then failed (the bin shim ran the ELF binary through node), so the build uses esbuild's JS API.

## Steps only the user can do
Local runs cannot measure billing. To measure the real cost (about 30 minutes, inside the free plan; the 5-minute, 5-typist run below uses about 200 requests and at most 39 GB-s):

1. Log in and deploy the Worker (needs your Cloudflare account; `workers.dev` is fine). The debug routes include a public "over cap" switch, so turn them off first:
   ```sh
   cd spikes/relay
   pnpm install
   pnpm exec wrangler login
   pnpm exec wrangler deploy --config worker/wrangler.jsonc --var DEBUG_ENDPOINTS:0
   ```
   Note the printed URL, for example `https://relay-spike.<your-subdomain>.workers.dev`.
2. Run the 5-typist matrix against it (the failover scenarios need the local debug routes, so run only `matrix`):
   ```sh
   WORKER_URL=wss://relay-spike.<your-subdomain>.workers.dev node sim.mjs matrix --duration=300 --reps=1 --sizes=5 --windows=200 --out=matrix-deployed
   ```
   Then leave the room idle for 10 minutes, so hibernated time shows up as unbilled.
3. Read real usage the next hour, either in the dashboard (Workers & Pages → `relay-spike` → Metrics → Durable Objects: requests, WebSocket messages, duration in GB-s) or through the GraphQL Analytics API (`https://api.cloudflare.com/client/v4/graphql`, token with Account Analytics Read):
   ```sh
   curl -s https://api.cloudflare.com/client/v4/graphql -H "Authorization: Bearer $CF_API_TOKEN" -H 'Content-Type: application/json' \
     -d '{"query":"{ viewer { accounts(filter:{accountTag:\"<ACCOUNT_ID>\"}) { durableObjectsInvocationsAdaptiveGroups(limit:100, filter:{date_geq:\"<YYYY-MM-DD>\"}) { sum { requests } dimensions { datetimeHour } } durableObjectsPeriodicGroups(limit:100, filter:{date_geq:\"<YYYY-MM-DD>\"}) { sum { activeTime cpuTime inboundWebsocketMsgCount } dimensions { datetimeHour } } } } }"}'
   ```
   `activeTime` and `inboundWebsocketMsgCount` are not named in the docs page I read. If the query rejects them, list the real fields with GraphQL introspection on `DurableObjectsPeriodicGroupsSum`. Compare billed duration for the 5 typing minutes with the bounds above: about 0.03 GB-s (handler time only), 0.5 GB-s (1 ms per message), or 38.4 GB-s (the whole 300 s billed). That settles which free-plan limit binds.
4. Optional: from two real machines on different networks, open `client/index.html` (served over https, for example `pnpm dlx serve client` behind a tunnel) with the same fragment, to see real round-trip latency on top of the batching window.
5. Delete the Worker afterwards: `pnpm exec wrangler delete --config worker/wrangler.jsonc`.

## How to rerun
```sh
cd spikes/relay
pnpm install                      # pnpm-workspace.yaml allows the esbuild/workerd builds
node sim.mjs attack               # tamper / unknown-key / wrong-key / replay      -> results/attack.json
node sim.mjs latejoin             # 1 MiB late joiner, 1 and 3 existing peers     -> results/latejoin.json
node sim.mjs firefox              # 2 clients in Firefox                          -> results/firefox.json
node sim.mjs hibernation          # idle 20 s, check re-creation and delivery     -> results/hibernation.json
node sim.mjs handler              # Node relay handler time per message           -> results/handler.json
node sim.mjs failover-stop        # also failover-429, failover-429-partial, failover-freeze
node sim.mjs failover-429-partial --mode=all   # send-to-all-relays mode          -> results/failover-*-all.json
node sim.mjs matrix --duration=120 --reps=3    # about 14 min                     -> results/matrix.json
node sim.mjs project              # cost projection from matrix + handler          -> results/projection.json
node sim.mjs all                  # everything above except project and the --mode=all runs
```
Each scenario starts and stops its own static server (5183), Node relay (8788) and `wrangler dev` (8787). The wrangler log goes to `results/wrangler.local.log`, which is gitignored.
