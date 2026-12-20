# Plan: a held plain message is seen (#5747)

Design: [2026-12-19-send-hold-seen-design.md](2026-12-19-send-hold-seen-design.md).

1. **Red: the log.** A mailbox test: a delivery refused 20 times with one code logs one `held` line; a change of code
   within a minute logs nothing more, after a minute one line with the newest code; typed, taken, expired or stopped
   logs one `hold over` line with its length. Fake timers.
2. **The log** in `messages/mailbox.ts`, bounded per delivery, code and engine only.
3. **Red: the answer.** A send whose first attempt is held answers `queued · <reason>`; one typed answers its delivered
   state; one with no verdict answers `queued` at 3 s; a remote recipient's verdict through the status push; `--fyi`
   answers at once; a retry of a send cut off during the wait sends nothing twice. Fake timers.
4. **The answer** in `messages/service.ts` `send`: handed over first, then a bounded event-driven wait.
5. **`PANE_NOT_READY`**: its code, line and words in `messageLines.ts`, used only when the turn is known to be closed,
   from what the core already tells every client.
6. **Gates:** the changed spec files (HARNESS_TEST_WORKERS=4), then `python3 scripts/local-checks.py --run` once on
   the final head.
