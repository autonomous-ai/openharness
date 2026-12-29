# Windows handoff ACL (#4946): plan

Spec: `docs/plans/2026-12-09-windows-handoff-acl-design.md`. Execution: hn-crew / joining.md phase 3.

## Task 1: privateFolder (effort xhigh)
Files: `cli/src/lib/windows/privateFolder.ts`, `cli/src/lib/windows/privateFolder.spec.ts`.
Red first: commands, SID kept, failures held and logged without path, timeouts. Depends on nothing.

## Task 2: the publication makes its folder private (effort xhigh)
Files: `cli/src/lib/handoffPublication.ts`, `cli/src/core/handoffPublication.ts`, `cli/src/core/handoffPublication.spec.ts`,
`cli/src/architecture.coreFiles.txt`. Red first: on win32 (injected) the folder is made private before the first file
in it, and a failure holds with nothing written; off Windows nothing is called. Depends on Task 1.

## Task 3: on a Windows runner (effort high)
Files: `cli/src/lib/windows/privateFolder.windows.real.spec.ts`, `.github/workflows/windows.yml`, `scripts/ci-plan.py`,
`docs/windows-rules.md` (§3 one line). The old-folder case and the timing. Depends on Task 1. Its proof is the PR's
`windows.yml` run.

## Verification
`windows.yml` on the PR (x64 and arm64 runners) runs the real spec; local gates per `scripts/local-checks.py` (cli-core).
No Dell.
