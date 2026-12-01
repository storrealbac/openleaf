# @app/web

The editor: a React Router app built to static files (`cd apps/web && bun run build`), with the public
pages prerendered in every language. `bun run dev` from the repository root serves it on port 5200.

## Settings

Vite reads settings from environment variables whose name starts with `VITE_`. Put the ones for your
machine in `apps/web/.env.local`. That file is ignored by git (`apps/web/.gitignore`); never commit it.

| Variable | What it does | Unset |
|---|---|---|
| `VITE_ASSETS_BASE_URL` | Where `manifest.json` and the TeX Live tree are served | `http://localhost:5190/` in the development server; none in a build, which must be given it (the self-test's build is) |
| `VITE_GOOGLE_CLIENT_ID` | The OAuth client id (type "Web application") of the Google Cloud project, for saving projects to Google Drive | No Drive: every Drive control is hidden, Google's script is never loaded and no request goes to Google |
| `VITE_RELAY_URLS` | The relays for live collaboration, `wss://` (or `ws://` on this machine) base URLs, comma separated, for example `wss://relay-a.example.com,wss://relay-b.example.com`. Each relay must list the site's origin in its `ALLOWED_ORIGINS` | No collaboration: the Share control, the people present and the live state are hidden, and no socket is ever opened. Collaboration also needs a client id |
| `VITE_GOOGLE_API_KEY` | The browser API key of the Google Cloud project, for Google Picker only (approving a file that was shared with you) | Shared projects can still be shared and opened from Drive's "Open with"; the join page explains that path instead of offering the chooser |
| `VITE_GOOGLE_APP_ID` | The Google Cloud project number, for Google Picker (`setAppId`, required with `drive.file`) | As for the API key: both are needed for the chooser |

```sh
# apps/web/.env.local
VITE_GOOGLE_CLIENT_ID=<the client id from the Google Cloud console>
```

A client id is not a secret (it is part of the page), but it is tied to one Google Cloud project, so it
stays out of the repository. The client must list the page's origin (for example
`http://localhost:5200`) under "Authorized JavaScript origins". The app asks only for the
`https://www.googleapis.com/auth/drive.file` scope.

With a client id set, nothing contacts Google until the user points at or focuses a sign-in control:
Google's sign-in script loads then, so the window can open inside the click. The sign-in is kept in
this browser's localStorage (`google-session`: the token until its hour is up, then only the
account), so a reload does not end it, and a page that starts signed in talks to Google Drive at once.
Signing out empties it. Google Picker's script loads only when someone presses "Choose the file in
Google Drive" on the join page.

Live collaboration: a project is shared from its Share dialog; the link it copies is
`<site>/join#<Drive file id>` (the id is in the fragment, so no server log sees it). Google Drive's
"Open with" calls `<site>/open?state=…`: register that as the Open URL of the Drive UI integration.
A socket opens only for a project whose sharing was turned on.

## Compositions (`app/composition/`)

- `production.ts`: the real adapters. Google Drive is one of three cases, decided once per page
  (`drive.ts`): the Drive simulator (end-to-end runs only), `VITE_GOOGLE_CLIENT_ID`, or none.
- `selftest.ts`: the in-app `/selftest` page (projects in memory), and `fakeServices()` for stories.
- End-to-end runs (`tests/e2e/`) use `production.ts` itself. Each test page sets
  `window.__driveSimulator = 'http://localhost:5206'` before the app loads (`tests/e2e/drive.ts`); the app
  then signs in with `FakeAuth` (no window) and talks to the Drive simulator
  (`libs/storage-gdrive/testing/server.mjs`) through the real Drive adapter, and puts test hooks on
  `window.__driveTest` (`grant`, `expire`, `revoke`, `cancelNextSignIn`, `authState`, `windowsOpened`,
  `simulatorDown`, `nextPicker`). Only a loopback origin is accepted. With the simulator on, two more
  globals count: `window.__driveAccount` (`{ email, name, tokenPrefix }`, an `.test` address) picks the
  context's fake account, and `window.__collabRelays` lists `ws://` loopback relays for its rooms
  (`tests/e2e/collab.ts`). Sharing then uses the real Drive adapter with the Picker stand-in of
  `@lib/storage-gdrive/testing/picker`. All of these work only in a build made with `VITE_E2E_HOOKS=1`.
