# Claude Code: read the screens that wait on the person (#5622)

## Intent

Claude Code stops at more screens than Harness reads. In a Harness pane, a screen no reader knows never rings the
dial: the hook marks a wait, two empty reads end it, and the person never hears of it. Outside a pane, one notice the
hook passes on rings although nothing waits. Each Claude Code screen that waits on the person should ring Needs you,
and each one that does not wait should be named so, in one table, so a screen is never missed and never read twice.

This is part of Ken's "the dial rings when an agent waits". The item's map (2026-12-17) lists the screens; Ken approved
all three parts.

## Goals

- Each screen below ends in one of two ways:
  - a reader that rings it as Needs you, with a capture or from-source fixture and a red-then-green test;
  - a row in the readers' table naming it "not a wait", with the reason.
- The fixtures come from Claude Code 2.1.351, captured with fakes only. A screen that cannot be reached without an
  account gets its reader from the vendor source, named "from source" with where its strings are.
- One readers' table holds every Claude Code screen that waits: the screens already read, and the new ones.
- An outside agent's sandbox network notice no longer rings.

## Non-goals

- No answer and no dismiss from the dial, the windows or the phone, as in #5479. The person answers in the terminal.
- No change to Claude Code's flags, defaults or settings in the homes Harness launches.
- Codex screens. The phone app and the Wi-Fi device, which ignore a dialog payload as today.
- A screen that opens between turns, with no turn open and no attach: no read sees it (the gap #5479 accepted).

## Anti-goals

- A fixture that holds a real account, org, email, key, home, user, machine or terminal-app name.
- A capture that touched a real account, a production backend, the person's own Claude Code home or keychain, or a
  machine-wide path.
- A reader that rings on a draft, a transcript or scrollback quoting a dialog's words (the #4820 and #4872 traps).

## Constraints

- **Version.** 2.1.351, the npm `latest`, run from a scratch copy. The installed `claude` is untouched.
- **Captures.** Each capture runs in:
  - a throwaway `HOME` and `CLAUDE_CONFIG_DIR`;
  - a private tmux server;
  - a local Messages API stub, with fake keys or tokens passed by env only;
  - a logging stand-in for `open` and `BROWSER`.

  The machine-wide managed-settings path is never written. Format: `tmux capture-pane -p -e -J -S -100`, SGR kept,
  at 100×30, 80×24 and 60×20 where reached.
- **Machine.** MacbookPro, Claude Code only: nothing spawns `codex` while the #5468 climb runs. That covers an e2e
  that makes a Codex agent and `test:core`; those run in a climb break or on the Mac Studio, after asking the leader.
- **Architecture.**
  - The readers live in the engine reader (`cli/src/engines/claude/screen.ts`), outside the daemon core.
  - The core gains no kind-specific rule. The dialog kind is a code on the reading, as #5479 built it.
  - The line text lives in the devices (`cli/src/cable/dialogLines.ts`) and the Desktop's copy.

## The capture pass (done, recon)

On 2.1.351, 10 of the 15 screens were reached with fakes. The account services feed the other five, and a local
Messages API stub never reaches them. Notes and captures: the builder's scratch report. The fixtures that land are
redacted copies of those captures.

## Approaches

The new screens show rows that are not numbered, or form fields, or one key's choice. Two of them grant trust or a
key. So each rings as a **dialog**: a fixed line on the dial, answered in the terminal, as `account` and `trust` are.
None rings as a pane question with rows on the dial.

How many dialog kinds:
- **A. One kind per screen, with external imports folded into `trust` (chosen by the leader).** Each line says what
  the person will do. Each kind has its own count, so the counts show which screens really wait. The cost is one
  entry per kind in each table.
- **B. About four kinds grouped by what the person does.** Fewer entries, but vaguer lines, and the counts cannot tell
  the screens apart.
- **C. One generic kind, `Answer in the terminal`.** The smallest change, but the dial never says what waits.

## Design

### The readers' table

This table is written into the fixtures README (`cli/src/engines/claude/__fixtures__/README.md`) as "Screens that
wait". It is the one list. A screen is added there with its reader in the same change.

| Screen | Read as | Line (dialog kinds) | Fixture |
|---|---|---|---|
| Tool permission, edit approval, plan approval | permission (pane question) | — | existing |
| AskUserQuestion | question | — | existing |
| Folder trust | `trust` | `Trust this folder?` | existing 2.1.347 + 2.1.351 |
| `.mcp.json` servers, one and several | `trust` | `Trust this folder?` | 2.1.351, replaces the transcribed one |
| External CLAUDE.md imports | `trust` | `Trust this folder?` | 2.1.351 |
| Sign-in | `sign_in` | `Sign in` | existing |
| Usage-limit menu | question (limit menu) | — | existing 2.1.346 + 2.1.351; at 60×20 row 2 loses its time to an OSC 8 link (Found, not done) |
| Account | `account` | `Choose a Claude account` | from source: the binary's strings, besides the transcribed fixture |
| Bypass-permissions warning | `bypass` | `Allow bypass mode?` | 2.1.351 |
| API key | `api_key` | `Use this API key?` | 2.1.351, the key written as `x`s |
| Managed settings | `org_settings` | `Approve org settings?` | from source |
| Held message from another session | `held_message` | `Deliver a held message?` | 2.1.351 |
| MCP elicitation, form and URL | `mcp_input` | `Answer an MCP server` | 2.1.351 |
| Costly resume | `resume` | `Resume this conversation?` | from source |
| Usage credits, model consent (`<model> now runs on usage credits. Switch models?`) | `credits` | `Use usage credits?` | from source |
| Trial ended (`Add funds to continue with usage credits`) | question | — | from source |
| Stale reset ("Your usage limit has reset") | `limit_reset` only if the binary shows a second line of its own; otherwise Found, not done (the hook rings it outside a pane) | `Continue after reset` | from source |
| Auto mode can't check (new) | `auto_mode` | `Stay in auto mode?` | 2.1.351 |
| Fullscreen renderer offer (new) | `renderer` | `Try fullscreen?` | 2.1.351 |
| Dangerous `rm` prompt, blocked by itself after 2:00 (#5599) | permission | — | 2.1.347 + 2.1.351 |
| Teammate prompt in the lead's pane | permission | — | 2.1.351 |
| MCP sign-in mid-call | question | — | 2.1.351; at 60×20 the question reads only its last line, and still rings (Found, not done) |
| Sandbox network host | **not a wait** | — | 2.1.351 |
| Auto-mode blocked action | **not a wait** | — | 2.1.347 CHANGELOG |

**Not a wait.** The sandbox network host: on 2.1.351 the host is refused. A notice is left
(`Blocked <host> · … ctrl+x y to always allow · ctrl+x o to allow for this session`) and the turn goes on.

**Not a wait.** The auto-mode blocked action: 2.1.347's CHANGELOG adds a prompt to allow an action that auto mode
blocked, shown when Claude stops without it (`ctrl+x y` to always allow, `ctrl+x o` to allow once). It is drawn after
the turn has stopped, over a ready prompt, the same notice as the sandbox host's; the stop already rings and the person
can type.

The capture pass checked this in manual mode, with sandbox auto-allow off and on, in `acceptEdits`, and for an
in-process teammate. No mode drew a prompt that waits.

About 6 s after the turn ends, the hook still sends `permission_prompt`, with the message
`A sandboxed command needs network access` and no `PermissionRequest`. A teammate in a pane of its own may ask its
lead to approve a host (`Waiting for leader to approve network access to`). That was not reached and goes to Found,
not done.

The table's rows for screens that already ring, but have only a transcribed fixture or a stability-only test, gain a
2.1.351 capture and a test that the capture reads as its kind. These are the dangerous `rm` prompt, the teammate prompt, MCP
sign-in mid-call and the `.mcp.json` servers.

### The new dialog kinds

Nine new `PersonDialog` kinds, and a tenth if the binary shows the stale reset a second line of its own:
- `bypass`
- `api_key`
- `org_settings`
- `held_message`
- `mcp_input`
- `resume`
- `credits`: the model-consent dialog alone
- `limit_reset`: only with that second line. Without it, no one-line reader is built; outside a pane the hook
  (`quota_auto_resume_stale`) already rings it.
- `auto_mode`
- `renderer`

External imports join `trust`. The trial-ended menu titles itself `What do you want to do?` and already reads as a
question, as the usage-limit menu does; it gets a from-source fixture, not a kind. The line names what the person
does, as the #5479 Lines table does; the reviewer checks each line, and each hold's text, against
`docs/naming-system.md`.

Each kind is added where #5479's kinds are:
- `PaneTakeover`, `PersonDialog` and `MessageHold` (`engines/facets/screen.ts`);
- `HOLDS` and `PERSON_DIALOGS` (`engines/kit/screen.ts`), and the worker's `HOLDS` and `DIALOGS`
  (`engines/worker/screenProtocol.ts`);
- `lib/messageHolds.ts`: the hold and its reason text. The `trust_open` text now names external imports too.
- `cable/dialogLines.ts`: the line;
- `DIAL_NEEDS_DIALOG_KINDS` (`lib/dialUsageContract.ts`) and its byte-identical copy in `backend/src/types/dialUsage.ts`,
  giving `dial_needs_dialog_<kind>`;
- the Desktop's `dialogLines` (`desktop/lib/state/pending_question.dart`), held equal by its parity test.

### Reading each screen

Each new screen is matched in `takeover()` (`engines/claude/screen.ts`) the way `trust` and `account` are:
- Only below the prompt box's bottom rule, or, when no box is drawn, below the screen's last rule: the dialog's own,
  drawn in the box's place.
- By two or more of the screen's own lines: its title and a row or footer no other screen draws.

That holds when a narrow pane wraps the title or a short one cuts it, and it is never read from a draft or the
scrollback.

The checks run before the generic parsers. That matters in two places:
- The API key screen's `Do you want to use this API key?` would otherwise read as a permission.
- The fullscreen offer's numbered rows would otherwise read as a question.

A screen that is also a question on screen gives no question, as `account` does, so the person is not offered rows to
answer from afar.

From-source readers are written from the binary's strings, with the same two-line rule. Their fixtures are built
from those strings, laid out as their siblings' captures are, and named `*-from-source.txt`. The README names the
version and where the strings are.

### Hooks

- **Sandbox notice.** Outside a pane, a `Notification` of type `permission_prompt` whose message is Claude Code's
  `A sandboxed command needs network access` no longer posts `needs-input` (`cli/hook/notify.mjs`). A test with the
  2.1.351 payload fails first.
- **`agent_needs_input`.** On 2.1.351 it fires for "auto mode can't check". It joins `NEEDS_INPUT` and the installed
  matcher (`engines/claude/hookContract.ts`), so an outside agent at that screen rings a wait. In a pane,
  `Notification` stays dropped, and the pane reader rings it.
  - *Builder's call:* every `agent_needs_input` rings outside a pane, not only this screen's. The type is Claude
    Code's own "the agent needs input", and the binary sends it for more screens than this item reads (below).
    Filtering by message text would silence those.

### Compatibility

- **An older backend** keeps a report's known counters and drops unknown names (`withoutUnknownCounters`,
  `backend/src/routes/productUsage.ts`, since backend 1.2.84). The new `dial_needs_dialog_*` names lose only themselves
  until the backend deploys. The backend need not deploy first. The PR says so.
- **An older Desktop** draws an unknown dialog code as `Needs you` (`pending_question.dart:80`).
- **An older CLI's devices** drop a frame with an unknown dialog kind (`cableQuestionFor`). The reader and the devices
  ship in one CLI, so they never meet apart.

### Measures

`dial_needs_dialog_<kind>` for each new kind, counted when a dial row rings, as today. No content, no identifiers.

## Evidence

- **Fixtures** for each reached screen at 2.1.351, plus from-source fixtures; every fixture is redacted (above).
- **Red-then-green reader tests:** each fixture reads as its kind and hold. The same lines in a draft or in the
  scrollback read as nothing.
- **A dial e2e for one new screen (`bypass`).** The fake engine draws the 2.1.351 bypass capture, and a fake dial
  gets a row with `Allow bypass mode?` that closes when the screen goes. It runs on a Claude-engine agent only.
  Before running it, the builder checks that the harness writes no `codex` stand-in for it; otherwise it asks the
  leader for a climb break.
- **The local gates** of the areas touched, as the repo names them.

## Platforms

- The readers parse pane text, the same on macOS, Linux and Windows. The captures are macOS, and the screens are
  Claude Code's own, drawn alike.
- On Windows the prompt box is `>`, and `takeover` already finds the box there.
- The hook change is in `notify.mjs`, which runs on every platform.

## Scope: the item's map, plus the two screens the pass found

The item reads the screens of the item's map, plus the two the capture pass met on the way:
- auto mode can't check;
- the fullscreen offer.

The 2.1.351 binary names more wait notices than that, among them:
- `Teammate setup needs your input`
- `Claude proposed a session goal`
- `Claude wants to use your computer`
- `Your cloud session needs an answer before it can start`
- the auto-mode default and billing notices
- the iTerm2-or-tmux choice
- the transcript-sharing survey

Those are not built here. They go to the final report as Found, not done, each with its strings' place in the binary,
as the repo's scope rule says. Outside a pane, those of them that send `agent_needs_input` ring through the hook
change above.

Also Found, not done (the leader, 2026-12-17):
- MCP sign-in mid-call at 60×20: the question reads only `│ tool. Sign in now?`, the last line of the wrapped
  question. The screen still rings.
- OSC 8 links: the kit's `stripAnsi` strips only CSI, so the usage-limit menu at 60×20 loses `3:55pm` from row 2.
- The stale reset, if the binary shows no second line of its own.

## Left to the builder

- The exact line pairs that match each screen; the minimum is in Reading each screen.
- Whether a from-source screen needs a third line to tell it from a sibling. Costly resume and model consent both
  mention the usage limit.
- The fake engine's command name for the e2e screen.
