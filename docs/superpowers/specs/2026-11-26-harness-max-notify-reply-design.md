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
- Claude Code shows its own dialog while the hook waits (checked 26 Nov, below). An answer typed in the terminal does
  **not** end the hook: Claude goes on and the hook runs to its timeout, its late output ignored. So the plugin also
  gets a `PostToolUse` entry, matcher `AskUserQuestion`, running `harness device claude answered`: fire and forget as
  `asked` (1 s write deadline, prints nothing, exit 0), it posts `{sessionId, answered: true}` to the same route, and the
  daemon closes that session's hold and releases its `ask` with `204`. It fires after every answer, the Max's included;
  a hold already answered from the Max ignores it. Esc in the terminal does kill the hook (its request closes) and fires
  no `PostToolUse`.
- The plugin's launcher `hooks/ask` runs `ask` as its child and always exits 0: a `PermissionRequest` hook's exit 2 is a
  deny, and an older launcher without `ask` (exit 1) or another program called `harness` may exit anything. Claude
  Code ends the hook with a signal the launcher traps (TERM, INT or HUP), and the trap ends `ask` first, so its request
  closes as an exec'd one would.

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
- **Answered in the app:** `answered` for a session with an open hold closes its question (`question.close`), sends
  the toast "<name> was answered in <Host>", and answers the held `ask` `204`. A held request whose client goes away
  (Esc in the terminal, Claude Code quit) or that ends by timeout closes its question with no toast.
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
| Person answers in the terminal first | `PostToolUse` → `answered`: the Max closes the question, toast "answered in Orca"; the held `ask` gets 204 |
| Person presses Esc in the terminal | Claude Code kills the hook: the Max closes the question, no toast |
| Max answer arrives after that | `answer.receipt` refuses "Answered in Orca."; nothing reaches Claude Code (a late hook output is ignored anyway) |
| The `PostToolUse` never comes (an old plugin) | the hold lasts until the next hold of that session or the 600 s; the Max's answer is then ignored by Claude Code |
| A second question in the same session | the first request ended when its dialog did; the second is its own held request |
| Daemon restarts | the held socket closes; `ask` prints nothing; the dialog stays |
| Words match no option | sent as free text |
| The hook's 600 s run out | the question closes on the Max; the dialog stays in the terminal |

## Checked first (26 Nov 2026, by hand, Claude Code 2.1.332)

A throwaway folder, project-local settings only (`--setting-sources project,local`), Claude Code in tmux, a
`PermissionRequest` hook (matcher `AskUserQuestion`) that saved its stdin and waited for an answer file, and a
`PostToolUse` hook that saved its stdin. Results:

1. **The hook fires for AskUserQuestion** in `manual` (default), `auto` and `bypassPermissions` modes; stdin has
   `session_id`, `transcript_path`, `cwd`, `permission_mode`, `prompt_id`, `tool_name`, and `tool_input.questions`
   (`question`, `header`, `options[{label, description}]`, `multiSelect`).
2. **The terminal's dialog is up while the hook waits.**
3. **`allow` with `updatedInput: {questions, answers}` answers it:** the transcript shows "Answered Claude's questions:
   · Which database for the tests? → SQLite · Allowed by PermissionRequest hook" and Claude goes on with it.
   `answers` is keyed by the question's text; a value is an option's label, or any words (free text, taken as is), or
   several labels joined by ", " for a multi-select; two questions in one call take two keys.
4. **An answer typed in the terminal does not end the hook** (it ran on 15+ s later, to its own timeout); its output
   after that is ignored, nothing changes. **Esc kills the hook** (SIGTERM).
5. **`PostToolUse` (matcher `AskUserQuestion`) fires right after every answer**, typed or from the hook, with the
   answers in `tool_input.answers`; none after Esc.

So the design takes `PostToolUse` as the "answered in the app" signal (sections 1 and 2).

## What the build decided (26 Nov 2026)

Gaps this spec left, closed while building; each is pinned by a test.

- **Hook launcher:** `hooks/ask` runs `ask` as a child and always exits 0; a TERM, INT or HUP that ends the hook ends
  `ask` first (section 1).
- **Spoken answers:** words that name an option, ignoring case and spaces ("sq lite"), become that option's label;
  anything else is sent as the person's own words. A multi-select is still answered by tap only, as today's reviewed
  questions are.
- **Size:** a held question whose frame is past the cable's 6500-byte bound reaches the Max as its summary only, and
  is answered in the terminal.
- **Which Max:** a Max that hellos again as another board drops the questions it held; a second Max plugged in later
  gets the ones still held. A Dial or Pro never gets one.
- **Late answers:** the ids of recently closed holds are kept, so a late tap reads "Answered in <Host>." rather than a
  generic failure; the toast says "An agent" when the name is unknown.
- **Summaries:** a Max's `summary` carries `app` (every board's already carried `name`), so Dial and Pro frames are
  byte for byte as before; a `restore` summary carries none, its agent is on the row.
- **Firmware:** an off-row summary with no engine shows the `>_` mark; the list-only tier files an unread card with no
  ring and no note; a tap on a card uses its text (240 B), on the note the full text (512 B). The row full: the tap
  brings the agent up on the computer with "<name> is up in <App>" and no mic. A tap while a finger is held does
  nothing; a tap while recording sends the recording first, then opens the guest with its mic closed.
- **The row turns:** the tap still sends `agent.open`, and the daemon's existing rule (a tapped notice of another app
  turns the row to that app) applies; the guest then becomes a plain cell. To be watched on the board (task 9).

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
