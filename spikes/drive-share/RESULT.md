# Spike: drive-share
**Verdict:** GO, with one design change (the embedded Picker cannot be the only way to approve a file)

## Run of 2026-11-29

Two Google Workspace accounts on different domains, in Brave on Linux, one browser profile with both accounts signed in. A owns the files, B is the collaborator. The compact log is in `results/run-2026-11-29.json`.

| Probe | Expected | Result |
|---|---|---|
| 1 to 3: sign in with `drive.file` only, create two files, share them from the app as writer and as reader | works | works; `expires_in` 3599; sharing across the two domains was not blocked |
| 4: B opens the shared files by id before any approval | 404 | 404 for metadata and content of both; `files.list` returns nothing |
| 5: B approves in Picker (filtered to the two ids), then reads | 200 | 200 for both files, but only with Brave Shields off. See below |
| 6: B writes the file shared as writer | 200, new `headRevisionId` | 200; `headRevisionId` changed, `version` 4 to 5 |
| 7: B reloads, signs in again, reads without Picker | 200 | 200; `files.list` now shows both files. The approval persists |
| 8: B writes the file shared as reader | 403 | 403, "The user does not have sufficient permissions for this file" |

The five probes of the verdict rule (4 to 8) behaved as expected.

What did not go as expected:

