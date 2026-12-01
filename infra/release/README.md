# Publishing Openleaf at https://openleaf.seba.zip

Prepared on 2026-11-30, rewritten the same day for the owner's four decisions (below). **Nothing
here has been run.** No account was created, nothing was deployed or uploaded, and no DNS record
was changed. Every command is for a person to run, in this order. Each step says who runs it, what it
creates, what it costs, and how to undo it.

- **the owner**: the owner of the Cloudflare account, the domain `seba.zip`, its Google Workspace
  organization and the Google Cloud project, alone (passwords, payment details and tokens are only
  theirs).
- **the organizer, with the owner present**: the organizer types, the owner watches and approves
  anything that signs in, spends or changes DNS.

## Still open for the owner

1. **The Content Security Policy on the first deployment:** enforced, or
   `Content-Security-Policy-Report-Only` while the first checks run (then enforced the same day)?
   This plan assumes report-only for one deployment, then enforced ([`headers.md`](headers.md)).
2. **Development origins on the production OAuth client and API key:** keep
   `http://localhost:5200` on them, or create a separate development client?
3. **The registrar's parking wildcard** (`*.seba.zip`, which today sends `openleaf.seba.zip` and
   any unknown name to the registrar's parking page): this plan does **not** copy it into
   Cloudflare (part A, step 4). Confirm, or name the hostnames that should keep resolving.
4. **What the inventory finds that this plan cannot know** (part A, step 1): any record that is not
   mail, verification or parking (a website on the apex or `www`, another service), any web or mail
   forwarding the registrar provides from its own name servers (it stops when the name servers
   change), and whether DNSSEC is on. Each needs a decision before the name server change.
5. **When to move the name servers:** a weekday morning with the owner reachable for the next two
   days; at least 24 hours after DNSSEC is turned off, if it was on (part A, step 3).

## The owner's decisions of 2026-11-30 that this plan rests on

1. The name servers of `seba.zip` move to Cloudflare (free plan), the whole zone, done with the
   owner present after every existing record has been copied and checked. The first plan's single
   CNAME at the registrar is withdrawn.
2. The app's source link is `https://github.com/storrealbac/openleaf`. It is the default of
   `VITE_SOURCE_REPOSITORY_URL` (`apps/web/app/features/spelling/source-repository.ts`); the owner
   publishes the repository. The site says "source code" with the address and never calls the
   repository public.
