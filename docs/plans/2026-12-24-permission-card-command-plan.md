# A permission card shows the command itself: plan (#6063)

Design: `2026-12-23-permission-card-command-design.md`. Each task starts with a test that fails, from the real captures
(Claude Code 2.1.357, Codex 0.180.0), and ends green. One pull request; the core's files get Builder07's or Builder12's review.

## Settled with the leader (#6063)

1. **The new fields:** `permission.command` and `permission.whole`, beside `permission.dialog`. #6060 fills the same two through `permissionCard`.
2. **The Desktop:** nothing new to look at. The bell's line reads the command, with "Not the whole command" first when it isn't, and leads to the pane, where the engine shows its own prompt. No tooltip.
3. **The order:** `permissionCard` first, for #6060. If the phone's part (task 7) takes longer, the CLI's part goes out first.

## Tasks

1. **`permissionCard` in `engines/kit/questionPane.ts`** (core).
   - It has the shape settled with Builder08: `({ header, command, whole, rows, declineRow }) → { question, rows }`.
   - It escapes unseen letters, has no 160 cut, and on a card that isn't whole gives every row but `declineRow` `onComputer`.
   - Its own spec is red first, from the cases: bidi, zero width, a control letter, a line break kept, the decline row free, the "always allow" rows on the computer.
   - Pushed first, so #6060 builds on it.
2. **The screen readers give the command.**
   - Claude Code: the rows between the two `╌` rules, gutter taken off. Codex: the rows from `$ ` to the first numbered row.
   - Whole only when both ends are on the screen. The description and `Run shell command` are never taken, and the header stays the screen's.
   - Red first: every Claude Code and Codex capture (11 screens) gives the command, and Codex's six rows are a permission. New captures of a pane too short to show the box are not whole.
   - `TITLE_CUT` in `paneQuestionMask.ts` gives way to the view's own `whole`, with a key broken over rows showing no part.
3. **`hook/notify.mjs`.** For a PermissionRequest with `tool_name` `Bash`, it masks the command as a question's words are masked, bounds it at 4 KiB, and posts `{ sessionId, command, whole, agentId? }` to `/api/hook/permission` after its wait, with the delivery id. Red first: a spec of the hook's bodies, the description absent, a 5 KiB command sent cut with `whole: false`.
4. **`/api/hook/permission` in `hookServer.ts`** (core). It is bounded, authorised as `/api/hook/question` is, and taken after its own wait. It hands the command to the question watcher: `noteHookPermission`, kept beside `noteHookQuestions` and dropped with the wait. No log of the words or their length.
   - Red first: the route takes a valid body and refuses a bad one by name.
   - Leader01's point 3, measured: an old daemon (main's `hookServer`) answers the new route 404, and its wait stays taken.
5. **The join** in `lib/questionController.ts` (core), at the two places a hook question joins today (the watcher's tick and the answer's read, so the card answered is the card announced).
   - When the screen's rows fit exactly one open hook command, that command, whole as the hook says. When they fit two or more, not whole (Leader01's point 1). When they fit none, the screen's.
   - Red first:
     - **The dangerous tail:** a pane cut above the box, a harmless start on the screen and `; rm -rf "$HOME"` in the hook's tail. The card shows the whole command, and with no hook it's `Not the whole command`, with no approving row away from the computer.
     - Two waits that fit.
     - A hook from another dialog.
6. **The dial** (`services/devices.ts` and `cable/`, not the core).
   - The question it gets is `Allow: ` and `permission.command` (the PO, #6063): what is asked, then the command, not the card's line.
   - Over 255 bytes, or holding letters the dial can't draw: sent cut, ending `…`, its approving rows labelled `Yes (in the app)`.
   - That dial's approving answer to that card, picked or spoken, is refused where the dial's answer arrives (`cable` answer path), with a line naming the refusal and not the words. The same answer from the phone or the Desktop still goes through.
   - Red first: a cable session spec with a 300-byte command, its yes refused and its No taken; a 200-byte one answered from the dial.
7. **The phone** (`mobile/`). The chat's card reads the terminal screen itself (`terminal/question_pane.dart`), so it would still show the description. While the daemon has a permission question open for that agent, the card shows its `permission.command`, whole, scrolling with the chat. Its approving rows follow `onComputer` and `whole`. Red first: a widget test from the Claude Code capture, through the card as a person taps it.
8. **The Desktop** (`desktop/`): the bell's line reads `permission.command`, with "Not the whole command" first when it isn't, and leads to the pane. The design doc and the gallery change in the same pull request, and a Flutter test clicks through the bell.
9. **Counts.** `permission_card` by source (`hook`, `screen`), whole or not, and too long for the dial, with no text or length. The backend's list first, as the PM cuts it.
10. **The real run.**
    - Claude Code and Codex in a throwaway home, against the stand-in, through the real daemon, reading the card from its own frames: a whole command, a cut one, and a six-row one.
    - The dial's share, counted on the recorded commands for the PO.
    - Platforms: the daemon on macOS and Linux here, Windows by the hook's own spec on the Dell; the phone and the Desktop by their tests.

## Order and others

Task 1 is pushed first, for #6060. Tasks 2 to 5 are the core's, reviewed together. Task 6 is the dial, tasks 7 and 8 the apps. #6061 and #6062 come after.