- **With Brave Shields on (Brave's default), Picker did not work.** It showed "Sign in to your Google Account. You must sign in to access this content" inside the Picker, although the app held a valid token for B. After signing in there, the user saw a developer-key error. With Shields off for the page, the same Picker call showed the two files at once. The likely cause is that Brave blocks third-party cookies and trims the referrer for the embedded Picker page, so Picker cannot see the Google session and the key's website restriction cannot be checked. This was not isolated further, and other browsers that block third-party cookies were not tested.
- **Picker filters, it does not pre-select.** B saw only the two files and still had to click each one and then Select.
- **A click made by browser automation did not open Google's sign-in window.** Only the user's own click did. Not a product problem, but it means the sign-in step cannot be end-to-end tested without a person.

Consequence for the design: approval through the embedded Picker must be one of two paths. The second is Drive's "Open with" integration, where the user opens the file from Google Drive itself and no embedded Google page is involved. The app should also detect a Picker that cannot load and say what to do.

Not run: probe 9 (token with an empty prompt), probes 10a and 10b (reading a public file with the API key only), probe 11 (revisions and `keepForever`), probes 12a to 12c (whether approving a folder covers its files).

Everything below was written before the run.

## Question

With the `drive.file` scope only, can collaborator B read and write a file that user A created with the app and shared, after B approves it once in Google Picker?

Verdict rule, applied by the organizer after the user's run: **GO if probes 4, 5, 6, 7 and 8 behave as expected** (see the table under "Numbers").

## Method

No Google API call has run yet. The agent had no Google credentials and did not try to get any. What exists:

- `web/index.html` + `web/main.js`: a page with one button per probe, served without a build step by `server.mjs` at `http://localhost:5173`. Each probe appends `{ probe, status, body, at, account }` to an on-page log, which survives a reload (localStorage) and is copied as JSON with "Copy results". Tokens are never logged.
- `web/config.example.js`: template for the gitignored `web/config.local.js` (`clientId`, `apiKey`, `projectNumber`).
- `SETUP.md`: Google Cloud Console steps, click by click. `CHECKLIST.md`: the two-account run, in order, with expected results.
- `smoke.mjs` (`pnpm smoke`): Playwright, Chromium, makes no request to Google. Case A, no config: the page shows "config missing", all 19 probe buttons are disabled, there are no console errors and no requests outside localhost, and the repository name is absent. Case B, fake config and stubbed Google scripts: the page shows "Ready", the buttons are enabled, `?file=` fills the field, and a probe clicked with no token logs `no-token` and sends nothing. Result on 2026-11-29: **all 14 checks pass**.

Versions: Node 24.14.1, pnpm 11.0.9, playwright 1.65.1. Google libraries load at runtime from `https://accounts.google.com/gsi/client` and `https://apis.google.com/js/api.js` (unversioned by Google's design). Drive API v3.

### Calls and the docs they were checked against (read 2026-11-29)

| Call in `main.js` | Form used | Doc |
|---|---|---|
| Token client | `google.accounts.oauth2.initTokenClient({ client_id, scope, callback, error_callback })`, then `requestAccessToken({ prompt })`. `TokenResponse.expires_in` is in seconds | <https://developers.google.com/identity/oauth2/web/reference/js-reference> |
| Script loading | `gsi/client` + `js/api.js`, `gapi.load('picker', cb)` | <https://developers.google.com/workspace/drive/picker/guides/sample> |
| Picker app id | `PickerBuilder.setAppId(projectNumber)`: "required for the `drive.file` scope" | <https://developers.google.com/workspace/drive/picker/reference/picker.pickerbuilder.setappid> |
| Picker file ids | `DocsView.setFileIds('id1,id2')` | <https://developers.google.com/workspace/drive/picker/reference/picker.docsview.setfileids> |
| Picker folders | `DocsView.setIncludeFolders(true)`, `setSelectFolderEnabled(true)`, `setOwnedByMe(false)` | <https://developers.google.com/workspace/drive/picker/reference/picker.docsview> |
| Create | `POST /upload/drive/v3/files?uploadType=multipart`, `multipart/related`, JSON metadata part first | <https://developers.google.com/workspace/drive/api/guides/manage-uploads> |
| Write | `PATCH /upload/drive/v3/files/{id}?uploadType=media`; scopes include `drive.file` | <https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update> |
| Share | `POST /drive/v3/files/{id}/permissions?sendNotificationEmail=false`; scopes include `drive.file` | <https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/create> |
| Revisions | `GET .../revisions`, `PATCH .../revisions/{revId}` with `{ keepForever: true }` | <https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions>, <https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions/update> |
| Who is signed in | `GET /drive/v3/about?fields=user(...)`; `fields` is required; scopes include `drive.file` | <https://developers.google.com/workspace/drive/api/reference/rest/v3/about/get> |
| Scope class | `drive.file` is listed under "Non-sensitive scopes" (recommended) | <https://developers.google.com/workspace/drive/api/guides/api-specific-auth> |

Not confirmed in any doc I read: that `files.get` works with only an API key on an "anyone with the link" file (probe 10), the exact `files.get` / `files.list` behavior for a file the app was never granted (probes 4 and 12b), and what a Picker folder approval grants (probe 12).

## Numbers

None measured yet. The table gives each probe's expected outcome and what an unexpected outcome would change in the design.

| Probe | Account | Expected | If not, what changes |
|---|---|---|---|
| 1 Sign in | A, B | Token, `expires_in` about 3599 s, `drive.file` granted | If `drive.file` can be unticked on consent, the app must check `hasGrantedAllScopes` and ask again |
| 2 Create | A | 200, `id`, `headRevisionId` | A `headRevisionId` missing on create breaks the save conflict check: the design would switch to the `version` field or `modifiedTime` |
| 3 Share writer / reader | A | 200, no email sent | If `drive.file` cannot share, sharing goes through Drive's own share dialog and the join link flow stays the same |
| **4** Open by id, no Picker | B | **404** | 200 would mean Picker is not needed. Simpler, and the join step loses one click |
| **5** Picker on the file ids, then read | B | **picked, then 200** | If Picker does not grant access, or the shared file does not appear, the plan "approve once in Picker" fails. The fallback is the full `drive` scope (restricted: a security assessment) or a different share model. This is the main NO-GO case |
| **6** Write as B | B | **200 and a new `headRevisionId`** | If writes fail, collaborators could only read through Drive. The design's "elected editor saves" would have to be the owner only |
| **7** Reload, new token, read without Picker | B | **200** | If the grant does not outlive the token, every session needs Picker again: a worse join flow, but still workable |
| **8** Reader writes | B | **403** | If 200, Drive is not the access control the signing design assumes. 404 means the Picker approval did not cover the second file |
| 9 New token with `prompt: ''` | A, B | Token comes back; popup seen or not is recorded | If a popup always shows, background Drive sync must wait for a click when the token expires (about every hour). IndexedDB-first saving already covers this; the UI needs a "reconnect Drive" prompt |
| 10 Public read with API key | any | 200 metadata and content (assumption) | If refused, "anyone with the link" viewers must sign in and approve in Picker too |
| 11 Revisions + `keepForever` | A | Revisions listed; `keepForever` set | Only affects the "Drive revisions as coarse backup" line |
| 12 Folder in Picker | B | **Unknown; undocumented.** Record whether the child is listed and readable | If yes, a project could be a folder (text and assets as separate files, which avoids re-uploading the whole zip). If no, one file per project stays |

Documented numbers that bear on the design:

- Multipart and simple (`uploadType=media`) uploads are for files of **5 MB or less**. Larger files need resumable upload.
- Revisions not kept forever are purged **30 days** after newer content is uploaded, or earlier once a file has **100** such revisions. `keepForever` is allowed on up to **200** revisions per file, binary files only, and those count against storage. The head revision is never purged.

## What surprised us

Compared with the earlier research and the design:

1. **`setFileIds` filters the Picker view; it does not pre-select.** Doc: "Sets the file IDs included in the view." The id list is one comma-separated string. Ids the user cannot access are left out of the view. It must not be combined with `setEnableDrives` or `setParent`. So B still has to click the file and then Select. The design's "approves that one file in Google Picker once" still holds, but it takes two clicks, not one confirmation.
2. **The 5 MB limit matters for the design.** The design saves one zip per project with `uploadType=media`-style overwrites. The docs limit simple and multipart uploads to 5 MB. A project with figures will cross that, so M2 needs resumable uploads (`uploadType=resumable`, also allowed on `files.update`). This adds to the design's open risk "figure-heavy projects re-upload the whole file".
3. **The Drive `File` resource has a `version` field**, "a monotonically increasing version number for the file". The design plans to compare `headRevisionId`. `version` is an alternative check, but it probably also changes on metadata edits, so it is less precise. The harness logs both. No ETag or `If-Match` support appears in the docs I read, which matches the design.
4. **The GIS docs do not promise a silent refresh.** `prompt: ''` means "prompted only the first time your app requests access". The default is `select_account`. There is no documented way to renew a token without `requestAccessToken`, which uses a popup window. Probe 9 measures what the user actually sees.
5. **Picker requires the project number** as app id for `drive.file` ("This is required for the `https://www.googleapis.com/auth/drive.file` scope"). Confirmed. The Picker guide also says the user must be signed in, and that a website-restricted API key must list the app's domain.
6. **The "per user, per file" claim is only half documented.** Google's page says `drive.file` "grants per-file and narrow access". I found no official text saying the grant is per user, nor anything on folders. Probes 4, 5 and 12 settle this.
7. `drive.file` as non-sensitive, `permissions.create` under `drive.file`, and the `keepForever` limits all match the research.

## Steps only the user can do

About 45 minutes in total, with two Google accounts (A and B):

1. **`SETUP.md`, about 20 to 30 minutes.** As A, in the Google Cloud Console: create a project, copy its project number, enable the Google Drive API and the Google Picker API, set the consent screen to External + Testing with A and B as test users and the `drive.file` scope, create a Web application OAuth client with origin `http://localhost:5173`, and create an API key restricted to those two APIs. Paste the three values into `web/config.local.js`.
2. **`pnpm install && pnpm serve`** in `spikes/drive-share/`, then check that <http://localhost:5173> says "Ready".
3. **`CHECKLIST.md`, about 15 minutes**, in two browser profiles (one per account).
4. **Save the results:** paste each profile's "Copy results" JSON into `results/account-a.json` and `results/account-b.json`, and add notes to `results/notes.txt`. Then tell the organizer, who applies the verdict rule.

## How to rerun

```bash
cd spikes/drive-share
pnpm install
pnpm smoke        # harness check, no Google access needed; uses port 5173
pnpm serve        # the real run: http://localhost:5173, then follow CHECKLIST.md
```

`smoke.mjs` sets `SPIKE_HIDE_LOCAL_CONFIG=1`, so it passes even after `config.local.js` exists. Stop `pnpm serve` before running it, because both use port 5173.
