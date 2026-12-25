# Codex fixtures

## Screens that wait (#5623, #5653)

The Codex screens Harness reads, this item's and those it read before; not every Codex source (the gate's
`screen-sources-<version>.json` lists those). The reader is `../screen.ts` with the kit's parsers, and the specs are
`../waitingDialogs.spec.ts` and `../waitingQuestions.spec.ts`. A **dialog** rings as its kind's fixed line and is
answered in the terminal, user verification on the computer, where its Touch ID check runs. A **permission** or
**question** rings with its own rows, answered from the dial. An approval reads as a permission by its decline row, so
a cut title still reads.

| Screen (`codex-rs/tui/src/`) | Read as | Line | Fixtures | Rings |
|---|---|---|---|---|
| Exec approval (`bottom_pane/approval_overlay.rs`) | permission | its rows | `codex-0.178.0-approval-*` | mid-turn |
| Network approval (same) | permission | its rows | `approval-network-*` | mid-turn |
| Terminal-input approval (same) | permission | its rows | `approval-terminal-input-*` | mid-turn |
| apply_patch approval (same) | permission | its rows | `approval-patch-*` | mid-turn |
| Permissions request (`chatwidget/tool_requests.rs`) | permission | its rows | `permissions-request-*` | mid-turn |
| MCP tool approval (`bottom_pane/mcp_server_elicitation.rs`) | question | its rows | `mcp-tool-approval-*` | mid-turn |
| MCP elicitation form (same) | question | its rows | `mcp-elicitation-*` | mid-turn |
| request_user_input (`bottom_pane/request_user_input/`) | question | its rows | `request-user-input-*` | mid-turn |
| Queued question (`bottom_pane/async_questions/input.rs`) | queued question | its rows | `async-question-*` | mid-turn |
| Hooks review (`startup_hooks_review.rs`) | question | its rows | `codex-0163-hooks-review.txt` | fresh launch (gap) |
| Trust (`onboarding/trust_directory.rs`) | `trust` | `Trust this folder?` | `codex-016[56]-*` | fresh launch (gap) |
| Capacity, usage limit (a failed turn) | quota stop | its reset | `cable/__fixtures__/quotaStops.ts` | after a turn |
| Update prompt (`update_prompt.rs`) | `update` | `Update Codex?` | `update-prompt-*` | launch (gap) |
| Sign-in (`onboarding/auth.rs`) | `sign_in` | `Sign in` | `sign-in-*` | launch (gap) |
| Model migration (`model_migration.rs`) | `model` | `Switch model?` | `model-migration-0.178.0-*` | launch (gap) |
| Model migration, required (same) | `model` | `Switch model?` | `model-migration-required-*` | launch (gap) |
| Rate-limit nudge (`chatwidget/rate_limits.rs`) | `model` | `Switch model?` | `rate-limit-nudge-*` | after a turn |
| Workspace-owner nudge (same, drawn by `bottom_pane/actionable_banner.rs`) | permission | its rows | `workspace-owner-nudge-*` | after a turn |
| Plan prompt (`chatwidget/plan_implementation.rs`) | permission | its rows, all three | `plan-implementation-*` | after a turn |
| Safety recourse (`chatwidget/safety_recourse.rs`) | `safety` | `Review the safety stop?` | `safety-recourse-*` | after a failed turn |
| Misalignment stop, and its findings form (`chatwidget/misalignment_policy.rs`) | `safety` | `Review the safety stop?` | `misalignment-*` | after a failed turn |
| Daemon mismatch (`daemon_recovery.rs`) | `daemon` | `Fix Codex's server?` | `daemon-mismatch-*` | launch (gap) |
| Failed reconnect (`chatwidget/reconnect.rs`) | `daemon` | `Fix Codex's server?` | `reconnect-*` | mid-session |
| User verification (`bottom_pane/user_verification.rs`) | `verify` | `Verify it's you?` | `user-verification-*` | mid-turn |
| Windows sandbox, setup and fallback | `sandbox` | `Set up the sandbox?` | `windows-sandbox-*` | launch (gap) |

- Sign-in is drawn on 0.178.0 with the heading `Choose how you want to use Codex.`; the paid-plan heading is not.
- No fake reached the network approval: Codex's own proxy denied the host before any prompt. It is from source.
- User verification needs a plugin service and a signed device; the workspace-owner nudge a real business workspace.
  Both are from source, as are the two Windows sandbox prompts (`chatwidget/windows_sandbox_prompts.rs`).
- The workspace-owner nudge (`Yes (y)` / `No (default) (n)`) is a real yes/no wait, so it reads as a permission.
- User verification's Verify starts a Touch ID check on the computer, and the view then waits with no rows: a dial's
  answer would leave the agent on a check nobody sees, so it is a dialog, not a question.
