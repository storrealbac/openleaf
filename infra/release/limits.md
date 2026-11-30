# Free-tier limits against what Openleaf needs

Limits read on 2026-11-30 from Cloudflare's documentation (each cited where used). Sizes from
`infra/texlive/SIZES.md` and `vendor/site/manifest.json` (manifest version
`tl2026.1.0-b63c4427d457`), request counts from `spikes/texlive-hosting/RESULT.md`,
`spikes/relay/RESULT.md` and `libs/compiler-busytex/src/default-prefetch.json`. MB = 10^6 bytes.

**In one line:** the site itself is free without a practical limit; the binding limit is the
account's **100,000 Worker requests a day**, shared by the TeX files' Worker and the relay, which
covers roughly 1,000 first visits a day. Past it, every Worker of the account answers Error 1027 until
00:00 UTC, and the next step is Workers Paid at $5 a month.

## 1. The site on Pages

| Limit (Free) | Source | This app | Margin |
|---|---|---|---|
| 20,000 files per site | [Pages limits](https://developers.cloudflare.com/pages/platform/limits/) | about 90 files in a build of 2026-11-30 (before the Licenses page and templates); estimate for the release: under 300 (+8 Licenses pages and data files, +23 template files, +10 dictionary files, +1 `hunspell.wasm`, more chunks). `checks.mjs` counts the real build | > 60 times |
| 25 MiB per file | same | largest in that build: `pdf.worker-*.js`, 1.18 MB; largest expected: a dictionary, `fr` 1.23 MB, `de` 1.12 MB. `checks.mjs` lists the five largest | > 20 times |
| 100 header rules, 2,000 characters a line | [Pages headers](https://developers.cloudflare.com/pages/configuration/headers/) | 3 rules; the longest line is the page policy, about 650 characters with two long workers.dev names | |
| 2,000 static + 100 dynamic redirects | [Pages redirects](https://developers.cloudflare.com/pages/configuration/redirects/) | 5 rewrites (`public/_redirects`) | |
| Requests | "On both free and paid plans, requests to static assets are free and unlimited" ([Pages Functions pricing](https://developers.cloudflare.com/pages/functions/pricing/)) | no Functions | unlimited |

## 2. The TeX files in R2

| Limit (Free, per month) | Source | This app |
|---|---|---|
| 10 GB-month storage | [R2 pricing](https://developers.cloudflare.com/r2/pricing/) | one version: 3,292,771,507 (tree) + 32,821,649 (engine, 5 files) + 16,389,442 (core, `core.data` stored Brotli) + 20,075,394 (Biber: `biber.wasm` 9,644,474, `biber.js` 1,069,103, `biber.data` Brotli 9,361,817) + 535,151 (index) + about 1,100 (manifest) = **3,362,594,243 bytes, 3.36 GB**. Two versions at once: 6.73 GB, free. A third: 10.09 GB, about 0.09 GB over: $0.015 × 0.09 = **$0.0014 a month** |
| 1,000,000 Class A operations (PutObject, ListObjects) | same | one upload: 155,957 tree objects + 12 others = **155,969 PutObject**, plus rclone's listing of 7,109 directories (about 7,200 ListObjects) = about 163,000, **16% of the month**. Six full uploads a month stay free |
| 10,000,000 Class B operations (GetObject, HeadObject) | same | one per Worker request that misses the cache. At most 100,000 a day (the Worker cap below) × 30 = **3,000,000 a month, 30%**. Class B never binds before the Worker cap does |
| Egress | "Free" | |

Beyond: storage $0.015 per GB-month, Class A $4.50 per million, Class B $0.36 per million (same page).

## 3. Worker requests: the limit that binds

"Accounts on the Workers Free plan have a daily request limit of 100,000 requests, resetting at
midnight UTC." Over it, "Cloudflare returns Error 1027"
([Workers limits](https://developers.cloudflare.com/workers/platform/limits/)). The limit is the
account's, so **the TeX files' Worker and the relay's Worker share it**. (Pages' static requests do
not count: no Functions.) CPU: 10 ms per request on Free; the TeX Worker streams R2's body and does
almost no work of its own; the relay Worker only forwards the upgrade to the Durable Object.

TeX file requests per visit (each is one Worker request):

| Visit | Requests | How counted |
|---|---:|---|
| Start-up, any engine | 9 | `manifest.json` (fetched with `cache: 'no-cache'`, so once per page load even when cached), 5 engine files, `core.js`, `core.data`, the index (`SIZES.md`: 14 requests for a pdfLaTeX hello world, of which 4 tree files and one duplicate `core.js` that the adapter avoids) |
| Default prefetch | 5 / 10 / 61 | pdfLaTeX / XeLaTeX / LuaLaTeX (`default-prefetch.json`) |
| A first real document | 11 to 124 | tree files measured in the spike: XeLaTeX with fonts 11, a pdfLaTeX article with TikZ and siunitx 79, a Beamer deck 124 |
| Biber, first use | 3 | `biber.js`, `biber.wasm`, `biber.data` |
| **First visit, typical** | **about 95** | 9 + 5 + about 80 |
| First visit, heavy | about 140 | 9 + 5 + 124, or LuaLaTeX 9 + 61 + ~70 |
| **Returning visit** | **about 2 to 10** | `manifest.json` again, plus files the browser does not hold yet (the engine keeps fetched tree files in the Cache API, `libs/compiler-busytex/src/tree-client.ts`; the rest is in the HTTP cache, `immutable`) |

Relay Worker requests: one per WebSocket connection (each tab of a shared project, each reconnect),
plus `/health`. A collaboration session is a few requests; this is small next to the TeX files.

Sums against 100,000 a day:

| Day | Sum |
|---|---|
| only first visits | 100,000 / 95 = **about 1,050 first visits** |
| 300 new users, 3,000 returning sessions, 500 relay connections | 300 × 95 + 3,000 × 6 + 500 = 28,500 + 18,000 + 500 = **47,000**, free |
| 700 new users, 5,000 returning sessions, 1,000 relay connections | 66,500 + 30,000 + 1,000 = **97,500**, at the edge |

If the Cache API works on `workers.dev` (not stated by Cloudflare's page), repeated files are served
from the data centre's cache without an R2 read, but each is still a Worker request.

**Where it stops being free:** above about 100,000 Worker requests on a UTC day. Then compiles that
need a file the browser does not hold fail, and no new collaboration socket opens, until midnight
UTC. Workers Paid: "a minimum charge of $5 USD per month", "10 million included per month", then $0.30
per million ([Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)); 10
million a month is about 100 times the free day. The other way out is the R2 custom domain on a zone
at Cloudflare (README, question 2), which takes the TeX files off Worker requests entirely.

## 4. The relay's Durable Object

Free plan, reset daily at 00:00 UTC: 100,000 requests, 13,000 GB-s of duration; "If you exceed any
one of the free tier limits, further operations of that type will fail with an error"; incoming
WebSocket messages are billed "a 20:1 ratio"; "Durable Objects that are idle and eligible for
hibernation are not billed for duration"
([Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)).
The relay stores nothing, so the SQLite limits (5 GB, 5 million rows read, 100,000 rows written a
day) do not apply.

| Limit | Per fully active room-hour | Room-hours a day |
|---|---|---|
| 100,000 requests | 2,305 billable requests for 5 typists with the 200 ms send window (spike projection) | 100,000 / 2,305 = **43** |
| 13,000 GB-s | an object awake the whole hour: 3,600 s × 0.128 GB (128 MB, Cloudflare's own conversion as the spike recorded it) = 461 GB-s | 13,000 / 461 = **28** |

So about **28 fully active room-hours a day**: duration binds first (the spike's "28 to 43"). A room
where people read more than they type hibernates between bursts and costs much less. Real billing is
unmeasured until the deployed run (spike, "Steps only the user can do"). Over the cap, the room
fails for everyone until midnight UTC; the app keeps saving to Drive and says so, and a second relay
on the home server (`infra/selfhost`) takes over if configured. On Workers Paid, Durable Objects are
billed by use beyond the included amounts (same page).

## 5. What is not free

Nothing on the first day. The domain is the owner's. R2 may ask for a payment card even on the free
tier. The first cost appears at whichever comes first: about 1,000 first visits a day (Workers Paid,
$5 a month), or a third TeX Live version kept in the bucket (a fraction of a cent a month).
