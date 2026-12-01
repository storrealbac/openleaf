# Automatic publishing, and a self-test under five minutes

Status: approved 2026-12-01 (the owner: "dale. que no demore más de 5 minutos los tests").

## Why

On 2026-12-01 five pull requests were merged into `main` and the site did not change: publishing was
eleven manual steps (`infra/release/README.md`, part B). The owner wants a merge into `main` to reach
`https://openleaf.seba.zip` by itself, and the hosted self-test, which took 21 minutes, to take no
more than five.

## Goals and limits

- A push to `main` publishes the site after the self-test passes, with no person in between.
- The hosted self-test finishes in five minutes or less, with the same checks as before.
- Not a goal: uploading TeX files (3.4 GB on R2, by hand, only when the TeX set changes).
- Not a goal: changing what a developer machine runs. The stories still run one project at a time
  there, because ten browsers at once ran a 15 GB machine out of memory twice.
- It must never: replace a newer site with an older commit, leave a site that fails the live check
  in place, or restart the relay when its code did not change (that can end open rooms).

## Where the 21 minutes went

Measured on run 46546821789 (2026-12-01, `main`, green): setup 1 minute, static 125 s, core 53 s,
components 1,020 s. The components layer is ten browser projects one after the other: the library
stories in two themes (about 45 s each) and the app's 37 screens in four languages and two themes
(about 115 s each).

## Approaches

1. **GitHub Actions, one machine per story project (chosen).** The existing workflow splits into
   twelve jobs that run at the same time; a second workflow publishes after a green run on `main`.
   The recipe stays in the repository, the publication can wait for the tests, and it can run the
   checks that part B ran by hand. Cost: one Cloudflare token stored as a GitHub secret, and about
   half as many machine minutes again per run (each machine repeats one minute of setup).
2. **Cloudflare Workers Builds (the Git integration).** No token on GitHub. Rejected: "every push
   event made to this branch will trigger a build" (Workers Builds, build branches), so it cannot
   wait for the self-test; it cannot run the live check and go back; and its build command and
   variables live in the dashboard, not in the repository.
3. **Fewer story runs** (five instead of eight language and theme pairs). Faster on every machine,
   but it removes checks. Not done; the owner can decide it later.

## The design

```
.github/workflows/selftest.yml   static, core, and one job per story project (12 jobs at once)
.github/workflows/deploy.yml     after a green selftest run on main: node infra/release/deploy.mjs
infra/release/deploy.mjs         decide, build, check, publish, check the live site, go back
libs/testing/src/layers.ts       `--stories=project,...` selects story projects for one machine
infra/release/README.md          part C: how it publishes now
```

- **Self-test.** `bun run selftest components --stories=<project>` runs one browser project. A unit
  test compares the workflow's list of machines with `STORY_PROJECTS`, and the static job runs that
  test, so a new project cannot be left out. A newer commit on the same branch stops the older run.
  A push that only changes `docs/` starts no run.
- **Publication.** `deploy.yml` starts on `workflow_run` of `selftest` (success, push, `main`) and
  can be started by hand. One publication at a time, never cancelled half way.
- **The script** is the one place with the rules, and runs the same by hand. Each published version
  carries its commit as the Worker version's tag. The site is published unless the commit is the
  live one or its ancestor; the relay only when its files differ from the live relay's commit; the
  relay first. The live check runs after 20 seconds and once more after a failure; a second failure
  puts the previous site version back and fails the run.
- **Settings on GitHub.** An environment `production` that only the branch `main` may use, so a
  workflow on another branch cannot read the token. It holds the secrets `CLOUDFLARE_API_TOKEN`
  (Workers Scripts: Edit on the account, Workers Routes: Edit on `seba.zip`) and
  `CLOUDFLARE_ACCOUNT_ID`, and the five `VITE_` values as variables (public by nature,
  `infra/release/env.md`). `infra/release/github-setup.sh` fills them; the owner runs it.

## My calls (not the owner's words)

- Two workflows instead of one job added to `selftest.yml`: stopping an old test run must never
  stop a publication.
- The order rule compares commits instead of asking "is this the newest commit": a docs-only push
  starts no run, so "newest" would leave a tested commit unpublished.
- One retry of the live check before going back, because the first seconds after a publication can
  still be served by the previous version.
- `docs/` pushes start no run, to save machine minutes: the private repository has a monthly
  allowance, and a run now uses about 33 billed minutes instead of 22.
- The production Wrangler files stay in `infra/release/proposed/`; moving them is a separate change.

## What only the owner can do

Create the Cloudflare API token (the organizer cannot create tokens) and run
`infra/release/github-setup.sh`, which stores it and the other six values on GitHub.
