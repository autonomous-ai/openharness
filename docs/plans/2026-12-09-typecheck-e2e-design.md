# The CLI typecheck covers e2e, evals and scripts

Issue: #4944.

## Intent

`cli/tsconfig.json` includes only `src/**`, so nothing typechecks `cli/e2e/**`, `cli/evals/**` or `cli/scripts/**`. When
#4830 changed `startOutput()` to `startOutput(engine)`, `e2e/deviceStartLine.e2e.ts` kept the old call and only the full
CLI end-to-end run on a release sha caught it (#4934). `npm run typecheck`, which PR CI runs, must cover every TypeScript
folder of the CLI.

## Measured (main 6dc2edd636, this Mac, load 5-8)

| Folder added to `src` | Errors | Files | `tsc --noEmit` |
|---|---|---|---|
| none (today) | 0 | | 39 s |
| `e2e` | 108 (13 in `e2e/harness`; mostly TS18048, TS2339) | 46 | 40 s |
| `evals` | 18 (all `evals/dial-skill`) | 8 | 38 s |
| `scripts` | 74 (part: 3 remote-viewer scripts need lib DOM and already have `tsconfig.viewer-tests.json`; `.mts` imports) | 20 | 67 s |

## Goals and non-goals

- Goal: `npm run typecheck` fails on a type error in any of `src`, `e2e`, `evals`, `scripts` and the `.ts` config files at
  the root of `cli`; every error it surfaces today is fixed.
- Non-goals: no change to the build (`tsconfig.json` keeps `rootDir: src` and its outputs); no change to product code
  behavior; no new CI job.
- Anti-goals: no `any`, no `@ts-ignore` / `@ts-expect-error` added to silence an error, no strictness loosened, no folder
  excluded to make the count go down.

## Design (approved by the PM)

- `cli/tsconfig.json` stays the build's config.
- New `cli/tsconfig.check.json`: extends it, `rootDir: "."`, `noEmit`, its own incremental build-info file (or none), and
  includes `src`, `e2e`, `evals`, `scripts` and the root `.ts` configs; it leaves out the three remote-viewer scripts that
  need lib DOM, which `tsconfig.viewer-tests.json` covers.
- `npm run typecheck` runs `tsc -p tsconfig.check.json`, then `tsc -p tsconfig.viewer-tests.json`: one command, which PR CI
  already calls. The first runs through `node --max-old-space-size=8192`: the one program needs ~4.8 GB of heap, past
  node's ~4 GB default on the CI runner.
- Each error is fixed with the right type at its cause (a missing guard, a stale signature, a wrong import extension).
  An error that shows a real bug in a test is fixed as the bug it is.
- Run time before and after goes in the PR.

## Constraints from the PM

- `cli/evals/dial-skill` is being changed heavily by #4925 (Builder05). The evals task runs last; before it starts, the
  builder tells Builder05 which files it will touch; a file #4925 also changes waits for #4925's merge.
- Changing `cli/package.json` selects every `cli-*` local gate (`scripts/local-checks.py --list`: cli-core, cli-harnessd,
  cli-local-models, cli-orchestrator, cli-portability, cli-pty, cli-remote-viewers, cli-resume, cli-serial, cli-sharing,
  cli-shell). The plan states that cost; they run once, at the end, on the final head.

## Tests

No product behavior changes, so there is no red unit test. The evidence that it works first: the new typecheck run on
main fails with the errors above; after the fix it passes; and a stale call like #4830's (`startOutput()` without its
argument in an e2e file) is shown to fail it.

## Left to the builder

The task split; the exact include globs; whether the check config keeps an incremental build-info file.
