# A cut-off Claude Code question, whole on the dial and in the app, from its AskUserQuestion hook

Issue: #4874. Related: #4872 (a Claude Code dialog taller than its pane reads as a `partial` question view).

## Intent

When a Claude Code AskUserQuestion dialog is taller than its pane, its title scrolls off and Claude Code's fullscreen
renderer keeps no history, so the screen reader sees only part of the dialog. The daemon then knows a question is
open (#4872) but cannot say what it asks, so the dial and the app show nothing and the person must go to the computer.
The PreToolUse hook for AskUserQuestion already runs for every such question and carries the whole question and its
options. This item uses that text for a dialog the screen shows cut off, so the dial and the app show and answer it as
they do a whole one.

## Goals

- A cut-off Claude Code question whose on-screen option rows match its hook's options reaches the devices, the app on
  this computer and the owner's apps over the relay, with the hook's question text and option labels.
- It can be answered from the dial and the app with the same keys as a question read whole.

## Non-goals and anti-goals

- The screen reader still decides that a dialog is open, when it closes, and holds messages for it. The hook never
  opens, closes or announces a question by itself.
- No option descriptions: rows carry labels only, as today.
- Claude Code only. Codex's `request_user_input` (which the same hook script also sees) is another item.
- No widening of `/api/hook/wait`: it keeps refusing any tool input.
- Anti-goal: a question announced with text that is not the dialog on screen, or a key sent to the wrong option.

## Decisions (the PM, 2026-12-08)

1. A dialog with several questions: only the question of the tab on screen is announced, matched by its option labels.
2. A cut-off dialog is matched by number, and then announced and answerable from the dial and the app: every option row
   still on screen (number n, label) equals the hook question's option n; at least 2 rows are on screen; no row on
   screen has a number past the hook question's option count. Answering sends key n as for a whole dialog, also for an
   option scrolled off screen. Otherwise nothing is announced (as today).
7. A label matches when the screen's label equals the hook's, or is its start (a label that wraps shows its first line
   only), both masked for secrets and with whitespace folded. Masking that differs is no match, and nothing is
   announced.
3. A hook question with no matching dialog (denied, answered at once, another dialog) is never announced on its own,
   and is dropped when the turn ends.
4. Labels only, no descriptions.
5. Claude Code only.
6. The opening into the core is the narrowest: one typed shape, every field bounded (questions, options, text length);
   the hook script masks secrets before it sends; every other input stays refused; `npm run test:core`.

## Approaches

- **A (chosen): the hook script shapes, the core's question watcher joins.** `cli/hook/notify.mjs`, a process of its
  own, turns AskUserQuestion's `tool_input` into a bounded, masked list of questions. The core checks it as one typed
  shape and keeps the latest per session. The question watcher, on a `partial` view, uses it when the rows match.
- B: the Claude engine worker joins, given the hook questions beside each capture. The screen protocol in the core
  changes as well, and the worker would hold per-session state it does not hold today.
- C: the devices process joins. The core announces nothing for a partial view, so a new frame would be needed; it would
  fix the dial only (the app gets questions from the core) and answering would stay refused.

## Design of A

**Hook script** (`cli/hook/notify.mjs`). On PreToolUse for `AskUserQuestion` (Claude Code), after the wait post as
today, it posts once more to a new route, `/api/hook/question`, with `{ sessionId, questions }`. Each question is
`{ question, options: string[] }` (labels only; `header` and `multiSelect` too if the announce needs them, decided in
the plan). It masks secrets in every string first, with the same rules the screen path uses
(`paneQuestionMask.ts`), and cuts to the bounds below; a payload past a bound is not sent at all rather than sent cut,
so a cut label can never pose as a whole one. (Builder's call: a second post instead of a field on `/api/hook/wait`.
A hook script of a newer CLI can run against an older daemon during an update; the older daemon refuses any input on
`/api/hook/wait`, which would lose the wait itself. The new route is unknown to it and its 404 costs nothing.)

**Core route** (`hookServer.ts`, a route of the core). Accepts exactly that shape for a registered Claude Code session
and refuses anything else (an unknown field, a wrong type, a bound passed): at most 4 questions, at most 8 options a
question, a question of at most 2,000 UTF-16 units, a label of at most 200. The body limit is the route's own, small
(a few KiB above the bounds), not the hook body's 256 KiB. It keeps the latest list per session in memory, replacing
the previous one; nothing is written to disk.

**Join** (`lib/questionController.ts`). When the screen gives a `partial` view of a Claude Code dialog, the watcher looks
for the session's hook question that matches the view by number (decisions 2 and 7). Found: it announces a whole
question with the hook's question text and the hook's labels for all its options, and answering sends key n for option
n as for a whole view. Not found: as today, nothing is announced and answering is refused. The question's
request id stays derived from the screen, so it is the same on every poll and when an answer is keyed.

**Clearing.** A session's hook questions are dropped when its turn ends, when the session ends, and when a newer
AskUserQuestion hook replaces them.

## Design (docs/feature-design-rules.md)

1. Growth: one in-memory list per Claude Code session, at most 4 x 8 bounded strings; deleted at turn end, session end,
   or replaced by the next hook. Nothing on disk.
2. Concurrency: the core's one event loop; a hook post and a screen poll never interleave inside a step. Latest write
   wins.
3. Read cost: the join reads one list per partial poll (every 1.5 s while a cut dialog is open), at most about 18 KB.
4. Scale: one list per live session; 10x sessions is 10x tiny lists. Bounded by the sessions the core already holds.
5. Compatibility: new hook script, old daemon: the new route 404s, waits still work. Old hook script, new daemon: no
   hook questions, today's behavior. Readers of the announced question (devices, desktop, relay apps) get the same
   `commander_question` shape as for a whole view.
6. Migration and rollback: none; memory only. A rollback drops the route; the hook's post 404s.
7. Audience: the question goes where a whole on-screen question already goes (this computer's devices and app, the
   owner's apps over the relay), no new reader.
8. Identity: the route takes the daemon's existing hook authentication; nothing runs as anyone.
9. Failure: a refused or failed post leaves today's behavior (the dialog held, not announced); the route logs a refusal
   by name with no content. No match: nothing announced, as today.
10. Platforms: macOS, Linux, Windows (the hook script runs everywhere Claude Code runs).

## Tests

- Red first, at the join: a `partial` Claude Code view (built by hand: #4872, which makes the Claude reader produce one,
  is not merged) plus a matching hook question announces a whole question on the devices path with the hook's text; a
  non-matching one (another label at a number, fewer than 2 rows, a row past the hook's count, masking that differs)
  announces nothing; a wrapped label (screen shows its start) matches.
- The route: the one shape accepted; every other input, each bound passed by one, and an unregistered session refused.
  `/api/hook/wait` keeps refusing input (its lock test unchanged).
- The hook script: AskUserQuestion's `tool_input` becomes the masked, bounded shape; a payload past a bound sends
  nothing; other tools send nothing new.
- Clearing at turn end; answering a matched cut dialog sends the screen's key.
- `npm run test:core`.

## Left to the builder

Whether `header` / `multiSelect` travel (only if the announce needs them); where the shared mask rules live so
notify.mjs and the screen path use one; the route's exact name.