3. The app's copyright line: `Copyright (C) 2026 Sebastián Torrealba and the Openleaf contributors`
   (the Licenses page's entry for the app, `apps/web/app/features/spelling/components.ts`).
4. Missing licence texts may be downloaded from each project's own repository: done, see
   [`notices.md`](notices.md).

The other files of this folder:

| File | What it is |
|---|---|
| [`env.md`](env.md) | Every build and Worker variable: what it is, where its value comes from, which are secrets |
| [`headers.md`](headers.md), [`_headers.template`](_headers.template), [`make-headers.mjs`](make-headers.mjs) | The response headers the site needs: Content Security Policy, COOP, caching; the script fills the template from the build's variables |
| [`limits.md`](limits.md) | The free-tier limits that matter, against what this app needs, with the sums |
| [`checks.mjs`](checks.mjs) | Checks the repository and a finished build before upload; prints what fails, exits non-zero |
| [`notices.md`](notices.md), [`notices-report.md`](notices-report.md), [`licenses/`](licenses/) | Third-party notices: what the Licenses page shows, the texts downloaded, what is still missing |
| [`proposed/`](proposed/) | The site's Workers configuration, the relay's, and the upload script, each change with its reason |

Superseded on 2026-11-30, with the zone on Cloudflare: the draft Worker that served the TeX files
from R2 at `*.workers.dev` (removed: the bucket now has its own custom domain), and the Pages project
with its CNAME at the registrar (the site is now Workers static assets on a custom domain).

## The hosting, decided again with the zone on Cloudflare

Pages read on 2026-11-30; the date in brackets is the page's own "modified" date.

### The site: Workers static assets, custom domain `openleaf.seba.zip`

- Both Pages and Workers can now serve `openleaf.seba.zip`. Workers custom domains need "An active
  Cloudflare zone" ([Workers Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)),
  which the move provides; "Unlike Pages, Workers does not support any domain whose nameservers are
  not managed by Cloudflare" ([Migrate from Pages](https://developers.cloudflare.com/workers/static-assets/migration-guides/migrate-from-pages/), [2026-11-12]),
  which no longer matters.
- Workers static assets is chosen: Cloudflare's migration page says Workers has "a distinctly
  broader set of features" (same page), its own Pages known-issues page sends people who need the
  zone's settings to apply to "Workers static assets on a Custom Domain"
  ([Pages known issues](https://developers.cloudflare.com/pages/platform/known-issues/)), and the
  repository already describes the site that way (`apps/web/wrangler.jsonc`). Cloudflare's pages do
  not state a recommendation for new projects in so many words.
- Cost: "Requests to static assets are free and unlimited"
  ([Workers static assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/), [2026-11-12]).
  The site has no Worker script. Limits: 20,000 files per Worker version on Free, 25 MiB per file
  ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [2026-11-25]).
- Behaviour: `_headers` and `_redirects` "are supported natively in Workers with static assets"
  (Migrate from Pages); `_headers` rules apply in file order, a header set twice is joined with a
  comma, `! Name` removes an earlier one, at most 100 rules and 2,000 characters a line
  ([Workers headers](https://developers.cloudflare.com/workers/static-assets/headers/), [2026-11-12]);
  `_redirects` supports 200 rewrites of relative URLs, 2,000 static and 100 dynamic
  ([Workers redirects](https://developers.cloudflare.com/workers/static-assets/redirects/), [2026-08-25]).
  `html_handling: auto-trailing-slash` serves `/folder/` from `folder/index.html` and redirects
  `/folder` to `/folder/` with a 307
  ([HTML handling](https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/), [2026-04-23]);
  `not_found_handling: 404-page` serves `404.html` with status 404. That matches
  `apps/web/scripts/serve-build.mjs`. **Seen on the live site on 2026-11-30** (the documentation does
  not say): a `_redirects` rewrite whose target is `/__spa-fallback.html` is answered with a 307 to
  `/__spa-fallback` by the HTML handling, so the app's pages lost their address; the rules name
  `/__spa-fallback` since then, and the local server answers the same way. `_headers` does apply
  to the `404.html` response.
- Configuration: [`proposed/web.wrangler.jsonc`](proposed/web.wrangler.jsonc).

### The TeX files: R2 on its custom domain `openleaf-tex.seba.zip`, cached, no Worker

- R2 custom domains need "the domain being used must have been added as a zone in the same account
  as the R2 bucket" ([R2 public buckets](https://developers.cloudflare.com/r2/buckets/public-buckets/), [2026-11-12]):
  the move makes that true. A custom domain "allows you to use Cloudflare Cache"; "By default, only
  certain file types are cached. To cache all files in your bucket, you must set a Cache Everything"
  rule (same page). Cloudflare's default cache list goes "based on file extension and not by MIME
  type", and `.sty`, `.tex`, `.tfm`, `.pfb`, `.data` are not on it
  ([Default cache behavior](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/), [2026-09-14]).
  So one **cache rule** for the hostname: "Eligible for cache", Edge TTL "Use cache-control header if
  present" ([Cache rule settings](https://developers.cloudflare.com/cache/how-to/cache-rules/settings/), [2026-10-15]).
  Every object carries `Cache-Control: public, max-age=31536000, immutable` from the upload. The Free
  plan allows 10 cache rules ([Cache rules](https://developers.cloudflare.com/cache/how-to/cache-rules/), [2026-08-14]);
  this uses one. Largest file 32.5 MB, under the Free plan's 512 MB cacheable size (Default cache behavior).
- **Why `openleaf-tex.seba.zip` and not `tex.openleaf.seba.zip`:** "Universal SSL covers the apex and
  one level of subdomain only" ([Universal SSL limitations](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/), [2026-10-09]).
  A Workers custom domain makes its own certificate for deeper names (Workers Custom Domains,
  "Certificates"), but the R2 page says nothing about certificates for an R2 custom domain. A
  first-level name is covered by the zone's own certificate either way. The relay uses the same rule.
- CORS: "Custom domains connected to an R2 bucket with a CORS policy automatically return CORS
  response headers"; cached objects keep the headers they were cached with until purged
  ([R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/), [2026-09-23]). The policy is set
  before the first read, with the one origin `https://openleaf.seba.zip`
  ([`proposed/upload-r2.sh`](proposed/upload-r2.sh)). The files are plain cross-origin GETs with no
  custom header: no preflight (`spikes/texlive-hosting/RESULT.md`).
- Range requests: "Cloudflare can serve these requests from complete or partial cached files"
  (Default cache behavior). The engine does not send them (`libs/compiler-busytex`); stated for
  completeness.
- **Seen on the live bucket on 2026-11-30** (the documentation does not say): a missing object
  answers 404, and the cache keeps that answer (a second request is a `HIT`); the bucket's answers
  carry `Vary: Origin` and the cache keeps a separate copy for each `Origin` value, so a response
  first cached by a request without an `Origin` header is **not** served to the site: the same file
  asked with no `Origin`, with the site's and with another origin gave three copies, and only the
  site's carries `Access-Control-Allow-Origin`.
- **Not confirmed by the documentation:** whether reads served from cache count as R2 Class B
  operations (the pricing page does not say; this plan assumes they do not, and counts the worst case
  where every read reaches R2).
- `r2.dev` stays off: it "is rate-limited and should only be used for development purposes"
  (R2 public buckets).
- Costs and limits: [`limits.md`](limits.md), part 2.

### The relay: custom domain `openleaf-relay.seba.zip`

`apps/relay` as it is, with [`proposed/relay.wrangler.jsonc`](proposed/relay.wrangler.jsonc): a
Workers custom domain `openleaf-relay.seba.zip`, no `workers.dev` address. The address no longer
depends on the account's `workers.dev` subdomain (unknown until the account exists), and the site's
policy names the owner's domain only. It accepts only `https://openleaf.seba.zip`
(`ALLOWED_ORIGINS`). Its requests are now the only ones that count against the account's 100,000
Worker requests a day ([`limits.md`](limits.md), part 3).

## Part A. The DNS move (before the publishing day)

The zone `seba.zip` carries the mail of a Google Workspace organization. Nothing of the site is
needed for this part, and nothing of the site is done before it is finished: Workers custom domains
and R2 custom domains need the zone **active** on Cloudflare. Plan it at least two days before the
publishing day, on a weekday morning (open question 5).

### A1. Inventory of every record (the owner, then the organizer with the owner present)

1. The owner, at the registrar's panel: export the zone (a zone file, if the panel offers one) or
   copy every record by hand into a table: name, type, value, priority (MX), TTL. Note also the
   current name servers exactly as listed, whether DNSSEC (or "DS records") is on, and any
   **forwarding** the registrar provides (web forwarding of the apex or `www`, email forwarding,
   parking): those are served by the registrar's own servers and stop working when the name
   servers change (open question 4).
2. The organizer, from public lookups, to catch what the panel hides (run from any computer; they
   only read public DNS):

   ```sh
   for t in NS SOA A AAAA MX TXT CAA DS DNSKEY; do echo "== seba.zip $t"; dig +noall +answer seba.zip $t; done
   dig +noall +answer _dmarc.seba.zip TXT
   dig +noall +answer google._domainkey.seba.zip TXT
   dig +noall +answer www.seba.zip ANY ; dig +noall +answer openleaf.seba.zip
   dig +noall +answer no-such-name-$RANDOM.seba.zip          # shows the parking wildcard
   for h in mail calendar drive docs sites; do dig +noall +answer $h.seba.zip; done
   ```

   Any other name the owner knows of (from the Workspace Admin console, Domains; from old service
   set-ups) is looked up the same way. A DKIM selector other than `google` shows in the Admin
   console (Apps, Google Workspace, Gmail, Authenticate email).
3. Mark each record as: **mail** (below), **verification**, **parking** (not copied, open question
   3), **other** (owner's decision, open question 4).

**The records mail depends on** (Google's own help pages, read 2026-11-30):

| Record | Name | Value | Source |
|---|---|---|---|
| MX | `seba.zip` (`@`) | `smtp.google.com`, priority 1, for set-ups since 2023; older set-ups have values that start with `aspmx`, "still supported". "Remove any other MX records" | [Set up MX records](https://knowledge.workspace.google.com/admin/domains/set-up-mx-records-for-google-workspace) |
| TXT (SPF) | `seba.zip` | `v=spf1 include:_spf.google.com ~all`, or the existing one if it names other senders too: copy it as it is | [Set up SPF](https://knowledge.workspace.google.com/admin/security/set-up-spf) |
| TXT (DKIM) | `google._domainkey.seba.zip` (selector `google` by default; another if the console says so) | `v=DKIM1; k=rsa; p=...`, copied character for character; a 2048-bit key may be split in several strings at the registrar: Cloudflare must hold the same joined value | [Set up DKIM](https://knowledge.workspace.google.com/admin/security/set-up-dkim) |
| TXT (DMARC) | `_dmarc.seba.zip` | as found (Google's example: `v=DMARC1; p=reject; rua=mailto:...`) | [Set up DMARC](https://knowledge.workspace.google.com/admin/security/set-up-dmarc) |
| TXT (Workspace verification) | `seba.zip` | `google-site-verification=...`; Google: it may be removed once verified, but copying it costs nothing | [Verify with a TXT record](https://knowledge.workspace.google.com/admin/domains/verify-your-domain-with-a-txt-record) |
| TXT (Search Console, if any) | `seba.zip` | `google-site-verification=...`: "To stay verified, don't remove the DNS record" | [Search Console verification](https://support.google.com/webmasters/answer/9008080) |
| CNAME (custom URLs, if any) | `mail.`, `calendar.` ... `seba.zip` | `ghs.googlehosted.com` | found by the lookups above |

### A2. Lower the TTLs (the owner, at the registrar, the day before, if the panel allows it)

Set every record's TTL to 300 seconds (or the panel's lowest). Cloudflare's checklist: "Lower TTLs
in advance: This is crucial for a faster cutover"
([DNS migration summary](https://developers.cloudflare.com/learning-paths/dns-best-practices/concepts/summary-considerations/)).
The name server delegation's own TTL is set by the `.zip` registry, not the owner.
Costs: nothing. Undo: set them back.

### A3. DNSSEC (the owner, at the registrar, at least 24 hours before A6)

If A1 found a `DS` record: turn DNSSEC off at the registrar. "If your domain has DNSSEC active, you
must turn it off at your registrar before replacing nameservers. Changing nameservers while DNSSEC is
active can cause your domain to become unreachable"
([Full setup](https://developers.cloudflare.com/dns/zone-setups/full-setup/setup/), [2026-11-16]).
"Wait at least 24 hours for the change to propagate before changing nameservers"
([Transfer domain, Disable DNSSEC](https://developers.cloudflare.com/registrar/get-started/transfer-domain-to-cloudflare/));
"Verify with `dig DS example.com`" ([DNSSEC](https://developers.cloudflare.com/dns/dnssec/)).
`dig +noall +answer seba.zip DS` must print nothing before A6. If there was no `DS`, skip.
Undo: turn it back on at the registrar (only while the registrar's name servers are in use).

### A4. The Cloudflare account and the zone (the owner, then the organizer with the owner present)

1. The owner: sign up at https://dash.cloudflare.com/sign-up (password and two-factor are the
   owner's).
2. Add a domain: `seba.zip`, Free plan, with the quick scan of existing records. "Since the quick
   scan is not guaranteed to find all existing DNS records, you need to review your records"
   ([Add a site](https://developers.cloudflare.com/fundamentals/manage-domains/add-site/)).
3. Cloudflare shows two name servers (`<name>.ns.cloudflare.com`). Write them down exactly. **Do not
   change anything at the registrar yet.** The zone is "Pending" and answers nothing that matters
   yet; a Free zone that is not activated within 28 days is deleted
   ([Domain status](https://developers.cloudflare.com/dns/zone-setups/reference/domain-status/)).

Creates: the account and a pending zone. Costs: nothing. Undo: remove the zone (Overview,
Advanced actions, Remove).

### A5. Compare record by record, and set each record's proxy status (the organizer, with the owner present)

In DNS, Records, against the inventory of A1, one line at a time:

- Every inventory record is there, with the same name, type, value and MX priority; add what the
  scan missed. DKIM: compare the whole value (it is long; compare with `dig` output pasted next to
  it). Anything in Cloudflare that is not in the inventory is deleted (the scan can guess records).
- **The parking wildcard `*` and any apex/`www` record that only points at parking: deleted**
  (open question 3). Leaving the wildcard would also make `openleaf`, `openleaf-tex` and
  `openleaf-relay` resolve to parking until their own records exist.
- **There is no record named `openleaf`, `openleaf-tex` or `openleaf-relay`**: "You cannot create a
  Custom Domain on a hostname with an existing CNAME DNS record" (Workers Custom Domains); the custom
  domains create their own.
- **Proxy status:** "Only records used for IP address resolution — A, AAAA, and CNAME records — can be
  proxied. Other record types (such as MX or TXT) are always DNS-only"; DNS-only is recommended for
  records "used for email routing or third-party domain verification"
  ([Proxy status](https://developers.cloudflare.com/dns/proxy-status/), [2026-04-21]). So: MX and every
  TXT are DNS-only by nature; every CNAME or A of a Google service (`ghs.googlehosted.com`,
  `mail.`, `calendar.`) and any host that receives mail directly: **DNS only (grey cloud)**. An apex
  or `www` record of a real website the owner keeps: DNS only on the day, the same answer as before;
  proxying can come later.
- CAA records, if any, are copied as they are and must allow the certificate authorities Cloudflare
  uses (`letsencrypt.org`, `pki.goog`, `ssl.com`), or the certificates of part B fail.
- Count: a Free zone created after 2024-09-01 holds up to 200 records
  ([DNS records quota](https://developers.cloudflare.com/dns/manage-dns-records/)).
- Check the zone before it is live, by asking Cloudflare's name servers directly (from A4, step 3):

  ```sh
  NS=<first>.ns.cloudflare.com
  for q in "seba.zip MX" "seba.zip TXT" "_dmarc.seba.zip TXT" "google._domainkey.seba.zip TXT"; do
    diff <(dig +short $q | sort) <(dig +short @$NS $q | sort) && echo "same: $q"
  done
  ```

  Every line must print `same`. Repeat for every name of the inventory.

Costs: nothing. Undo: edit the records (nothing is live yet).

### A6. The name server change (the owner, at the registrar, with the organizer present)

Replace the registrar's name servers by Cloudflare's two, copied exactly ("If their names are not
copied exactly, your DNS will not resolve correctly"), then "Wait up to 24 hours while your registrar
updates your nameservers" (Full setup). Cloudflare checks "after 60 seconds and ... at gradually
increased intervals"; the dashboard can be asked to check again (Domain status). The zone turns
**Active** and Cloudflare sends an email. Do not change the old zone at the registrar: it is the way
back.

```sh
dig +noall +answer seba.zip NS @8.8.8.8 ; dig +noall +answer seba.zip NS @1.1.1.1   # Cloudflare's two, when done
```

### A7. Mail still flows (the organizer and the owner, for 72 hours)

Right after A6, and again after 1, 6, 24 and 72 hours:

- `dig +short seba.zip MX @1.1.1.1`, `@8.8.8.8` and `@9.9.9.9`: Google's values (some resolvers will
  still give the old answer from cache: it is the same value).
- Send a mail from an outside account (a personal Gmail or another provider) to an address of
  `seba.zip`, and one back. Both arrive. In the received message, "Show original": `SPF: PASS`,
  `DKIM: PASS`, `DMARC: PASS`.
- Google Admin console, Apps, Google Workspace, Gmail, Authenticate email: DKIM still "Authenticating
  email". Google Admin Toolbox's Check MX (https://toolbox.googleapps.com/apps/checkmx/) on
  `seba.zip`: no error.
- Watch for 72 hours: a sending server that cannot reach a mail host keeps the message and retries
  for days, so a mistake shows first as delays, not bounces. Ask the organization's users to report
  any missing mail during that time.

### A8. DNSSEC again (the owner, a few days after A7 is clean)

If it was on in A3: DNS, Settings, enable DNSSEC in Cloudflare and add the DS record it shows at the
registrar ([DNSSEC](https://developers.cloudflare.com/dns/dnssec/)). Optional if it was off.

### Going back

If mail fails and the cause is not found within the hour: the owner sets the registrar's name
servers back to the ones written down in A1. The old zone there was left untouched, so the answers
return as resolvers' caches expire (the low TTLs of A2 help; the delegation itself may take up to a
day). The Cloudflare zone can stay pending meanwhile; a Free zone is removed after 7 days in "Moved"
(Domain status). Turn DNSSEC back on at the registrar only after the move back is complete.

## Part B. The publishing day

Before starting: part A finished (the zone **Active**, mail checked for 72 hours); a computer with
this repository at the commit to publish, `bun install` done, and
`infra/texlive/vendor/site/` built (`cd infra/texlive && bun run prepare-assets`, about 3.4 GB;
manifest version `tl2026.1.0-b63c4427d457` as of 2026-11-30). Wrangler is installed in
`apps/relay`; every `wrangler` command runs as `(cd apps/relay && bun x wrangler …)`, so paths are
relative to `apps/relay/`. `WRANGLER_SEND_METRICS=false` keeps Wrangler from sending usage data.

### 1. Turn on R2 (the owner)

Dashboard, R2 Object Storage, enable on the Free plan. It may ask for a payment card even on the free
tier. Creates: R2 on the account. Costs: nothing within 10 GB-month, 1 million Class A and 10
million Class B operations a month ([R2 pricing](https://developers.cloudflare.com/r2/pricing/), [2026-10-30]).
Undo: delete the buckets; R2 itself can stay on.

### 2. Sign Wrangler in (the organizer, with the owner present)

```sh
(cd apps/relay && bun x wrangler login)
(cd apps/relay && bun x wrangler whoami)     # the owner checks the account name
```

Creates: an OAuth token in Wrangler's configuration folder on this computer. Costs: nothing.
Undo: `(cd apps/relay && bun x wrangler logout)` (and remove the authorization in the profile).

### 3. The bucket (the organizer, with the owner present)

```sh
(cd apps/relay && bun x wrangler r2 bucket create openleaf-texlive)
```

Creates: the empty, private bucket `openleaf-texlive` (no `r2.dev` address). Costs: nothing.
Undo: `(cd apps/relay && bun x wrangler r2 bucket delete openleaf-texlive)` (once empty: delete the
objects in the dashboard, or with an object lifecycle rule).

### 4. Upload the TeX files (the organizer; the owner signed in to the dashboard)

1. The CORS policy first, because objects cached before a CORS change keep the old headers until
   purged: one rule, origin `https://openleaf.seba.zip`, methods GET and HEAD, exposed headers
   `Content-Length` and `Content-Encoding`, 86,400 seconds (dashboard: the bucket, Settings, CORS
   Policy; or `wrangler r2 bucket cors set`).
2. A key for the upload: R2 Object Storage, API Tokens, Create User API token: "Object Read &
   Write", "Apply to specific buckets only": `openleaf-texlive`, TTL 24 hours. The page shows the
   Access Key ID and the Secret Access Key once. They go into `~/.config/openleaf/r2-upload.env`
   (mode 600), as `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`, and nowhere else.
3. The upload, with Node only (no rclone):

   ```sh
   node infra/release/upload-r2.mjs --dry-run     # what would be sent; contacts nothing
   node infra/release/upload-r2.mjs               # sends what the bucket does not hold yet
   node infra/release/upload-r2.mjs --verify      # lists the bucket and compares it with the folder
   ```

   It stores every object with `Cache-Control: public, max-age=31536000, immutable`, the two
   `.data` files Brotli-compressed under their own names (`Content-Encoding: br`), checks each
   answer's ETag against the MD5 of what it sent, and sends `manifest.json` last. Run again, it
   sends only what is missing. `CONCURRENCY` (default 48) sets the connections at once: a whole
   number from 1 to 256, anything else stops the script before it lists or sends anything.
4. Delete the key (API Tokens, the token's menu, Delete) and the file, once `--verify` passes.

Creates: the CORS policy and 155,969 objects under `tl2026.1.0-b63c4427d457/`, 3.36 GB. Takes: 20
minutes (2026-11-30: 153,176 objects in 1,141 s with 96 connections, 134 objects a second, from a
line that uploads about 3 MB/s; with 12 connections it was 19 a second). Costs: about 156,000
Class A operations, 16% of the month's free million; 3.4 of the free 10 GB-month. Undo: delete the
objects under the version (dashboard), and the key.

The first plan used rclone ([`proposed/upload-r2.sh`](proposed/upload-r2.sh), never run): rclone was
not installed on the computer, and the program above needs nothing installed.

### 5. The TeX files' address and cache (the organizer in the dashboard, with the owner present)

1. R2, `openleaf-texlive`, Settings, Custom Domains, Add: `openleaf-tex.seba.zip`. Review the record
   it adds, Connect Domain; "The status takes a few minutes to change from Initializing to Active"
   (R2 public buckets). Public Development URL stays disabled.
2. Zone `seba.zip`, Caching, Cache Rules, Create rule "TeX files": when Hostname equals
   `openleaf-tex.seba.zip`; Cache eligibility "Eligible for cache"; Edge TTL "Use cache-control
   header if present, use default Cloudflare caching behavior if not"; Browser TTL "Respect origin".
3. Zone `seba.zip`, Caching, Tiered Cache: Smart Tiered Cache on (R2's page recommends it; included
   in Free plans, not confirmed on this page).
4. Check, always with an `Origin` header (see "Not confirmed" above):

   ```sh
   U=https://openleaf-tex.seba.zip/tl2026.1.0-b63c4427d457
   curl -sI -H 'Origin: https://openleaf.seba.zip' $U/manifest.json      # 200, access-control-allow-origin, immutable
   curl -sI -H 'Origin: https://openleaf.seba.zip' $U/manifest.json      # again: cf-cache-status: HIT
   curl -sI -H 'Origin: https://openleaf.seba.zip' -H 'Accept-Encoding: br' $U/core/core.data   # content-encoding: br
   curl -sI -H 'Origin: https://openleaf.seba.zip' $U/texmf/no/such/file.sty                   # note the status (404 expected)
   ```

Creates: a DNS record and certificate for `openleaf-tex.seba.zip`, one cache rule. Costs: nothing.
Undo: remove the custom domain (bucket Settings) and the cache rule.

### 6. The relay (the organizer, with the owner present)

```sh
cp infra/release/proposed/relay.wrangler.jsonc apps/relay/wrangler.production.jsonc
(cd apps/relay && bun x wrangler deploy --config wrangler.production.jsonc)
rm apps/relay/wrangler.production.jsonc          # the tests' wrangler.jsonc is never touched
curl https://openleaf-relay.seba.zip/health      # expect: ok
```

An account that never had a Worker must get its `workers.dev` subdomain first: Wrangler stops with
"You need a workers.dev subdomain in order to proceed", and opening Workers & Pages in the
dashboard once creates it. Neither Worker uses it (`workers_dev: false`). The new host name took
about a minute to answer; a computer that asked for it before it existed keeps the "no such name"
answer for a while (check with `curl --resolve` or another resolver).

Creates: the Worker `openleaf-relay`, its Durable Object class `Room` (SQLite-backed, the only kind
on the Free plan), the custom domain `openleaf-relay.seba.zip` with its DNS record and certificate.
Costs: nothing within 100,000 Durable Object requests and 13,000 GB-s a day
([Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)).
Undo: `(cd apps/relay && bun x wrangler delete)` (removes the custom domain; its certificate is
"**not** automatically deleted": remove it in SSL/TLS, Edge Certificates, Workers Custom Domains).

### 7. Build the site with the production variables (the organizer)

1. Write `apps/web/.env.production.local` (ignored by git through `apps/web/.gitignore`, read by Vite
   for `vite build`) with the variables of [`env.md`](env.md). Do **not** set `VITE_E2E_HOOKS`.
2. Notices up to date, build, headers, checks:

   ```sh
   node apps/web/scripts/notices.ts          # rewrites the notices data; commit it if it changed
   (cd apps/web && bun run build)            # apps/web/build/client
   node --env-file=apps/web/.env.production.local infra/release/make-headers.mjs --report-only > apps/web/build/client/_headers
   node --env-file=apps/web/.env.production.local infra/release/checks.mjs
   ```

   `checks.mjs` must print no failure except the report-only notice (open question 1). It refuses: a
   file over 25 MiB, more than 20,000 files, a missing notice (none since 2026-11-30: [`notices.md`](notices.md)),
   no source address, a `localhost` address in the built files, an address outside `seba.zip`, an
   unset variable.

Creates: files on this computer only. Undo: delete `apps/web/build`.

### 8. Google Cloud console (the owner), before the site is live

In the project that holds the OAuth client:

1. **OAuth client** (APIs & Services, Credentials, the Web client): Authorized JavaScript origins, add
   `https://openleaf.seba.zip` (open question 2 for localhost). No redirect URI: the token model opens
   Google's own window.
2. **API key for the Picker**: Websites `https://openleaf.seba.zip/*` and `https://docs.google.com/*`;
   API restrictions: Google Picker API. Its value becomes `VITE_GOOGLE_API_KEY`.
3. **Branding**: app name "Openleaf", support email, logo; home page `https://openleaf.seba.zip/`,
   privacy policy `https://openleaf.seba.zip/privacy`; authorized domain `seba.zip`. Google: "You must
   verify that you own all domains listed in your Authorized domains section"
   ([verification requirements](https://support.google.com/cloud/answer/13464321)). Search Console's
   TXT record now goes into the **Cloudflare** zone, DNS only, and stays there.
4. **Data access**: `drive.file`, `drive.install`, and `drive.appdata` if the settings folder is
   built by then (all non-sensitive).
5. **Drive UI integration**: Open URL `https://openleaf.seba.zip/open`; MIME type
   `application/vnd.texproj+zip`, extension `texproj`.
6. **Audience**: publish to In production, then "Prepare for Verification"
   ([brand verification](https://support.google.com/cloud/answer/13461325)): home page on the verified
   domain, describing the app; privacy policy final (including Zotero's remembered key). No timeline.

Creates: settings only. Undo: remove the origin, the website and the scopes; back to Testing.

### 9. The site (the organizer, with the owner present)

```sh
(cd apps/relay && bun x wrangler deploy --config ../../infra/release/proposed/web.wrangler.jsonc)
```

Creates: the Worker `openleaf-web` (assets only) and the custom domain `openleaf.seba.zip` with its
DNS record and certificate; the site is live with the report-only policy. Costs: nothing. Undo:
`(cd apps/relay && bun x wrangler delete --config ../../infra/release/proposed/web.wrangler.jsonc)`
(then the certificate, as in step 6).

### 10. Enforce the policy (the organizer)

After step 11's checks show no violation in the console:

```sh
node --env-file=apps/web/.env.production.local infra/release/make-headers.mjs > apps/web/build/client/_headers
node --env-file=apps/web/.env.production.local infra/release/checks.mjs      # no failure at all now
(cd apps/relay && bun x wrangler deploy --config ../../infra/release/proposed/web.wrangler.jsonc)
```

### 11. First checks on the live site (the organizer, with the owner present)

The checks a program can make are in `node infra/release/live-check.mjs`: a headless Chromium with
an empty profile opens the pages, runs `/selftest`, compiles a new project on the three engines and
reads the console and the TeX files' answers (2026-11-30: 32 of 32 with the policy enforced). The
checks that need an account (sign-in, Drive, sharing, "Open with", Zotero, mail) stay with the owner.

**What the zone did by itself, seen on the live site on 2026-11-30, and what was set against it**
(zone `seba.zip`; each is a zone setting, so check them again on any new zone):

- Cloudflare added its Web Analytics script (`static.cloudflareinsights.com/beacon.min.js`) to every
  HTML page it served to a browser, although the zone's RUM setting read "off" and no Web Analytics
  site was listed. The Privacy page says the site has no analytics code. Setting it off explicitly
  (`PATCH /zones/{id}/settings/rum`, `{"value":"off"}`) removed the script in under a minute. The
  policy would have blocked the script too; the live check fails if it comes back.
- Network Error Logging was on (`NEL` and `Report-To` headers, reports to `a.nel.cloudflare.com`):
  set off (`settings/nel`, `{"value":{"enabled":false}}`).
- Plain `http://` was served as it is: "Always Use HTTPS" set on (`settings/always_use_https`).

Open `https://openleaf.seba.zip` in Chrome and in Firefox with the developer tools open.

- [ ] `/`, `/es`, `/de`, `/fr`, `/privacy`, `/licenses` and `/es/licenses` load, in their language,
      with status 200 (a 307 to a trailing slash first is expected).
- [ ] `/licenses` shows "source code" with `https://github.com/storrealbac/openleaf`, the app's entry
      shows `Copyright (C) 2026 Sebastián Torrealba and the Openleaf contributors`, and the footer's
      "Source code" goes to the same address.
- [ ] `/projects` and `/p/anything` load the app with status 200 and no redirect to
      `/__spa-fallback` (the `_redirects` rewrites), and `/no-such-page` shows the app's "not found"
      page with status 404 and the policy header.
- [ ] Response headers of `/` and of a file under `/assets/`: the policy, `Cross-Origin-Opener-Policy:
      same-origin-allow-popups`, `Cache-Control` as in [`headers.md`](headers.md). No policy
      violation in the console in any check below.
- [ ] `/selftest`: every check passes.
- [ ] A new project compiles a pdfLaTeX, a XeLaTeX and a LuaLaTeX document; the network panel shows
      the TeX files from `openleaf-tex.seba.zip` with `access-control-allow-origin`, `content-encoding:
      br` on `core.data`, `cf-cache-status: HIT` on a second visit from another browser, and a reload
      fetches none of them again.
- [ ] Spell check underlines a misspelt word, in English and in German.
- [ ] Sign in with Google: the window opens, closes, and the account appears. Save to Drive; reload;
      the project is still there.
- [ ] Share a project with a second account; open the link in another browser profile; approve with
      the Picker; type in both and see the text and the cursors (`wss://openleaf-relay.seba.zip`).
- [ ] Drive's "Open with" opens a `.texproj` file in Openleaf.
- [ ] Zotero: connect a read-only key and import a collection.
- [ ] Mail of `seba.zip` still flows (one message each way, as in A7).
- [ ] The next day: the relay Worker's Metrics and R2's operations against [`limits.md`](limits.md).

## Part C. Publishing again (automatic)

After the first day nobody runs part B by hand. A push to `main` (a merged pull request is one)
publishes itself:

1. `.github/workflows/selftest.yml` runs the static and core layers, each on its own machine, at
   the same time. A push that only changes `docs/` starts nothing.
2. When that run passes, `.github/workflows/deploy.yml` runs `node infra/release/deploy.mjs` on the
   same commit. One publication runs at a time.
3. The script builds the site with the production variables, writes `_headers` with the enforced
   policy, runs `checks.mjs`, publishes, waits, and runs `live-check.mjs`. When the live check fails
   twice, it puts the previous version of the site back (`wrangler rollback`) and the run fails.

**What decides whether something is published.** Every version the script publishes carries its
commit as the version's tag (`wrangler versions view <id> --name openleaf-web --json`,
`annotations."workers/tag"`), so the script knows what is live:

- The site: published unless the commit is the live one or an ancestor of it. A run that finishes
  late never replaces a newer site.
- The relay: published only when a file it is built from differs from the live relay's commit
  (`RELAY_PATHS` in the script: `apps/relay/src`, `packages/relay-core/src`, their `package.json`,
  the production configuration). A new relay version can end the rooms that are open, so a merge
  that does not touch the relay leaves it alone. It is published before the site. Afterwards every
  relay of `VITE_RELAY_URLS` is asked for `/health` (`wss://<host>` at `https://<host>/health`), and
  only the relay the script publishes decides: when it does not answer `ok`, the previous version is
  put back and the site is not published. Another relay of the list that does not answer is a
  `WARNING` line, because putting this relay back would not bring that one up. The published relay
  is the entry at a custom domain of [`proposed/relay.wrangler.jsonc`](proposed/relay.wrangler.jsonc).
  A list that names no such entry stops the script with a `PublishedRelayError`, and a list the app
  would refuse stops it with a `ConfigError`, both before anything is built or published.
- The TeX files: never. A new TeX set is still part B, step 4, by hand
  (`node infra/release/upload-r2.mjs`). Then set the repository variable `VITE_ASSETS_BASE_URL` to
  the new version's folder and run the deploy workflow by hand with "force" (Actions, deploy, Run
  workflow), because no commit changed.

**What it needs on GitHub**: the environment `production` (Settings, Environments), created on
2026-12-01 with one rule: only the branch `main` may use it. It holds:

| Name | Kind | What it is |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | secret | A Cloudflare API token made from the template "Edit Cloudflare Workers", limited to this account and to the zone `seba.zip`. The pipeline uses two of its permissions: Workers Scripts (edit) and Workers Routes (edit). The only secret of the pipeline |
| `CLOUDFLARE_ACCOUNT_ID` | secret | The Cloudflare account that holds the two Workers |
| `VITE_ASSETS_BASE_URL`, `VITE_GOOGLE_CLIENT_ID`, `VITE_GOOGLE_API_KEY`, `VITE_GOOGLE_APP_ID`, `VITE_RELAY_URLS` | variables | The values of [`env.md`](env.md), public by nature |

`infra/release/github-setup.sh` fills all seven from this computer (the owner runs it; it prints no
value). A workflow on another branch, a pull request's for example, cannot read the token: the
environment refuses any branch but `main`. Who can push to `main` can publish, and that is the point.

**By hand, when needed.** The same script, from a clean checkout of the commit to publish, with
Wrangler signed in:

```sh
node --env-file=apps/web/.env.production.local infra/release/deploy.mjs --dry-run   # build and check, publish nothing
node --env-file=apps/web/.env.production.local infra/release/deploy.mjs             # publish
```

**Going back.** `(cd apps/relay && bun x wrangler rollback --name openleaf-web)` puts the previous
version of the site back at once. The next push to `main` publishes again, so revert the commit too.
To stop automatic publishing: Actions, deploy, "Disable workflow".
