# A prompt Claude Code sends itself is not the person's: design

Platforms: macOS, Linux, Windows (the hook reads one string of its input; nothing differs by platform).

## Problem

When a background command or a subagent ends, Claude Code submits a prompt of its own, and runs the `UserPromptSubmit`
hook for it. `relayedPrompt()` (`cli/hook/notify.mjs`) knows one mark, `<cross-session-message `, so the devices take
that prompt as the person's. On 2026-11-30, 108 of 110 such prompts on one computer were counted so, about half of the
day's 222. A proceeding or plain card closes unseen and counts as answered; the person reads as present for 120 s, so a
real ring is held quiet; what the agent rang and its second look (Part 5) are forgotten; value counts rise; the dial may
turn to that agent.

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

The person's words never shared a prompt with a notice. What the model sees is wrapped (`<system-reminder>`,
`[SYSTEM NOTIFICATION - NOT USER INPUT]`) only after the hook.

## Change

`relayedPrompt()` takes a second mark: a Claude Code `UserPromptSubmit` whose `prompt`, whitespace at its ends aside,
opens `<task-notification>\n<task-id>` and ends `</task-notification>`. It is posted as `relayed: true`, the flag
another session's message has, so every rule that already asks whether the person prompted takes it: cards, present,
rang, nudged, the follow, the counts and the dial's own words still to come. The turn still starts.

A prompt that opens so and goes on with other words after the last `</task-notification>` is the person's, though
Claude Code was not seen to make one. A prompt that only mentions the tag is the person's. The text is tested and never
sent.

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
