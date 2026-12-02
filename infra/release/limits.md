# Free-tier limits against what Openleaf needs

Rewritten on 2026-11-30 for the zone `seba.zip` on Cloudflare (README, "The hosting"). Limits read
that day from Cloudflare's documentation (each cited where used, with the page's own date). Sizes
from `infra/texlive/SIZES.md` and `vendor/site/manifest.json` (manifest version
`tl2026.1.0-b63c4427d457`), request counts from `spikes/texlive-hosting/RESULT.md`
and `spikes/relay/RESULT.md` (at commit 5d5dd45, since removed) and
`libs/compiler-busytex/src/default-prefetch.json`. MB = 10^6 bytes.

**In one line:** the site and the TeX files no longer run on Workers, so the account's **100,000
Worker requests a day now count only the relay** (one per WebSocket connection, plus `/health`),
which is far from binding. What binds first is the relay's **Durable Object duration, about 28 fully
active room-hours a day**. The TeX files cost R2 Class B reads only when Cloudflare's cache misses;
even if every read missed, the free 10 million a month cover about 105,000 first visits a month.

## 1. The site on Workers static assets

| Limit (Free) | Source | This app | Margin |
|---|---|---|---|
| 20,000 files per Worker version | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) [2026-11-25] | about 90 files in a build of 2026-11-30 (before the Licenses page, templates, MathJax's fonts); estimate for the release: under 450 (up to +105 WOFF2 font files of MathJax's New Computer Modern, if the build emits them all, +8 Licenses pages, +23 templates, +10 dictionaries). `checks.mjs` counts the real build | > 40 times |
| 25 MiB per file | same | largest expected: a dictionary, `fr` 1.23 MB. `checks.mjs` lists the five largest | > 20 times |
| 100 header rules, 2,000 characters a line | [Workers headers](https://developers.cloudflare.com/workers/static-assets/headers/) [2026-11-12] | 3 rules; the longest line is the page policy, about 560 characters | |
| 2,000 static + 100 dynamic redirects | [Workers redirects](https://developers.cloudflare.com/workers/static-assets/redirects/) [2026-08-25] | 5 rewrites (`public/_redirects`) | |
| Requests | "Requests to static assets are free and unlimited" ([Workers static assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) [2026-11-12]) | no Worker script | unlimited |

Not stated by the documentation: whether static-asset requests appear in the account's daily
request count. The billing page says they are free and unlimited, and the site has no script for the
limit's Error 1027 to stop. The next day's metrics show it (README part B, step 11).

## 2. The TeX files in R2, on the custom domain, through the cache

| Limit (Free, per month) | Source | This app |
|---|---|---|
| 10 GB-month storage | [R2 pricing](https://developers.cloudflare.com/r2/pricing/) [2026-10-30] | one version: 3,292,771,507 (tree) + 32,821,649 (engine, 5 files) + 16,389,442 (core, `core.data` stored Brotli) + 20,075,394 (Biber) + 535,151 (index) + about 1,100 (manifest) = **3,362,594,243 bytes, 3.36 GB**. Two versions at once: 6.73 GB, free. A third: 10.09 GB, about 0.09 GB over: **$0.0014 a month** |
| 1,000,000 Class A operations (PutObject, ListObjects) | same | one upload: 155,969 PutObject plus about 7,200 ListObjects from rclone = about 163,000, **16% of the month**. Six full uploads a month stay free. Plus one CORS change (a bucket operation) |
| 10,000,000 Class B operations (GetObject, HeadObject) | same | one per request that **misses Cloudflare's cache**. Worst case, every request missing: 10,000,000 / 95 = **about 105,000 first visits a month** (3,500 a day). With the cache rule, a file is read from R2 once per data centre (with Smart Tiered Cache, once per upper tier) until it is evicted; the real count is far lower and shows in R2's metrics |
| Egress | "Free" | |
| Cacheable file size | 512 MB on Free ([Default cache behavior](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/) [2026-09-14]) | largest 32.5 MB (`busytex.wasm`) |
| Cache rules | 10 on Free ([Cache rules](https://developers.cloudflare.com/cache/how-to/cache-rules/) [2026-08-14]) | 1 |

Beyond: storage $0.015 per GB-month, Class A $4.50 per million, Class B $0.36 per million (same
page). **Not confirmed:** that a response served from Cloudflare's cache is not a Class B operation
(the pricing page does not say; the worst case above assumes nothing is cached). No Worker is in
front, so the TeX files no longer have a daily cap: what was "about 1,050 first visits a day" in the
first plan is gone.

TeX file requests per visit (unchanged; now R2 reads or cache hits, not Worker requests):

| Visit | Requests | How counted |
|---|---:|---|
| Start-up, any engine | 9 | `manifest.json` (fetched with `cache: 'no-cache'`, so revalidated once per page load), 5 engine files, `core.js`, `core.data`, the index |
| Default prefetch | 5 / 10 / 61 | pdfLaTeX / XeLaTeX / LuaLaTeX (`default-prefetch.json`) |
| A first real document | 11 to about 260 | tree files. What a class, package, language or TikZ library was recorded to read (`package-prefetch.json`) is requested ahead, in parallel, so a first compile asks for more files than it reads: 253 requested and 216 read for a report with TikZ, Babel, T1 fonts and hyperref (2026-12-02) |
| Biber, first use | 3 | `biber.js`, `biber.wasm`, `biber.data` |
| **First visit, typical** | **about 95** | 9 + 5 + about 80 |
| **Returning visit** | **about 2 to 10** | the browser keeps the rest (Cache API and `immutable` HTTP cache) |

## 3. Worker requests: now only the relay

"Accounts on the Workers Free plan have a daily request limit of 100,000 requests, resetting at
midnight UTC"; over it "Cloudflare returns Error 1027" (Workers limits). What still runs on Workers:
**only the relay Worker `openleaf-relay`**: one request per WebSocket connection (each tab of a shared
project, each reconnect) plus `/health`. The site (assets only) and the TeX files (R2 custom domain)
are not Worker requests.

| Day | Sum |
|---|---|
| 500 relay connections | 500, 0.5% |
| 5,000 relay connections (a busy day for collaboration) | 5,000, 5% |

The Durable Object limits below bind long before these.

## 4. The relay's Durable Object

Free plan, reset daily at 00:00 UTC: 100,000 requests, 13,000 GB-s of duration; "If you exceed any
one of the free tier limits, further operations of that type will fail with an error"; incoming
WebSocket messages are billed "a 20:1 ratio"; "Durable Objects that are idle and eligible for
hibernation are not billed for duration"
([Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)).

| Limit | Per fully active room-hour | Room-hours a day |
|---|---|---|
| 100,000 requests | 2,305 billable requests for 5 typists with the 200 ms send window (spike projection) | **43** |
| 13,000 GB-s | 3,600 s × 0.128 GB = 461 GB-s | **28** |

So about **28 fully active room-hours a day**: duration binds first. A room where people read more than
they type hibernates between bursts and costs much less. Over the cap, rooms fail until midnight UTC;
the app keeps saving to Drive and says so.

## 5. The zone

Free plan: up to 200 DNS records for a zone created after 2024-09-01
([DNS records quota](https://developers.cloudflare.com/dns/manage-dns-records/)): the mail records,
the verification records and three custom-domain records are far below it. Up to 100 Workers custom
domains per zone (Workers limits): two used.

## 6. What is not free

Nothing on the first day. The domain is the owner's. R2 may ask for a payment card even on the free
tier. The first costs, whichever comes first: a third TeX Live version kept in the bucket (a fraction
of a cent a month); more than 10 million R2 reads in a month that miss the cache ($0.36 per further
million); relay use beyond about 28 active room-hours a day (Workers Paid, $5 a month, "10 million
included per month" requests: [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/),
with Durable Objects billed by use).
