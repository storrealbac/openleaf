# The project dashboard on Google Drive: per-user state, listing, copy, trash and templates

Research date: 2026-11-30. Every page cited was read on that date. Google's Drive pages show no "last updated" date in their text. Overleaf's behaviour comes from docs.overleaf.com and from the public repository `overleaf/overleaf` (branch `main`, read through `gh api`). Marks: **[primary]** is the provider's own documentation, reference, terms or source; **[secondary]** is a forum or third party; **[inference]** is my reading.

## Summary and recommendation

Drive gives us nothing per user that fits tags or "archived". `appProperties` and `properties` belong to the file, so every user of the file sees the same values, and only writers can change them. `starred` is per user, but it is the user's own Drive star and has one bit. So per-user dashboard state needs its own store. The application data folder fits: it needs `drive.appdata`, which Google classes as **non-sensitive**, so it keeps the basic verification we already have. It is hidden from the user, cannot be shared or trashed, and the user can still clear it.

`files.list` under `drive.file` only covers files the app may open for this user. Google's pages do not say whether a project created by a collaborator with the same app shows up before this user opens it once. Forum answers say it does not. Plan for "it does not": a shared project appears after the user opens it through the share link, "Open with" or the Picker.

`name contains` in a Drive query is **prefix matching only**. Overleaf's own search is a case-insensitive substring match on the name, done in the browser on the loaded list. Do the same.

Drive "trash" is not per user. Only the owner can trash, and collaborators still see the file in the owner's trash. Overleaf's trash is per user and is only a step before "Delete" (owner) or "Leave" (collaborator).

**Recommendation.**

