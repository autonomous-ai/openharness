# Harness Max: notifications from every app, answered from the bar

Date: 26 Nov 2026. Branch: `feat/harness-max-v4`. Components: `devices/harness-max/firmware` (Max only), `cli/` (cable
and hook routes, gated on the device's hello `board === 'max'`), `plugins/harness-device` (one new hook entry).
Static mock (renders of the V4 firmware with hand-set scenes): https://claude.ai/artifact/G5m67DkJYGqrxpPELHpEF4

## Why

Dee's brief for the desk devices, Max's part (Dial and Pro are Diego's):

1. The device gets the notifications of agents running in the person's apps (Orca, Herdr, Claude Code, …). Which
   notifications are worth sending is Ken's design.
2. On a notification, the person taps the device and answers by voice, and the agent acts.
3. With no notification, the person swipes left and right through the agents (working / busy, or summary / idle) and
   taps one to send it a voice command.

Max V4 already has point 3 (the per-app row, sideways pages, a tap on a cell is talk) and point 2 for Harness's own
agents. The gaps are agents outside Harness: their questions are shown only ("Answer it in Orca"), the bar never sees
what Claude Code asks (the plugin's hook skips AskUserQuestion), and another app's finished turn never reaches the bar
as a card it can answer.

The owner's log: 69% of the times an agent waits on him it has finished its turn, 12% it asks a question. So "answer by
voice" is mostly "give the next instruction", which main already delivers to most apps; the question is the hard 12%.

## Decisions (owner, 26 Nov 2026)

- **The Max answers an outside agent's question** (Claude Code's AskUserQuestion, in any host), gated on the Max. It
  never answers an outside permission prompt: those stay shown only, as on main.
- **The row stays per app,** as V4 (the app in front on the Mac; Apps to switch). Another app's agent that needs the
  person comes onto the row as a temporary cell (the guest of 480a3c93c8), as today.
- **Codex** (`request_user_input`, the ChatGPT app) is a later round: the daemon does not even see its waits outside
  panes yet (`cli/hook/notify.mjs` maps no Codex PermissionRequest/request_user_input outside a pane).
- **Which notifications are worth it** is Ken's: the bar shows what the daemon sends, and the filter plugs in at the
  daemon's tier (`lib/notifyTier.ts`) without a bar change.
- The device eval is out of this spec.

## What the person sees

Shots in the mock, by scene name (`n-*` are new):

| Scene | When | What |
|---|---|---|
| `n-ask` | Claude Code in an Orca tab asks while the Mac shows Harness | Attention: yellow edge light, chime, "api-fix [Orca icon] asks", the question, its options as buttons, Say it |
| `n-ask-say` | Say it | the agent page with the mic on; tap to send; the words become the answer |
| `n-answered-elsewhere` | the person answers in Orca first | Attention closes, the row is back, the notice "api-fix was answered in Orca" (3 s) |
| `n-permission-outside` | an Orca agent asks to run a command | unchanged: the command, "Answer it in Orca"; a tap brings Orca up on that tab |
| `n-done-other` | an Orca agent's turn ends (alert tier) | the done note, bottom right, 6 s, as for the row's own agents |
| `n-done-other-talk` | a tap on that note (or its Inbox card) | the agent page, its pet, its summary; the mic opens after 1 s (the Max's voice rule); its words go as a new prompt |

Spoken words that match an option (case and spacing aside) pick it; any other words go as a free-text answer, as the
reviewed path drafts them for Harness agents today (`questionInbox.draft`, `voice.question`).

## Design

### 1. The hook: `harness device claude ask` (plugins/harness-device, cli/src/deviceClaude/)

A second `PermissionRequest` entry in `plugins/harness-device/hooks/hooks.json`, matcher `AskUserQuestion`, timeout
600 s (the Max's recording cap), runs a new client `harness device claude ask`. The existing `*` entry and
`harness device claude asked` stay as they are: `asked` keeps "decides nothing" for every tool, and still skips
AskUserQuestion (PERSON_ONLY).

`ask`:

- Reads the hook's stdin (bounded as `asked` is), takes `session_id`, `cwd` and `tool_input.questions` (at most 4
  questions, 4 options each, the text cut to the core's bounds, no control characters).
- `POST /api/hook/question` over the daemon's local socket only (as `asked`: no TCP, no environment sent), and holds the
  request open.
- The daemon answers `204` at once when no Max is linked, and for any session it does not know; `ask` then prints
  nothing and exits 0: the terminal's own dialog is all there is, as today.
- The daemon answers `200 {answers}` when the person answered on the Max. `ask` checks every key is one of the questions
  it posted and prints
  `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow","updatedInput":{"questions":<tool_input.questions as read from stdin>,"answers":{...}}}}}`.
  The questions come from stdin, never from the daemon. Any other reply, a malformed one, or a socket error: nothing
  printed, exit 0.
- Claude Code shows its own dialog while the hook waits; an answer typed in the terminal kills the hook, which closes
  its request (Diego's check, `docs/specs/2026-11-13-device-claude-orca.md`, "PermissionRequest carries them").

Why a separate command: `asked` is the audited "no answer path" (`asked.ts` header). `ask` is the only place an answer
becomes a decision, it is limited to AskUserQuestion by its matcher and by its own check of `tool_name`, and it never
prints `allow` for any other tool.

### 2. The daemon (cli/, Max only)

- **Held questions:** the route `POST /api/hook/question` in `hookServer.ts` forwards to the devices process the way
  `/api/hook/inbox` does (`core/deviceHookCalls.ts` `openCall`: the client going tells the devices), and the devices
  keep the open `ask` requests in a new `cli/src/cable/heldQuestions.ts`, by session, each with its questions and a
  request id `held:<uuid>`. Held only while a cable session with
  `board === 'max'` is linked; the Max unplugging or a new hello without it releases every held request with `204`
  (the dialog stays in the terminal).
- **The agent row:** the observed agent of that session gets the cap `a` while its question is held, for the Max's
  session only (`capsOf` asked `asItself` of a Max). The Dial and the Pro keep `svf` and today's shown-only line.
- **The question:** sent as a reviewed question (`question` then `question.read` → `question.state` with every option),
  so the Max's Attention and Say it work as for a Harness agent. The frame carries `app` as 480a3c93c8 does.
- **The answer:** `answer.reviewed` (and `answer` for a plain answer) for a held id resolves the held request with the
  choices and drafts mapped to `{"<question text>": "<label or words>"}`; `answer.receipt` ok when the request was still
  open, else the refusal "Answered in <Host>." `canSpeakQuestion` is true for a held id on the Max.
- **Answered in the app:** a held request whose client goes away (Claude Code killed the hook) closes its question
  (`question.close`) and sends the toast "<name> was answered in <Host>". A held request that ends by timeout closes
  its question with no toast.
- **Another app's finished turn:** the `summary` frame to the Max carries the agent's `app` and `name` (Max only), so
  the bar can show its done note and Inbox card. The voice route for an off-ring agent is today's (`turns.send`, the
  mod, the Codex queue, typing), checked by `capsOf` as for any agent.
- **The Harness-window gate** (`services/devices.ts` `heldOnTab`): a Max in the apps view does not hold the tab, so
  outside agents' cards reach it; a test pins that.

### 3. The Max firmware (devices/harness-max/firmware only)

- **Questions:** no new screen. A guest asking with a reviewed question already draws options and Say it (`n-ask`
  renders from today's code once the daemon sends the question with `a`).
- **Off-ring finished turns:** `max_ui_summary` of an id off the row, with `app` and `name`, files an Inbox card and,
  for the alert tier, shows the done note, as for a row agent; `max_done_shown` no longer requires the row.
- **A tap on such a note or card:** the agent comes onto the row as a guest (`max_guest_join`), its page opens with the
  mic after 1 s (`MAX_TALK_DELAY_MS`), and it stays while its page is up, as `max_guest_stays` says. Without the voice
  cap it does what it does today (`agent.open`).
- **The toast** "<name> was answered in <Host>" is the daemon's `toast`, shown as any other.

## Error paths

| Case | Result |
|---|---|
| No Max linked, or a Dial or a Pro only | `ask` gets 204 at once and prints nothing: identical to main |
| Max unplugged while a question is held | every held request gets 204; the terminal's dialog is still up |
| Person answers in the terminal first | Claude Code kills the hook; the Max closes the question, toast "answered in Orca" |
| Max answer arrives after that | `answer.receipt` refuses "Answered in Orca."; nothing reaches Claude Code |
| A second question in the same session | the first request ended when its dialog did; the second is its own held request |
| Daemon restarts | the held socket closes; `ask` prints nothing; the dialog stays |
| Words match no option | sent as free text |
| The hook's 600 s run out | the question closes on the Max; the dialog stays in the terminal |

## Checked first (plan step 1, by hand, one throwaway session)

Diego's check proved the PermissionRequest path for permission prompts. For AskUserQuestion two things are unproven:

1. A plugin `PermissionRequest` hook fires for AskUserQuestion, and `allow` with `updatedInput.answers` answers it
   (the Claude Code source read in `docs/plans/2026-11-16-hook-driven-agent-status-facts-claude.md` says `allow`
   without `updatedInput` does not; with it is the Agent SDK's documented shape).
2. The shape of `answers` (keyed by question text, a label or free text; several labels for multi-select).

If either fails, stop and come back to the owner before any other step.

## Tests

- `cli`: vitest for `ask` (prints a decision only for a 200 whose keys match, nothing on 204, error, malformed, other
  tool), the held-questions store (Max gate, release on unplug and re-hello, client gone → close + toast, timeout), the
  cable session (caps `a` only for a Max; Dial/Pro frames unchanged; `answer.reviewed` → held answer; receipt after
  the client left), `summary` with `app`/`name` for a Max only, and the `heldOnTab` pin.
- Firmware host tests: off-ring summary → done note and Inbox card; a tap → guest, agent page, mic due at 1 s; no voice
  cap → `agent.open`; goldens for `n-done-other`, `n-done-other-talk`, `n-answered-elsewhere`.
- Dial/Pro: the existing cable and devices suites unchanged and green.
- By hand on the Orange Pi with the daemon (flow only, not layout): Claude Code in Orca asks, answer on the bar; answer
  in Orca first; an Orca agent finishes, tap its note, speak a prompt.

## Before merging into main

- Diego signs off on `ask` and the held route: it is the first path where something off the computer decides for a
  Claude Code dialog, even if only a question.
- The usual Max merge reminders apply (TCP flags, demo flags, voice language).

## Questions to be ready for

- **Diego: "anyone near the desk can touch the device".** Questions only, never a command approval; Max only; the
  terminal's dialog stays up and wins if answered there; Dial and Pro behave exactly as main.
- **Dee: "what do I see in 30 s?"** Claude in Orca asks while the Mac shows Harness; the bar lights, the person says
  "SQLite"; Orca's dialog closes and the agent runs on. Then another agent finishes; tap its note, say the next task.
- **"Why not Codex?"** The daemon cannot see a Codex wait outside a pane yet; that is a receive gap first, for main.
- **"Which notifications?"** Ken's filter; the bar shows whatever tier the daemon gives.
