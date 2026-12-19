# Plan: login-shell probes with a hard deadline (#5677)

Design: [2026-12-19-probe-deadline-design.md](2026-12-19-probe-deadline-design.md).

1. **Red first.** A test of `tmuxOnPath.probe` with a fake shell that traps and ignores SIGTERM and never exits, and
   one whose child holds stdout open. Each must answer `null` at a short injected deadline, with the whole group gone.
   No fixed sleeps: a short bound and an event (the answer, the group's absence). On main it hangs past the bound.
2. **The runner** in `cli/src/lib`: a detached child (its own process group), stdin closed, stdout capped, a deadline
   that SIGKILLs the group and answers at once. It builds on `lib/tied.ts` if that serves, so a crash of the daemon
   still ends the shell. Its own tests: a healthy shell answers; a slow but healthy one inside the bound answers; one
   that ignores SIGTERM, and one whose grandchild holds stdout, are cut at the bound with the group gone; past the
   byte cap it is cut.
3. **Move the probes:** `tmuxOnPath.probe`, `engineBin.warmInteractivePath`, `loginShellEnv.capture`. The same
   deadlines (5 s), caps and outcomes; one log line per cut with no path or id.
4. **Sweep** every `execFile` and `spawn` in `cli/src/lib` and `cli/src/cable/hosts`; the PR has the table.
5. **Gates:** the vitest files that changed (HARNESS_TEST_WORKERS=4), `npm run test:core` (the core loads these libs),
   then `python3 scripts/local-checks.py --run` once on the final head.
