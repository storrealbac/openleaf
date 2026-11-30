# GitHub sync from a static page

> **Not built.** On 2026-11-30 the user decided not to build GitHub sync. This note is kept as a record of what was found, in case the question comes back. No plan exists for it.

Research date: 2026-11-30. Every page cited was read on that date. "Tested" means a request was sent from a terminal on 2026-11-30 with an `Origin: https://app.example` header, to see the response headers. The device-flow test used the public client id of GitHub's own command-line tool, and no token was created. Marks: **[primary]** is the provider's own documentation, reference, terms or source; **[secondary]** is a forum or third party; **[inference]** is my reading.

## Summary and recommendation

**Every GitHub OAuth flow ends at `https://github.com/login/oauth/access_token`, and that endpoint sends no CORS headers.** Tested: a `POST` to it and to `https://github.com/login/device/code` returned 200 with JSON but no `Access-Control-Allow-Origin`, and an `OPTIONS` preflight returned 404. A browser page therefore cannot read the token, whatever the flow. The web flow and the GitHub App flow also require the client secret. PKCE is supported, but GitHub "does not distinguish between public and confidential clients", so PKCE does not remove the secret. The device flow needs no secret but hits the same CORS wall.

**The REST API itself works from any origin.** "The REST API supports cross-origin resource sharing (CORS) for AJAX requests from any origin." Tested: `api.github.com` answers with `Access-Control-Allow-Origin: *` and exposes `ETag`, `Link` and the rate-limit headers.

**So with no server, the only sign-in is a fine-grained personal access token that the user pastes.** It can be limited to one repository, with Contents read and write, and an expiry of up to 366 days.

**Recommendation.**

1. **Sign in with a pasted fine-grained token.** The user creates it at Settings, Developer settings, Fine-grained tokens, chooses "Only select repositories", picks the one repository, sets **Contents: Read and write** (Metadata: Read comes with it), and an expiry (default 30 days). Cost to the user: a token to create, about two minutes, and again when it expires. The app links to the token page and checks the token with `GET /repos/{owner}/{repo}`. The user creates the repository on GitHub; creating it from the app would need Administration write.
2. **Keep the token on the device only.** Store it in IndexedDB on this origin, never in the project file in Drive (collaborators would get it), never in a URL. Offer "Forget token" and a link to revoke it. Each collaborator who wants to sync uses their own token. Store the link itself (`owner/repo`, branch, last synced commit sha, file sha map) in the project.
3. **Push and pull with the Git database API**, one commit per push: create blobs for changed files, one tree with `base_tree` (and `sha: null` for deletions), one commit with the last synced commit as parent, then `PATCH` the branch ref **without** `force`. If the ref moved, the update fails; the app then pulls first. Pull reads the commit's tree recursively and fetches only blobs whose sha differs from the stored map.
4. **Detect changes with blob shas computed in the browser** (`SHA-1("blob " + byteLength + "\0" + bytes)`), compared against the tree at the last synced commit and against the remote head. Files changed on one side only are applied automatically. A file changed on both sides is a conflict: do as Overleaf does and never force: push the app's version to a new branch named with the date and time, and tell the user to merge it on GitHub with a pull request. Offer, for text files, a simple three-way line merge later.
5. **Fallback and server option.** If pasted tokens prove too hard for users, add one stateless token-exchange function for a GitHub App (D5). It holds the client secret and sees the code and the user's token in transit, never repository content. Until then the feature costs nothing to host.

---

## G1. Sign-in with no server

### OAuth app, web flow

