# Plan: the login terminal test keeps its keyboard open until the CLI is done (#5857)

Design: [2026-12-21-auth-terminal-eof-design.md](2026-12-21-auth-terminal-eof-design.md).

1. **Red.** In `loginAtTerminal`, type the URL at once and close the keyboard at once. The #5366 case times out on every
   run, alone and without load.
2. **Green.** The keyboard stays open until the CLI's stdout ends, then closes. The prompt watch goes. The case passes.
3. **Proof.**
   - The case looped many times, 10 at a time, under load: no timeout.
   - The whole file under the same load.
4. **Gates.** `python3 scripts/local-checks.py --run` once on the final head (cli-core with HARNESS_TEST_WORKERS=4, a
   full run under the Mac Studio's load), and its fence in the pull request.
