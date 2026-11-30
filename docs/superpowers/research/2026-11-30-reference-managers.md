# Reference managers from a static page: Zotero and Mendeley

Research date: 2026-11-30. Every page cited below was read on that date unless a different date is given. "Tested" means a request without credentials was sent from a terminal on 2026-11-30 to see the response headers. Where a fact comes from a forum, a third party or my own reading of source code, the text says so.

## Summary and recommendation

**Zotero can be done with no backend.** The Zotero Web API sends CORS headers to any origin. Those headers allow `Zotero-API-Key`, `Zotero-API-Version` and `If-Modified-Since-Version` in the preflight, and they let JavaScript read `Last-Modified-Version`, `Link`, `Total-Results`, `Backoff` and `Retry-After`. Zotero's only OAuth flow is OAuth 1.0a. It needs a consumer secret and signed requests, and its endpoints on www.zotero.org sent no CORS headers when tested. So the realistic design is that the user creates a read-only API key in their Zotero settings and pastes it into the app. Since about 7 August 2026, the Web API's BibTeX and BibLaTeX export uses the item's native Citation Key field. Better BibTeX 8 and later writes every key into that field, and the field syncs. This means `\cite` keys from the Web API now match what Better BibTeX users see on the desktop, provided they use Zotero 8 or later with a current Better BibTeX.

**Mendeley can probably be done with no backend, but with a poor experience and policy doubts.** The developer portal still documents the OAuth 2.0 implicit flow for browser JavaScript. That flow needs only a client id and no secret. It returns a token that lasts one hour and no refresh token, so the user must authorize again every hour. PKCE is not documented. The preflights to the API and to the token endpoint returned permissive CORS headers. An unauthenticated GET, however, returned a Cloudflare 403 that had no CORS header, so it is unconfirmed whether real API responses are readable from a browser. The developer agreement forbids "multiple applications for a single use case" and building a product "that may compete with Mendeley". This sits badly with an open-source app where every self-hosted deployment registers its own app. Long-lived access (the authorization code flow with a refresh token) needs the client secret, and so it needs a small token-exchange function.

**Recommendation.**

1. Build Zotero first. Use a pasted read-only API key and call the API directly from the browser. Support the personal library and group libraries, with an optional collection filter. Create one linked `.bib` file per source, refreshed by hand with a version check, which costs a single request when nothing has changed. Offer BibTeX or BibLaTeX output, with BibTeX as the default.
2. For `\cite{` search, search the entries already in the project's linked `.bib` files, locally. Do not query the live library on each keystroke.
3. Leave out Zotero OAuth. It would need a function that holds a consumer secret and sees the user's API key in transit. Pasting a key is a one-time, two-minute task for the user.
4. Leave Mendeley out of the first release. If it is added later, start with the implicit flow behind a "session only" warning. Add the token-exchange function only if hourly re-authorization proves unacceptable. First get a written answer from Mendeley support on clause 3.4 of the agreement (see Mendeley question 5).
5. Never store a credential in the project files in Drive. Projects are shared, so collaborators would receive the key. Store the Zotero key in IndexedDB on the user's device, give the user a "forget key" button, and keep the Mendeley token in memory only.

---

## Zotero

### Z1. Authentication from a browser with no backend

