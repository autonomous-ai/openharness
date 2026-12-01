# Small fixes 2026-12-01: plan

Spec: [2026-12-01-small-fixes-1201-design.md](2026-12-01-small-fixes-1201-design.md). Two tasks, no shared file, both
start at once.

## Task 1: the gate's name and hookWait's list (items 1 and 2). Effort: high

Files: `.github/workflows/ci.yml` (the `required` job's `name`), `scripts/ci-plan.py`, `scripts/tests/test_ci_plan.py`,
`scripts/tests/test_pr_e2e_jobs.py`, `docs/validation-and-release.md`.

Red test first, one commit, then the code:
1. `required`'s name is `${{ github.event_name == 'workflow_dispatch' && 'ci/by-hand' || 'ci/required' }}`.
2. Each hookWait path, changed and deleted, selects linux-e2e with `e2e/hookWait.e2e.ts` in `linux_files`; a head without
   that file fails the plan naming it; every listed path and file exists (the Orca tests beside it are the pattern).

Docs: the linux-e2e row lists the hookWait paths; one line where the docs say what a run by hand posts. Do not touch
anything else. Check: `cd scripts/tests && python3 -m unittest test_ci_plan test_pr_e2e_jobs test_merge_validated_pr
test_queue_validated_pr`, `actionlint` on ci.yml if it is installed.

## Task 2: the three CLI and docs items (3, 4, 5). Effort: medium

Files: `cli/src/services/devices.spec.ts` (the one test), `cli/e2e/enginehomes.e2e.ts` (the one `it.each`),
`docs/product-measurement.md` (the one line). No product code, so no red commit: the evidence is a probe, below.

3. Probe first, not committed: freeze `now` (or advance nothing) so the first attach's `openedAt` is exactly now, and show
   the old test fails; then fake timers and an explicit advance, green with the same probe, and 20 runs in a row.
4. The text as the spec says.
5. `await until('the connected services to reach the core', () => d.log().includes('[services] connectors connected'))`
   after `d.start()`, both rows. The container run below is its red-then-green.

## Verification

- Item 5, on Podman's machine `harness` (harness-pm gave the turn): the one case alone, three times, red on base and green
  with Task 2's line. Done by the main session before the plan's go: 3 red of 3 on `d308bae8bf` (`SERVICE_UNAVAILABLE`),
  5 green of 5 with the line, both rows. On the head, the pull request's linux-e2e runs the file.
- Items 1 and 2: the pull request's own plan names `ci/required` and runs linux-e2e on the edited e2e file. The hand run's
  name is checked by the unit test only: starting a workflow by hand needs harness-pm's go, and this needs none.
- The receipts the pull request needs (`python3 scripts/local-checks.py --run`) before the push.
- `npm run test:core`: no core file changes; run it only if the receipts require it.
