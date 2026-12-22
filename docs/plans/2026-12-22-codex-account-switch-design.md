# Codex agents switch accounts as Claude Code's do (#5900, part b)

Approved on the issue (comment 7941206115). Part (a), #5930, made a Codex conversation one file under every account. This
part takes away the gate that kept Codex agents where they were.

## Change

1. **No gate.** The engine check goes from the daemon (`accounts/shared.ts` and its callers: the automatic switch, label
   switches, `harness switch`, `harness accounts`), the Desktop (`AccountEngine`) and the phone's Codex card, with the
   refusal code and its copy. An account whose conversations are still its own is not offered (part a's `switchable`).
2. **Claude Code's rules.** A switch by hand waits for the turn's end or asks Now; the automatic switch moves Codex agents
   at a limit as it moves Claude Code's. What #5926 changes for Claude Code changes for Codex too once it merges.
3. **Codex refuses the resume on the new account.** Two screens of Codex 0.175, read by `engines/codex/screen.ts`
   (fixtures from its source, `tui/src/chatwidget/read_only.rs` and `thread_resume_account.rs`):
   - *Active writer:* "This conversation is open in another app" / "Close it there and press R to continue here.", and
     no exit. Read as the `resume` dialog.
   - *Account check:* "This thread was created with a different ChatGPT account or workspace…", only with
     `cli_resume_account_check` on (off by default). Read as the `sign_in` dialog.

   The switch never presses R or anything else there: it asks the core to restart the agent on its own account, in the
   same conversation, and the row says `refused · went_back`. A launch that ends is sent back as before.
4. **Holders before anything closes.** A process other than Harness's own that holds the conversation's writer lock
   (`<home>/thread-writer-locks/<thread>.lock`: `lsof -t` on macOS, `/proc/locks` on Linux, `writerLocks.ts`
   `lockHolders`) refuses the switch as `two_panes`, as a second pane does. Once the old engine stopped, going back would
   hit the same lock.
5. **Measures.** Each Codex went_back logs its reason, with no ids: `[accounts] codex switch · <by> · went back ·
   active_writer | account_check | launch`. The per-engine counts (`account_switch_codex_<by>_<end>`) are as before.

## What the core does today

The core restarts an agent only while it is idle (`core/agents/restartHome.ts`, the `look` step). Codex at the
active-writer or account-check screen waits on the person, so the restart back is refused (`asks`), and the agent stays
at that screen on the new account. Its row then says `two_panes` ("open somewhere else") for an active writer and
`lab_refused` for the account check, and one tap on Back takes it home once the person closed the other app. Going back
by itself needs the core to restart an agent at those two screens: a core change, left to its own decision.

Counting by reason needs new names in `lib/productUsageContract.ts` (a core file) and the backend's list: left with it.

## Windows

Windows can't name a lock's holder, so the switch goes on. When Codex shows the active-writer screen on the way back
too, the agent waits there on its own account, in its conversation, and its row says `two_panes`: Codex's own screen
tells the person to close the other app.

## Platforms

macOS, Linux and Windows (as above). Desktop and phone: the Codex offer, choice and rows are Claude Code's.