- Token request: `POST https://github.com/login/oauth/access_token`. `client_secret` is "**Required.** The client secret you received from GitHub for your OAuth app." ([Authorizing OAuth apps](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)) **[primary]**
- PKCE: `code_verifier` is "Strongly recommended" and "Required if `code_challenge` was sent during the user authorization" (same page) **[primary]**. The July 2025 changelog adds PKCE but says "GitHub does not distinguish between public and confidential clients" and does not mention the secret ([PKCE changelog](https://github.blog/changelog/2025-07-14-pkce-support-for-oauth-and-github-app-authentication/)) **[primary]**. So PKCE does not replace the secret. **[inference]**
- CORS: the docs say only "CORS pre-flight requests (OPTIONS) are not supported at this time" for the authorize step (same page) **[primary]**. Tested: the token endpoint returned no `Access-Control-Allow-Origin` on `POST`, and 404 on `OPTIONS`. A browser cannot read its answer.
- Verdict: does not work from a static page. Even with the secret shipped in the page (which GitHub's best-practices page admits public clients must do: "You do have to ship the client secret in the application's code", [Best practices for GitHub Apps](https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/best-practices-for-creating-a-github-app) **[primary]**), the response is unreadable.
- Token life: since 14 August 2026, "Short-lived tokens are enabled by default for all new applications": eight-hour access tokens and six-month refresh tokens ([changelog 2026-08-14](https://github.blog/changelog/2026-08-14-multiple-redirect-uris-and-token-refresh-for-oauth-apps)) **[primary]**. OAuth apps can now register up to 10 redirect URIs (same changelog).

### Device flow

- Endpoints: `POST https://github.com/login/device/code`, then poll `POST https://github.com/login/oauth/access_token`. "The `client_secret` is not needed for the device flow." It is meant for "apps that don't have access to a web browser", "a headless application, such as a CLI tool" ([Authorizing OAuth apps](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)) **[primary]**. For GitHub Apps it must be enabled in the app settings, and "If your app runs in the browser, you should use the web application flow" ([User access token for a GitHub App](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)) **[primary]**.
- Tested: `POST /login/device/code` returned 200 with a `user_code`, and the token poll returned 200 with an error body, both **without** `Access-Control-Allow-Origin`. Both requests can be sent without a preflight (form body, `Accept: application/json`), but the browser blocks reading the response.
- Verdict: does not work from a static page. A refresh of a device-flow token needs no secret ("Required unless the token was generated using the device flow", [Refreshing user access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens)) **[primary]**, but it goes to the same endpoint.

### GitHub App with user access tokens

- Web flow token exchange: `client_secret` "**Required.** The client secret for your GitHub App." PKCE: `code_challenge_method` must be `S256`; "the `plain` code challenge method is not supported." Tokens: "By default, the user access token expires after 8 hours"; "The refresh token expires after 6 months." ([User access token for a GitHub App](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)) **[primary]**
- Refresh needs the secret too, except for device-flow tokens ([Refreshing user access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens)) **[primary]**.
- Same token endpoint, same missing CORS. **[primary]** (tested)
- Advantage if a server is ever added: the app's permissions can be just Contents read/write, and the user picks the repositories when installing the app. **[inference]**

### Fine-grained personal access token, pasted

From [Managing your personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) **[primary]**:

- Path: Settings, Developer settings, Personal access tokens, Fine-grained tokens, Generate new token.
- Expiry: "the default is 30 days, or less if the target has a token lifetime policy set"; choices from 1 to 366 days or none. "we highly recommend adding an expiration."
- Resource owner: "The token will only be able to access resources owned by the selected resource owner."
- One repository: choose **Only select repositories**, then pick it. "Tokens always include read-only access to all public repositories on GitHub."
- Organizations may require approval: the token is "`pending` until it is reviewed by an organization administrator", and "will only be able to read public resources until it is approved."
- Limits: fine-grained tokens cannot be used for repositories where the user is an outside collaborator, among others. Those users would need a classic token with the `repo` scope, which covers every repository. **[primary]** for the limit; **[inference]** for the consequence.
- "Treat your access tokens like passwords."

Minimum permissions, from [Permissions required for fine-grained PATs](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens) **[primary]**:

| Call | Permission |
|---|---|
| `GET /repos/{owner}/{repo}`, `GET /user/repos` | Metadata: read |
| `GET` contents, blobs, trees, commits, compare | Contents: read |
| `POST` blobs, trees, commits; `POST`/`PATCH` refs; `PUT` contents | Contents: write |
| `POST /user/repos` (create a repository) | Administration: write, or Repository creation: write |

So **Contents: Read and write** (plus the Metadata: Read it brings) is the minimum for pull and push. Writes to `.github/workflows/` also need the Workflows permission (the refs and contents rows are listed under Workflows too) **[primary]**.

Verdict: works from a static page, because the token goes straight to `api.github.com`, which allows any origin.

## G2. The API from a browser

### CORS

- "The REST API supports cross-origin resource sharing (CORS) for AJAX requests from any origin." ([Using CORS and JSONP](https://docs.github.com/en/rest/using-the-rest-api/using-cors-and-jsonp-to-make-cross-origin-requests)) **[primary]**
- Tested on `api.github.com`: preflight 204 with `access-control-allow-origin: *`, methods `GET, POST, PATCH, PUT, DELETE`, headers including `Authorization, Content-Type, If-None-Match, X-GitHub-Api-Version`, `access-control-max-age: 86400`; exposed headers include `ETag, Link, Location, Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset`.

### Rate limits

From [Rate limits for the REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) **[primary]**:

- Unauthenticated: 60 requests per hour. Authenticated user (PAT, OAuth or GitHub App user token): "5,000 requests per hour."
- Secondary: "No more than 100 concurrent requests"; "No more than 900 points per minute"; "no more than 80 content-generating requests per minute" and "no more than 500 content-generating requests per hour". "Content creation limits include actions taken on the GitHub web interface."
- A push of N changed files costs N blob creations plus tree, commit and ref: about N + 3 content-creating requests. 80 per minute caps a single push near 75 files per minute. **[inference]** Overleaf recommends under 100 files per commit (G3).

### The calls

| Purpose | Call | Source |
|---|---|---|
| Check the token and repository | `GET /repos/{owner}/{repo}` (returns `default_branch`, `permissions`) | [Repos](https://docs.github.com/en/rest/repos/repos) **[primary]** |
| List the user's repositories | `GET /user/repos?sort=pushed&per_page=100&page=N`; `affiliation` defaults to `owner,collaborator,organization_member`; follow `Link` | [Repos](https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user) **[primary]** |
| Head of the branch | `GET /repos/{o}/{r}/git/ref/heads/{branch}` | [Refs](https://docs.github.com/en/rest/git/refs) **[primary]** |
| Commit and its tree | `GET /repos/{o}/{r}/git/commits/{sha}` | [Commits](https://docs.github.com/en/rest/git/commits) **[primary]** |
| Whole tree | `GET /repos/{o}/{r}/git/trees/{tree_sha}?recursive=1` | [Trees](https://docs.github.com/en/rest/git/trees) **[primary]** |
| File bytes, any type | `GET /repos/{o}/{r}/git/blobs/{sha}` with `Accept: application/vnd.github.raw+json` | [Blobs](https://docs.github.com/en/rest/git/blobs) **[primary]** |
| What changed between two commits | `GET /repos/{o}/{r}/compare/{base}...{head}` | [Permissions table](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens) **[primary]** |
| New blob | `POST /repos/{o}/{r}/git/blobs {content, encoding: "base64"}` | [Blobs](https://docs.github.com/en/rest/git/blobs) **[primary]** |
| New tree | `POST /repos/{o}/{r}/git/trees {base_tree, tree: [{path, mode, type, sha}]}` | [Trees](https://docs.github.com/en/rest/git/trees) **[primary]** |
| New commit | `POST /repos/{o}/{r}/git/commits {message, tree, parents: [old]}` | [Commits](https://docs.github.com/en/rest/git/commits) **[primary]** |
| Move the branch | `PATCH /repos/{o}/{r}/git/refs/heads/{branch} {sha, force: false}` | [Refs](https://docs.github.com/en/rest/git/refs) **[primary]** |

Details that matter:

- Recursive trees: "The limit for the tree array is 100,000 entries with a maximum size of 7 MB when using the recursive parameter." If `truncated` is true, fetch subtrees one by one. ([Trees](https://docs.github.com/en/rest/git/trees)) **[primary]**
- Tree entries: without `base_tree`, files not listed are deleted. "If the value is null then the file will be deleted" (for `sha`); deleting a path that does not exist is an error. Modes: `100644` file, `100755` executable, `040000` tree, `160000` submodule, `120000` symlink. ([Trees](https://docs.github.com/en/rest/git/trees)) **[primary]**
- Blobs: "This endpoint supports blobs up to 100 megabytes in size." Encodings "utf-8" and "base64". ([Blobs](https://docs.github.com/en/rest/git/blobs)) **[primary]**
- Contents endpoint: up to 1 MB all features; "1-100 MB: Only the raw or object custom media types are supported"; over 100 MB not supported; directories list at most 1,000 files. Create, update and delete of single files "must" be used serially. ([Contents](https://docs.github.com/en/rest/repos/contents)) **[primary]**. Each `PUT` makes one commit per file, so it is unfit for a multi-file push. **[inference]**
- Ref update: `force` "Indicates whether to force the update or to make sure the update is a fast-forward update. … Leaving this out or setting it to false will make sure you're not overwriting work." ([Refs](https://docs.github.com/en/rest/git/refs)) **[primary]**. The error code for a non-fast-forward is not documented on that page (422 is listed).
- Empty repositories: "The REST API will return a `409 Conflict` if the Git repository is empty." Use the contents endpoint to create a first file ([Git database guide](https://docs.github.com/en/rest/guides/using-the-rest-api-to-interact-with-your-git-database)) **[primary]**. "You are unable to create new references for empty repositories" ([Refs](https://docs.github.com/en/rest/git/refs)) **[primary]**. So: if the repository is empty, first `PUT` one file (for example `main.tex`) through the contents endpoint, then use the Git database API. **[inference]**
- Repository and file size: "GitHub blocks files larger than 100 MiB"; Git warns above 50 MiB; "We recommend repositories remain small, ideally less than 1 GB, and less than 5 GB is strongly recommended"; LFS is needed beyond the limit ([About large files](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github)) **[primary]**.
- LFS: an LFS-tracked file appears in the tree as a small pointer blob, not its content. Reading LFS content needs the separate LFS API, which was not checked for CORS. Treat LFS pointers as read-only files that are not synced, as Overleaf does. **[inference]**
- Base64 in JSON adds about one third to the request size. The maximum JSON body size for `POST /git/blobs` is not documented. **[inference]**

## G3. What a sync must remember, and how Overleaf does it

### State to keep per project and per branch

- `repo` (`owner/name`), `branch`, `baseCommit` (the commit sha at the last successful sync), `baseTree` (its tree sha), and a map `path → blobSha` of that tree. **[inference]**
- On the app side, the current blob sha of each project file, computed locally.
- Git's blob id: "Git first constructs a header which starts by identifying the type of object — in this case, a blob. To that first part of the header, Git adds a space followed by the size in bytes of the content, and adding a final null byte." Then "Git concatenates the header and the original content and then calculates the SHA-1 checksum of that new content." Example: `echo -n "what is up, doc?" | git hash-object --stdin` gives `bd9dbf5aae1a3862dd1526723246b20206e5fc37`. ([Git Internals, Git Objects](https://git-scm.com/book/en/v2/Git-Internals-Git-Objects)) **[primary]**. In the browser: `crypto.subtle.digest('SHA-1', concat(utf8("blob " + bytes.length + "\0"), bytes))`, with the length in bytes, not characters. **[inference]**
- The sha is over the bytes as stored in the repository. A repository with `.gitattributes` line-ending rules or LFS stores different bytes than a working copy would; the API returns stored bytes, so hashing what the API returned is consistent. **[inference]**
- Tree ids could also be computed locally (entries are mode, name and binary sha, sorted), but the map of blob shas is enough. **[inference]**

### Detecting changes

- Local change: current local blob sha differs from `map[path]`, or the path is new or gone. Remote change: one `GET ref`; if it equals `baseCommit`, nothing changed remotely. Otherwise read the new tree recursively (or `compare/{base}...{head}`) and compare blob shas with the map. **[inference]**
- Classify each path: changed on one side only → take that side; same new sha on both → nothing to do; different new shas on both → conflict. **[inference]**

### Conflicts

Options, in order of cost **[inference]**:

1. Overleaf's way: never merge on the server; push the app's version to a new branch and let the user merge on GitHub. Simple and safe.
2. Ask per file: keep mine, keep theirs, keep both (theirs saved as `name.remote.tex`).
3. A three-way line merge for text files, using the base blob from `baseCommit`. Needs a diff library and conflict markers.

### Overleaf's GitHub sync

From [GitHub synchronization](https://docs.overleaf.com/integrations-and-add-ons/git-integration-and-github-synchronization/github-synchronization.md) **[primary]**:

- Premium feature. The user links accounts in Account Settings; organization repositories need the organization to approve Overleaf's OAuth app. Only github.com, not GitHub Enterprise.
- Setup: create a project from a repository, or a repository from a project. "It is not possible to synchronize an existing Overleaf project with an existing GitHub repository." "Only the project owner can initialize GitHub sync for a project." "Once a project is linked to a repository, it cannot be unlinked."
- Pull and push are manual. The dialog reports new changes to pull. Push creates one commit for all Overleaf edits since the last sync, with an optional message, authored as the linked GitHub user. Pulled changes appear in Overleaf history as "Anonymous (via GitHub)".
- Conflicts: Overleaf does not merge into the main branch. It pushes a new branch with the Overleaf version, named with the date and time, and shows "a message … that a merge conflict needs to be resolved". The user merges locally or with a pull request. "The Overleaf Git system does not support branching."
- No exclusions: "It is not possible to selectively exclude files on either the Overleaf side or the GitHub side." Symlinks become regular files. Execute bits are not kept, and Overleaf makes "an automatic commit … to reset the file permissions". LFS and submodules are not supported. Pulls can lose or move tracked changes and comments.
- Limits: "under 100 files" per commit recommended; project under about 100 MB recommended; "Github sync won't operate if the total amount of editable (not view-only) content surpasses 7 MB".
- Overleaf's sync code is not in the public repository; only the names of its database collections are (`githubSyncProjectStates`, `githubSyncEntityVersions`, `githubSyncUserCredentials`) ([migrations](https://github.com/overleaf/overleaf/tree/main/tools/migrations)) **[primary]**. This suggests it stores, per project, a sync state and, per file, a version, and keeps user credentials on its server. **[inference]**

## G4. Policy

- API terms: "Abuse or excessively frequent requests to GitHub via the API may result in the temporary or permanent suspension" of access. "You may not share API tokens to exceed GitHub's rate limitations." The API terms cover use "through a third party product that accesses GitHub." ([GitHub Terms of Service, section H](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service)) **[primary]**. A client that uses each user's own token is within this. **[inference]**
- Storing a user's token in the browser: no GitHub page I read forbids it or addresses browser storage. The guidance is general: "Treat authentication credentials the same way you would treat your passwords"; "Don't push unencrypted authentication credentials like tokens or keys to any repository, even if the repository is private" ([Keeping API credentials secure](https://docs.github.com/en/rest/authentication/keeping-your-api-credentials-secure)) **[primary]**. For apps: "you should encrypt the tokens on your back end", and client-side apps "may not be able to secure tokens as well as an app that runs on your servers" ([Best practices for GitHub Apps](https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/best-practices-for-creating-a-github-app)) **[primary]**.
- Name and logo: "Use a permitted GitHub logo to inform others that your project integrates with GitHub." "Do not use the GitHub name or any GitHub logo in a way that suggests you are GitHub." "Do not modify the permitted GitHub logos." Logos must be less prominent than our own. ([GitHub logo guidelines](https://brand.github.com/foundations/logo), redirected from `github.com/logos`) **[primary]**. The page does not mention sign-in buttons. A button labelled "Sync with GitHub" with the unmodified mark, smaller than our logo, fits these rules. **[inference]**. The Terms say trademark use must follow these guidelines (section G.2) **[primary]**.

## G5. The smallest server piece, if one is needed

A stateless token-exchange function for a **GitHub App** (better than an OAuth app because permissions can be Contents only and the user picks repositories at install) **[inference]**:

- `POST /github/token {code, code_verifier, redirect_uri}` → calls `https://github.com/login/oauth/access_token` with `client_id`, `client_secret`, `code`, `code_verifier`, returns `{access_token, expires_in, refresh_token, refresh_token_expires_in}` with CORS for our origin only.
- `POST /github/refresh {refresh_token}` → same endpoint with `grant_type=refresh_token` and the secret.

What it holds: the client id and **client secret** (as an environment secret). It needs no database.

What it sees in transit: the one-time code, the PKCE verifier, the eight-hour access token and the six-month refresh token. It must not log bodies.

What it never sees: repository content, file names, or the user's Drive data, because the browser then calls `api.github.com` directly.

Cost: one function to host per deployment; self-hosters register their own GitHub App (redirect URI on their origin) and set their own secret. OAuth apps now allow 10 redirect URIs ([changelog 2026-08-14](https://github.blog/changelog/2026-08-14-multiple-redirect-uris-and-token-refresh-for-oauth-apps)) **[primary]**; the limit for GitHub Apps was not checked.

An alternative that avoids storing anything: a CORS proxy for the device-flow endpoints (no secret at all). It still sees the user's token in transit, and GitHub says the device flow is for apps without a browser, so it goes against the documented intent. **[inference]**

---

## Not settled

1. Whether GitHub will ever add CORS to `github.com/login/oauth/access_token`. Nothing documents it; the test shows none today.
2. The HTTP status and error body when `PATCH` on a ref is not a fast-forward (422 is listed, but not explained).
3. The maximum JSON body size for `POST /git/blobs` with base64 content, and whether the 100 MB blob limit applies to creation as well as reading.
4. Whether GitHub's LFS endpoints send CORS headers (needed only to read LFS files).
5. Whether an organization's fine-grained token approval policy blocks a user before the app can detect it; the token reads public data only while pending.
6. How Overleaf's pull merges non-conflicting remote changes into a project, and how it decides a conflict. Its docs describe only the conflict branch, and its sync code is not public.
7. The GitHub OAuth scopes Overleaf requests. Its docs do not list them.
8. Whether GitHub's brand rules allow a "Sign in with GitHub" style button; the logo page is silent.
9. How many redirect URIs a GitHub App may register (the 10-URI change is documented for OAuth apps).
