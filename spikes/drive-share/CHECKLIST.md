# Drive share spike: two-account run (about 15 minutes)

Do `SETUP.md` first. `pnpm serve` must be running in `spikes/drive-share/`.

## Before you start: two browser profiles

Use two separate Chrome profiles (or two Firefox profiles), one per account. Then each account has its own cookies, its own page log, and its own tokens. Do not use one profile with two Google accounts: Picker and sign-in can silently pick the wrong one.

- **Profile A**: signed in to Google as A only.
- **Profile B**: signed in to Google as B only.

In Chrome: click your avatar at the top right, then **Add** to create a profile. Sign in to Google in it at <https://accounts.google.com>.

In each profile, open <http://localhost:5173>. The grey box must say **"Ready. Start with probe 1."** If the browser blocks a popup, allow popups for `localhost:5173`.

How to read results: every click adds entries to the **Log** at the bottom, newest first. Each entry shows the probe, the account, and the status. A number is the HTTP status from Google: 200 = OK, 403 = refused, 404 = not found or the app may not see it. Do not judge the results while you run. Write down anything odd you saw, for example "Picker list was empty". The JSON is judged afterwards.

If a probe goes differently from "Expect", carry on with the next step anyway. An unexpected result is a result.

---

## Part 1: A creates and shares (profile A, about 3 minutes)

| Step | Who / profile | Click | Expect |
|---|---|---|---|
| 1 | A / profile A | **1 Sign in** | Popup. Choose A. On "Google hasn't verified this app", click **Continue**. If the consent screen shows a checkbox for Google Drive files, tick it. Log: `ok`, `expires_in` about 3599, `hasGrantedDriveFile: true`, account = A's email. |
| 2 | A / profile A | **2 Create main file + reader file** | Two `200` entries. Each has an `id` and a `headRevisionId`. The two file id fields fill in. |
| 3 | A / profile A | Type **B's email** in "Share with email". Click **3a Share main file ... as writer** | `200`, `role: writer`. B gets no email. |
| 4 | A / profile A | **3b Share reader file ... as reader** | `200`, `role: reader`. |
| 5 | A / profile A | **Copy link** (next to "Link for B") | Copies a link `http://localhost:5173/?file=...&rfile=...`. Paste it in profile B's address bar in the next part. |

## Part 2: B joins (profile B, about 5 minutes)