**API keys.** The Web API basics page says: "Accessing non-public libraries requires use of an API key. Third-party developers should use OAuth to establish credentials or instruct their users to create dedicated keys for use with their services. End users can create API keys via their Zotero account settings." ([Web API basics](https://www.zotero.org/support/dev/web_api/v3/basics), page footer "last updated 2026-07-29")

**Key permissions.** The key-creation form is at `https://www.zotero.org/settings/keys/new`. It needs a login, so I could not read it (tested: 303 redirect to `/user/login`). The OAuth page documents the same form's fields as parameters that pre-fill it ([OAuth key exchange](https://www.zotero.org/support/dev/web_api/v3/oauth), last updated 2017-11-27):

- `library_access`: read access to the personal library's items.
- `notes_access`: read access to the personal library's notes.
- `write_access`: write access to the personal library.
- `all_groups`: `none`, `read` or `write`, applied to current and future groups.

Per-group permissions exist. The `/keys/current` response has `access.user` and `access.groups` objects, as shown by the dataserver's own test ([keys.test.js](https://github.com/zotero/dataserver/blob/master/tests/remote/tests/3/keys.test.js)). The on-screen labels of the form are my inference from these parameter names. A key is read-only when write access is left unticked.

**Key lifetime.** "The key will be valid indefinitely, unless it is revoked by the user manually." ([OAuth key exchange](https://www.zotero.org/support/dev/web_api/v3/oauth))

**OAuth.** "Zotero supports OAuth 1.0a for API key exchange." The endpoints are `https://www.zotero.org/oauth/request`, `/oauth/authorize` and `/oauth/access`. Apps register at `https://www.zotero.org/oauth/apps` to get a client key and a client secret, which are used "during all future OAuth handshakes". The example signs its requests with HMAC-SHA1. The flow ends by returning the API key as `oauth_token_secret`, together with `userID` ([OAuth key exchange](https://www.zotero.org/support/dev/web_api/v3/oauth)). The basics page says: "While Zotero currently supports only OAuth 1.0a, when support for OAuth 2.0 is added, clients will no longer need to extract the API key…" ([Web API basics](https://www.zotero.org/support/dev/web_api/v3/basics)). That sentence is a plan, not a release.

I found no PKCE, no public-client flow and no OAuth 2.0 endpoint. In the dataserver source, the only OAuth 2.0 handling is code that accepts `Authorization: Bearer <apikey>` ([ApiController.php](https://github.com/zotero/dataserver/blob/master/controllers/ApiController.php), around line 258). The OAuth server itself runs on the zotero.org website, whose code is not public, so absence there cannot be proven from source. A November 2025 forum question about OAuth 2.0 status got no answer from staff, who pointed to the zotero-dev list instead ([forum thread](https://forums.zotero.org/discussion/comment/503108)).

**CORS on the OAuth endpoints (tested).** An `OPTIONS` and a `POST` to `https://www.zotero.org/oauth/request` with an `Origin` header both returned 400 with no `Access-Control-*` headers. So even with the secret embedded in the page, which would be wrong anyway, a browser could not complete OAuth 1.0a directly.

**Realistic option: a pasted key.** The user would do this:

1. Open zotero.org, sign in, and go to Settings, then Security (or Feeds/API in older layouts), then "Create new private key". The app can link straight to `https://www.zotero.org/settings/keys/new`.
2. Name the key, for example "Openleaf".
3. Under Personal Library, tick "Allow library access". Leave notes and write access unticked.
4. Under Default Group Permissions, choose "Read Only" to include group libraries. Alternatively, choose per-group access.
5. Save, copy the key and paste it into the app. The app calls `GET /keys/current` to get the user id and check the permissions.

The menu names in step 1 are not confirmed, because the settings page needs a login. Open question 1 below covers them.

### Z2. CORS on the Web API

The dataserver sets these headers whenever the request has an `Origin` header ([ApiController.php](https://github.com/zotero/dataserver/blob/master/controllers/ApiController.php), lines 135–143; last commit to the repository 2026-11-28):

```
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: HEAD, GET, POST, PUT, PATCH, DELETE
Access-Control-Allow-Headers: Authorization, Content-Type, If-Match, If-None-Match, If-Modified-Since-Version, If-Unmodified-Since-Version, Zotero-API-Key, Zotero-API-Version, Zotero-Schema-Version, Zotero-Write-Token
Access-Control-Expose-Headers: Backoff, ETag, Last-Modified-Version, Link, Retry-After, Total-Results, Zotero-API-Version, …
Access-Control-Max-Age: 86400
```

`OPTIONS` requests end right after the headers are sent (line 149). **Tested:** a preflight to `https://api.zotero.org/users/1/items` from `Origin: https://app.example` that asked for `zotero-api-key, zotero-api-version, if-modified-since-version` returned 200 with exactly these headers. A 403 response to an unauthenticated GET also carried them, so a browser can read error statuses too. Because the allowed origin is `*`, `localhost:5173` and production behave the same.

**Key in the query string.** The basics page lists three ways to send a key: `Zotero-API-Key: <key>`, `Authorization: Bearer <key>`, or `key=<key>` "(not recommended)". It recommends a header "as it allows use of URLs returned from the API (e.g., for pagination) without modification" ([Web API basics](https://www.zotero.org/support/dev/web_api/v3/basics)). From general web practice, not from Zotero's docs: a key in a URL ends up in browser history, developer-tool logs, proxy and server logs, and possibly `Referer` headers. The `Link` URLs for pagination would also need the key added back each time. The one gain is skipping the preflight, and that is worth little because the preflight is cached for 24 hours. Use the header.

### Z3. The calls

All paths below are on `https://api.zotero.org`. Send `Zotero-API-Version: 3` and `Zotero-API-Key: <key>` with each one. Sources: [Web API basics](https://www.zotero.org/support/dev/web_api/v3/basics) and [syncing](https://www.zotero.org/support/dev/web_api/v3/syncing) (last updated 2022-08-14).

| Purpose | Call |
|---|---|
| User id and permissions of the key | `GET /keys/current`. Returns `key`, `userID`, `username`, `displayName` and `access.user` / `access.groups`. Without the key header it returns 403. This path is not in the basics page; it is shown in the dataserver tests ([keys.test.js](https://github.com/zotero/dataserver/blob/master/tests/remote/tests/3/keys.test.js)). The documented alternative is `GET /keys/<key>`, which puts the key in the URL. |
| Groups | `GET /users/<userID>/groups`: "The set of groups the current API key has access to, including public groups the key owner belongs to". |
| Collections | `GET <prefix>/collections`, `<prefix>/collections/top` and `<prefix>/collections/<key>/collections`, where `<prefix>` is `/users/<userID>` or `/groups/<groupID>`. |
| Items as BibTeX | `GET <prefix>/items?format=bibtex&limit=100&start=N`, or `<prefix>/collections/<key>/items?...` for one collection. Use `format=biblatex` for BibLaTeX. |
| Items as JSON with an export string | `GET <prefix>/items?format=json&include=data,bibtex` (or `biblatex`). `include` accepts export formats, which "return data in the specified format for each item". |
| Changed items | Add `since=<libraryVersion>`. |
| Deleted items | `GET <prefix>/deleted?since=<libraryVersion>` returns `{collections, searches, items, tags}` arrays of keys. |
| Search | `GET <prefix>/items?q=<text>&qmode=titleCreatorYear` (the default mode; `everything` includes full text). |

**Export formats.** The `format` export values include `bibtex`, `biblatex`, `csljson`, `ris` and others, and are valid only for item requests. "`limit` is required for export formats", with a range of 1–100 ([Web API basics](https://www.zotero.org/support/dev/web_api/v3/basics)). Notes and attachments are skipped by the export translator itself: `if (item.itemType == "note" || item.itemType == "attachment") continue;` ([BibTeX.js](https://github.com/zotero/translators/blob/master/BibTeX.js), line 1363).

**Paging.** `limit` is 1–100 with a default of 25, and `start` defaults to 0. `Total-Results` gives the count. `Link` gives `first`, `prev`, `next` and `last`. Both headers are exposed to JavaScript.

**Rate limits.** `Backoff: <seconds>` can arrive on any response, including a success. The client should then finish only what it needs for consistency and pause. `429` means too many requests or too much concurrency; wait `Retry-After` seconds, or back off exponentially if that header is missing. `Retry-After` can also come with a 503. The docs also ask clients to make no more than 4 concurrent requests ([Web API basics](https://www.zotero.org/support/dev/web_api/v3/basics)). The production numbers are not public. The sample config file in the dataserver repository uses token buckets, with a fallback of 20 requests per second and a burst of 100 that only logs. It also charges database query time, which catches "deep 'start' offsets in large libraries" ([rate_limits.inc.php-sample](https://github.com/zotero/dataserver/blob/master/include/config/rate_limits.inc.php-sample)). That is a sample, not the deployed setting.

**Refreshing only what changed.** Multi-object responses carry `Last-Modified-Version`. Sending `If-Modified-Since-Version: <v>` returns `304 Not Modified` when nothing in the library changed. `since=<v>` returns only objects changed after `v`. Conditional requests are not supported for single objects ([Web API basics](https://www.zotero.org/support/dev/web_api/v3/basics)). The sync guide says to restart if `Last-Modified-Version` changes during a run ([syncing](https://www.zotero.org/support/dev/web_api/v3/syncing)).

The refresh plan that follows from these facts (my design, not Zotero's):

1. Store `lastVersion` for each linked source.
2. On refresh, send `GET <prefix>/items?format=versions&since=<lastVersion>` (or the collection path) with `If-Modified-Since-Version`. A 304 response means you are done, after one request.
3. Otherwise, either refetch the full export in pages of 100 (simple, and correct for keys, see Z4), or fetch only the changed keys with `itemKey=<up to 50>&format=json&include=bibtex` and remove the keys listed by `/deleted`.

For libraries under a few thousand items, the full refetch is simpler and avoids the key collision issue in Z4.

### Z4. Citation keys

**What the export translator does.** The Web API's BibTeX and BibLaTeX exports run Zotero's translators. Their key function, `buildCiteKey`, works in this order ([BibTeX.js](https://github.com/zotero/translators/blob/master/BibTeX.js), lines 1274–1338, `lastUpdated` 2026-08-03; [BibLaTeX.js](https://github.com/zotero/translators/blob/master/BibLaTeX.js), lines 413 onward, `lastUpdated` 2026-04-01):

1. If the Extra field has a `Citation Key: …` line, use it.
2. Otherwise, if the item has the native `citationKey` field, use it.
3. Otherwise, build a key from `%a_%t_%y`: the first creator's last name in lower case, the first title word that is not a stop word, and the year. For example, `smith_climate_2019`. For items added in 2020 or later, all characters except `a-z0-9_-` are removed. If two items in the same export get the same key, the later ones get `-1`, `-2` and so on.

My inference from the code: the collision counter lives inside one export run, which means one API response of at most 100 items. So when generated keys collide, the suffixes can differ between pages and between refreshes. Generated keys also change when the title or year is edited. Generated keys are therefore not stable. Stored keys (steps 1 and 2) are.

**Native citation keys.** Zotero's schema added "`citationKey` to all item types" in a commit dated 2025-12-19 ([zotero-schema commit 55a1312](https://github.com/zotero/zotero-schema/commit/55a13120bab31e95d6dc88a82fbfa4bbb60e069c)). **Tested:** `https://api.zotero.org/schema` (version 42) lists `citationKey` on 37 item types. A Zotero developer wrote that "the only change we made — in 7.0.31 — was to introduce an official Citation Key field and add auto-migration of known fields from Extra into the official fields" ([forum, April 2026](https://forums.zotero.org/discussion/130917/zotero-8-9-bbt-and-citation-keys)). Zotero itself does not generate keys into this field. This is stated by a forum participant and agreed with in a thread where Zotero staff took part ([forum, August 2026](https://forums.zotero.org/discussion/133115/bibtex-export-via-the-web-api-now-returns-stored-citation-keys-instead-of-generated-ones)).

**The Web API now honours stored keys.** On 7 August 2026, Zotero's lead developer wrote that "export functionality in the web API wasn't aware of the new Citation Key field. It now is." A user there reported that keys from a group library changed between 30 July and 6 August 2026, from generated `%a_%t_%y` keys to stored ones ([forum thread 133115](https://forums.zotero.org/discussion/133115/bibtex-export-via-the-web-api-now-returns-stored-citation-keys-instead-of-generated-ones)). This is a forum post by staff, not a changelog entry. The [Zotero changelog](https://www.zotero.org/support/changelog) (covering 10.0–10.0.9, latest 10 November 2026) does not mention citation keys.

**Better BibTeX.** The BBT README says: "With the advent of Zotero 8, items have a Zotero-native citation key field. This has replaced the BBT citation key field." Pinned keys were moved out of Extra into the native field. "Keys are *always* pinned now." BBT migrates its stored keys into the native field. "Upside to all of this is that keys will sync." ([BBT README](https://github.com/retorquere/zotero-better-bibtex/blob/master/README.md); latest release v9.0.77, 2026-11-03.) The BBT source writes generated keys with `item.setField('citationKey', …)` ([key-manager.ts](https://github.com/retorquere/zotero-better-bibtex/blob/master/content/key-manager.ts), around line 473). Migration has had bugs, with some users finding keys blank after migrating ([BBT issue 3407](https://github.com/retorquere/zotero-better-bibtex/issues/3407), February 2026).

There is a contradiction about the version. BBT says the field came with Zotero 8, and Zotero staff say 7.0.31. For planning, assume Zotero 8 or later with BBT 8 or later.

**What this means for users.**

- With Zotero 8 or later and a current BBT, Web API keys should equal the user's BBT keys, and they stay stable until the user changes them.
- With an old setup (Zotero 7 with BBT 6 or 7, or no sync), the Web API sees only keys pinned into Extra as `Citation Key:`. Every other item gets the generated `%a_%t_%y` key, which differs from what the user sees in BBT.
- Without BBT, keys are generated and unstable unless the user types a Citation Key by hand.

The app should show a warning when many entries have generated-looking keys. That warning is my suggestion. Overleaf's own page warns that "updates to the Zotero platform sometimes cause citation keys to change" (see Z5).

### Z5. How Overleaf's Zotero integration behaves

Source: [Overleaf docs, Zotero](https://docs.overleaf.com/integrations-and-add-ons/reference-manager-integrations/zotero) (no date shown); the older [learn article](https://www.overleaf.com/learn/how-to/How_to_link_Zotero_to_your_Overleaf_account) agrees.

- It is a premium feature. Free users export a `.bib` from Zotero and upload it.
- Linking happens once, in Account Settings under Reference Managers. The user sees Zotero's "New Key" screen and chooses "Accept Defaults". This is the OAuth 1.0a flow, which needs a server.
- **Linked `.bib` file:** this imports a whole "My Library" or one Group Library into a project as one read-only `.bib` file, named by the user (for example `articles.bib`). "All references within a particular Zotero library, and any folders it might contain, are imported as a flat list." The user cannot choose a single collection. Updates are manual, through a Refresh button at the top of the file preview. The data is copied "as provided" by Zotero's API. The page does not say whether the output is BibTeX or BibLaTeX.
- **Zotero Sync:** this keeps an account-level Overleaf "Library" in step with chosen collections, one way and on a schedule, with a cap on size.
- **Advanced reference search:** this searches Zotero from the `\cite{}` autocomplete. Each cited reference is added to an editable `.bib` file in the project.
- Groups: if group permissions change, the user selects "Re-link your account".
- Keys: "Updates to the Zotero platform sometimes cause citation keys to change," and keys can differ between export methods.

Our version can improve on two points: letting the user choose a collection, and offering BibLaTeX.

### Z6. Terms and policy

- No API-specific terms were found. The [Terms of Service](https://www.zotero.org/support/terms/terms_of_service) (effective 7 October 2014; page last updated 2026-06-13) do not mention the API. They forbid robots and scrapers (6(h)), "an undue burden on the Services" (6(j)), and "commercial or promotional distribution … of the Services" without permission (6). A client that the user drives, using the user's own key, fits the documented "instruct their users to create dedicated keys" path.
- App registration is needed only for OAuth (`https://www.zotero.org/oauth/apps`). With pasted keys, nothing is registered, and self-hosters need nothing either.
- No attribution rule was found. Rate behaviour is described in Z3.

---

## Mendeley

### M1. State of the API and its OAuth flows

- **Availability.** The [developer portal](https://dev.mendeley.com/) is online. Its only notice is about the early-2021 refocus, which retired profiles, followers, public groups and similar features. The [API changes support page](https://www.elsevier.support/mendeley/answer/mendeley-api-changes) was last updated 18 February 2021 and lists removed endpoints. I found no notice that closes registration or the API. The registration page `https://dev.mendeley.com/myapps.html` answered 200 (tested). Whether a new app can still be registered today needs an account to confirm (open question 6).
- **Registration.** Apps are registered at "My Applications" with a name, a description, a single redirect URL and a generated secret ("make a note of the secret now as you will not be able to retrieve it later"). "Registration is free, and you can register as many applications as you wish." ([Application registration](https://dev.mendeley.com/reference/topics/application_registration.html), no date shown.) One redirect URL per app means localhost and production need separate apps. That is my inference from the singular field.
- **Flows.** The portal documents three flows ([Authorization overview](https://dev.mendeley.com/reference/topics/authorization_overview.html)): Authorization Code for confidential clients, Implicit for public clients such as browser JavaScript, and Client Credentials, which reaches the catalog only. PKCE is not mentioned anywhere I read.
- **Implicit flow** ([Implicit](https://dev.mendeley.com/reference/topics/authorization_implicit.html)): `GET https://api.mendeley.com/oauth/authorize?client_id=…&redirect_uri=…&response_type=token&scope=all&state=…`. "Access tokens have a limited lifetime, and expire after one hour." No refresh token is issued, and the user must authorize again. No secret is needed. This is the only documented flow a static page can complete.
- **Authorization code flow** ([Auth code](https://dev.mendeley.com/reference/topics/authorization_auth_code.html)): the token endpoint is `POST https://api.mendeley.com/oauth/token` with HTTP Basic client id and secret (or `client_id` and `client_secret` in the body). It returns `expires_in: 3600`. "A refresh token is valid indefinitely." A refresh can return a new refresh token. The redirect URI must match the registered one.
- **Official JavaScript SDK.** `@mendeley/api` 10.1.0 (npm, modified 2025-02-07) still ships `implicitGrantFlow` "for purely client-side applications … which only requires a client id". Its examples use a `http://localhost:8111/examples/` redirect URL. Its refresh flow "should only be used by clients that will not leak your client secret" ([npm registry entry](https://registry.npmjs.org/@mendeley/api)). This is first-party, but its source repository is not public. The `Mendeley` GitHub organization has no JavaScript SDK repository, and the Python SDK is archived.

The OAuth 2.0 Security Best Current Practice (RFC 9700) advises against the implicit flow. That is general knowledge, not a Mendeley source. Mendeley still documents only that flow for public clients.

### M2. CORS

Tested from `Origin: https://app.example`:

- The preflight to `https://api.mendeley.com/documents` returned 200 with `access-control-allow-origin: *` and `access-control-max-age: 600000`. It echoed back whatever method and headers were requested, even `PATCH` and `x-foo-bar`.
- The preflight to `https://api.mendeley.com/oauth/token` behaved the same way for `POST` with `content-type, authorization`.
- An unauthenticated `GET /documents` returned a Cloudflare `403` with an empty body and **no** `Access-Control-Allow-Origin`. This may be Cloudflare treating a terminal client as a bot. It is not known whether authenticated responses carry the header. If they do not, nothing works from a browser. Open question 7 covers this.
- A dummy `POST /oauth/token` with no real credentials returned `403 {"message":"Credentials are required to access this resource."}`, and the CORS headers were not checked on it.

No Mendeley documentation page I read mentions CORS. The SDK's browser-only implicit flow suggests that CORS works on real responses, but that is inference.

### M3. The calls

Source: [API reference](https://dev.mendeley.com/methods/) and [Pagination](https://dev.mendeley.com/reference/topics/pagination.html). All calls are on `https://api.mendeley.com` with `Authorization: Bearer <token>`.

| Purpose | Call |
|---|---|
| Current user | `GET /profiles/me`, `Accept: application/vnd.mendeley-profiles.1+json` |
| Documents as BibTeX | `GET /documents?view=bib&limit=500`, `Accept: application/x-bibtex`. This returns "A paginated list of BiBTex documents". |
| Documents of a group | Add `group_id=<id>` to `/documents`. |
| Changes | `modified_since` and `deleted_since` (ISO 8601) on `/documents`; `GET /deleted_documents?since=…` |
| Folders | `GET /folders` (`application/vnd.mendeley-folder.1+json`, takes `group_id`). `GET /folders/{id}/documents` returns **only document ids**, so a folder export would need the documents fetched separately. `/documents` has no `folder_id` parameter. |
| Groups | `GET /groups/v2`, `Accept: application/vnd.mendeley-group-list+json` (v1: `application/vnd.mendeley-group.1+json`) |

- **Paging.** The default page is 20 items and the maximum is 500. A `Link` header gives `first`, `previous`, `next` and `last`, and the client "must follow the relationship links". `Mendeley-Count` appears on the first page only. Whether `Link` and `Mendeley-Count` are exposed to JavaScript (`Access-Control-Expose-Headers`) is unknown. If they are not, the browser cannot page through results. Open question 7 covers this.
- **Rate limits.** No numbers are documented. The only mention is the 429 entry, "We've rate limited you. Contact api-support@mendeley.com." ([API reference](https://dev.mendeley.com/methods/)). The agreement asks developers to avoid "excessive and unnecessary use" (clause 3.1.3).

### M4. Citation keys

The document model has `citation_key`, "Identifier used by BibTeX when citing documents", up to 255 characters, returned in the `bib` view ([API reference](https://dev.mendeley.com/methods/)). The documented sample BibTeX entry has the key `Armbrust2009`, in author-year form. Two things are not documented: whether the BibTeX output uses `citation_key` when it is set, and how keys are generated when it is empty. That they are author-year, and that a collision gets a letter suffix, is an inference from the sample and from Mendeley Desktop's old behaviour. Overleaf warns that keys "may differ" between methods (see M6).

### M5. Policy

The [API Service Agreement](https://dev.mendeley.com/terms-and-conditions.html) ("Version 22nd April 2020") says:

- 1.3: the license covers using the APIs "to develop and test Your software application". Production use is not mentioned separately.
- 3.1.2: use only the key issued for your own application.
- **3.4: "Developer not permitted to register multiple applications for a single use case."** White-label versions count as one use case, except separate dev, staging and prod instances. This makes "every deployment registers its own app" doubtful. A single project-owned registration, with one app each for localhost and production, fits the clause better. Self-hosters registering their own copies might each count as the same use case. This is my reading, not a ruling.
- **3.6:** no use of the APIs to build a product "that may compete with Mendeley", commercial or not. A LaTeX editor is not a reference manager, so the risk looks low. The clause is still broad.
- 3.3: written permission is needed to use Mendeley trademarks in promotion. Showing a plain "Mendeley" label next to the import option is probably fine, but this is not confirmed.
- 2.2: access can be suspended. 5.1: the agreement ends after 90 days without the client id being used.
- Nothing addresses open-source distribution of a client id. For the implicit flow, the client id is not secret by design.

### M6. How Overleaf's Mendeley integration behaves

Source: [Overleaf docs, Mendeley](https://docs.overleaf.com/integrations-and-add-ons/reference-manager-integrations/mendeley).

- It is a premium feature. Linking is done in Account Settings under Reference managers, by logging in to Mendeley.
- Import goes through File, Upload file, "From Mendeley". The user names the file, and it is created as a read-only `.bib` with an import arrow in the file tree. The default is the whole library, or one group can be chosen. "Overleaf does not support importing Mendeley **folders**." Refresh is done with a Refresh button.
- Advanced reference search can add single references to an editable `.bib`, but "cannot bring in individual references from a Mendeley group".
- The data is copied "as provided", and keys may vary between methods.

---

## Both services

### Smallest backend, if one is needed

- **Zotero OAuth (not recommended).** A stateless function would hold the consumer secret and do three things: sign `/oauth/request`; let the browser redirect to `/oauth/authorize`, holding the temporary token secret itself; and sign `/oauth/access` with the verifier. It would then return `userID` and the API key. The function would see the consumer secret, the temporary tokens and **the user's long-lived API key**, once, in transit. It would never see library data, because the browser then calls `api.zotero.org` directly. Pasting a key avoids all of this.
- **Mendeley long-lived access.** A stateless function would hold the client secret and expose two endpoints:
  - `POST /mendeley/token {code, redirect_uri}`, which returns `{access_token, refresh_token, expires_in}`.
  - `POST /mendeley/refresh {refresh_token}`, which returns new tokens.

  The function would see the authorization code, the access token (good for one hour, full `scope=all` access to the library) and the refresh token, which is valid indefinitely. It would see no library data unless it chose to call the API, and it must not log request bodies. Every hourly refresh would pass through it. It fits next to the planned Cloudflare Worker. Clause 3.4 still has to be settled, because self-hosters would need their own secret.

### Where credentials live

| Design | Credential | Where it lives | Risk |
|---|---|---|---|
| Zotero pasted key | Read-only API key, no expiry | IndexedDB on the app's origin, on this device only. Optionally wrapped with a non-extractable WebCrypto key. | XSS on our origin could read it; WebCrypto wrapping only stops raw copying off the disk. The key can only read, and the user can revoke it on zotero.org. |
| Zotero key, session only | Same | Memory | The user pastes it again each session. This is the safest choice and the most annoying. |
| Mendeley implicit | Access token, 1 hour | Memory, or `sessionStorage` at most | Low, because of the short life. |
| Mendeley with a function | Refresh token, no expiry | IndexedDB, or an `HttpOnly` cookie set by the function | Long-lived and covers the whole library. A cookie keeps it out of reach of page scripts but needs the function on a related origin. |

Rules for every design:

- Never put a credential in project files in Drive, because projects are shared with collaborators.
- Never put a credential in URLs.
- Keep linked-source metadata (service, library id, collection, format, `lastVersion`) in the project, but not the key.
- A strict Content-Security-Policy on the app lowers the XSS risk for all of them.

The least risky choice that is still usable is the Zotero key stored in IndexedDB, with a "forget" button and a link to revoke it.

---

## Open questions that need a real account

Each step uses a throwaway account and a test library.

1. **Zotero key form.** Sign in at zotero.org, open `https://www.zotero.org/settings/keys/new`, and write down the exact labels: personal library access, notes, write, default group permission, and per-group choices. Use them in the in-app instructions.
2. **Zotero CORS with a real key.** On `http://localhost:5173`, run `fetch('https://api.zotero.org/keys/current', {headers: {'Zotero-API-Key': KEY, 'Zotero-API-Version': '3'}})`. Confirm that the JSON is readable and shows `userID` and `access`. Repeat for `/users/<id>/items?format=bibtex&limit=100`, and confirm that `Total-Results`, `Link` and `Last-Modified-Version` can be read from `response.headers`.
3. **Zotero conditional refresh.** Repeat the export with `If-Modified-Since-Version: <Last-Modified-Version>`, and expect a 304. Edit one item in Zotero and expect a 200 with a higher version.
4. **Zotero keys with BBT.** With Zotero 8 or later and BBT 8 or later, sync a library of about 150 items that includes two items generating the same key. Compare the Web API `format=bibtex` keys with BBT's keys. Repeat for `format=biblatex`, and for `format=json&include=bibtex` (per item, so check whether collisions get suffixes). Repeat with an item that has no stored key, and check whether the generated key changes across pages.
5. **Zotero group libraries.** With a key set to "Read Only" for all groups, confirm that `/users/<id>/groups` lists the groups and that `/groups/<gid>/items?format=bibtex` works. Then create a key with per-group access, and confirm that a group left out returns 403.
6. **Mendeley registration.** Sign in at `https://dev.mendeley.com/myapps.html` and try to register an app with the redirect `http://localhost:5173/auth/mendeley`. Write down whether terms are shown, whether more than one redirect URL is allowed, and whether the implicit flow works for the app. Ask api-support@mendeley.com in writing about clause 3.4 for an open-source client with self-hosted deployments, and about clause 3.6.
7. **Mendeley CORS with a token.** From `localhost:5173`, complete the implicit flow. Then run `fetch('https://api.mendeley.com/documents?view=bib&limit=500', {headers: {Authorization: 'Bearer ' + t, Accept: 'application/x-bibtex'}})`. Confirm that the body is readable and that `Link` and `Mendeley-Count` appear in `response.headers`. If they do not, paging from a browser is impossible.
8. **Mendeley PKCE.** Try the authorize URL with `response_type=code&code_challenge=…&code_challenge_method=S256`, then `POST /oauth/token` with `code_verifier` and no secret. Write down whether a token is issued. If it is, the secret and the function are not needed.
9. **Mendeley silent re-authorization.** After the one-hour token expires, open the authorize URL again in a hidden iframe or a popup while still logged in. Write down whether it returns a new token without a prompt, and whether the login page (Elsevier ID) blocks being framed.
10. **Mendeley citation keys.** In Mendeley Reference Manager, set a custom citation key on one item, if the UI allows it. Export through the API with `view=bib`, and check whether that key is used. Create two items by the same author in the same year and see how the collision is resolved.
11. **Mendeley folders.** Confirm that `/folders/{id}/documents` returns ids only, and measure how many requests a 200-item folder needs.

## Facts not confirmed from a primary source

- The labels and menu path of Zotero's key form, because the page needs a login.
- That Zotero offers no OAuth 2.0 or PKCE today. The docs say "currently supports only OAuth 1.0a", but the OAuth server code is not public.
- Zotero's production rate-limit numbers. Only a sample config is public.
- That the Web API export honours the native Citation Key field. The source for this is a forum post by Zotero's lead developer on 7 August 2026, not a changelog.
- The Zotero version that introduced the native field: 7.0.31 according to staff, Zotero 8 according to the BBT README.
- That Mendeley API responses (not preflights) carry `Access-Control-Allow-Origin` and expose `Link` and `Mendeley-Count`.
- Whether Mendeley accepts PKCE, and whether new apps can still be registered.
- How Mendeley's BibTeX export chooses citation keys, and whether `citation_key` overrides the generated key.
- Whether clause 3.4 of the Mendeley agreement allows per-deployment registration, and whether clause 3.6 could apply to a LaTeX editor.
- Whether Overleaf's linked file is BibTeX or BibLaTeX, because its docs do not say.
