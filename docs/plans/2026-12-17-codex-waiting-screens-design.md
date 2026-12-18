# Codex: read the screens that wait on the person (#5623)

## Intent

Codex 0.178.0 stops at more screens than Harness reads, or reads them from old source. A screen no reader knows never
rings the dial, and a person away from the terminal never hears that their agent waits. Each Codex screen that waits
on the person should ring Needs you (as a permission or question the dial answers, or as a dialog the person answers
in the terminal). Each one that does not wait should be named so, in one readers' table, so a screen is never missed
and never read twice. The same pass verifies Codex 0.178.0 through the waiting screens gate (#5625).

This is part of Ken's "the dial rings when an agent waits". The item's map (2026-12-17) lists the screens; Ken approved
it. The shape follows #5622 (PR #5638) for Claude Code.

## Goals

- Every screen in Scope (below) ends as one of:
  - a reader that rings it, with a 0.178.0 capture (or a from-source fixture) and a red-then-green test;
  - a row in the readers' table naming it "not a wait", with the reason.
- Captures come from Codex 0.178.0 with fakes only. A screen no fake reaches is read from the vendor source
  (`codex-rs/tui/src` at `rust-v0.178.0`), and its fixture is named `-from-source` with the source path.
- One readers' table in `cli/src/engines/codex/__fixtures__/README.md` holds the Codex screens Harness reads (those
  already read and this item's) and the ones named not a wait.
- `NEWEST_VERIFIED_CODEX` is raised to 0.178.0 through the gate: the 0.178.0 sources snapshot, a ledger outcome for
  each source new since 0.174.0, and the `open: '#5623'` entries this item closes removed.

## Non-goals

- Making a launch screen ring. A screen drawn at launch, before the conversation binds, is not watched (#5479 Q2).
  Update, model migration, sign-in, daemon mismatch and the Windows sandbox prompt get readers, fixtures and their
  `harness show`/`ps` line, and the gap is named in the PR (the leader, 2026-12-17). Closing it is a core watcher
  change; the leader asks Ken whether it becomes its own item.
- Answering a dialog from the dial, the windows or the phone, as in #5479.
- A change to Codex's flags, defaults or settings in the homes Harness launches.
- Claude Code screens (#5622).

## Anti-goals

- A fixture holding a real account, org, email, key, home, user, machine or terminal-app name.
- A capture that touched a real account, a production backend, the person's own Codex home, or a machine-wide path.
- A reader that rings on a draft, a transcript or scrollback quoting a screen's words.
- A screen the dial can answer read as a dialog, so the person loses the answer they have from the dial today.

## Constraints

- **Version.** Codex 0.178.0, installed with `npm install --prefix <throwaway>/codex-0.178.0 @openai/codex@0.178.0`
  into a scratch folder (the leader). The installed `codex` (0.175.0) is untouched.
- **Captures**, each in:
  - a throwaway `HOME` and `CODEX_HOME`, removed after;
  - a private tmux server, killed by pid;
  - the local Responses API stub (`cli/evals/dial-skill/lib/codexStub.ts`) on 127.0.0.1, a fake key by env;
  - a local fake stdio MCP server for MCP screens, declared in the throwaway `config.toml`.

  Format `tmux capture-pane -p -e -J -S -100`, SGR kept, at 100×30, 80×24 and 60×20 where reached. Redactions as the
  Codex README already does (`<tmp>`, `<home>`).
- **Machine.** The Mac Studio only (codex runs here; nothing that spawns codex runs on the MacbookPro during the #5468
  climb). The Windows sandbox prompt is read from source: no VM round.
- **Architecture.**
  - Readers live in the engine reader (`cli/src/engines/codex/screen.ts`) and the kit's parsers, outside the core.
  - The core gains no kind-specific rule. A dialog kind is a code on the reading, as #5479 built it.
  - Line text lives in the devices (`cli/src/cable/dialogLines.ts`) and the Desktop's copy.

## Approaches

Which reading a screen gets:
- **A. Answerable stays answerable; a dialog kind only for what the dial can't answer; reuse a kind when its line reads
  true (chosen by the leader).** An approval with "Yes…/No…" rows stays a `permission`; a screen Harness already
  reads as a question stays one. A screen the person must answer in the terminal is a dialog, reusing `update`,
  `model` or `sign_in` when the line is true for it. Three new kinds.
- **B. One new dialog kind per screen.** Every Codex screen its own kind: the dial would stop answering approvals it
  answers today, and several lines would say the same thing.
- **C. One generic Codex dialog.** Smallest, but the dial never says what waits.

## Scope

The screens of the item's map (the issue), as the table below settles them, and the 8 sources new since 0.174.0 that
the gate asks for. Other sources in the 0.174.0 snapshot are grandfathered by the gate and stay outside this item;
those that look like waits go to the final report as Found, not done, with their source path (the repo's scope rule):
among them `chatwidget/plan_implementation.rs`, `luna_reserve_model.rs`, `safety_recourse.rs`,
`misalignment_policy.rs`, `permission_discovery.rs`, `bottom_pane/actionable_banner.rs`, `onboarding/welcome.rs`,
`onboarding/gateway.rs`, `startup_draft.rs`, `app/backend_selection.rs`. The readers' table says it covers the item's
screens and the screens already read, not every Codex source. *(Builder's call.)*

## Design

### The readers' table

| Screen (`codex-rs/tui/src/`) | Read as | Fixture | Ring |
|---|---|---|---|
| Exec approval (`bottom_pane/approval_overlay.rs`) | `permission` | existing 0.178.0 capture | mid-turn |
| Network approval (same) | `permission` | capture | mid-turn |
| Terminal-input approval (same) | `permission` | capture | mid-turn |
| apply_patch approval (same) | `permission` | capture | mid-turn |
| Permissions request (`chatwidget/tool_requests.rs`, into the overlay) | `permission` | capture, `features.request_permissions_tool=true` | mid-turn |
| MCP tool approval (`bottom_pane/mcp_server_elicitation.rs`) | `question`, as today (its `enter to submit` footer wins over the permission parser) | capture, fake MCP server | mid-turn |
| MCP elicitation form (same) | `question` | capture, fake MCP server | mid-turn |
| User verification (`bottom_pane/user_verification.rs`): its Verify starts a Touch ID check on the computer, then the view waits with no rows, so the dial cannot answer it | `verify` (new), answered on the computer | from source (plugin-service account) | mid-turn |
| request_user_input (`bottom_pane/request_user_input/`) | `question` | capture, Plan mode or `features.default_mode_request_user_input=true` | mid-turn |
| Queued question, hooks review, trust | as today | existing | as today |
| Update prompt (`update_prompt.rs`) | `update` | capture, `version.json` + `CODEX_MANAGED_BY_NPM=1` | launch (gap) |
| Sign-in (`onboarding/auth.rs`) | `sign_in` | capture, no `auth.json` | launch (gap) |
| Model migration, optional (`model_migration.rs`) | `model` | capture, stub `/v1/models` | launch (gap) |
| Model migration, required ("… is no longer available … Switch to … to continue") | `model` | capture, stub `/v1/models` | launch (gap) |
| Rate-limit nudge "Switch to X?" (`chatwidget/rate_limits.rs`) | `model` | capture, stub sends `x-codex-primary-used-percent` | after a turn |
| Daemon mismatch (`daemon_recovery.rs`): Harness's own launches pass `--no-daemon` and never show it; a person's own `codex` typed in a Harness pane can | `daemon` (new) | capture with a local daemon, else from source | launch (gap) |
| Failed reconnect (`chatwidget/reconnect.rs`, new in 0.178.0): "Couldn't reconnect to the app server", Try again / Exit, on a person's own daemon-backed `codex` | `daemon` | from source | mid-session |
| Windows sandbox setup (`chatwidget/windows_sandbox_prompts.rs`) | `sandbox` (new) | from source | launch (gap) |

**Not a wait** (a row each, with the reason):
- Setup imports (`external_agent_config_migration/`): its only sender is `/import`, which the person types.
- Resume picker (`resume_picker.rs`): only `codex resume` with no id, or `/resume`; person-started.
- cwd prompt (`cwd_prompt.rs`): Harness resumes an agent in its own folder; the prompt shows only if that folder moved.
- Unarchive prompt (`unarchive_prompt.rs`): Harness unarchives a thread before it resumes it (`engines/codex/adoption.ts`).
- `resume_permissions.rs`: draws nothing.
- 7 of the 8 sources new since 0.174.0 (below); the failed reconnect waits, read as `daemon`.

### The new dialog kinds

Three new `PersonDialog` kinds, each with a line that says what the person will do (checked against
`docs/naming-system.md` by the reviewer):
- `daemon`: `Fix Codex's server?`, true for each of its server screens, a restart offered or not
- `sandbox`: `Set up the sandbox?`
- `verify`: `Verify it's you?`, answered on the computer, where its Touch ID check runs

Each is added where #5479's and #5638's kinds are: `PaneTakeover`, `PersonDialog`, `MessageHold`
(`engines/facets/screen.ts`); `HOLDS`, `PERSON_DIALOGS` (`engines/kit/screen.ts`); the worker's `HOLDS`, `DIALOGS`
(`engines/worker/screenProtocol.ts`); `lib/messageHolds.ts` (hold and reason text); `cable/dialogLines.ts`;
`DIAL_NEEDS_DIALOG_KINDS` (`lib/dialUsageContract.ts`) and its byte-identical backend copy; the Desktop's
`dialogLines` (`desktop/lib/state/pending_question.dart`); `docs/cli.md`'s line list and `docs/product-measurement.md`'s
dialog row. These are the lists #5638 also extends: whichever of the two merges second rebases (the leader).

### Reading each screen

- Each dialog screen is matched in `takeover()` (`engines/codex/screen.ts`) as `trust` and `update` are: below the
  last composer row, by two or more of its own lines (its title and a row or footer no other screen draws), so a
  wrapped or cut title still reads, and a draft or scrollback quoting its words never does.
- The required model migration form has no rows: it is matched by its two sentences' fixed parts.
- The rate-limit nudge is matched by `Approaching rate limits` and `Keep current model`. Today nothing reads it: its
  `enter select · esc back` footer is not a question footer, and its rows carry no approval words. It is a dialog
  (`model`) by the leader's call, and its check runs before the generic parsers so it never reads as anything else.
- The daemon mismatch view has no footer: matched by its title and the `Run without daemon this time` row.
- `CODEX_SIGN_IN` (`lib/__fixtures__/takeoverScreens.ts`) is replaced by the 0.178.0 capture: its heading and row 3 are
  stale. `CODEX_UPDATE_PROMPT` and `CODEX_MODEL_MIGRATION` are replaced by captures too, and the other-screens golden
  is re-recorded.
- Approvals and questions use the existing parsers. A capture that does not read as its row says shows a reader gap;
  that is fixed in the parser, red first.
- Risk the source read found: the workspace-owner banner (`Yes (y)` / `No (default) (n)`, a real business workspace
  only) may read as a permission. It is a real yes/no wait, so a permission reading is right; its from-source fixture
  pins whichever it reads as, and the table names it.

### The gate (#5625)

- `cli/src/engines/codex/__fixtures__/screen-sources-0.178.0.json`, written by `cli/scripts/list-waiting-screens.ts`.
- `NEWEST_VERIFIED_CODEX = '0.178.0'` (`cli/src/devices/codexPlugin.ts`).
- In `waitingScreens/codex.ts`: each `open: '#5623'` entry this item closes takes its outcome above (`read` with its
  captures, `read` + `fromSource` with its `-0.178.0-from-source` fixture, or `notAWait`), and a screen for each of the
  8 new sources, all `notAWait` but the failed reconnect:
  - `loop:app/agents_overview_loading.rs`: transient "Loading task…", no choice.
  - `loop:app/cloud_switch_wait.rs`: a Cloud switch's progress; Cloud only.
  - `loop:app/event_dispatch.rs`: a Cloud skill download's cancel listener; the turn is in flight.
  - `select:app/reconnect.rs`: "Exit Codex?", opened by the person's Exit.
  - `select:chatwidget/reconnect.rs`: "Couldn't reconnect to the app server" is a wait, read as `daemon` from source:
    Harness launches with `--no-daemon`, but a person's own daemon-backed `codex` in a pane draws it mid-session.
  - `select:chatwidget/cloud_plugins.rs`: `/plugins` in Cloud; person-started.
  - `select:chatwidget/model_popup_state.rs`: `/persistent`'s model picker; person-started.
  - `select:dot/reactions.rs`: the Dot reaction picker; person-started.
- The hook-hash check and one Codex hook trust run, as `docs/engines.md` asks for a raise.

### Compatibility

- An older backend drops unknown `dial_needs_dialog_*` names (`withoutUnknownCounters`); the backend need not deploy
  first.
- An older Desktop draws an unknown dialog code as `Needs you`.
- An older CLI's devices drop a frame with an unknown kind; the reader and the devices ship in one CLI.

### Measures

`dial_needs_dialog_daemon`, `dial_needs_dialog_sandbox` and `dial_needs_dialog_verify` (17 kinds in all), counted
when a dial row rings, as today. No content, no
identifiers.

## Evidence

- Fixtures for each reached screen at 0.178.0, and from-source fixtures, all redacted.
- Red-then-green reader tests: each fixture reads as its row says; the same lines in a draft or scrollback read as
  nothing; a cut or wrapped title still reads. A redaction spec for Codex's fixture folder, as Claude's.
- The gate's own spec passes at `NEWEST_VERIFIED_CODEX = 0.178.0`.
- A dial e2e for the rate-limit nudge: the fake engine draws the 0.178.0 capture after a turn ends, and a fake dial
  gets a row `Switch model?` that closes when the screen goes, with no screen words in the dial's frames or the log.
- The local gates of the areas touched.

## Platforms

- The readers parse pane text, alike on macOS, Linux and Windows. The captures are macOS; the Windows sandbox prompt
  is from source and its fixture laid out as Codex draws on Windows.
- The e2e runs on Linux: in a container (the Mac Studio's dial USB belongs to its console user, not the builder's
  account) and in PR CI's `linux-e2e`.

## Left to the builder

- The exact line pairs each reader matches.
- The stub's header extension and the fake MCP server's shape.
- The fake engine's command name for the e2e screen.
- Whether a screen the capture pass cannot reach (network approval, daemon mismatch, apply_patch under the stub's tool
  type) falls back to from source; the PR names each.