| Step | Who / profile | Click | Expect |
|---|---|---|---|
| 6 | B / profile B | Open the link from step 5 | The two file id fields are filled in. |
| 7 | B / profile B | **1 Sign in** | Choose B. Same as step 1. Account = B's email. |
| 8 | B / profile B | **4 Open by id, before any Picker** | `404` for metadata and content of both files. The `files.list` entry is `200` with an empty or nearly empty `files` list (it must not contain A's two files). If you get `200` for a file here, note it: the app could read the file without Picker. |
| 9 | B / profile B | **5 Picker pre-selected ...** | Picker opens and lists the two `spike-...texproj` files. Select **both** (ctrl-click or the checkboxes), then click **Select**. Log: `picked` with two docs, then `200` for metadata and content of both. If the Picker list is empty: click Cancel, click **5b Picker without pre-select**, find the files under "Shared with me", select both, then note "5 showed nothing, used 5b". |
| 10 | B / profile B | **6 Write main file** | `200` on `files.update media`, then an `ok` entry with `headRevisionChanged: true`. |
| 11 | B / profile B | Reload the page (F5). Then **1 Sign in**, then **7 After reload ...** | Sign-in may close by itself. Probe 7: `200` for metadata and content of both files, without opening Picker. This shows the approval outlives the token. |
| 12 | B / profile B | **8 Write reader file** | `403` (reason like `insufficientFilePermissions`). A `404` here means the Picker approval in step 9 did not cover the reader file: note it. |
| 13 | B / profile B | **9 Request new token with prompt ''**, then watch the screen | Then click **9 note: a popup appeared** or **9 note: no popup appeared**, whichever happened. A popup that opens and closes by itself still counts as "a popup appeared". |

## Part 3: A's remaining probes (profile A, about 4 minutes)

| Step | Who / profile | Click | Expect |
|---|---|---|---|
| 14 | A / profile A | **9 Request new token ...**, then the matching **9 note** button | As step 13. If A's token from step 1 expired (over an hour ago), click **1 Sign in** first. |
| 15 | A / profile A | **11 Three writes, list revisions, keepForever** | Three `200` writes, each with `headRevisionChanged: true`. `revisions.list` `200` with up to 5 revisions (the first upload, B's write, three writes). Drive may merge writes made close together, so fewer is possible: just note the number. `revisions.update` `200` with `keepForever: true`. The last list shows that revision with `keepForever: true`. |
| 16 | A / profile A | Check B's email is still in "Share with email". Click **12a Create folder + one file inside ...** | `200` for the folder, `200` for the file inside it, `200` for the share. The folder and child id fields fill in. |
| 17 | A / profile A | **Copy link** | The link now also carries `folder=` and `child=`. |

## Part 4: B tries the folder (profile B, about 2 minutes)

| Step | Who / profile | Click | Expect |
|---|---|---|---|
| 18 | B / profile B | Open the new link from step 17. Click **1 Sign in** | Folder and child id fields are filled in. |
| 19 | B / profile B | **12b List folder children before Picker** | Probably `404` on the folder and the child, and an empty children list. |
| 20 | B / profile B | **12c Picker on the folder ...** | Picker shows the `spike-folder-...` folder. Select it and click **Select**. Then it lists the children and reads the child file. **No expected result: Google does not document this.** Write down whether the child appears in the children list and whether reading the child gives `200`. If the Picker list is empty, Cancel and note it. |

## Part 5: public link (either profile, about 1 minute)

Done last, so that the earlier probes test plain sharing only.

| Step | Who / profile | Click | Expect |
|---|---|---|---|
| 21 | A / profile A | **10a Make main file "anyone with the link" reader** | `200`, `type: anyone`, `role: reader`. |
| 22 | B / profile B (needs the main file id, already filled in) | **10b Read main file with API key only** | Our guess: `200` for metadata and `200` for content, with no sign-in. This is an assumption, not documented. A `403` or `404` is a valid result: write it down. |

## Part 6: save the results (about 1 minute)

1. In profile A, click **Copy results**. In the repository, create `spikes/drive-share/results/account-a.json` and paste the copied JSON into it.
2. In profile B, click **Copy results**. Paste it into `spikes/drive-share/results/account-b.json`.
3. Add your notes (popup or not, empty Picker lists, anything odd) to `spikes/drive-share/results/notes.txt`.
4. Tell the organizer the run is done. Delete the test files later if you like (see the end of `SETUP.md`).

The JSON holds file ids and the two accounts' email addresses, and no tokens. Check that you are fine with committing the email addresses. If not, replace them with `A` and `B` before saving.

## If something blocks you

| Symptom | Likely cause | Fix |
|---|---|---|
| Popup: `Error 400: origin_mismatch` | Origin missing or mistyped in the OAuth client | SETUP step 5: exactly `http://localhost:5173`. Wait 5 minutes after saving. |
| Popup: `Error 403: access_denied`, "app is being tested" | Account not a test user | SETUP step 4.4: add the account. |
| Picker: "The API developer key is invalid" | Key restriction | SETUP step 6, last paragraph. |
| Picker opens but says you need access, or is blank | Picker API not enabled, or wrong project number | SETUP steps 2 and 3. |
| Every call is `401` | Token expired (lifetime is about 1 hour) | Click **1 Sign in** again. |
| Grey box says "config missing" | `web/config.local.js` missing or incomplete | SETUP step 7. |
