# Harness Max: notifications from every app, answered from the bar — Implementation Plan

> Steps use checkbox (`- [ ]`) syntax. Each task lands as its own commit on `feat/harness-max-v4`, made in a throwaway
> worktree and cherry-picked (other sessions commit to the V4 worktree). Nothing is pushed until the owner says so.

**Goal:** On a Max, Claude Code's question in any app (Orca, a terminal, Herdr, the Claude app, VS Code) is answered
on the bar by a tap or by voice, the terminal's own dialog staying up and winning if answered there; another app's
finished turn shows its done note and Inbox card, and a tap on either opens the agent with the mic. A Dial or a Pro
sees exactly what it sees on main.

**Architecture:** A new hook client `harness device claude ask` (plugin `PermissionRequest`, matcher `AskUserQuestion`)
holds `POST /api/hook/question`. The core forwards it to the devices process as `/api/hook/inbox` is forwarded
(`core/deviceHookCalls.ts`). The devices keep it in `cable/heldQuestions.ts` while a Max is linked, and the Max's
cable session asks it as a reviewed question with the cap `a`; the answer resolves the hold and the client prints the
decision. The firmware learns off-ring summaries (name and app ride on the frame for a Max) and opens a guest's page
with the mic from its note or card.

**Spec:** `docs/superpowers/specs/2026-11-26-harness-max-notify-reply-design.md` (c8475672a5, path fix in this
commit). Base: `feat/harness-max-v4` at `c8475672a5`. Mock: https://claude.ai/artifact/G5m67DkJYGqrxpPELHpEF4

Paths: `AK` `cli/src/deviceClaude/ask.ts`, `AD` `cli/src/deviceClaude/asked.ts`, `CM` `cli/src/deviceClaude/command.ts`,
`HJ` `plugins/harness-device/hooks/hooks.json`, `HS` `cli/src/hookServer.ts`, `DH` `cli/src/core/deviceHookCalls.ts`,
`API` `cli/src/core/api.ts`, `DP` `cli/src/services/devicesProcess.ts`, `DV` `cli/src/services/devices.ts`,
`HQ` `cli/src/cable/heldQuestions.ts`, `CS` `cli/src/cable/cableSession.ts`, `OB` `cli/src/cable/hosts/observed.ts`,
`FW` `devices/harness-max/firmware`. A spec is the file with `.spec.ts` in place of `.ts`.

## Tasks at a glance