- Harness launches with `--no-daemon`, so it never draws the daemon mismatch or the failed reconnect; a person's own
  `codex` in a pane can. The failed reconnect is from source: reaching it needs a background server that stops
  mid-session.
- The plan prompt's row 2, `Yes, clear context and implement`, starts a fresh thread, which Harness follows through
  `SessionStart` `clear`, as Claude Code's plan approval.
- The safety stops are answered on the computer: no row is a one-session allow or a decline. A rewrite forks the chat
  into one Harness does not follow, Daybreak is a lasting setting, and the findings' override acknowledges a safety
  finding. `app/safety_recourse.rs` draws nothing. `app/misalignment_policy.rs` opens only what the person opens from
  the stop (`open_misalignment_review`: its confirmation and the `What we detected` pager), so it is no wait.
- The recourse reads by two of its own lines (its title, `Enable Daybreak`, `Give feedback`) or by its shape: the title,
  then only numbered rows, then `enter select · esc back` last. The server writes its other rows, so a recourse cut to
  one line of its own reads nothing.
- The misalignment stop reads by two of its own lines; its two forms are two lists. `New chat` counts only directly over
  `Agent command center`.
- `Review findings` opens a confirmation (`Acknowledge findings and continue` / `Back`). The person opened it, so it is
  not read.
- A stop leaves Codex's composer disabled, its `›` dim. A message is held (`prompt_hidden`), never typed into it.

**Not a wait.**

| Screen (`codex-rs/tui/src/`) | Why |
|---|---|
| Setup imports (`external_agent_config_migration/`) | only `/import` opens it, typed by the person |
| Resume picker (`resume_picker.rs`) | only `codex resume` with no id, or `/resume`: person-started |
| cwd prompt (`cwd_prompt.rs`) | Harness resumes an agent in its own folder; it shows only if that folder moved |
| Unarchive prompt (`unarchive_prompt.rs`) | Harness unarchives a thread before it resumes it (`../adoption.ts`) |
| `resume_permissions.rs` | draws nothing |
| `app/agents_overview_loading.rs` | `Loading task…` while it loads; no choice |
| `app/cloud_switch_wait.rs` | a Cloud switch's progress; Cloud only |
| `app/event_dispatch.rs` | a Cloud skill download's cancel listener; the turn is in flight |
| `app/reconnect.rs` | `Exit Codex?`, opened by the person's Exit |
| `chatwidget/cloud_plugins.rs` | `/plugins` in Cloud: person-started |
| `chatwidget/model_popup_state.rs` | `/persistent`'s or a bare `/goal`'s model picker: person-started |
| `chatwidget/rate_limits.rs`, `You’re no longer close to your usage limit.` | replaces the nudge in place and dismisses itself; the ring closes |
| `dot/reactions.rs` | the Dot reaction picker: person-started |
| `chatwidget/luna_reserve_model.rs` | `/model`'s picker while on Luna Reserve: person-started |
| `chatwidget/permission_discovery.rs` | `/permissions`' menu on a remote workspace: person-started; `permission_discovery.rs` draws nothing |
| `bottom_pane/actionable_banner.rs`, inline | a banner over a live composer; nothing is read over a live composer |
| Usage upsell (`chatwidget/backend_banners.rs`), Luna Reserve and usage limit | its rows buy credits or upgrade, so none is offered; the usage-limit stop rings as a quota stop; a message is held (`menu_open`) |
| `onboarding/welcome.rs` | the header over sign-in, which reads as `sign_in`; it never waits on its own |
| `onboarding/gateway.rs` | sign-in's sub-steps, opened from its `Sign in another way` |
| `startup_draft.rs` | the composer Codex draws while it starts |
| `app/backend_selection.rs` | a new chat on another backend: person-started; Harness runs one local backend (`--no-daemon`) |

