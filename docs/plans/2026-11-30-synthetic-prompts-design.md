# A prompt Claude Code sends itself is not the person's: design

Platforms: macOS, Linux, Windows (the hook reads one string of its input; nothing differs by platform).

## Problem

When a background command or a subagent ends, Claude Code submits a prompt of its own, and runs the `UserPromptSubmit`
hook for it. `relayedPrompt()` (`cli/hook/notify.mjs`) knows one mark, `<cross-session-message `, so the devices take
that prompt as the person's: on 2026-11-30, nearly every one that day, by the log's times. A proceeding or plain card
closes unseen and counts as answered; the person reads as present for 120 s, so a real ring is held quiet; what the
agent rang and its second look (Part 5) are forgotten; value counts rise; the dial may turn to that agent.

## Evidence

Claude Code 2.1.332, its interactive TUI, in a container with no network, a dummy login and a local model stub.

The hook's input has the same keys for a typed prompt and for one Claude Code makes: `session_id`, `transcript_path`,
`cwd`, `prompt_id`, `permission_mode`, `hook_event_name`, `prompt` (and `session_title` in a named session). No key says
who sent it, so the text of `prompt` is the only mark.

| Case | Hook runs | `prompt` the hook gets |
|---|---|---|
| A background command ends, the session idle | once | `<task-notification>\n<task-id><id></task-id>\n<tool-use-id>…`, ending `</task-notification>` |
| A subagent ends, the session idle | once, 58 ms after SubagentStop | the same, with `<note>`, `<result>` and `<usage>` inside |
| Two end in one turn, or while idle | twice | one notice each |
| The person queues a message, then the command ends in the same turn | twice | the person's words at Enter; the notice alone, once delivered |
| The command ends first, then the person queues a message | twice | the same; the notice's hook runs after the person's |
| Both queued, then a tool call | twice | the notice's hook runs mid-turn |
| Text in the input box, not sent | once | the notice alone; the text alone at Enter |
| Two messages of the person's and two notices | four times | one each |

The person's words never shared a prompt with a notice: the hook runs per queued prompt, and Claude Code joins them
later, for the API request alone. What the model sees is wrapped (`<system-reminder>`, `[SYSTEM NOTIFICATION - NOT USER
INPUT]`, `Another Claude session sent a message:`) only after the hook.

| Other prompts | Hook runs | `prompt` the hook gets | Mark |
|---|---|---|---|
| A Monitor event, its stream's end | once each | `<task-notification>\n<task-id>…`, ending `</task-notification>` | yes, the same |
| A subagent's message to the session | once | `<agent-message from="…">\n…\n</agent-message>` | yes |
| A hook's feedback that wakes the session (asyncRewake, exit 2) | once | `<task-notification>\n<summary>… hook feedback</summary>\n</task-notification>\n<system-reminder>\n…\n</system-reminder>` | yes |
| Another session's message, idle, busy or mid-turn | once | `<cross-session-message from=…>` at the start | yes, known |
| An idle notice (`notify_when_idle`) | once | `[Cross-session idle notice] "<name>", …`, ending `… your user's earlier request calls for it.` | yes |
| A delivery notice (held, denied) | once | `[Cross-session delivery notice] Your message to another session was held by …`; the other variants end otherwise, but each is one line that ends with a period (bundle only) | yes, one line |
| A scheduled (cron) prompt | once | the stored text, nothing else | none: the person's |
| `/loop` and a loop's wake-up | once | `/loop <text>`, as typed | none: the person's |
| A Stop hook that blocks | not run | | |
| A teammate's message (`<teammate-message`) | not run | | |
| `!command`, `/context` | not run | | |
| `/compact`, `--continue` (auto-compaction not driven) | not run | | |

Read in the bundle, not run: Claude Code makes every `<task-notification>` in one place, its fields in one order, each
only when it has a value (`task-id`, `tool-use-id`, `task-type`, `output-file`, `status`, `summary`). One with no task
opens with another: a late tool result's with `<tool-use-id>`, an Artifact's comment's with `<task-type>`, a restart's
with `<status>`, a wake-up's with `<summary>`. Some say more after `</task-notification>`: a hook's feedback, and a
background command that waits for input, which always ends the same way. A quiet command's check-in (behind a flag,
off) and a cloud review's have no end of their own: they stay the person's. So does a notice with no field at all
(`<fork-source>`), and an Artifact's comment: a person may have written it on the page.

