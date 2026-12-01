# Automatic publishing, and a self-test under five minutes

Status: approved 2026-12-01 (the owner: "dale. que no demore más de 5 minutos los tests"), and
changed the same day by the owner's second decision: remove Storybook and its tests ("quita esos
tests, inutiles. me van a usar toda la memoria por algo que no me importa. quitalo mejor").

## Why

On 2026-12-01 five pull requests were merged into `main` and the site did not change: publishing was
eleven manual steps (`infra/release/README.md`, part B). The owner wants a merge into `main` to reach
`https://openleaf.seba.zip` by itself, and the hosted self-test, which took 21 minutes, to take no
more than five.

## Goals and limits

- A push to `main` publishes the site after the self-test passes, with no person in between.
- The hosted self-test finishes in five minutes or less.
- Not a goal: uploading TeX files (3.4 GB on R2, by hand, only when the TeX set changes).
- It must never: replace a newer site with an older commit, leave a site that fails the live check
  in place, or restart the relay when its code did not change (that can end open rooms).

## Where the 21 minutes went

Measured on run 46546821789 (2026-12-01, `main`, green): setup 1 minute, static 125 s, core 53 s,
components 1,020 s. The components layer was Storybook: ten browser projects one after the other,
the library stories in two themes (about 45 s each) and the app's 37 screens in four languages and
two themes (about 115 s each). On the owner's computer the same layer had run a 15 GB machine out
of memory twice.

## Storybook is removed

The first version of this design gave each story project a machine of its own (measured once, on
run 46558784983: 108 to 185 s a machine). The owner then decided the story tests were not worth
their cost and had them removed, with Storybook. Removed on 2026-12-01:

- `apps/storybook` (the gallery and its test configuration);
- the 64 `*.stories.tsx` files and their 2,990 reference screenshots (30 MB, 60% of the repository's
  tracked size);
- three files only the stories used (`apps/web/app/features/story-support.tsx`,
  `references/story-data.ts`, `templates/story-catalog.ts`);
- the components layer of `bun run selftest`, and the Storybook packages from five `package.json`.

What that takes away: no check renders a screen in a browser on GitHub any more (the hosted run is
types, lint, translations and the domain and use-case tests), and nothing checks accessibility or
compares screenshots anywhere. What still opens the app in a browser: the adapters, e2e and corpus
layers on a developer machine, and the live check after each publication.

Everything removed is in the history before this change; `git revert` of the removal brings it back.

## Approaches to publishing

1. **GitHub Actions (chosen).** A second workflow publishes after a green self-test on `main`. The
   recipe stays in the repository, the publication waits for the tests, and it runs the checks that
   part B ran by hand. Cost: one Cloudflare token stored on GitHub.
2. **Cloudflare Workers Builds (the Git integration).** No token on GitHub. Rejected: "every push
   event made to this branch will trigger a build" (Workers Builds, build branches), so it cannot
   wait for the self-test; it cannot run the live check and go back; and its build command and
   variables live in the dashboard, not in the repository.

## The design

```
.github/workflows/selftest.yml   two jobs at the same time: static, core
.github/workflows/deploy.yml     after a green selftest run on main: node infra/release/deploy.mjs
infra/release/deploy.mjs         decide, build, check, publish, check the live site, go back
infra/release/github-setup.sh    the owner's wizard: fills the GitHub environment
infra/release/README.md          part C: how it publishes now
```

- **Self-test.** A newer commit on the same branch stops the older run. A push that only changes
  `docs/` starts no run.
- **Publication.** `deploy.yml` starts on `workflow_run` of `selftest` (success, push, `main`) and
  can be started by hand. One publication at a time, never cancelled half way.
- **The script** is the one place with the rules, and runs the same by hand. Each published version
  carries its commit as the Worker version's tag. The site is published unless the commit is the
  live one or its ancestor; the relay only when its files differ from the live relay's commit; the
  relay first. The live check runs after 20 seconds and once more after a failure; a second failure
  puts the previous site version back and fails the run.
- **Settings on GitHub.** An environment `production` that only the branch `main` may use, so a
  workflow on another branch cannot read the token. It holds the secrets `CLOUDFLARE_API_TOKEN`
  and `CLOUDFLARE_ACCOUNT_ID`, and the five `VITE_` values as variables (public by nature,
  `infra/release/env.md`). `infra/release/github-setup.sh` fills them; the owner runs it.

## My calls (not the owner's words)

- Two workflows instead of one job added to `selftest.yml`: stopping an old test run must never
  stop a publication.
- The order rule compares commits instead of asking "is this the newest commit": a docs-only push
  starts no run, so "newest" would leave a tested commit unpublished.
- One retry of the live check before going back, because the first seconds after a publication can
  still be served by the previous version.
- `docs/` pushes start no run, to save machine minutes on a private repository.
- One time limit of a domain test went from 500 to 1,500 ms (`latex-index.test.ts`, hostile inputs
  of a megabyte): GitHub's machine took 503 ms once, and a test that fails by chance would now stop
  a publication. The limit still catches a scan that is not linear.
- "Remove Storybook" was read as all of it (the gallery, the stories, the screenshots), not only
  the test layer.
- The production Wrangler files stay in `infra/release/proposed/`; moving them is a separate change.

## What only the owner can do

Create the Cloudflare API token (the organizer cannot create tokens) and run
`infra/release/github-setup.sh`, which stores it and the other six values on GitHub.