1. **Per-user state in one JSON document in `appDataFolder`.** Store tags (`{id, name, color, projectIds[]}`), archived ids, trashed ids and the sort order, keyed by Drive file id. Cache it in IndexedDB and write it back with the file's `version` or `etag` check. Cost to the user: one more line on the Google consent screen ("See, create, and delete its own configuration data in your Google Drive"), asked for incrementally the first time they make a tag or archive. Fallback, when the user declines that scope: keep the same document in IndexedDB on this device only, and say so in the UI.
2. **List with one query and search in the browser.** `q = "appProperties has { key='kind' and value='texproj' } and trashed = false"`, `orderBy = 'modifiedTime desc'`, `pageSize = 1000`, follow `nextPageToken`. Ask for `id, name, modifiedTime, modifiedByMeTime, viewedByMeTime, ownedByMe, owners(displayName, emailAddress, me), sharingUser, lastModifyingUser(displayName), shared, capabilities(canEdit, canTrash, canDelete, canCopy, canShare, canRename), appProperties`. Merge with the IndexedDB project list. Filter "All / Your projects / Shared with you / Archived / Trashed" and tags locally, as Overleaf does.
3. **"Make a copy" builds a new file from the project's current content, not `files.copy`.** The project is one file, so `files.copy` would also carry the in-file history and comments, which Overleaf drops. Create a new file with `files.create`, the stripped content and fresh `appProperties`. The caller owns it, nobody else has access, and it has no tags. This works for readers as well. No new cost to the user.
4. **Trash and delete.** "Trash" and "Archive" are per-user flags in the settings document and never touch Drive. In the Trashed list, an owner gets "Delete", which calls `files.update {trashed: true}` (Drive's trash, recoverable for 30 days), not `files.delete`. A collaborator gets "Leave", which removes the project from their list and from IndexedDB. Whether "Leave" should also remove the user's own Drive permission is open (see Not settled).
5. **Templates: ship zips built only from CTAN material with free licences** (table in D5): `IEEEtran` (LPPL 1.3), `acmart` (LPPL 1.3), `elsarticle` (LPPL 1.3), `llncs` (CC BY 4.0), `revtex` (LPPL 1.3c), `beamer` (LPPL 1.3c / GPL 2+), `moderncv` (LPPL 1.3c), `tufte-latex` (Apache 2.0), `tikzposter` (LPPL 1.2), `koma-script` and `amscls` (LPPL 1.3c). Do not copy templates from Overleaf's gallery in bulk: each carries its own licence, often "Other (as stated in the work)". Cost to the user: none. Fallback: a single blank template plus "Upload zip".

---

## D1. Where per-user state can live with our scopes

### `properties` and `appProperties`

- Limits: "Maximum of 100 custom properties per file, totaled from all sources." "Maximum of 30 public properties per file, totaled from all sources." "Maximum of 30 private properties per file from any one application." "Maximum of 124 bytes per property string (including both key and value) in UTF-8 encoding." ([Add custom file properties](https://developers.google.com/workspace/drive/api/guides/properties)) **[primary]**
- `properties`: "A collection of arbitrary key-value pairs which are visible to all apps." `appProperties`: "A collection of arbitrary key-value pairs which are private to the requesting app." ([File resource](https://developers.google.com/workspace/drive/api/reference/rest/v3/files)) **[primary]**
- "Private" means private to the app, not to the user. Neither page describes a per-user value. Both are fields of the one file resource, so every user who opens the file through our app reads the same `appProperties`. **[inference]**
- Who may set them: changing metadata is allowed for owner, organizer, fileOrganizer and writer, not for commenter or reader ([Roles and permissions](https://developers.google.com/workspace/drive/api/guides/ref-roles)). So a reader cannot set them. **[primary]** for the role table; **[inference]** that properties count as "metadata" there.
- Verdict: good for `kind` and `format`, which are the same for everyone. Unfit for tags or archived. 124 bytes per pair also rules out a list of tags. **[inference]**

### `starred`

- "Whether the user has starred the file." ([File resource](https://developers.google.com/workspace/drive/api/reference/rest/v3/files)) **[primary]**. It is per user (the Drive UI star). The role table does not list starring, so whether a reader may set it through the API is not documented.
- Verdict: one bit, shared with the user's own use of stars in Drive. Using it as "archived" would change what the user sees in Drive. Could be offered as "Starred" if we ever add favourites. **[inference]**

### The application data folder (`appDataFolder`)

- Scope: the app must request "the `https://www.googleapis.com/auth/drive.appdata` non-sensitive scope." ([Store application-specific data](https://developers.google.com/workspace/drive/api/guides/appdata)) **[primary]**
- Classification: Google's scope table lists `drive.appdata` / `drive.appfolder` under **non-sensitive**, next to `drive.file` and `drive.install` ([Choose Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)). The consent text is "See, create, and delete its own configuration data in your Google Drive" ([OAuth 2.0 scopes](https://developers.google.com/identity/protocols/oauth2/scopes)). **[primary]**
- Verification: "Non-sensitive scopes only require basic OAuth App Verification." ([Choose Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)) **[primary]**. Adding it does not move us to sensitive or restricted review. The scope list on the consent screen configuration must still be updated, and whether that reopens a brand-verification review was not found. **[inference]**
- Visibility: "its contents are hidden from the user and from other Google Drive apps." ([appdata guide](https://developers.google.com/workspace/drive/api/guides/appdata)) **[primary]**
- Deletion: the user can delete it, and it "is deleted when a user uninstalls your app from their My Drive." ([appdata guide](https://developers.google.com/workspace/drive/api/guides/appdata)) **[primary]**. The UI path ("Manage apps", "Delete hidden app data") is described by a 2013 Google blog post and by third-party guides only ([Google blog 2013](https://gsuite-developers.googleblog.com/2013/04/more-ways-for-apps-to-write-to-drive.html)) **[secondary]**.
- Restrictions: files in it cannot be shared, cannot be trashed and cannot move to another space; such calls fail with `notSupportedForAppDataFolderFiles`. Listing uses `spaces=appDataFolder`. ([appdata guide](https://developers.google.com/workspace/drive/api/guides/appdata)) **[primary]**
- Quota: the developer page does not say. Google's storage help says "Your total cloud storage also counts hidden app data" ([How your Google storage works](https://support.google.com/drive/answer/9312312?hl=en)) **[primary]**. A JSON document of a few kilobytes is negligible. **[inference]**
- Consent: with the token model, more scopes are added by calling `requestAccessToken()` again; earlier grants are included. Users may refuse single scopes, so the app must check `hasGrantedAllScopes()` ([Use the token model](https://developers.google.com/identity/oauth2/web/guides/use-token-model)) **[primary]**.

### A settings file in the user's Drive under `drive.file`

- With `drive.file` the app may create files and later find them, because the app created them ([Choose Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)) **[primary]**. A settings file tagged `appProperties {kind: 'settings'}` would be found with `appProperties has`. **[inference]**
- Cost: the file is visible in "My Drive". The user can rename, move, share or trash it. Shared by mistake, it would leak the user's tag names. **[inference]**
- It needs no new consent. It is the fallback if the hidden folder is ever unwelcome, and it is better than a device-only store when the user works on several machines. **[inference]**

### Comparison

| Store | Per user | Reader can write | Needs new consent | Visible to user | Fits tags/archived |
|---|---|---|---|---|---|
| `appProperties` | No | No | No | No | No |
| `properties` | No | No | No | Other apps see it | No |
| `starred` | Yes | Undocumented | No | Yes (star) | Only one bit |
| `appDataFolder` file | Yes | Yes (own folder) | Yes, non-sensitive | Only as "hidden app data" | **Yes** |
| Settings file in My Drive | Yes | Yes | No | Yes | Yes |
| IndexedDB only | Yes, one device | Yes | No | No | Yes, one device |

## D2. Listing and search with `drive.file`

### What `files.list` returns

- `drive.file` covers files the user creates or opens with the app, or "that the user shares with an app while using the Google Picker API or the app's file picker" ([Choose Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)). The consent string is "See, edit, create, and delete only the specific Google Drive files you use with this app" ([OAuth 2.0 scopes](https://developers.google.com/identity/protocols/oauth2/scopes)). **[primary]**
- `files.list` accepts `drive.file` among its scopes. "This method returns *all* files by default, including trashed files." ([files.list](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list)) **[primary]**. With `drive.file`, "all" means all files the app may access for this user. **[inference]**
- `isAppAuthorized`: "Whether the file was created or opened by the requesting app." ([File resource](https://developers.google.com/workspace/drive/api/reference/rest/v3/files)) **[primary]**
- A file that a collaborator created with our app and shared with this user: no Google page I read says whether it is listed before this user opens it. Forum answers say access under `drive.file` comes only from creating, "Open with" or the Picker, and that other files give 404 ([Google developer forum](https://discuss.google.dev/t/how-to-download-file-from-google-drive-with-drive-file-scope/332290)) **[secondary]**. Plan for "not listed until opened once". **[inference]**
- So the paths for a collaborator are: open the app's share link (which leads to the Picker or "Open with"), "Open with" from Drive (we have `drive.install`), or "Add shared project" in our dashboard that opens the Picker filtered to our MIME type or to "Shared with me". **[inference]**

### Query terms that matter

From [Search query terms](https://developers.google.com/workspace/drive/api/guides/ref-search-terms) **[primary]**:

| Term | Operators | Note |
|---|---|---|
| `name` | `contains`, `=`, `!=` | "The `contains` operator only performs prefix matching for a `name` term." `HelloWorld` matches `'Hello'` but not `'World'`. |
| `fullText` | `contains` | Whole tokens only. Matches name, description, `indexableText` and content. Phrase search with double quotes. |
| `trashed` | `=`, `!=` | |
| `starred` | `=`, `!=` | |
| `sharedWithMe` | `=`, `!=` | "Whether the file is in the user's 'Shared with me' collection." |
| `appProperties` | `has` | e.g. `appProperties has { key='kind' and value='texproj' }` |
| `modifiedTime`, `viewedByMeTime`, `createdTime` | comparisons | RFC 3339, compared with constants only. |
| `owners`, `writers`, `readers`, `parents` | `in` | |

- Search by name substring cannot be done server-side; prefix only. Overleaf itself filters in the browser with `project.name.toLowerCase().includes(searchText.toLowerCase())` ([project-list-context.tsx](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/project-list/context/project-list-context.tsx), around line 210) **[primary]**. Do the same on the cached list.
- `fullText` on our files would search the project file's content as Drive indexes it. Whether Drive indexes our custom MIME type is not documented. **[inference]**

### Ordering and paging

- `orderBy` keys: `createdTime`, `folder`, `modifiedByMeTime`, `modifiedTime`, `name`, `name_natural`, `quotaBytesUsed`, `recency`, `sharedWithMeTime`, `starred`, `viewedByMeTime`; add `desc` to reverse. `pageSize` maximum 1000. `pageToken` from `nextPageToken`. `corpora` defaults to `user`. `spaces` accepts `drive` and `appDataFolder`. ([files.list](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list)) **[primary]**
- "If you omit the `orderBy` query parameter, there's no default sort order." Check `incompleteSearch`. ([Search for files](https://developers.google.com/workspace/drive/api/guides/search-files)) **[primary]**

### Fields worth asking for

From the [File resource](https://developers.google.com/workspace/drive/api/reference/rest/v3/files) **[primary]**:

- `ownedByMe` ("Whether the user owns the file"), `owners` ("Only certain legacy files may have more than one owner"), `shared`, `sharingUser` ("The user who shared the file with the requesting user"), `sharedWithMeTime`.
- `modifiedTime`, `modifiedByMeTime`, `viewedByMeTime`, `lastModifyingUser`.
- `capabilities.canEdit`, `canTrash` ("Whether the current user can move this file to trash"), `canDelete`, `canCopy`, `canShare`, `canRename`. All are for the current user.
- `appProperties`, `version`, `md5Checksum` for sync with IndexedDB.
- `ownedByMe`, `shared` and `owners` are not populated for items in shared drives.

## D3. Copy

### Drive `files.copy`

- "Creates a copy of a file and applies any requested updates with patch semantics." Scopes include `drive.file`. `copyComments`: "Whether to copy the open (unresolved) comments" (Drive comments). `ignoreDefaultVisibility`: "Permissions are still inherited from parent folders." ([files.copy](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/copy)) **[primary]**
- Owner of the copy: the reference does not say. Google's storage help says that "if you make a copy of a shared file … those new files count against your storage" ([How your Google storage works](https://support.google.com/drive/answer/9312312?hl=en)) **[primary]**, which implies the caller owns the copy. **[inference]**
- Sharing: not copied, except permissions inherited from the parent folder. **[inference]** from the `ignoreDefaultVisibility` sentence.
- `appProperties`: the reference does not say whether they are kept. Because the request body is applied with patch semantics, the app can set them in the copy request. **[primary]** for patch semantics; **[inference]** for the rest.
- Whether a reader can copy: `capabilities.canCopy` tells per file; the owner can block copying for readers. **[primary]** for the capability ([File resource](https://developers.google.com/workspace/drive/api/reference/rest/v3/files)).
- Our project is one file holding everything, so `files.copy` would also copy in-file history, comments and chat. **[inference]**

### Overleaf "Make a copy"

From [Copying a project](https://docs.overleaf.com/managing-projects-and-files/copying-a-project) **[primary]**:

- "A copied project will be owned by whoever creates that copy, even if the original was owned and shared by another user."
- "Collaborators in the original project are not transferred to the copy."
- "Link-sharing will be turned off in the copied project."
- "History, Tracked Changes, Comments, and Chat will be empty in the copied project."
- "Tags applied to the original project are removed from the copy."
- "The copied project will use Overleaf's most recent version of TeX Live."
- Reached from the dashboard (More, Make a copy) or the editor (File, Make a copy). In the dashboard code, "Make a copy" sits in the "More" menu with "Rename" and needs one selected project ([project-tools-more-dropdown-button.tsx](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/project-list/components/table/project-tools/buttons/project-tools-more-dropdown-button.tsx)) **[primary]**.

So the copy keeps files only and resets everything else. Building the new file from content in the app matches this exactly. **[inference]**

## D4. Trash and delete of a shared file

- `trashed`: "Only the owner may trash a file, but other users can still access the file in the owner's trash." ([File resource](https://developers.google.com/workspace/drive/api/reference/rest/v3/files)) **[primary]**
- "If you attempt to trash a file you don't own, you receive an `insufficientFilePermissions` error." Trashed files are "automatically deleted after 30 days." "After you delete a file, anyone you've shared the file with loses access to it." ([Trash or delete files](https://developers.google.com/workspace/drive/api/guides/delete)) **[primary]**. The same page's table also allows fileOrganizer, which only exists in shared drives.
- `files.delete`: "Permanently deletes a file owned by the user without moving it to the trash." ([files.delete](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/delete)) **[primary]**. Role table: delete is owner and organizer only ([Roles](https://developers.google.com/workspace/drive/api/guides/ref-roles)) **[primary]**.
- A non-owner therefore cannot trash or delete. Removing the file from "Shared with me" for one user is a Drive UI action; I found no API call for it under `drive.file`. Deleting one's own permission with `permissions.delete` might work for a writer but would also cut the user's access; not checked. **[inference]**

**What "remove from my list" should mean for a collaborator.** Overleaf's model, which we copy:

- Trash is per user: trashing "only affects where the project appears on *your* projects page". Only the owner can delete: "You can delete only those projects that *you own*." "Deleting a project will permanently remove it—for you *and* any collaborators." For a project you do not own, "the Delete icon is replaced by the Leave icon." ([Deleting a project](https://docs.overleaf.com/managing-projects-and-files/archiving-deleting-and-leaving-projects/deleting-a-project)) **[primary]**
- In the model, `trashed` is an array of user ids, and `archived` is per user too ([Project.mjs](https://github.com/overleaf/overleaf/blob/main/services/web/app/src/models/Project.mjs), lines 51–52; [ProjectHelper.mjs](https://github.com/overleaf/overleaf/blob/main/services/web/app/src/Features/Project/ProjectHelper.mjs), lines 43 and 54) **[primary]**.

So: "Leave" hides the project for this user (settings document plus IndexedDB). It does not change Drive. If the user opens the share link again, the project returns. **[inference]**

## D5. Overleaf's dashboard, exactly

### Lists

- Filters in code: `'all' | 'owned' | 'shared' | 'archived' | 'trashed'`. "All" is not archived and not trashed. "Your projects" is `accessLevel: 'owner'`, not archived, not trashed. "Shared with you" is not owner, not archived, not trashed. "Archived" is archived and not trashed. "Trashed" is trashed. ([project-list-context.tsx](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/project-list/context/project-list-context.tsx), lines 49–75) **[primary]**
- "Archived projects are *not* in a queue to be deleted." ([Archiving, deleting, and leaving projects](https://docs.overleaf.com/managing-projects-and-files/archiving-deleting-and-leaving-projects)) **[primary]**
- The list shows 20 projects and a "Show more" control (`MAX_PROJECT_PER_PAGE = 20`, same file) **[primary]**.

### Tags

- Tags belong to one user: every query in `TagsHandler` filters on `user_id`; a tag document holds `name`, `color` and `project_ids`. A project can be in any number of tags (no count limit in the code). Tag names are at most 50 characters (`MAX_TAG_LENGTH = 50`) and unique per user (duplicate key returns the existing tag). ([TagsHandler.mjs](https://github.com/overleaf/overleaf/blob/main/services/web/app/src/Features/Tags/TagsHandler.mjs)) **[primary]**
- Creating: "New Tag" at the bottom left; nine preset colours or a custom HEX/RGB colour ([Creating a new tag](https://docs.overleaf.com/managing-projects-and-files/organizing-projects-with-tags/creating-a-new-tag.md)) **[primary]**. Tags can be renamed, recoloured and deleted ([tag pages index](https://docs.overleaf.com/llms.txt)) **[primary]**.
- Selecting a tag shows its projects that are not archived or trashed. A built-in "Uncategorized" entry shows projects with no tag (`UNCATEGORIZED_KEY`) ([project-list-context.tsx](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/project-list/context/project-list-context.tsx), lines 215–230) **[primary]**.
- The tag menu is hidden in the Archived and Trashed lists ([project-tools.tsx](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/project-list/components/table/project-tools/project-tools.tsx), line 46) **[primary]**.
- Tags cannot be added from a phone ([Organizing projects with tags](https://docs.overleaf.com/managing-projects-and-files/organizing-projects-with-tags.md)) **[primary]**.

### Search

- Case-insensitive substring of the project name, in the browser, applied before the tag and list filters ([project-list-context.tsx](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/project-list/context/project-list-context.tsx), lines 209–213) **[primary]**. It does not search content, owners or tags.

### Sort orders

- Title, Owner, Last modified (default "Last modified"), each ascending or descending ([sort-by-dropdown.tsx](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/project-list/components/dropdown/sort-by-dropdown.tsx)) **[primary]**. Owner sort puts "You" first and breaks ties by last update ([sort-projects.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/project-list/util/sort-projects.ts)) **[primary]**.

### Bulk actions (on selected projects)

From [project-tools.tsx](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/project-list/components/table/project-tools/project-tools.tsx) **[primary]**:

- Download (zip), Archive (not in Archived), Trash (not in Trashed).
- Restore: Untrash in Trashed, Unarchive in Archived.
- In Trashed: Leave, Delete, or "Delete / Leave" for a mixed selection.
- Tags dropdown (add or remove tags; not in Archived or Trashed).
- "More" (not in Trashed): Rename and Make a copy, single selection.
- Per-row buttons also include "Compile and download PDF" ([action-buttons folder](https://github.com/overleaf/overleaf/tree/main/services/web/frontend/js/features/project-list/components/table/cells/action-buttons)) **[primary]**.

### Templates gallery

- Categories shown: Journal articles, Bibliographies, Books, Calendars, CVs and résumés, Formal letters, Assignments, Newsletters, Posters, Presentations, Theses; top filters All, Templates, Examples, Community articles ([Overleaf templates](https://www.overleaf.com/latex/templates)) **[primary]**.
- A template becomes a project with "Open as Template": "you can start editing your own copy of the template on Overleaf right away by clicking **Open as Template**." ([Creating a project from a template](https://docs.overleaf.com/templates/creating-a-project-from-a-template.md)) **[primary]**. A template page also offers "View Source" and "View PDF" ([example: IEEE conference template](https://www.overleaf.com/latex/templates/ieee-conference-template/grfzhhncsfqn)) **[primary]**.
- The "New project" menu in the open-source code offers Blank project, Example project, Upload project and Import (`new-project-button/` folder in [project-list components](https://github.com/overleaf/overleaf/tree/main/services/web/frontend/js/features/project-list/components/new-project-button)) **[primary]**.
- Licences: "any license is permitted (at our discretion)". Recommended: CC BY 4.0 for articles and examples, LPPL for templates. "The choice of license is entirely up to the contributor." The licence covers the source (`.tex`, `.cls`), not the look of the PDF. ([Licensing and copyright](https://docs.overleaf.com/templates/licensing-and-copyright.md)) **[primary]**. Each template page states its own licence; the IEEE one says "Other (as stated in the work)" ([IEEE template](https://www.overleaf.com/latex/templates/ieee-conference-template/grfzhhncsfqn)) **[primary]**.
- So no blanket rule allows another project to ship Overleaf's gallery. A CC BY 4.0 or LPPL template could be shipped one by one, after checking its page and its files, with attribution. Templates marked "Other" need the original source's terms. **[inference]**

### Templates that can be shipped as static zips

Licences from CTAN's package records (`https://ctan.org/json/2.0/pkg/<name>`, read 2026-11-30) **[primary]**:

| Template | Source package | Licence | Use |
|---|---|---|---|
| IEEE conference / journal (`bare_conf.tex`, `bare_jrnl.tex`) | [ieeetran](https://ctan.org/pkg/ieeetran) 1.8b | LPPL 1.3 | Journal articles |
| ACM (`sample-sigconf.tex` etc.) | [acmart](https://ctan.org/pkg/acmart) 2.22 | LPPL 1.3 | Journal articles |
| Elsevier (`elsarticle-template.tex`) | [elsarticle](https://ctan.org/pkg/elsarticle) 3.5 | LPPL 1.3 | Journal articles |
| Springer LNCS (`samplepaper.tex`) | [llncs](https://ctan.org/pkg/llncs) 2.26 | CC BY 4.0 | Conference papers |
| APS/AIP (REVTeX samples) | [revtex](https://ctan.org/pkg/revtex) 4.2f | LPPL 1.3c | Physics articles |
| AMS article | [amscls](https://ctan.org/pkg/amscls) 2.20.6 | LPPL 1.3c | Mathematics |
| Presentation | [beamer](https://ctan.org/pkg/beamer) 3.78 | LPPL 1.3c, GPL 2+, FDL | Presentations |
| CV | [moderncv](https://ctan.org/pkg/moderncv) 2.6.1 | LPPL 1.3c | CVs |
| Book / handout | [tufte-latex](https://ctan.org/pkg/tufte-latex) 3.5.2 | Apache 2.0 | Books, notes |
| Report / thesis / letter | [koma-script](https://ctan.org/pkg/koma-script) 3.49.3 | LPPL 1.3c | Theses, letters |
| Book / thesis | [memoir](https://ctan.org/pkg/memoir) 3.8.5 | LPPL 1.3c | Theses, books |
| Thesis | [classicthesis](https://ctan.org/pkg/classicthesis) 4.8 | GPL 2+ | Theses |
| Poster | [tikzposter](https://ctan.org/pkg/tikzposter) 2.0 | LPPL 1.2 | Posters |
| Poster | [beamerposter](https://ctan.org/pkg/beamerposter) 1.13 | LPPL / GPL | Posters |
| Poster | [a0poster](https://ctan.org/pkg/a0poster) 1.22b | LPPL 1.2 | Posters |

- The classes are already in TeX Live, so a template zip needs only the sample `.tex` (and `.bib`) files. **[inference]**
- The CTAN licence field covers the package; each sample file's own header should be checked before shipping. **[inference]**
- LPPL asks that a changed file be clearly marked as changed, normally under a new name ([LPPL](https://www.latex-project.org/lppl/)). Ship the samples unchanged, or rename edited ones. **[inference]**, the LPPL text was not re-read for this note.
- GPL 2+ (`classicthesis`) and Apache 2.0 are compatible with shipping inside an AGPL-3.0 app as separate content; keep their licence files in the zip. **[inference]**
- `kaobook` and `altacv` had no licence field in CTAN's record; leave them out until checked.

---

## Not settled

1. Whether `files.list` under `drive.file` returns a project that a collaborator created with the same app and shared with this user, before this user opens it once. Google's pages are silent; forum answers say no. Test with two accounts.
2. Whether opening a file through the Google Picker alone (with `setAppId`) grants `drive.file` access, or whether "Open with" is needed. Forum answers disagree.
3. Whether `files.copy` keeps `appProperties`. Not documented. Moot if the copy is built from content.
4. Whether a reader can set `starred` through the API.
5. Whether adding `drive.appdata` to the consent screen triggers a new review, beyond "basic OAuth App Verification".
6. The current Drive UI path for "Delete hidden app data"; only a 2013 blog post and third-party guides describe it.
7. Whether a collaborator can remove a shared file from their "Shared with me" through the API without losing access, and whether `permissions.delete` on their own permission is allowed for readers.
8. Whether Drive indexes the content of our custom MIME type for `fullText`.
9. The licence header of each sample file inside the CTAN packages listed in D5, file by file.