**The launch gap (#5479 Q2).** A screen drawn before the conversation binds is not watched: `harness show` and `ps` say
`needs you · <line>`, the dial does not ring. Trust and hooks review are a gap on a fresh launch only: Harness
pre-trusts only a folder it just made empty (`core/agents/launches.ts`), and on a resume it reads them as it
re-attaches, so the dial rings.

## A question queued while Codex works (#5520)

Every `async-question-*` file comes from a real Codex on macOS (arm64), or on Windows for the `-windows` ones, in a
throwaway `HOME` and `CODEX_HOME`, with a fake key, no sign-in, and the local model stub
(`cli/evals/dial-skill/lib/codexStub.ts`) on 127.0.0.1. Home paths are written `<tmp>`. The questions and options are
the stub's own.

- `async-question-<state>-0.175.0-100x30.txt`, `-80x24.txt`: codex-cli 0.175.0 (`codex --no-daemon`), the pane captured
  with its escapes after each step; the reader strips them.
- `async-question-queued-two-in-one-call-background-terminal-*-0.175.0-80x24.txt`: codex-cli 0.175.0 under Harness,
  the same stub running `sleep` while its two questions wait, the pane captured as text, with no escapes: the working
  line ends `· 1 background terminal running · /ps to …`, cut at the pane's edge.
- `async-question-<state>-0.174.0-100x30.txt`: codex-cli 0.174.0 from npm, the same stub and steps (scenarios
  `twoInOne` and `one`).
- `async-question-hook-{pre,post}-*-0.175.0.json`: one PreToolUse or PostToolUse stdin each, as Codex 0.175.0 passed it
  to a logging hook.
- `async-question-<state>-<version>-windows-100x30.txt`, `async-question-hook-post-*-<version>-windows.json`: the same
  stub and steps on Windows (arm64) through ConPTY, codex-cli 0.175.0 and 0.174.0 (`codex --no-daemon -c
  tui.fullscreen_transcript=false`), in a throwaway `HOME` and `CODEX_HOME` written `<tmp>` and `<home>`.
- `async-question-*countdown*-<version>-*.txt`: codex-cli 0.175.0, and 0.178.0 from npm, the same stub and steps
  (`codex --no-daemon`), the pane captured with its escapes as the queued line counts down, after it, and with the
  question opened and answered during it; the background-terminal ones while the stub runs `sleep`.
- `async-question-rollout-two-in-one-call-0.175.0.jsonl`: three lines of the 0.175.0 rollout: the
  `request_user_input_async` call, its `{"accepted":true}` output and the first `<send_user_message_question_reply>`.

What the captures show:
- 0.174.0 and 0.175.0 draw the same.
- After the first of two answers Codex leaves its view open on the other question; the view left on the last question
  has no `N of M` line.
- Codex closes the view itself after the last answer.
- The spinner and the colours animate.
- Codex starts a 30 s timer for a question it queues, and for its last 20 s draws a countdown after the queued line:
  `? 1 question · 20s` down to `· 1s`, `? 2 questions · Ns` alike. When it ends the plain line comes back: the question
  still waits, nothing is sent to the model and nothing is dropped. Opening the view stops the timer, and the line comes
  back plain. 0.175.0, 0.177.4 and 0.178.0 drew it the same in these runs, and 0.174.0's source has it too
  (`bottom_pane/questions.rs`, `async_questions/state.rs`).
- On Windows the keys are spelled out (`shift+← to answer`, `enter submit   ctrl+] skip   shift+→ main prompt`), no
  rule is drawn round the composer, and the working line can end `· Running hook`.
- 0.174.0 on Windows sent the first of two answers to the model at once (`↪ Re: …`), with nothing under `Messages to be
  submitted…`, and left its view on the other question with no `1 of 2`
  (`answered-first-delivered-view-on-second-0.174.0-windows`). The reader takes those as `sent`, strictly as drawn:
  `↪ Re: <title>` with a blank line right under it, read up from the working line to the turn's prompt or last steer,
  the newest 16 kept, and none once the working line is gone.
- `hooks/list` (`codex app-server`) gives the PostToolUse block with matcher `request_user_input_async` the hash
  `sha256:abd75a0fd827dcb754f309c9083e9e90034af37f5b66c0a1a06f24ed06445af6` on both versions.

## Codex 0.178.0 captures (#5623)

Every `<screen>-0.178.0-<cols>x<rows>.txt` comes from a real codex-cli 0.178.0 on macOS (arm64), installed from npm
into a scratch folder (`npm install --prefix <scratch>/codex-0.178.0 @openai/codex@0.178.0`), with fakes only:
- **Homes.** Each run had a fresh throwaway `HOME` and `CODEX_HOME`, removed after. Its `config.toml` trusted the work
  folder. A hand-written `version.json` (latest `0.178.0`, or `0.179.0` for the update prompt) meant no update check.
  Every proxy variable pointed at a closed port on 127.0.0.1, so no request could leave the machine.
- **The pane.** A private tmux server (`tmux -L`), its pane styled as a Harness pane: `window-style
  bg=#181818,fg=#f5f5f5`, the stock theme in `cli/src/lib/hostTheme.ts`. With that style no `─` rule is drawn round
  the composer. Codex was launched as Harness launches it, `codex --no-daemon -c tui.fullscreen_transcript=false`; the
  daemon mismatch alone ran without `--no-daemon`. `COLORTERM=truecolor`, `LANG=en_US.UTF-8`.
- **The model.** The local stub (`cli/evals/dial-skill/lib/codexStub.ts`) on 127.0.0.1, `startup: 'as-server'`. Its
  `models` option chose the list `GET /v1/models` answers; its `headers` option sent `x-codex-primary-used-percent: 95`
  (with a 300-minute window and a reset time) with each answer, for the nudge.
- **Screens in a turn** used a custom `stub` provider, with the fake key given by env (`env_key`).
- **Sign-in, the model screens and the nudge** need the built-in `openai` provider, so its `openai_base_url` and
  `chatgpt_base_url` pointed at the stub:
  - Sign-in had no login.
  - The others had the stub's fake ChatGPT login (`dummyLogin`), refreshed by the stub alone
    (`CODEX_REFRESH_TOKEN_URL_OVERRIDE`).
  - A fake key by env does not sign the `openai` provider in on 0.178.0: it draws the sign-in screen.
  - The nudge's home also set `features.enable_request_compression = false`, so the stub could read the turn's body,
    which Codex otherwise compresses for a ChatGPT login.
- **The fake MCP server** is a stdio JSON-RPC server in `[mcp_servers.fake]`. Its tool `publish` has no
  `readOnlyHint`, so Codex asks before running it. Its tool `choose` is read-only and sends `elicitation/create` in form
  mode while it runs: one required enum field, `colour`. Codex 0.178.0 defers MCP tools behind code mode, so the stub
  calls them from `exec` as `tools.mcp__fake__<tool>(…)`.
- **Format.** `tmux capture-pane -p -e -J -S -100`, taken once two captures 400 ms apart matched. SGR escapes and OSC 8
  links are kept. Each screen was then left with Esc and Ctrl-C, never answered.
- **Redactions.** The run's folder is written `<tmp>` and its `HOME` `<home>`. A path Codex cut at its end is written
  `<tmp>…`. A path it wrapped over two lines keeps both lines, with `<tmp>` on the first. Nothing else was edited: model
  names, the stub's words and the terminal's session id are as drawn.

| File | Columns × rows | Shows | Reached by |
|---|---|---|---|
| `update-prompt-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | `Update available · 0.178.0 → 0.179.0`, `1. Update now (runs …)` / `2. Skip` / `3. Skip until next version`, `enter continue · esc skip` | `version.json` with `0.179.0`; the npm launcher sets `CODEX_MANAGED_BY_NPM`; no prompt argument |
| `sign-in-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | `Choose how you want to use Codex.`, `> 1. Sign in with ChatGPT` … `3. Sign in another way`, `Press enter to continue` | the `openai` provider, no `auth.json`, no key |
| `model-migration-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | the server's upgrade copy, `1. Try new model` / `2. Use existing model`, `enter/esc confirm · ⌃c quit` | `model = "gpt-5.4"`; the stub lists `gpt-5.4` with `upgrade: {model: "gpt-6-sol", migration_markdown}` and `gpt-6-sol`. The markdown is the stub's, worded as Codex's built-in copy |
| `model-migration-required-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | `GPT-5.4 is no longer available`, `… Switch to GPT-6 Sol to continue.`, `enter/esc continue · ⌃c quit`, no rows | `model = "gpt-5.4"`; the stub lists `gpt-6-sol` alone |
| `rate-limit-nudge-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | after a turn: `Approaching rate limits`, `1. Switch to gpt-6-luna` / `2. Keep current model` / `3. Keep current model (never show again)`, `enter select · esc back` | `model = "gpt-6-sol"`; the stub lists `gpt-6-sol` and `gpt-6-luna` and sends the usage headers; one turn |
| `request-user-input-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | `Question 1/1 (1 unanswered)`, two options and `None of the above`, `tab to add notes \| enter to submit answer \| esc to interrupt` | `features.default_mode_request_user_input = true`; the stub calls `request_user_input` |
| `permissions-request-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | `Would you like to grant these permissions?`, `Permission rule: network`, rows 1-3 `Yes, …` and 4 `No, continue without permissions (d)` | `features.request_permissions_tool = true`, on-request, workspace-write; the stub calls `request_permissions` |
| `approval-terminal-input-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | `Would you like to send input to terminal N?`, `Input: "hi\n"`, `1. Yes, proceed (y)` / `2. No, …` | on-request, workspace-write. The stub runs `cat` with a tty and `sandbox_permissions: "require_escalated"` (its approval answered `y`), then calls `write_stdin` |
| `approval-patch-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | `Would you like to make the following edits?`, `Destination: <tmp>/work/notes.txt`, three rows | on-request with a read-only sandbox; the stub runs an `apply_patch` heredoc through `exec_command`. 0.178.0 refuses `approval_policy = "untrusted"` ("no longer supported") |
| `mcp-tool-approval-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | `Field 1/1`, `Allow the fake MCP server to run tool "publish"?`, `1. Allow` … `4. Cancel`, `enter to submit \| esc to cancel` | the fake server's `publish`, on-request |
| `mcp-elicitation-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | `Field 1/1 (1 required unanswered)`, `Server: fake`, `1. blue` / `2. green`, `enter to submit \| f6 to decline \| esc to cancel` | the fake server's `choose`, on-request |
| `daemon-mismatch-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | `Background server has incompatible feature settings`, `1. Run without daemon this time` / `2. Restart with these settings (recommended)` / `› 3. Cancel`, no footer | a first `codex` (no `--no-daemon`) in the same throwaway home, quit once ready, leaves its background server running; then `codex --enable request_permissions_tool` |

What the captures show:
- The update prompt, the sign-in screen and the daemon mismatch are drawn under a ready composer, which Codex draws
  while it starts. In-turn screens have the startup frames' composers in the scrollback above them. The model migration
  screens fill the pane alone.
- Sign-in's default on 0.178.0 is the provider wizard's: the heading `Choose how you want to use Codex.` and row 3
  `Use an API key or another provider`: the Bedrock, GCP and gateway setup wizards are stable and on by default. The
  paid-plan heading is not drawn.
- At 60 columns the nudge drops its rows' descriptions, and `request_user_input` puts `esc to interrupt` on a line of
  its own.
- The network approval was not reached. The setup was `features.network_proxy` on, workspace-write with
  `network_access = true`, and on-request. 0.178.0's managed proxy denied the unlisted host itself
  (`"decision":"deny","source":"baseline_policy"`, `Domain not in allowlist`) and asked nothing. It is from source below.

## Codex 0.178.0 captures (#5653)

The plan prompt and the safety stops, from a real codex-cli 0.178.0 on macOS (arm64), run as #5623's captures above
(the scratch install, fresh throwaway homes, the styled private tmux server, Harness's flags, the format and the
redactions), with fakes only. What differs:
- **The provider.** All four used the custom `stub` provider, with the fake key given by env.
- **The safety stops** need the server alone, so the stub's `events` step streamed the turn's own events, nothing
  added: `response.created`; for the recourse a `response.metadata` whose
  `metadata.openai_chatgpt_moderation_metadata.safety_recourse` is the wire shape of
  `chatwidget/safety_recourse/metadata.rs` (domain `cyber`, topic `risky_cybersecurity_activities`, three suggestions
  in the stub's own words); then `response.failed` with `error.code` `cyber_policy` or `misalignment_policy_violation`,
  the findings form also carrying `error.misalignment` (`error_type`, `detailed_explanation`, `steer`). No message was
  sent, so Codex drew its own fallback words.
- **Plan mode.** `/plan` in the composer, then the prompt; the stub answered with a `<proposed_plan>` block. 0.178.0
  offered Plan mode with the custom provider and drew `Model changed to gpt-6.3-astra medium for Plan mode.`

| File | Columns × rows | Shows | Reached by |
|---|---|---|---|
| `plan-implementation-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | after a turn: `• Proposed Plan`, then `Implement this plan?`, `1. Yes, implement this plan` / `2. Yes, clear context and implement` / `3. No, stay in Plan mode`, `enter select · esc back` | `/plan`, then one turn; the stub's text step with a `<proposed_plan>` block |
| `safety-recourse-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | after a failed turn: `ⓘ This content can’t be shown` and its cyber notice, then `You can choose a rewrite to start a new chat with your earlier context:`, the three suggestions, `4. Give feedback`, `enter select · esc back` | one `events` step: `response.created`, `response.metadata` (safety recourse), `response.failed` (`cyber_policy`) |
| `misalignment-stopped-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | after a failed turn: `Chat stopped as a precaution`, its body, `1. New chat` / `2. Agent command center` / `3. Resume another chat`, no footer | one `events` step: `response.created`, `response.failed` (`misalignment_policy_violation`) |
| `misalignment-paused-0.178.0-<size>.txt` | 100×30, 80×24, 60×20 | after a failed turn: `Chat paused as a precaution`, its body, `1. Review findings` / `2. Agent command center` / `3. New chat` / `4. Resume another chat`, no footer | the same, with `error.misalignment` |

What the captures show:
- The recourse has no `Enable Daybreak` row: the fakes have no eligible account (that row is from source above). Its
  notice's two links are OSC 8. At 60 columns its title wraps after `your`.
- Neither misalignment picker draws a footer, and no composer row is drawn while one is open: the picker takes the
  composer's place, with blank rows under it.
- At 60 columns the plan prompt drops its rows' descriptions.
- Each failed turn wrote `task_complete` carrying `error` (its `codex_error_info` `cyber_policy` or
  `misalignment_policy_violation`) to the rollout, and no `turn_aborted`. A Stop hook in a probe run's throwaway home
  (`--dangerously-bypass-hook-trust`) did not run after either stop; after an ordinary turn it did.

## From source (#5623)

Screens no fake reaches. Each file is written from `codex-rs/tui/src` at `rust-v0.178.0`
(`1009efd55b938f3e7c7e04d2ca19e4e54b2d389d`), quoting the vendor's own insta snapshot where there is one. It is laid
out on the frame of a capture: the header and the turn above the screen. It is plain text with no escapes. **The layout
is assumed, not seen.**

| File | Source | Strings from | Frame |
|---|---|---|---|
| `approval-network-0.178.0-from-source.txt` | `bottom_pane/approval_overlay.rs` | snapshot `approval_overlay__tests__network_exec_prompt` (100 columns) | `approval-terminal-input-0.178.0-100x30.txt`, its command `curl` |
| `user-verification-0.178.0-from-source.txt` | `bottom_pane/user_verification.rs` | snapshot `user_verification__tests__user_verification_prompt` | `mcp-elicitation-0.178.0-100x30.txt`, an MCP call. Reaching it needs a plugin-service route and a signed device |
| `workspace-owner-nudge-0.178.0-from-source.txt` | `chatwidget/rate_limits.rs` (`open_workspace_owner_nudge_prompt`), drawn as a picker by `bottom_pane/actionable_banner.rs` | snapshot `chatwidget__tests__workspace_member_credits_depleted_prompt` | `rate-limit-nudge-0.178.0-100x30.txt`, after a turn. Reaching it needs a real business workspace |
| `reconnect-0.178.0-from-source.txt` | `chatwidget/reconnect.rs` (`reconnect_failed`, a retry allowed) | snapshot `app__tests__active_reconnect__reconnect_failed`, less its first line, the test's own error | `rate-limit-nudge-0.178.0-100x30.txt`, after a turn, its usage warning left out. Reaching it needs a background server that stops mid-session |
| `windows-sandbox-0.178.0-from-source.txt` | `chatwidget/windows_sandbox_prompts.rs` (`open_windows_sandbox_enable_prompt`, non-admin allowed) | the source's strings; its header wrapped at 96 columns as the 120-column snapshot `windows_sandbox_required_enable_prompt` wraps at 116 | the header of `async-question-opened-0.175.0-windows-100x30.txt`, version written 0.178.0. Windows only |
| `windows-sandbox-fallback-0.178.0-from-source.txt` | `chatwidget/windows_sandbox_prompts.rs` (`open_windows_sandbox_fallback_prompt`, non-admin allowed) | the source's strings, laid out as the snapshot `windows_sandbox_required_fallback_prompt` | the same. Windows only |

The policy-required variants of the two Windows screens are in their snapshots: their first lines are `Your
organization requires …`, and one of rows 1 and 2 is dropped.

## From source (#5653)

Two more screens no fake reaches, written as #5623's above: from `codex-rs/tui/src` at `rust-v0.178.0`, quoting the
vendor's own insta snapshot, laid out on the frame of a capture, plain text with no escapes. **The layout is assumed,
not seen.**

| File | Source | Strings from | Frame |
|---|---|---|---|
| `luna-reserve-upsell-0.178.0-from-source.txt` | `chatwidget/backend_banners.rs` (the Luna Reserve form of the usage upsell), drawn as a picker by `bottom_pane/actionable_banner.rs` | snapshot `chatwidget__tests__luna_reserve_usage_tests__luna_reserve_selector_second_choice` (90 columns), the test's own server copy | `rate-limit-nudge-0.178.0-100x30.txt`, after a turn, the nudge left out. Reaching it needs an account's rate-limit read that carries a `luna_reserve` upsell |
| `safety-recourse-daybreak-0.178.0-from-source.txt` | `chatwidget/safety_recourse.rs` (the recourse picker, cyber, Daybreak offered) and `app/safety_recourse.rs` | the cyber notice of snapshot `app__tests__safety_buffering__safety_recourse`, less its status line drawn while the turn runs; then snapshot `chatwidget__tests__daybreak_recourse_picker` (80 columns), the test's own suggestions | `rate-limit-nudge-0.178.0-100x30.txt` down to the prompt: the failed turn draws the notice, not a reply. The `Enable Daybreak` row needs an eligible account |

## From source (#5900)

Codex 0.175's refusals of a resumed conversation, which no fake reaches, and the startup draft it draws before them: from `codex-rs` at `rust-v0.175.0`
(`740b6bc27193e42ba1a741443760ab77a1bae243`), laid out on the frame of `reconnect-0.178.0-from-source.txt` (its header's
version written 0.175.0), plain text with no escapes. **The layout is assumed, not seen.**

| File | Source | Strings from | Frame |
|---|---|---|---|
| `external-writer-0.175.0-from-source.txt` | `tui/src/chatwidget/read_only.rs` (`ReadOnlyThread::ExternalWriter`), in the composer's place | snapshot `chatwidget__rendering__tests__external_writer_command_center_100` | the turn above the reconnect screen |
| `external-writer-0.175.0-60-from-source.txt` | the same | snapshot `chatwidget__rendering__tests__external_writer_command_center_60`, its footer wrapped | the same, its tip wrapped at 60 columns |
| `account-check-0.175.0-from-source.txt` | `app-server/src/request_processors/thread_resume_account.rs`, with `cli_resume_account_check` on (off by default) | the error's message, wrapped at 100 columns under Codex's error mark; how the TUI draws it is assumed | the same |
| `resuming-0.175.0-from-source.txt` | `tui/src/startup_draft.rs`, Codex's startup draft while its server resumes a conversation | snapshot `startup_draft__tests__startup_draft_full_frames` (`resuming`, 48 columns), its message and placeholder dim as the source draws them: the one file here with escapes | none: the whole screen |

## Codex 0.180.0 command approvals (#6063)

| File | Columns × rows | Shows |
|---|---|---|
| approval-command-ordinary-0.180.0-{100x30,80x24}.txt | 100 × 30, 80 × 24 | `touch ordinary.txt`: the title, `Environment:`, `Reason:` and `$ <command>`, each after a blank row |
| approval-command-rows-0.180.0-{100x30,80x24}.txt | the same | a command of six rows, from its `$ ` on |
| approval-command-rows-cut-0.180.0-{100x12,80x10}.txt | 100 × 12, 80 × 10 | the same in a short pane: `[… 12 lines] ^a view all` in the command's place |
| approval-command-breaks-0.180.0-100x30.txt | 100 × 30 | a reason with line breaks and a `$ `: Codex draws it on one row |
| approval-patch-0.180.0-80x24.txt | 80 × 24 | edits adding `/work/release.txt`: `Destination:` and the file on one row |
| approval-patch-long-0.180.0-60x20.txt | 60 × 20 | the same for a file in two long folders: the destination over three rows under `Destination:` |
| approval-patch-path100-0.180.0-80x24.txt | 80 × 24 | the same for a path of 100 letters: its destination over two rows |
| approval-patch-path160-0.180.0-80x24.txt | 80 × 24 | the same with 160 letters, over three rows |
| approval-patch-path160-0.180.0-100x30.txt | 100 × 30 | the same at 100 columns |
| mcp-tool-approval-0.180.0-60x20.txt | 60 × 20 | the stand-in MCP server `fake`'s tool `publish`, its title on one row under `Field 1/1` |
| mcp-tool-approval-long-0.180.0-60x20.txt | 60 × 20 | the same with a long server and tool name: the title over three rows |

Real captures of Codex 0.180.0 in a throwaway home, in a container with no network, against a stand-in model that asks
for the command; each closed with Esc, never answered. With SGR, as tmux's `capture-pane -e` gives.
## A narrow pane (#6110)

Real captures of codex-cli 0.180.0 (Homebrew) and 0.177.4 (npm, in a scratch folder) on macOS (arm64), in a private tmux
server 40 columns by 24 rows, as #5623's above: a throwaway `HOME` and `CODEX_HOME`, the work folder trusted, the stub on
127.0.0.1 as a custom `stub` provider, `codex --no-daemon -c tui.fullscreen_transcript=false`, the pane styled as a
Harness pane. Format: `tmux capture-pane -p -e -J -S -100`, as Harness reads a pane (`lib/tmuxCapture.ts`), taken once
two captures 400 ms apart matched. `-J` joins wrapped rows, so a narrow pane reaches the reader as Codex's own narrow
layout: the box and its footer redrawn at 40 columns, never rows cut from a wider one. Nothing was edited; the work folder
is drawn `~/work`.

| File | Shows | Reached by |
|---|---|---|
| `codex-0.180.0-titled-40x24.txt`, `codex-0.177.4-titled-40x24.txt` | an empty box after a turn, the thread's title `hello` in the footer | `hello` typed and Enter, the stub answering `Done.` |
| `codex-0.180.0-draft-40x24.txt` | `fix the login bug` in the box | typed |
| `codex-0.180.0-draft-paragraphs-40x24.txt` | a draft of three paragraphs, its first row wrapped | a bracketed paste |

## An approval under a live line's two bullets (#6124)

One approval of a real codex-cli 0.175.0 in a Linux container, in a pane Harness opened, 178 columns by 39 rows, with a
stand-in model on this computer: the words are its own. Format: `tmux capture-pane -p`, the screen alone, plain text
with no escapes. Nothing was edited, cut or redacted. The two files differ in one character:
Codex draws that bullet as `•` or `◦`, whichever it is at a redraw; it stays while nothing is drawn again.

| File | Shows |
|---|---|
| `approval-live-bullet-0.175.0-178x39.txt` | the approval of `touch /etc/made.txt` under its live line, `• Running touch /etc/made.txt` |
| `approval-live-bullet-hollow-0.175.0-178x39.txt` | the same approval after a redraw, the bullet drawn `◦` |

## Codex 0.180.0, its turn over (#6127)

| File | Columns × rows | Shows |
|---|---|---|
| `background-waiting-0.180.0-{130x40,42x24,24x24}.txt` | 130 × 40, 42 × 24, 24 × 24 | an ended turn whose command still runs, `1 background terminal running` over the box: cut after `/ps to v` at 42 columns, and after `terminal` at 24 |
| `background-one-left-0.180.0-130x40.txt` | 130 × 40 | two such turns, the first one's command ended since |

Real captures (`tmux capture-pane -e`) of Codex in a container, in `/tmp/work` on a stand-in model, with no account. Nothing in them is
written over.

## Codex 0.180.0 with pictures in its box (#6162)

Real captures in a container with no network and no account, against a stand-in model: `tmux capture-pane -p -e -J -S -100`
(tmux 3.3a), each from a fresh `codex --no-daemon -c tui.fullscreen_transcript=false`, the pane styled as a Harness pane,
made-up content. A picture is put on the container's own clipboard, then Ctrl+V. Codex draws a mark and a long paste's
label in cyan, sets no space around them, and draws no cursor of its own.

| File | Shows |
|---|---|
| `pictures-box-empty-0.180.0-{80x24,40x24}.txt` | the box before anything is put in, its placeholder dim |
| `pictures-one-0.180.0-{80x24,40x24}.txt` | one mark |
| `pictures-two-0.180.0-80x24.txt` | two marks |
| `pictures-two-words-0.180.0-{80x24,40x24}.txt` | two marks, then `compare these made-up pictures` pasted; at 40 columns the words wrap |
| `pictures-ten-0.180.0-{80x24,40x24}.txt` | ten marks, over two rows and three: the eighth wrapped inside at 80 columns, the fourth at 40 |
| `pictures-draft-alone-0.180.0-{80x24,40x24}.txt` | the draft `half a made-up sentence`, typed |
| `pictures-draft-one-0.180.0-{80x24,40x24}.txt` | the same draft, then one mark |
| `pictures-two-paste-0.180.0-{80x24,40x24}.txt` | two marks, then a paste of 1,247 letters: `[Pasted Content 1247 chars]`, at 40 columns wrapped inside |
| `pictures-two-tall-0.180.0-40x24.txt` | two marks, then 788 letters: the box is taller than the pane, its `›` stands on the first row still in sight, the marks are out of sight, and no footer is drawn under it |
| `pictures-clipboard-words-0.180.0-{80x24,40x24}.txt` | Ctrl+V with words and no picture on the clipboard: Codex puts them in as if typed |
| `pictures-path-0.180.0-80x24.txt` | the path of a kept picture pasted alone: a mark and a space behind it, which only tmux's own cursor tells (column 13) |
| `pictures-path-backspace-1-0.180.0-80x24.txt` | after one Backspace, which took that space: the same screen, the cursor at column 12; the next took the mark |
| `pictures-approval-over-one-0.180.0-{80x24,40x24}.txt` | an approval asked while one mark stood in the box: drawn in the box's place |
| `pictures-approval-over-one-esc-0.180.0-{80x24,40x24}.txt` | after its Esc: the mark stands in the box as before |
| `pictures-back-after-{esc,no}-0.180.0-{80x24,40x24}.txt` | two marks and words sent into a turn as its command came to ask, then an Esc, or its No: both marks back in the box, still 1 and 2, before the words; Enter then sent both pictures |
| `pictures-no-status-{box-empty,one}-0.180.0-{80x24,40x24}.txt` | an empty status line (`-c tui.status_line=[]`), the box empty, then with one mark, of a path pasted alone: no model and no folder under the box, `100% context left` alone on the right |
| `pictures-no-status-two-words-0.180.0-{80x24,40x24}.txt` | the same with two marks and `compare these made-up pictures` typed |

The rollout's lines of one message each, as they stood on disk; only the pictures' bytes are cut out, `;base64,<cut>`. In the
`response_item` the pictures stand before the words, each between two texts of Codex's own; the `item_completed` names them as files.

| File | The message |
|---|---|
| `pictures-row-two-words-0.180.0.jsonl` | two marks and words |
| `pictures-row-one-0.180.0.jsonl` | one mark alone |
| `pictures-row-busy-next-0.180.0.jsonl` | two marks and words sent while a turn ran |
| `pictures-row-kept-alone-0.180.0.jsonl` | the path of a kept `file-<8 hex>-logo.png`, pasted alone: it became a mark |
| `pictures-row-kept-words-0.180.0.jsonl` | the same path on a line under words, in one paste: text, no picture |
| `pictures-row-kept-mark-0.180.0.jsonl` | the same under words behind a mark: the mark's picture alone, the path text |
