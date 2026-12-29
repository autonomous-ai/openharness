# Dial: an agent stopped on its usage quota rings as needs-you, with the reset time (#5343)

Base: `main` at `48d67ef957` (#5331 merged). The leader's go and binding calls are on the issue and in the builder's
notes; this design follows them. The case table in #5343's body is the contract.

## Intent

When Claude Code or Codex stops because the account's usage quota ran out, the dial shows that the agent is stuck and
needs the person, and when the quota resets. Today Codex's stop reaches the dial only as a failed-turn card, and Claude
Code's looks like an ordinary finished turn.

## Goals

- A Needs you row for each agent stopped on its quota, on Pro, Max and every dial that says `needs`. It rings, wakes and
  pins the row under both Notifications settings. No firmware change.
- A dial whose firmware is older than `needs` (round dial before #4711, Pro before #4741) gets the stop as one failed-turn
  card, `turn.error`, whose text is the row's line: it rings under both Notifications settings, as every failed turn does.
- One text for the row: `Usage limit reached · Resets 15:40`, `Opus limit reached · Resets 15:40`, `Out of credits`, or
  `Usage limit reached` alone when no reset time can be read. The time is in the computer's own offset and hour cycle,
  as the dial's clock frame (`cable/dialClock.ts`).
- The next turn start of that agent clears the row: the person typing, Reply on the dial, or Claude Code's own
  auto-resume.
- Reply on the row only where today's voice path already types to that agent. The person's words go as they are, once.
- One recognizer, outside the core, that #5326 imports as it is.

## Non-goals

A transient 429 or "rate limited"; Codex's "Selected model is at capacity"; warnings before the cap; Desktop and the
phone; firmware; resuming at the reset; a grouped ring for several agents; Codex outside a pane; another machine's
agents (the fleet); a menu card (#5326).

## Approaches considered

1. **A notice card** (`cable/notices.ts`, as `harness device notify` makes). It has Reply, ids and the notify limits,
   but a card is closed by its agent and survives turns and restarts (24 h file), its Reply quotes the card to the
   agent, and a card's text is not the agent's list-row status on the Pro. All three are wrong here.
2. **A core fact:** a Claude pane's `StopFailure` text sent by the core to every client. Turned down by the leader:
   no generic core fact for this item.
3. **Chosen: a row of the pane kind in `cable/needs.ts`, fed by the devices.** Codex's quota stop comes from the core's
   existing turn-error card; Claude Code's from the harness-device plugin's `StopFailure` (and `Stop`) hook through the
   devices' own listener. Both reach `Needs.quota(...)`, one row per agent, kind `pane`: its text is the agent's
   list-row status on the Pro and round dial (`pod_model_asks`), and the next turn start clears it.

## Decisions

### D1. The recognizer: `cli/src/cable/quotaStop.ts`

Pure, no daemon state, no import but `cable/dialClock.ts`. `quotaStop(text, now, offsetMin?)` gives
`{ kind, limit?, resets? }` or `null`; `quotaLine(stop, now, clock)` gives the row's text.

- **Anchored:** the trimmed text must *start* with the quota sentence and be at most 400 characters. An agent's answer
  that quotes the sentence mid-text is not a stop. Both apostrophes (`'` and `’`) are read: Codex writes `You’ve`
  (codex-rs `protocol/src/error.rs`), which today's core rule (`you'?ve`) never matched.
- **Kinds:** `session` (`session`, `5-hour`), `weekly`, `model` (Claude's `You've hit your <family> limit` and
  `<family> limit reached`, for a model family alone, and Codex's `usage limit for <name>`), `credits` (`You're out of
  usage credits`, `<family> requires usage credits`, Codex's workspace credits), `usage` (Codex's plain usage limit,
  Claude's `You've hit your limit`), `spend` (Codex's spend cap), `monthly` (a spend limit that says monthly),
  `spend-limit` (one that names no month), `team` (the team's shared budget). Any other Claude name is no stop. A Codex
  `limit` is kept only if it matches `^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$`; otherwise the stop is `usage`.
- **Resets** is an epoch in ms, never text. Parsing (the texts carry no year but Codex's):
  - Claude `resets 3:45pm`, `3pm`, `Mon 12:00am`, `Dec 17 at 3:50pm`, each with an optional `(Area/City)` or `(UTC)`:
    in that zone (Intl), else in the computer's zone. A time alone is its next occurrence (today if not more than a
    minute past), a weekday its next such day, a month and day this year, or next year once this year's has passed.
  - Codex `Try again at 1:36 PM.` (Codex prints a time alone for today) and `try again at Dec 4th, 2026 11:31 AM.`,
    in the computer's zone, as Codex formats in its own local zone. `try again later` has none.
  - An unknown zone, a time more than a minute in the past or more than 31 days ahead: no `resets`.
- **The line:** `Usage limit reached` for session, weekly and usage; `<limit> limit reached` for model; `Out of
  credits` for credits (never a reset); `Spend cap reached`, `Monthly limit reached`, `Spend limit reached` and `Team
  budget reached` for spend, monthly, spend-limit and team. With `resets`: ` · Resets <when>`. `<when>` is the time
  alone within 24 h, weekday and time within 7 days (`Mon 00:00`), else month, day and time (`Dec 21 00:00`); `15:40`
  or `3:40 PM` by the hour cycle. English, as every dial line.
- **No:** `Usage limit reached · wrapping up`, `You've used 85% of your session limit`, `API Error: Rate limit reached`
  (a bare `rate_limit` StopFailure), `Selected model is at capacity…`: none starts with a quota sentence.

The fixtures, one per row of the issue's table plus the verified variants, are in
`cli/src/cable/__fixtures__/quotaStops.ts` (`QUOTA_CASES`), each with its `now`, offset and expected stop and line.
Sources: the issue's table, #5324's real capture (`engines/claude/__fixtures__/usage-limit-menu-2.1.346-80x24.txt`:
`You've hit your weekly limit · resets Dec 17 at 3:50pm (UTC)`), codex-rs `error.rs` format strings and its tests, and
openai/codex#12299. No real account's quota.

### D2. The row: `Needs.quota` in `cli/src/cable/needs.ts`

- One entry per agent in a map of its own (not `panes`, whose question rows a question's close and a new question
  replace). Key: **the devices' agent id**, as `callerOf(engine, sessionId)` in `services/devices.ts` resolves a hooked
  session (the core's agent id for a Harness pane, the outside source's id otherwise), and the core's `agentId` for a
  Codex pane's card. **#5326 uses this key for "the menu card wins":** `needs.quotaClosed(agentId)` when its menu card
  shows for that agent, and no `quotaStopped` while it is up.
- Kind `pane`, id `u` + 8 hex (`QUOTA_ROW_ID = /^u[0-9a-f]{8}$/`), `where` as a pane row's (`harness` or the outside
  agent's place), `takes` while the person is not with the agent.
  > 2026-12-15 (#5489): a quota row takes the screen whoever is with its agent, as every need does.
- The same line again for that agent changes nothing (no ring); another line is a new entry, under a new id, in its
  place: a new card for an agent replaces its old one.
- **Limits:** the row rings only when `Notices.sounds(agentId, line)` says so, the desk's own `NoticeLimits` (one a
  minute per agent, 20 an hour per computer, shared with notices), and only with a dial attached. Past them it is shown
  quiet. Several agents: one row and one ring each; no grouping.
- **Clears:** a pane's `turn_started` card, the agent's deletion, an outside agent's observed `turn-start` or
  `session-end` (`caller` in `port.observed`) or its leaving every list (a crash ends no session), ✕ on a dial
  (`needs.ignore(id, 'pane')`), and a Reply that reached.
- **Not the stopped turn's own start told after it.** The core tells a failed turn as it reads it (`announceTurnAborted`),
  and the recaps in the edge process tell that turn's `turn_started`, working cards and end a round trip later: a turn
  whose start and failure the core read at once (a Codex rollout written in one go) reaches the devices failed first.
  An error card of an agent whose last card was no turn under way marks it (`startsBehind`, `services/devices.ts`): the
  next `turn_started` within `LATE_START_MS` (5 s) is that turn's own and clears nothing, and its working cards until that
  turn's end are dropped, so no dial shows it working again and its failure stays its last turn; at that end its sums
  and start reading go, as a failed turn's do, so a Pro gets no stats for it. Any failed turn, a quota stop's or not.
  Found on Ken's round dial (2026-12-15): Codex's row was told, then closed by its own late start.
  No frame names its turn: the core's error card and the recaps' cards carry the agent and the session alone. So the
  order parts them where it can (a second start is always the next turn's, and the failed turn's own start comes before
  its end), and `LATE_START_MS` bounds the rest. Left: a failed turn whose own start is never told (Cursor's
  `errorIfSilent`, a turn begun before the session attached) leaves the mark standing, and a real next turn started
  within `LATE_START_MS` of the failure is taken for that start: its working cards wait for its end or the window, and a
  quota row stays until the turn after. Parting them exactly needs the turn's identity on the core's error card.

### D3. Codex: the core's error card, read in the devices; the core rule removed

The Codex rule (`CODEX_USAGE_LIMIT`, `TRY_AGAIN_AT`) and its spec case leave `core/cardText.ts`; the core sends Codex's
text with links and trace ids dropped, as for any engine. In `toCable`, an `error` card of this computer's agent (not a
sub-agent's, not `cloud_`) is read by `quotaStop`: on a stop the agent gets its row, and that row is the turn's one
entry on each cable dial that says `needs` (the leader's answer to the plan's question 1): the turn ends there with
`turn.done` alone, no failed-turn card, silent or not, and no failure kept for its drawer. A dial whose firmware is older
than `needs`, which gets no row, is told the failed turn as `turn.error` with the row's line as its text (the card's
`quota`, the line, `CableSession.turnError`'s third argument): it rings, and its failed row in the round dial's drawer
holds that line in place of the window's news of that turn. The Wi-Fi device gets the core's text: the PR shows its card
before and after (today the real `’` text already reaches it unrewritten).

### D3b. The row in place of its turn's card, in either order (review finding 1)

Claude Code runs the plugin's `StopFailure` hook beside Harness's own: an outside agent's turn fails as Harness's hook
tells it (`turn.error`, "The turn failed") and a Harness pane's ends as an ordinary turn (`done`, `summary`), while the
plugin reports the quota, in either order. The row replaces that turn's card: one entry and one ring a stop on each dial.
No card is held or delayed. One bounded match, in `services/devices.ts`: the same agent, its turn's end (an `error` or a
`summary`, not a sub-agent's), within `QUOTA_TURN_MS` (30 s, `cable/needs.ts`) of the row's making, and no turn start
between them, which ends both the row and the card's mark. Both reports come from hooks of one stop, the plugin's within
its 300 ms, and a pane's summary within its token read (2 s) and recap: 30 s is many times that and shorter than any turn
a person could start, run and end meanwhile. State: the time each agent's end was told (`endedAt`) and the agents whose
end the row stands for (`quotaEnds`), at most 64 each; each dial's own record of the end it was told
(`CableSession.endsTold`, 64), all cleared at the agent's next turn.

- **The row first.** The card is marked `quota` with the row's line, as Codex's card the row is read from (D3): one way
  for both engines. It is read as it comes and again as it is told, as a pane's summary may wait behind its done's token
  read (2 s) past the row. A summary so marked is a failed turn's (`failed`), told as one on screen or past a card of its
  turn. A dial that says `needs` ends the turn with `turn.done` (a failure) or a `silent` summary (the tile alone); one
  whose firmware is older is told `turn.error` in the row's line (after a `silent` summary, its tile, for a pane's).
  Nothing goes to that dial at the row: its card is to come, while the agent's turn is under way (`began`, or `ended` for
  a summary after its done).
- **The card first.** The new row calls `CableSession.quotaReplaced` on every dial. One that says `needs` and was told
  that end as news sends `notif.seen` for the agent, which takes the card's news row off the round dial's drawer and the
  Pro's Notices, and where that card rang it marks the row rung (`NeedsDial.rang`), so its frame rings it no second time.
  The Max chimes no turn's end, so the row rings there. One whose firmware is older than `needs` is sent `turn.error` in
  the row's line. Neither older firmware has a silent failed card or a frame that rewrites one row, but both keep one
  drawer row an agent, so that `turn.error` replaces the card's row in place, a failure's or a summary's (round
  `ui_turn_error`, `notice_add` removes the agent's row first; Pro `pod_model_unread_add`). Both coalesce their beep to
  one in 30 s (round `audio_notify_done`, Pro `POD_BEEP_COALESCE_MS`), and the window is 30 s, so where the card beeped
  the `turn.error` does not beep again; it still wakes the screen and shows its toast (round, 8 s; Pro, over another
  agent's room). Where the card did not beep (a `silent` or `list` summary, or a beep coalesced into another agent's),
  the `turn.error` is the stop's one ring. A card its agent holds gets its row back over that `turn.error`
  (`cardBack`), as after any failed turn.
- **No card of that turn** (no turn under way and no end told within 30 s: a report past its window, a stop of a turn the
  devices never heard): the same call, with nothing on a dial that says `needs` but the row, and `turn.error` in the row's
  line on an older one. A repeated report of the same line is the row already open (`same`): nothing more on any dial.
- **The drawer.** No dial keeps that turn's news (`newsKept`) while the stop stands for it (`quotaEnds`). A dial that says
  `needs` keeps no failure (`failedRows`) either: the row stands for both. An older one keeps the failure in the row's
  line (`failedLast`), which `notif.replace` gives its drawer at an attach or a window's list.
- **Where two entries stay:** the Max, card first, after a summary not silent: it takes no `notif.seen` or
  `notif.replace` (max_app.c), so its bell keeps the summary's entry beside the row, which rings once. A Max told a
  `turn.error` first has one entry, as it files none for a failure.

### D4. Claude Code: the harness-device plugin's hook, through the devices' listener

- `plugins/harness-device/hooks/hooks.json` gets a `StopFailure` entry running the same `hooks/stop` script and
  `harness device claude stop`, which reads `hook_event_name`. On `StopFailure` it reads `last_assistant_message`
  (the rendered error text, per the hooks docs), and on `Stop` the same field: a whole-message quota stop. The hook
  runs `quotaStop` itself and sends the listener only `{ type: 'quota', engine, sessionId, kind, limit?, resets? }`,
  never payload text, bounded by `NUDGE_ANSWER_MS`. A `StopFailure` sends no nudge and prints nothing (Claude Code
  ignores its output). A `Stop` still sends its nudge after the quota report: the devices wait for that report.
- Same checks as the Stop hook first (session id, a folder outside the data folder, not headless, the plugin on).
- Windows: the CLI drops only `Stop` from the hooks files (`pluginFilesOn`); `StopFailure` stays, since it runs only on
  an API error.
- The listener's `quota` handler (`services/devicesListener.ts`): 256 bytes, one a second a connection, every field
  checked (`isQuotaStop`), any other key refused. A bad message is refused and counted in the listener's existing
  per-minute line: one log line, never the message.
- Existing installs: the plugin is read in place from the marketplace folder Harness writes, and the folder is written
  again at the first dial pass after each CLI update (`claudeUpdate`). No manifest version bump. A session already
  running keeps the hooks it loaded; the next session has the new hook.
- A session no list holds (no Harness pane, no outside entry) gets no row.

### D5. Reply

- `act: 'v'` when the stop named a session and the agent's route takes a card's words (`NeedsDeps.voice`, the check a
  card uses); otherwise `''`, no Reply.
- The firmware sends `voice.begin` with `replyId` = the row id. `cableSession` takes `QUOTA_ROW_ID` beside
  `NOTICE_CARD_ID`; `replyPin` gives a `ReplyPin` with `quota: true` from `needs.quotaPin(id, agentId)`.
- `ReplySends.voice` sends a quota pin's words **as they are** (no quote) through the same route as a card's: the
  session check, the route's refusal, one claim at a time, and for a Harness pane the core's delivery
  (`PaneDelivery`). On reached or queued the row goes, so a repeat after a reconnect finds no row and types nothing.
- A pane holding a question or menu (`question_open` and the other holds): the core types nothing and the dial shows
  #5331's line (`HELD_LINES`, `Not sent. Answer on the computer.`). No second line is written.

### D5b. A tap on the row

- The round dial opens a `pane` row of a listed agent by `question.read` (`open_question`, `ui_habitat.c`). With no
  question open and a quota row of that agent on a dial that says `needs`, the read answers `ok: false` with the row's
  line as its `error` (`cableSession.ts`, from `needRows`), which the dial shows under the agent's name where a read
  failed, not `No readable question. Check the terminal.` A question open beside the row is read as before: the answer
  path acts on the open question alone (`questionInbox`). The dial keeps 119 bytes of that error (`error[120]`); the longest line, a
  32-character model name with `Resets Dec 28 12:00 PM`, is 72 bytes. The Pro and the Max send no `question.read`.
- The tap is use of the dial and answers no wait (`rowTapped`, `services/devices.ts`): a quota stop is no wait in
  `docs/product-measurement.md`, and its row never marks its agent's open question answered on the dial.

### D6. The e2e probe

`cli/src/e2e/paneProbe.ts`'s `QUOTA_EXHAUSTED` stays: the probe is the grid switch smoke (`runGridSwitchTrace.ts`),
which AGENTS.md lists as unmaintained (change only to remove). Noted in the PR's "Found, not done".

### D7. Measures

One log line a quota stop, fixed words only: `[device] quota · <engine> · <kind> · rang|quiet|same|unlisted`.
And one as its row goes, so a row that left the dials is seen: `[device] quota · closed · turn|ended|deleted|left|replied`
(✕ is `cable: needs.ignore · pane`).

## Left to the builder

- The parsing code within D1's rules and the fixture table's expectations.
- Where the new tests sit in `services/devices.spec.ts` (beside the Needs you rows and `on a Harness pane's card`).
- The README section and the hooks file's comments.
- The real check through the leader: a throwaway home with the plugin from this build, a Codex pane fed a recorded
  usage-limit error, and a Claude Code pane against a stub API answering 429 with a subscription's weekly-limit
  headers, as #5324 captured its fixtures (`engines/claude/__fixtures__/README.md`). Never a real account's quota.

## Found, not done (for the PR)

- With the harness-device plugin removed or off, a Claude Code quota stop does not ring.
- Codex outside a pane, and another machine's agents, do not ring.
- An outside Claude Code session's auto-resume: if it runs no prompt hook, the row stays until the next turn start or
  ✕. To check in the real check.
- The texts the leader added to the table (Codex's `Your workspace is out of credits…` and `You hit your spend cap…`;
  Claude Code's `… requires usage credits`, `<Model> limit reached`, monthly, spend and team budget) are recognized,
  each from a fixture of its real text. A text with no real sample stays out.
- A dial whose firmware is older than `needs` gets one `turn.error` a stop in the row's line, not the row. Card first,
  that `turn.error` follows the card within 30 s: one beep by the firmware's own coalescing, but a second wake and toast.
- `e2e/paneProbe.ts` keeps its own matcher (D6).