These texts are Claude Code's own and can change in any version; a changed text falls back to the person's, as before
this fix, with no error, so nothing tells us.

A tag a person types or pastes reaches the hook unescaped; only the shape (the opening line, the end) tells it apart.
Some notices carry no tag (`Background agent … was stopped by the user.`, `Continue from where you left off.`; from the
bundle, not run): they cannot be told apart, and stay the person's. The transcript's own row says who sent a prompt, but
it is not in the file when the hook runs. The Stop hook's `session_crons` holds a cron's text, a state kept across hooks;
left out: a person typing the same text would match, and the hook keeps no state.

A person's message can run the hook twice (at Enter, and when the mode or the hooks change before it is delivered); both
are the person's.

Codex 0.172.0 submits nothing itself that runs its hook: a unified exec ending, a subagent ending, a Stop hook's
continuation and `/compact` run none (goals and auto-compaction were not driven). No Codex case exists.

Not driven: auto-continuations (`Continue from where you left off.`, `Implement the following plan:`, `Goal set:`), agents
the person stops, recurring crons. Linux arm64 only.

## Change

`relayedPrompt()` takes more marks, each the way Claude Code writes it: the prompt, whitespace at its ends aside, opens
one way and ends one way. A notice with the person's words after its end is theirs, though Claude Code was not seen to
make one. Whole notices with the person's words between them would be relayed, and so would words after another
session's message, or on a delivery notice's own line when they end with a period.

| Opens | Ends |
|---|---|
| `<cross-session-message ` (as today) | not read |
| `<task-notification>`, a line break, `<task-id>`, `<tool-use-id>`, `<status>` or `<summary>` | `</task-notification>` |
| `<task-notification>`, a line break, `<summary>` | `</system-reminder>` |
| `<task-notification>`, a line break, `<task-id>` | `or a non-interactive flag if one exists.` |
| `<agent-message from="` | `</agent-message>` |
| `[Cross-session idle notice] ` | `your user's earlier request calls for it.` |
| `[Cross-session delivery notice] ` | a period, all on one line |
| `<task-notification>`, a line break, `<task-type>` (an Artifact's comment) | no mark: the person's, because a person may have written it |

It is posted as `relayed: true`, the flag another session's message has, so every rule that already asks whether the
person prompted takes it: cards, present, rang, nudged, the follow, the counts and the dial's own words still to come.
The turn still starts.

A prompt that only mentions a tag is the person's. The text is tested and never sent.

No other engine's prompt is read: their prompt event has the same name, but only Claude Code writes the tag. The core,
its files and the protocol do not change. An agent in a Harness pane does not change (its turn start still cannot tell).

## Known limit

A relayed turn start also ends the time the person is read as with the agent (as another session's message always has).
A notice delivered in the middle of the person's own turn does so too, though that turn is theirs: the agent's next ring
may then be loud while they sit there. That is a ring too many, never a silent one. Keeping the time would need a way to
tell the two kinds apart in the core's event; left out (harness-pm, 2026-11-30).

## Tests (red first)

- `hookNotify.spec.ts`: a background command's end and a subagent's end post `relayed: true` and nothing of the prompt;
  one that goes on with words after it, one that only mentions the tag, one that opens the tag but never closes it, one
  with another tag, an object and a missing prompt post none; `\r\n` after the tag is taken as `\n` is; another engine's
  posts none; whitespace at either end is allowed.
- `services/devices.spec.ts`: a relayed turn start keeps a proceeding card, sets no present time, keeps what it rang and
  its nudge, does not turn the dial, still starts the turn, and raises no value count. Most of these exist; the gaps are
  filled.
- `e2e/deviceNotify.e2e.ts`: a background command's end keeps a plain card and the person's next prompt closes it; red
  without the hook's change.

## Tasks

- **T1.** The hook and the three specs above. Files: `cli/hook/notify.mjs`, `cli/src/hookNotify.spec.ts`,
  `cli/src/services/devices.spec.ts`, `cli/e2e/deviceNotify.e2e.ts`. Effort: high.
- **T2.** The marks T1 does not have (agent message, hook feedback, idle notice), in `cli/hook/notify.mjs` and
  `cli/src/hookNotify.spec.ts`. After T1: they share both files. Effort: medium.
