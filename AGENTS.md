# Openleaf: instructions for agents

Layout, commands and import rules: `CONTRIBUTING.md`. This file holds what it does not tell you.

## Rules for every agent

- **No comments, no written specs, no test-first.** Source files carry no comments. Two kinds stay:
  directives a tool reads (`eslint-disable…` without a reason after it, `@ts-expect-error` with the
  description the lint requires), and the notice a licence asks to keep with adapted code (the files
  `libs/editor/src/visual/NOTICE.md` lists, and `emacs-commands.ts`, whose notice the Licenses page
  reads). The repository has no `docs/` folder:
  no design, spec or plan is written down in it. Nobody writes a test before the code it covers:
  make the change, then run the tests of that flow.
- **Search with git.** Use `git ls-files` and `git grep`. `.claude/worktrees/` holds dozens of whole
  copies of the repository, so a recursive search from the root reads all of them.
- **One heavy command at a time on the machine, and the whole session under 5 GB of memory.** The
  owner's computer has run out of memory three times under parallel agents. Put every type check,
  lint, test file, install and model check behind the one lock:
  `flock "$(git rev-parse --git-common-dir)/test.lock" <command>`. An agent runs single test files
  (`bun x vitest run <one test file>` from the package's folder). The suites (`bun run selftest`,
  `turbo run test`, Playwright) and anything in `libs/compiler-busytex` belong to the organizer, who
  runs them behind the same lock when no agent is working. The organizer runs three or four agents at
  a time and caps the session's memory before starting them.
- **Check your own package.** `bun run typecheck` in the package folder, and
  `bun x eslint --max-warnings 0 <paths>` from the root, each behind the lock.
- **`main` publishes.** A push or merge to `main` deploys the site after a green self-test
  (`.github/workflows/deploy.yml`). Work on a branch and leave pushing to the owner.
- **Behaviour changes need a cause.** With a valid configuration, observable behaviour, public import
  paths and stored data stay as they are. Two things justify a change: a confirmed bug, and a
  fallback that hid an invalid configuration.
- **One source per destination.** Configuration is read once, in a composition (`apps/web/app/composition`,
  a server's `main`), and passed down as options (the lints `openleaf/config-read-once` and `openleaf/no-fallback-destination` enforce it). A missing or invalid value stops with a named error
  before anything connects; no code path supplies another destination.
- **Formal models live outside the repository**, in `~/openleaf-formal/<machine>/`: the `.tla`, the
  `.cfg`, the checker's output and the traces. None of it enters the repository.
- **English, whatever the conversation's language.** Commit messages, branch names, pull request titles
  and descriptions, review comments and replies, issues, identifiers, test names and every document in
  the repository are in English, even when the owner writes to you in Spanish. Other languages live only
  in the translation catalogs of `libs/i18n`. The `language` workflow checks the pull request's title,
  description and commits (`node libs/config/bin/check-english.mjs <base>..HEAD` runs it locally).
- **Words.** A commit subject says what the user or developer now gets
  (`fix(sync): a save that fails offline is tried again when the browser is back online`). The reason
  for a change goes in the commit body, since the code has no comment to hold it.

## Dispatch

The organizer plans, briefs, reviews and merges; the agents below do the work, on Opus, each in its own
git worktree when it edits. Definitions: `.claude/agents/<name>.md`. Independent work runs in parallel;
two tasks on the same flow get one integration owner, who merges both and runs the flow's tests.

| Agent | Use it when | Pass it | It may modify | Verify its delivery |
|---|---|---|---|---|
| `state-cartographer` | Before a formal review of an area, and after a change in who mutates a flow's state | The area's paths, the commit, where to write the report | Nothing in the repository | Every source file of the area is cited; each machine has entry points, interleaving points and properties with a source |
| `tla-modeler` | A machine from the inventory needs its properties checked, or a fix needs the same property checked again | One machine (or two coupled ones), its inventory entry, the properties, the commit, the model folder | Only `~/openleaf-formal/<machine>/` | Rerun the model: same state counts; `NOTES.md` gives bounds, assumptions, whether the exploration finished, and a mutation that fails |
| `trace-validator` | A modeler reported a counterexample | The model folder, the trace number, the same commit; not the modeler's opinion of it | Only `VERDICT-<n>.md` in the model folder | Each step of the trace has a `path:line`; the verdict is impossible, unclear or confirmed |
| `bug-fixer` | A validator confirmed a bug | The verdict with the minimal sequence, the flow's files and tests | The flow's source and its tests | The minimal sequence no longer breaks the property; the flow's tests, type check and lint pass |
| `config-hardener` | A configuration audit classified a fallback as "remove" | The finding, the trace from source to effect, the tests that rely on today's behaviour | The composition, the option types on the way, the documents of that variable | Valid configuration: same destination. Missing and invalid: the named error, zero connections |
| `slice-migrator` | A slice of the agreed slicing plan is next | The plan, the slice's file list, its importers, the public paths that must keep working | The slice's files, importers' import lines, the tooling that names the moved paths | `git diff -M --stat` shows renames; type check and lint pass; no new cycle; no import between slices' internals |
| `lint-rule-author` | A bad pattern caused a concrete problem more than once | The pattern, the commits or findings behind it, where it applies and its allow-list | `libs/config/eslint/`, `libs/config/test/`, the current violations | The flag fixture fails the lint, the accept fixture passes, the root lint is clean |
| `code-cleaner` | An audit listed candidates and a skeptic confirmed them | The confirmed list, one line of proof per candidate | Dead code and tests on the list | Each removal has its proof; type check, lint and the remaining tests pass |
| `integration-reviewer` | Before merging work from two or more agents, and on the final tree | The base commit and the branch; no implementer summaries | Nothing | Every changed file is accounted for; findings are ranked and name the failure someone would see |

### The formal review loop

1. `state-cartographer` lists the machines of an area and ranks them: data loss, duplicated effects,
   mixed sessions and blocked flows first.
2. `tla-modeler` models one machine as the code is, bounded, and runs
   `npx --yes everystate@0.4.3 <Model>.tla` from the model folder.
3. `trace-validator`, a different agent on the same commit, walks each counterexample against the code.
   Impossible step: the modeler adds the guard and runs again. Reachable but the expectation is unclear:
   an open question for the owner. Reachable, breaks the property, visible to the user: a confirmed bug.
4. `bug-fixer` makes the smallest fix that keeps the property and runs the flow's tests.
5. `tla-modeler` updates the model to the fixed code and checks the same property at the same bounds.
