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
   (fixtures from its source, `tui/src/chatwidget/read_only.rs` and `thread_resume_account.rs`), each a dialog kind of
   its own:
   - `open_elsewhere` (*active writer*): "This conversation is open in another app" / "Close it there and press R to
     continue here.", and no exit. Line `Open in another app`.
   - `other_account` (*account check*): "This thread was created with a different ChatGPT account or workspace…", only
     with `cli_resume_account_check` on (off by default). Line `Another account's conversation`.

   The switch never presses R or anything else there: the core restarts the agent on its own account, in the same
   conversation, and the switch ends `went_back`. The row says why: the account check is the lab's refusal,
   `lab_refused` with `back` ("Codex can't continue this conversation on Work. Still on Personal.", only Not now, as Go
   back would ask a switch to where it is); the active writer is `two_panes` while its screen is still up there, else
   `went_back`. A launch that ends is sent back as before.
4. **Holders before anything closes.** A process other than Harness's own that holds the conversation's writer lock
   (`<home>/thread-writer-locks/<thread>.lock`: `lsof -t` on macOS, `/proc/locks` on Linux, `writerLocks.ts`
   `lockHolders`) refuses the switch as `two_panes`, as a second pane does. Once the old engine stopped, going back would
   hit the same lock.
5. **Measures.** `account_codex_went_back_<active_writer|account_check|launch>`, once a Codex switch that went back, by
   why, besides the per-engine `account_switch_codex_<by>_<end>`; and the dial's `dial_needs_dialog_<kind>` for the two
   new kinds. The log says the same with no ids: `[accounts] codex switch · <by> · went back · <reason>`.

## The core

A restart into another home (`core/agents/restartHome.ts`) stops only an idle engine. It now also stops one whose screen
refuses its conversation: the screen reading's `refusesConversation` flag, set beside those two kinds alone
(`engines/kit/screen.ts` `REFUSES_CONVERSATION`, checked again in `engines/worker/screenProtocol.ts`), as
`beforeConversation` is for #5640. The core names no kind. The dialog is the open question then, so the restart's later
checks take the look's refusal in its place (`IdleCheck.current`'s `refusing`); a turn, input or a changed transcript still
refuses it. Nothing else that waits on the person restarts. A core without this refuses (`asks`): the agent stays at the
screen on the new account, its row `two_panes` or `lab_refused`, and Back takes it home once the person closed the app.

## A resumed rollout's real path

Codex 0.175 names a resumed rollout by its real path (state_5 `threads.rollout_path`). An added account's `sessions` is a
link to System default's, so after a switch its hook said System default's folder, and the conversation read as in no home
the agent runs in: the switch back was refused `busy` (a real run, 2026-12-22). The hook (`cli/hook/notify.mjs`
`ownCodexRollout`), where every Codex transcript path enters Harness, names it under its own home again, only through a
link that is that home's own `sessions` or `archived_sessions`. One place, outside the core, rather than each reader of
the path (the accounts service, the core's restart, the readers).

## Codex starting up

Codex 0.175 first draws its startup draft, `Resuming session…` over a composer that takes a draft, while its server opens
the conversation (`tui/src/startup_draft.rs`). Read as idle, a switch called the agent landed a second before Codex
refused the conversation there (a real run, 2026-12-22). Codex's screen reader (`engines/codex/screen.ts`, by the header
over that line) now reads it as not idle, so the core's door looks `unreadable` and the switch's wait for Codex, bounded
by its 5 s, goes on until the conversation or its refusal is drawn. No switcher or core change.

A refusal drawn after that wait is not caught by the switch: the agent stays on the account it went to, its row says
Codex's screen (`Open in another app`, or `Another account's conversation`) as Needs you, and a message to it is held.

## Windows

Windows can't name a lock's holder, so the switch goes on. When Codex shows the active-writer screen on the way back
too, the agent waits there on its own account, in its conversation, and its row says `two_panes`: Codex's own screen
tells the person to close the other app.

## Platforms

macOS, Linux and Windows (as above). Desktop and phone: the Codex offer, choice and rows are Claude Code's.
