# Plan: a message left in an agent's box (#5716)

Spec: [design](2026-12-19-message-left-in-box-design.md). Each step is red first, then green, then a commit.

1. **End to end, red.** `cli/e2e/messageLeftInBox.e2e.ts`, Codex and Claude Code.
2. **The restart.** `core/agents/launchAuthority.ts`: a learned mode is no change. `core/agents/restart.ts`: the restart uses it.
3. **The box reading.** `SubmissionReading.box` (`empty`, `own`, `maybe`, `other`, `unreadable`) in
   `engines/kit/nativeSubmission.ts`, from the rows each engine's `composer.ts` already finds. The worker's protocol version
   goes up.
4. **The writer.** `core/input.ts`: the memory, the look, the check before typing, Stop.
5. **The controller.** `lib/sessionInput.ts`: a held message waits in its place in the write chain; the wakes; the two exits
   after Enter. `lib/messageHolds.ts`: the copy.
6. **The dial's path.** `core/deviceInput.ts`: a held message waits as one behind a dialog does.
7. Full tests, `npm run test:core`, own review, then Builder07's core review on the final head, receipt, CI.