| # | Task | Files | Depends on | Test that fails first |
|---|---|---|---|---|
| 0 | Check by hand: a hook answers AskUserQuestion (**done 26 Nov**) | a temp folder only | none | none: a written result |
| 1 | The hook clients `ask` and `answered`, their plugin entries | `AK`, `AK` spec, `CM`, `CM` spec, `HJ`, `plugins/harness-device/hooks/{ask,answered}`, `plugins/harness-device/test/device.test.ts` | 0 | `AK` spec: decision printed only for a matching 200 |
| 2 | The route and its forward to the devices | `HS`, `HS` spec, `DH`, `DH` spec, `API`, `DP`, `DP` spec | 0 | `DH` spec: a hold forwarded, its client going tells the devices |
| 3 | The held questions store | `HQ`, `HQ` spec | 0 | `HQ` spec: off with no Max, release on unlink, timeout |
| 4 | The Max's cable session asks and answers a hold | `CS`, `CS` spec, `DV`, `DV` spec, `OB` | 2, 3 | `CS` spec: caps `a` and a reviewed question for a Max only |
| 5 | Off-ring summaries carry name and app for a Max | `CS`, `CS` spec | none | `CS` spec: summary frame for a Max vs a Dial |
| 6 | The window gate pinned for a Max | `DV` spec | none | none (a pin; it passes on today's code) |
| 7 | Firmware: off-ring done note and Inbox card, tap to talk | `FW/main/app/max_ui_model.c`, `max_ui_touch.c`, `max_ui_internal.h`, `max_ui.h`, `FW/main/app/max_app.c`, `FW/main/pro_fork/cable/pro_cable.c`, `pro_app_api.h`, `FW/test/test_max_*.c`, `FW/test/max_render.c`, goldens | none | `test_max_model.c`: an off-ring alert summary files a card and the note |
| 8 | Docs | `plugins/harness-device/README.md`, the spec | 1, 4 | none |
| 9 | On the board, by hand | none | all | none: a written result |

**Shared files** (one task at a time): `CS` and `CS` spec (4, 5), `DV` spec (4, 6). Ready at once after 0: 1, 2, 3, 5,
6, 7.

## Global constraints

- **Dial and Pro unchanged.** `git diff c8475672a5 -- devices/harness-pro devices/harness-dial` prints nothing. Every
  CLI change for the bar is behind the Max's hello (`board === 'max'`, as `markApps` in `CS`); the cable specs of a Dial
  and a Pro session keep their frames byte for byte.
- **`asked` is untouched.** `AD` and its spec do not change: it stays the audited "decides nothing" client.
- **No new core file.** `cli/src/architecture.coreFiles.txt` does not change; `HS`, `DH` and `API` are core files that
  change. The core imports nothing from `cable/`.
- **Permission prompts are never answered** for an outside agent: `HQ` holds only AskUserQuestion, `AK` prints `allow`
  only for `tool_name === 'AskUserQuestion'`.
- **Never the person's real Claude Code setup** in tests: temp folders and fake stdin only. Task 0 and task 9 use a
  throwaway folder, and ask the owner before they start a Claude Code session.
- **Checks per task** (the owner's rule: only what the change touches, files listed): `cd cli && npx vitest run <the
  task's specs and the existing specs that touch the changed code>`, `npx tsc --noEmit -p .`; firmware: `FW/test/run.sh`
  and `FW/test/golden.sh` (both heights). Report the commands and the pass/fail counts.

## Task 0: check by hand that a hook answers AskUserQuestion — done 26 Nov

- [x] The owner allowed it. Throwaway folder, project-local settings only, Claude Code 2.1.332 in tmux.
- [x] Passed: the hook fires (manual, auto, bypassPermissions); the dialog is up while it waits; `allow` +
  `updatedInput.answers` answers it (keyed by question text; label, free text, or labels joined by ", ").
- [x] Changed the design: a terminal answer does **not** end the hook (Esc does). `PostToolUse` fires after every
  answer, so it is the "answered in the app" signal: tasks 1–4 below carry it.
- [x] Written into the spec's "Checked first".

## Task 1: the hook client `ask`

- [ ] `AK` spec first, with injected stdin and a fake `hold(body)`:
  - posts `{engine: 'claude', sessionId, cwd, questions}` with the questions bounded (4 × 4, text cut, no control
    characters); refuses to post for any `tool_name` other than AskUserQuestion;
  - prints the decision JSON (questions from stdin, answers from the reply) only for `{status: 200, answers}` whose
    every key is a posted question's text; prints nothing for 204, 503, an error, a timeout, a malformed body, an
    unknown key;
  - exits 0 in every case.
- [ ] `AK`: as `AD`'s shape (`AskDeps { stdin, hold }`); the transport `localSocketRoute`/`daemonFetch` as `AD` uses,
  `POST /api/hook/question`, no write deadline (the hold is the point), the socket's close ends it.
- [ ] `answered` in `AK` (its own export): reads the `PostToolUse` stdin, posts `{sessionId, answered: true}` with
  `AD`'s 1 s write deadline, never reads the reply, prints nothing, exit 0; spec cases as `AD`'s (bounded stdin, wrong
  tool → nothing sent, no socket → nothing sent).
- [ ] `CM`: `harness device claude ask` and `harness device claude answered` beside `asked`; `CM` spec cases as
  `asked`'s (`command.spec.ts:256`).
- [ ] `plugins/harness-device/hooks/ask` and `hooks/answered` launchers, as `hooks/asked` (`ask` passes stdout through).
- [ ] `HJ`: a second `PermissionRequest` entry, matcher `AskUserQuestion`, timeout 600, and a `PostToolUse` entry,
  matcher `AskUserQuestion`, timeout 5; both `onFailure: continue`, their Windows halves printing nothing (Windows is
  out of this round: the dialog alone, as today).
- [ ] `plugins/harness-device/test/device.test.ts`: the hooks file has the three entries; the `*` one is unchanged.

## Task 2: the route and its forward

- [ ] `DH` spec: `parseQuestionHold` bounds (a hold, or `{sessionId, answered: true}`); a hold forwarded to
  `devices().questionHold`; the client going calls `questionGone(holdId)` once and drops the late answer (`openCall`);
  `answered` forwarded to `devices().questionAnswered(sessionId)` and answered at once; `ready()` false → `'off'`.
- [ ] `DH`: `QuestionHold`, `QuestionAnswer`, `DeviceHookPort.questionHold/questionGone/questionAnswered`, the parse;
  `API`'s fallbacks (`questionHold: later({ off: true })`, as `inboxPoll`).
- [ ] `HS`: `POST /api/hook/question`, as `/api/hook/inbox` (hook token check, `gone` before the body, 16 KB body);
  `'off'` → 204, `'invalid'` → 400, an answer → 200, `answered` → 200 `{ok: true}`. `HS` spec cases beside the inbox
  ones.
- [ ] `DP`: the bridge (`questionHold`, `questionGone`, `questionAnswered`), as `inboxPoll`; `DP` spec.

## Task 3: the held questions store

- [ ] `HQ` spec, with a fake clock and a `maxLinked()` stub:
  - `hold(sessionId, questions)` with no Max → `'off'` at once;
  - with a Max → open, id `held:<uuid>`, listed by session; a second hold for the session ends the first (`'off'`);
  - `answer(id, answers)` resolves the hold with answers keyed by question text, refuses an unknown id or key;
  - `answered(sessionId)` closes that session's open hold (`'off'` to its `ask`) and tells its listener
    `answeredInApp`; after the hold was answered from the Max it does nothing;
  - `gone(id)` closes it and tells its listener `gone` (Esc, Claude Code quit); timeout (600 s) closes it with
    `timedOut`;
  - the Max unlinking releases every hold `'off'`.
- [ ] `HQ`: the store, with a listener for open / close (reason) that the cable session hears.

## Task 4: the Max's cable session asks and answers a hold

- [ ] `OB`: `agentOfSession(engine, sessionId)` (the entry whose `agent.sessionId` and engine match), with a spec case.
- [ ] `DV`: build `HQ` with `maxLinked` = a linked cable session said `board: 'max'`; route `questionHold`/`questionGone`
  to it; on open, find the agent (`OB.agentOfSession`) and tell the Max's session; `DV` spec: no Max → 204 path, Dial
  frames unchanged.
- [ ] `CS` spec (in the "a Max's question frame names its agent's page" block's style):
  - a Max: the held agent's caps gain `a`; the question goes as a reviewed question (`question`, then `question.read` →
    `question.state` with every option); `answer.reviewed` resolves the hold with the mapped answers and
    `answer.receipt` ok; `voice.question` drafts for it (`canSpeakQuestion`);
  - a hold closed `answeredInApp` → `question.close` and the toast "<name> was answered in <Host>"; closed `gone` or
    `timedOut` → `question.close`, no toast; an answer after close → receipt refused "Answered in <Host>.";
  - a Dial and a Pro: no frame differs from today's for the same events.
- [ ] `CS`: an `isMax` flag set in hello (beside `markApps`), the held map, the caps override, the routing in
  `answer.reviewed` / `answer` / `canSpeakQuestion`, the close and toast.

## Task 5: off-ring summaries carry name and app

- [ ] `CS` spec: a Max's `summary` frame for an agent of another app carries `name` and `app`; a Dial's does not.
- [ ] `CS`: `summary` adds `...this.appMark(agentId)` and the name from `whoIs` for a Max only.

## Task 6: the window gate pinned for a Max

- [ ] `DV` spec: with a Harness window open and a Max in the apps view, an outside agent's waiting and done cards still
  reach the Max (`heldOnTab` false). If it fails, stop: the spec assumed it, tell the owner.

## Task 7: firmware

- [ ] `test_max_model.c` first: an alert summary for an id off the row, with name and app, files an unread Inbox card
  and sets the done note; a list-tier one files the card only; one with no name and app files nothing (an older
  daemon).
- [ ] `pro_cable.c` / `pro_app_api.h` / `max_app.c`: `name` and `app` from the summary frame (`str_of`, as the
  question frame's `app`); `max_ui_summary_from(id, name, app, …)` in `max_ui.h`.
- [ ] `max_ui_model.c`: the off-ring path; `max_done_shown` keeps the note for an off-ring id (its name and app kept
  with the note, not in `agents[]`).
- [ ] `test_max_touch.c` then `max_ui_touch.c`: a tap on that note or its Inbox card → `max_guest_join`, the agent page,
  the mic due at `MAX_TALK_DELAY_MS`; a card whose agent lacks voice (caps from the row if it is there, else the
  daemon's refusal) → `agent.open` as today.
- [ ] `test_max_app.c`: the frame to the model, end to end.
- [ ] `max_render.c`: scenes `n-done-other`, `n-done-other-talk`, `n-answered-elsewhere` from the real calls (no hand
  set fields); goldens for both heights.

## Task 8: docs

- [ ] `plugins/harness-device/README.md`: what the plugin may now do (answer a question, never a permission prompt,
  only with a Harness Max linked) and how to remove it.
- [ ] The spec: task 0's result; anything the build changed.

## Task 9: on the board, by hand (flow, not layout)

- [ ] Ask the owner first (it installs the V4 CLI on their Mac and runs Claude Code in Orca).
- [ ] Install the CLI from V4, deploy `--live`; in Orca, Claude asks → answer by tap, then by voice; answer in Orca
  first; an Orca agent finishes → tap its note → speak a prompt; a Dial or Pro plugged instead sees "Answer it in
  Orca" as on main.
- [ ] Write what was seen, with the CLI and firmware hashes.
