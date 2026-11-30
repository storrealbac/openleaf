# @app/web

The editor: a React Router app built to static files (`pnpm --filter @app/web build`), with the public
pages prerendered in every language. `pnpm dev` from the repository root serves it on port 5200.

## Settings

Vite reads settings from environment variables whose name starts with `VITE_`. Put the ones for your
machine in `apps/web/.env.local`. That file is ignored by git (`apps/web/.gitignore`); never commit it.

| Variable | What it does | Unset |
|---|---|---|
| `VITE_ASSETS_BASE_URL` | Where `manifest.json` and the TeX Live tree are served | `http://localhost:5190/` |
| `VITE_GOOGLE_CLIENT_ID` | The OAuth client id (type "Web application") of the Google Cloud project, for saving projects to Google Drive | No Drive: every Drive control is hidden, Google's script is never loaded and no request goes to Google |

```sh
# apps/web/.env.local
VITE_GOOGLE_CLIENT_ID=<the client id from the Google Cloud console>
```

A client id is not a secret (it is part of the page), but it is tied to one Google Cloud project, so it
stays out of the repository. The client must list the page's origin (for example
`http://localhost:5200`) under "Authorized JavaScript origins". The app asks only for the
`https://www.googleapis.com/auth/drive.file` scope.

With a client id set, nothing contacts Google until the user presses "Sign in with Google": Google's
sign-in script loads on that first press. The token stays in memory and is never stored.

## Compositions (`app/composition/`)

- `production.ts`: the real adapters. Google Drive is one of three cases, decided once per page
  (`drive.ts`): the Drive simulator (end-to-end runs only), `VITE_GOOGLE_CLIENT_ID`, or none.
- `selftest.ts`: the in-app `/selftest` page (projects in memory), and `fakeServices()` for stories.
- End-to-end runs (`tests/e2e/`) use `production.ts` itself. Each test page sets
  `window.__driveSimulator = 'http://localhost:5206'` before the app loads (`tests/e2e/drive.ts`); the app
  then signs in with `FakeAuth` (no window) and talks to the Drive simulator
  (`libs/storage-gdrive/testing/server.mjs`) through the real Drive adapter, and puts test hooks on
  `window.__driveTest` (`grant`, `expire`, `revoke`, `cancelNextSignIn`, `authState`, `windowsOpened`,
  `simulatorDown`). Only a loopback origin is accepted.
