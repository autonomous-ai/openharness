# Harness Pro: cable contract with the daemon

The daemon (`cli/src/cable/*`) talks to every device over the same framed JSON cable. The Harness Pro (Pod UI)
and the round dial are two clients of that one daemon. They differ only in what their `hello` says.

**The hello capabilities are the contract.** A capability key in the hello turns on extra daemon output for that
session. A device that names none of them (an older Pro) gets exactly the traffic it gets today: no new field, no
new message, byte-identical frames. The round dial names `appFilter` and `questionTier`, and the others change none of
its frames; its firmware names `needs` (section 2) too since #4711, the Pro's since #4741, and the Max's always.
Firmware older than that does not. A daemon that predates a capability simply ignores the key, and the Pro must still work with empty
bodies (plan, Review Focus 1).

Sources: branch `dev/firmware-pro` at 0c73edf72 (read-only), merge base with main `59ce00535`; main at
`10c9e7420`. Firmware side: `SRC/main/cable_client.c`, `ui/habitat/ui_habitat.c`,
`ui/habitat/pro_player_library.h` (`SRC` = `devices/harness-device/firmware` in the read-only worktree).

## 1. Pro hello (owner decision 7)

Full key list, in the order the Pro sends it:

| Key | Value | Meaning |
|---|---|---|
| `fw` | firmware version string | existing |
| `product` | `CABLE_PRODUCT` | existing; the daemon releases the port if it does not match |
| `proto` | number | existing |
| `hw` | board name | existing, informational |
| `board` | `"pro"` or `"max"` | names the client kind |
| `swarms` | `"members-v1"` | capability |
| `recap` | `"long-v1"` | capability |
| `activity` | `"steps-v1"` | capability |
| `stats` | `"turn-v1"` | capability |
| `player` | `"library-v1"` | capability |
| `ota` | `"v1"` | capability: the Pro takes firmware offers |
| `appFilter` | `"v1"` | capability |
| `questionTier` | `"v1"` | capability |
| `appCards` | `"v1"` | capability |
| `mac` | `aa:bb:...` | existing |
| `settings` | object | existing: brightness, character, face, voiceLang, muted, quiet, straightTitle, focusFace, scrollReversed, round |
| `needs` | `"v1"` | capability |
| `needsPick` | `"v1"` | capability, beside `needs`: the dial picks a row of Claude Code's usage-limit menu (#5326, section 2) |
| `needsAge` | `"v1"` | capability, beside `needs`: a row's `ageS` may pass a day (below); the Pro shows how long ago each row asked (#5735, section 2); the Max takes the longer ages and shows none |
| `needsRows` | `"v1"` | capability, beside `needs`: the dial keeps 20 rows and takes a list in several frames (#5826, section 2). A dial without it is sent 8, in one frame |
| `clock` | `"v1"` | capability: the Pro, for its rest screen (#5465); the Max takes it and ignores it; a round dial shows it at rest (#6433), and one from before #6330 dates its pets by it |
| `wake` | `"v1"` | capability: the Pro (#5553) and the round dial (#6433) light a dark glass quietly; the Max takes it and ignores it |
| `glass` | `"v1"` | capability: the Pro takes `sleep`, and goes dark only after the computer's `sleep`, the button's hold or the locked minute (#5553); the round dial takes `sleep` too, by its own rules (#6433, below); the Max takes it and ignores it |

Dropped from the branch's hello: `speech` (`pcm16-v1`). The Pro does not take speech output.

A Harness Max builds the same hello, with `board: "max"`: it has `clock`, `wake` and `glass` as the Pro does.

Gone: `voiceStream` (`"v1"`, #5666). The daemon streams every cable dial's Talk turn and card Reply, with no board or
hello condition (#5916), and reads the field no more. Pro firmware from before #5916 still sends it.

The daemon answers `appFilter`, `questionTier` and `appCards` (section 2). The Pro firmware that sends them is
item B of the parity split (`docs/plans/2026-11-20-pro-parity-split.md`); until it lands, the Pro sends none of the three.

A capability is a positive string match; any other value (absent, wrong string, wrong type) means "off".
Capabilities are per session: they reset on a new port and on close, like the branch's `playerCapable`.

## 2. Capability table

| Capability | Turns on | JSON shape and limits |
|---|---|---|
| `swarms: "members-v1"` | `agentIds` and `members` on each `swarms` item | `{t:"swarms", selected, items:[{id, name, agents, panes, agentIds?:string[], members?:[{id, name, engine, machine, online:bool}]}], tiles:[{x1,y1,x2,y2,a}]}`. One frame, hard cap `CABLE_MAX_PAYLOAD` = 8192 B; the daemon budgets 8192 - 256 B. Shrink order when too big: ids + members for all tabs, then ids for all tabs, then ids for all tabs without tiles, then ids for the selected tab only, then none; then fewer tabs. No window sends an empty list, which is not a trim. Firmware caps: 24 tabs (`SWARMS_MAX`), 24 ids per tab (`SWARM_MEMBERS_MAX`), id < 48 B (`ID_MAX`). `members` only names ids that are in `agentIds`; it covers ids the roster and library cannot name (an offline machine's agent). `online` is false only when the daemon knows that machine is `offline`; absent or unknown reads as online. A ring goes to such a device whole, never in two steps, and its `agent.open` with no row `id`, and with no reason or `reason: "swipe"`, of an agent in the list it holds, is recorded as its move. One with a row `id` is a tap on that row: not recorded as a swipe; an agent in another app is still brought forward by its open. |
| `recap: "long-v1"` | `full` on `summary` (live and `restore:true`) | `{t:"summary", agentId, recap, text, full?:string, restore?:true, ...}`. `full` is the whole answer's prose: markdown stripped, whitespace collapsed, at most **1200 chars**, at most **3600 UTF-8 bytes**, cut on a word boundary with `…`. Omitted (not empty) when the answer has no text. Firmware recap buffer is 2048 B. `recap` and `text` are unchanged. |
| `activity: "steps-v1"` | `step`, `action`, `elapsedSeconds` on `turn.activity` | `{t:"turn.activity", agentId, text, action?:string, elapsedSeconds?:int, step?:string}`. `step`: one tool card as `"Tool · arg"` (a path argument keeps its last segment), at most **120 chars**, sent as `{text:"", step}` the moment the tool starts; the firmware cuts at 400. `action`: latest assistant-written progress paragraph, whitespace collapsed, at most **188 bytes** (firmware keeps 192 B). `elapsedSeconds`: integer **0..2592000**, parsed from the engine footer (`1h 2m 3s`); anything else is omitted. `action` also rides on the first `turn.activity` right after `turn.started`. |
| `player: "library-v1"` | feature `player.library` in `welcome.features`; the `player.library.get` request and the `player.library` reply | Request (device to host): `{t:"player.library.get", offset:int 0..1000000, request:int 0..4294967295}`; anything else is ignored. Reply: `{t:"player.library", request, offset, total, machines, rows:[...]}`. `rows` has at most **6** (page size); `offset` is clamped to `max(0, total-6)`; the page is never re-sorted (desktop order). Row: `{id, machineId, name, engine, status, ageSeconds}`; `id`, `machineId` non-empty and < 48 B; `name` <= 95 B, `engine` <= 15 B (control chars to spaces, UTF-8 safe); `status` one of `idle working question finished failed paused offline`; `ageSeconds` is -1 (unknown) or 0..315360000. The firmware rejects the whole page if `count != min(6, total - offset)`. `request` echoes the latest request; a reply for an older request is dropped. Resent at most every 10 s unless the page changed. |
| `appFilter: "v1"` | the `apps` frame; `app.pick`; feature `apps.switch` in `welcome.features` (when the host can pick an app); the shown app's ring | `apps` (daemon to device): `{t:"apps", shown, apps:[{id, name, count, waiting, working?}]}`. At most **16** rows; on an app's ring the shown app is always among them, and on the window's tab `shown` is `"harness"` and the rows are the other apps (to an `appCards` device, after a `harness` row: below). Sent before the ring it names. `waiting` is the Pro's "asking". `app.pick` (device to daemon): `{t:"app.pick", app}`; an `app` of 1-16 characters, anything else is ignored. With no window, or with a window while the view is an app's ring, the list is the shown app's ring and its `agents.end` says `tab: ""` and `view: "machine"`; otherwise the list is the window's tab. One app filter per computer, shared by every dial on it: a pick on one dial turns the ring on all of them. |
| `questionTier: "v1"` | `tier` on a question told again; feature `question.tier` in `welcome.features` | A question the daemon tells again is sent with `tier: "list"`: a silent Notices row, no beep, wake or toast. A first `question` carries no `tier` (read it as `alert`). |
| `appCards: "v1"` | `working` on each `apps` row; on the window's tab, a `harness` row first | `working`: integer **0..count**, the app's agents mid-turn. On the window's tab the rows start with `{id:"harness", name:"Harness", count, waiting, working}`: the window's agents, every tab's once each, any machine's, `waiting` and `working` by their last cards; no such row when the window lists no agent; the other apps after it, at most 15. A change of `working` alone pushes `apps`: at most once a second while the list is an app's ring (the machine list's gap), at once on the window's tab. No welcome feature: an older daemon sends no `working`, which reads as 0. A device that does not say `appCards` gets today's `apps` frame byte for byte. |
| `needs: "v1"` | the `needs` frame, `agent.open.id`; feature `needs` in `welcome.features` | Below. |
| `needsAge: "v1"` | beside `needs: "v1"`, each `needs` row's real `ageS` | `ageS` 0..8553600 (99 days), where any other dial is told 0..86400. Any other value, or none, keeps today's frame byte for byte. No welcome feature. The widest frame, every age at seven digits, stays within 7,936 B (#5735). |
| `needsRows: "v1"` | beside `needs: "v1"`, up to 20 `needs` rows, 8 a frame | `list`, `offset` and `more` on a list of more than 8 rows (section 2). An older daemon ignores it and sends 8 |
| `clock: "v1"` | the `clock` frame | `{t:"clock", epochS, offsetMin, h24}`. Below. No welcome feature. |
| `wake: "v1"` | the `wake` frame | `{t:"wake"}`, no fields, no reply. Below. No welcome feature. |
| `glass: "v1"` | the `sleep` frame | `{t:"sleep"}`, no fields, no reply. Below. No welcome feature. |

**`needs: "v1"`** (docs/plans/2026-11-30-notice-reply-design.md; the round dial's firmware since #4711). The Pro says it too
(docs/plans/2026-12-03-pro-notice-design.md): each row is a page of its own over the screen, with Clarify and Reply, and
an `asks` row in Notices. The Pro has no bell, so `once` changes nothing on it. Every
notice card, wait and pane question of this computer, a cloud agent's excepted, and each agent's stop on its usage quota
(#5343: `Usage limit reached · Resets 15:40`, `kind: "pane"`, until its agent's next turn starts; that turn ends on this
dial with `turn.done` in place of `turn.error` and a `silent` summary in place of one that rings or lists; a card of
that turn told first, within 30 s, is taken off by `notif.seen`, and the row does not ring where it rang. A dial whose
firmware is older than `needs` gets no row: it is told the stop as one `turn.error` whose `message` is the row's line,
which rings under both Notifications settings and is its drawer's failed row; a card of that turn told first, within
30 s, is followed by that `turn.error`, which takes its drawer row's place, within the 30 s its beep is coalesced in),
each dialog an engine in a Harness pane waits on the person in (#5479: Harness's own line for it, such as `Choose a
Claude account`, `kind: "pane"`, `act: ""`; no `question` frame goes to any dial for it, and a `question.read` of its
agent answers that line as its `error`), and each turn of Claude Code or Codex whose engine died mid-turn with no end,
in a Harness pane or outside one (#5545: `Stopped mid-turn`, `kind: "pane"`, `act: ""`, its `agentId` the shell its
pane left or the outside agent, its `where` the app it ran in; it rings once within the notify limits and stays, its
agent gone, until a tap on it opens that place, a ✕ clears it, or that place closes or runs an engine again; a
`question.read` of its agent answers that line as its `error`; a dial whose firmware is older than `needs` gets no row:
when the row rings it is told one `turn.error` whose `message` is that line, for the agent that stopped, and its tap on
that agent opens the shell a pane's stop left) is a row of its own in one frame, `needs`,
daemon to dial. It is the whole list, replaced on arrival: sent at attach after the drawer, as the answer to an
`agents.list` ends, and when a row changes or rings (what no event tells is read each second); a change of `ageS` alone
sends none. The dials are shown the 20 newest rows (Diego, 2026-12-21, #5826): an older one is dropped from the dials alone
and stays dropped as others go, until it is new again or its agent asks again in it; after a restart of the daemon an old
one may come back, quiet, where there is room. Its agent still waits, and the account's other computers are still told it. The rows that words took (the one a Voice answered, all of that agent's for plain words) are gone before that
voice's `voice.transcript`, or that draft's `draft.state`. A press of a card that is refused (no card to pin, a `clarify`
the daemon looked at) is answered after the list, in case the frame that took the card was lost. The dial takes the frame
only once its welcome lists `needs`. A Pro that says it gets at most 15 names in all (`needsText`, `needsIgnore` and
`ask` among them), depending on the host, under the 16 its firmware reads.

| Field | Type | Limit | Meaning |
|---|---|---|---|
| `t` | `"needs"` | | |
| `total` | int | 0..20 | the rows this dial is sent, all frames together (#5826). An older daemon counts every row it has, to 999 |
| `items` | array | 8 a frame | of 8 rows, or 20 for a dial that says `needsRows: "v1"` (#5826): those that ring, then each agent's newest, then the newest, sent newest first (Diego, 2026-12-03); the limits below keep the frame within 7,936 B |
| `list`, `offset`, `more` | int 1..999, int, `true` | | only on a list of more than 8 rows, sent 8 a frame: the list's number, the place of the frame's first row, and `more` on all but the last. The dial takes the list when the last lands. With a frame lost it keeps the rows it has: the Pro and the Max then ask by `resync`, and the round dial waits for the next list |
| `.id` | string | 1..15 B | a card: its 8 hex digits; a wait: `w` and 8 hex; a pane question: `q` and 8 hex; a quota stop: `u` and 8 hex; a pane dialog: `d` and 8 hex; a stopped turn: `s` and 8 hex |
| `.agentId` | string | 1..47 B | a row whose `id` or `agentId` the dial cannot keep whole, or with no text, is not sent |
| `.name`, `.machine` | string | 39 B | |
| `.engine` | string | 11 B | |
| `.text` | string | 1..239 B | a card's own line, never with `(1/m)` |
| `.ageS` | int | 0..86400, or 0..8553600 to a dial that says `needsAge` | at the send, from when the row was first seen. Across a restart of the daemon a card keeps its first time by its own file, and a pane question or dialog (by its request) and a quota stop (by its line) keep theirs when told again within 2 minutes of the first dial's attach (#5735). A wait and a stopped turn read as new after a restart, as does any row open past 7 days. A dial drops a row past its limit whole. The Pro keeps the age a row's id first came with and counts on from there on its own clock |
| `.kind` | `"card"`, `"wait"`, `"pane"` | | |
| `.act` | `""`, `"v"`, `"vc"`, `"m"` | | `v`: Voice answers it; `c`: Clarify too (below); `m`: Claude Code's usage-limit menu, a pane row whose `opts` are picked, then sent (`needs.pick`, below). The dial ignores a letter it does not know. `""` on a wait, a pane question, a proceeding card, a card in a Harness pane, one with no session, and where no route takes words. A quota stop has `v` where its agent's route takes a card's words, never `c` |
| `.opts` | array or absent | 3 | on an `m` row alone, which only a dial that says `needsPick: "v1"` is sent: `[{key, label}]`, `key` `"stop"`, `"wait"` or `"upgrade"`, `label` at most 41 B (`Stop and wait`, `Wait, then continue at Dec 17 12:50 PM`, and for the menu's rows after its first two what the one row says, short: `Upgrade`, `Use credits`, `Add funds`, else `Other choices`, for another row or two or more). `upgrade` is the key of that last choice whatever it says, the one a released dial knows; a menu of two rows has none. A dial that does not know it ignores it |
| `.where` | string | 23 B | the app it is answered in; `""` on a proceeding card |
| `.ring` | `true` or absent | | in one frame, each time the row became new after this dial's greeting. An `agents.list` counts as a greeting anew, but for one that comes while the dial's greeting is still being answered. A pane question first heard within 5 s of the first dial's attach (the daemon tells a dial that attaches what is still asked), and a wait that came with no such dial there, are not new. |
| `.take` | `true` or absent | | while it may take the screen: new as `.ring` says, and its agent not going on without the person. A waiting or plain card (D1), a wait, a pane question, a pane dialog, a quota stop and a stopped turn take it whoever is with their agent (#5489), a proceeding card never. Once it left the list it has none until it is new again, its `take` said before or not. The dial opens an id once |
| `.once` | integer or absent | 0..999999999999 | a waiting or plain card a Harness pane holds, where only `--done` closes a waiting one today. 0: never new; else the stamp of its last newness (the daemon's monotonic ms of it, whole, + 1), on every frame of the row, so a lost `ring` loses nothing; the dial reads any other value as none. The dial counts it on its bell until a person saw its page, and again once the stamp differs from the one it kept then; it stays on the list. Absent on every other row. A dial that does not know it ignores it |

Such a dial gets no `question` frame and no drawer row of a card or a wait, so its drawer keeps that agent's news. A pane
question keeps its frame. A question an agent queued while it works that follows its open queued question in the same
turn (#5520) keeps the row's `id`, with its own line, and does not ring again. Every dial, `needs` or not, gets a
`question.close` of the first's id, and no `question` frame of the next: it is held, never asked, read when its row is
opened.

**`agent.open.id`** (dial to daemon, optional, at most 15 B; a longer one is none): the row tapped, as an agent may have
several. The round dial puts a tapped row's agent on its face (#4764), so with no `reason` the daemon records that agent
as the one it shows when the ring it holds lists it, and the next list's focus keeps it there; a Pro's tap moves nothing.

**`agent.open.reason: "swipe"`** (dial to daemon, optional): the person swiped sideways to this agent on its Agent or
Recap screen; never with a row `id` (the Pro sends none). A frame with `swipe` and a row `id` is a tap on that row: the
row wins. The daemon opens the agent and records the move, and counts no tap: no dial use beyond the move's, no wait
answered on the dial, no `dial_open_*`, no unlisted card ended. An agent of another app it does not open: as on the
round dial's `focus`, it is marked seen at once and its pane is shown in its app after a 400 ms rest on it, the app left
where it is (on tmux's or herdr's page the rest brings it), also when the list the daemon sent last lacks it. The
window's `dial_open` carries no reason for a swipe. With no window open it starts no Desktop: swiping past an agent is
only looking at it. A swipe onto a Harness agent of this computer takes over a Desktop start a tap made, uncounted: the
window that comes opens the swiped agent. An older daemon reads it as a tap; `reason: "question"` keeps its meaning; any
other value reads as a tap.

**`voice.begin.replyId`** (dial to daemon): the card this voice answers, 8 hex digits, with `agentId` and no other purpose
of a voice. The daemon pins the card then: the words go, with its whole text quoted (else its line), to the session that rang alone, and the
card goes once their route said they reached it, no other of that agent's with it. With no card to pin, no audio is kept
and `voice.end` is answered with `voice.error`: `Answered elsewhere.` (none open to answer), `Still sending.` (an answer
to it is on its way) or `Not sent. Try again.` (malformed). At the send, another session there is `Not sent. Its session
changed.`; the card stays, as at every refused send. A quota stop's row (`u` and 8 hex) is pinned the same way, but
nothing was asked, so the words go as they are, unquoted; its row goes once they reached the agent, and a pane holding a
question or a menu types nothing and answers `Not sent. Answer on the computer.`, the row kept.

**`needs.text`: a card's whole text** (docs/plans/2026-12-02-notice-long-design.md). `welcome.features` lists
`needsText` only beside `needs` (at most 15 names in all to a Pro, depending on the host). The dial then asks, by
row id, for the whole text of the page on the glass and of the next page, and draws the row's `text` until it lands.

| Message | Field | Type | Limit | Meaning |
|---|---|---|---|---|
| `needs.text` (dial to daemon) | `id` | string | 1..15 B | a `kind: "card"` row of the last `needs` frame |
| `needs.text` (daemon to dial) | `id` | string | 1..15 B | as asked |
| | `text` | string | 1..956 B | the card's whole text, else its line, cleaned as the row's `text` |

Every card of the session's last `needs` frame is answered, a short one with its line, so the dial asks no more. An id
that is no card of that frame gets nothing, and the log says `cable: needs.text · unknown`. At most 4 asks a second a
session, an unknown id counting; a faster one is dropped, with `cable: needs.text · fast`. Each of those log lines comes
at most once a second and carries no id or text. An ask is not use of the dial. A dial whose welcome has no `needsText`
asks nothing and draws the line.

**`needs.ignore`: the Pro's Dismiss clears a row everywhere** (docs/plans/2026-12-11-pro-needs-ignore-design.md, #5179;
a ✕ until #5603).
The person knows, and wants the row gone without sending the agent anything.

| | |
|---|---|
| Feature | `needsIgnore` in `welcome.features`, beside `needs` and `needsText` (15 names at most to a Pro) |
| Message | `needs.ignore` (dial to daemon): `{t:"needs.ignore", id}`, `id` 1..15 B, a row of the last `needs` frame sent to that dial |
| Answer | that dial's `needs` list, at once, whether the press was taken or refused as unknown (as a refused `clarify` is answered), so a lost frame or a refused press never leaves the Pro without the row. A press refused as too fast gets no answer of its own: the presses refused in a second are answered with one list as it ends |

A card ends `ignored`, as a `--done` ends it: it leaves the store and every dial, and the agent's `--list` no longer
has it. A wait, a pane question or a pane dialog is hidden from every dial's `needs` until its prompt is over; a new prompt shows
again, even with the same text. A quota stop's row goes for good, and the agent's next stop is a row again; a stopped
turn's row goes for good too. The
prompt stays live in its app or pane, and so does its `question` frame: a round
dial keeps a wait's or a pane question's, a Pro or a Max shows a wait only as its row, and a pane question's frame stays
where it is shown. Nothing reaches the agent: no input, no keys, no turn, no message. Once only: an id already gone or
hidden changes nothing and counts nothing. The daemon takes it only from a dial that said `needs`. At most 4 a second
a session; a faster one is dropped. The log says `cable: needs.ignore · card`, `wait`, `pane`, `unknown` or `fast`,
each at most once a second, with no id. A press taken, or refused as unknown, is answered with the list at once; the
presses dropped as too fast in a second get one list as it ends, so a dial that loops is sent at most about 5 lists a
second. An older daemon names no `needsIgnore`, and the Pro's Dismiss sets aside, as before.

**`needs.pick`: Send on Claude Code's usage-limit menu** (#5326). Claude Code draws "What do you want to do?" as a turn
ends on a usage limit. To a dial that picks, its row is a pane row with `act: "m"`, the quota stop's line as its `text`,
and three `opts`, and that agent's quota stop's row, there before it or made while it is up, is not sent: the menu's is
its one card, until the agent's next turn ends the stop. A menu that takes the place of a quota stop's row is that stop:
it has no `ring` on a dial that rang the row, and rings once on any other. A dial that does not pick, a Pro or Max on
firmware before #5326's, is sent no menu row: it keeps the quota stop's row, its text, act and ring, as before the menu.
The Pro and the Max say `needsPick: "v1"`: they draw the choices on the card, a tap picks one and sends nothing, Send
sends it and reads Sending until the next list, and one Send at a time goes out.

| | |
|---|---|
| Capability | `needsPick: "v1"` in the dial's `hello`, beside `needs: "v1"` (section 1): the dial draws an `m` row's `opts` and sends `needs.pick`. Any other value, or none, is a dial that does not pick. No welcome feature: a daemon that sends an `m` row takes the pick |
| Message | `needs.pick` (dial to daemon): `{t:"needs.pick", id, key}`, `id` a pane row of the last `needs` frame sent to that dial, `key` one of its `opts` |
| Answer | that dial's `needs` list, at once, taken or refused, as `needs.ignore`'s; the row's `text` says what came of it in a later list |

- `upgrade` sends nothing and spends nothing: Harness never picks a row after the menu's first two (#6018). The row's
  `text` becomes `Choose on your computer.`, and `stop` or `wait` may still be sent.
- `stop` and `wait` answer the menu in its pane, through the core, which reads the pane again and types the row only
  while the menu is as read. Typed, the row goes when the menu closes. Refused (the menu closed or changed), nothing is
  typed, and the row's `text` becomes `Not sent: the menu closed on your computer.`
- One pick a row: a second `stop` or `wait`, from any dial, while one is on its way or after it came back, is refused.
- From a dial that does not say `needsPick: "v1"`, a `needs.pick` is refused, logged `unknown`, and reaches nothing.
- At most 4 a second a session, apart from `needs.ignore`'s; past them as `needs.ignore`'s. The log says
  `cable: needs.pick · stop`, `wait`, `upgrade`, `unknown` or `fast`, at most once a second each, with no id.

An older daemon reads no `needsPick` and sends no `m` row: a dial that picks shows the quota stop's row there, as today.

**`clarify` and `clarify.result`: on, for Claude Code.** Clarify asks a card's agent to ask its question again, in full,
in its own app. One constant in the daemon's code turns it on (`cli/src/cable/noticeRules.ts`), so a release can turn it
off again; no setting, message or file changes it. Off, a well-formed `clarify` gets `ok: false`, `Not sent. Try
again.`, and nothing is sent, claimed, closed or counted, and no row's `act` holds `c`.

| Message | Field | Type | Limit | Meaning |
|---|---|---|---|---|
| `clarify` (dial to daemon) | `id` | string | 8 hex digits | the card |
| | `requestId` | string | 1..23 B | the dial's own, one a press; a frame without one, or with a longer one, gets no answer |
| `clarify.result` (daemon to dial) | `id` | string | 0..15 B | as asked, cut to what the dial can keep |
| | `requestId` | string | 1..23 B | as asked |
| | `ok` | bool | | `true`: it reached the agent |
| | `message` | string | 1..119 B | beside `ok: false`; absent beside `true` |

A request id sent again gets the first one's result and presses nothing, among the last 16. A malformed `id`, or a press
within 1 s of the last, is `Not sent. Try again.`.

What the daemon does with it on:

- **The button.** `act` is `vc` for Claude Code alone, outside a Harness pane, where its own hooks and Harness's plugin
  were heard since the devices started and its route keeps the send among that agent's starts: elsewhere Clarify's turn
  could not be told from another.
- **The send.** A fixed text goes to the session that rang: ask that question again here, in full; this is no answer, so
  choose, start and change nothing; do not ring this turn. It goes at once, in any state: pressed while the agent works,
  it is queued behind that turn as words typed in its chat are.
- **The order.** Once its route says it reached, that card goes, no other; the `needs` without it comes first, then
  `clarify.result`, then the daemon opens the agent in its app, as a tap does, but counts no tap and moves no dial. A slow
  app holds no dial, and an open that fails changes nothing. A request sent again opens nothing again.
- **The dial** goes to the row's agent's face, whatever other rows wait behind the bell (Diego, 2026-12-03); an agent
  off its roster leaves the next page, else the view the screen came from. The list took the row before the answer, so
  it keeps that agent beside the request. Another page on the glass, a touch or a move since the list took the row, or
  an answer after 80 s: it stays where it is.
- **Refused,** the card stays: `Still sending.` (an answer to it is on its way), `Answered elsewhere.` (no card that takes
  it), `<name> is busy. Say it when it is done.` (typed into a terminal while it works), `Not sent. Its session
  changed.`, `Not sent. Try again.` (its row has no button for it), or the route's own words. A send that failed part-way
  is `Could not send. Check the terminal before trying again.`
- **The quiet turn.** The turn those words start rings no dial, where they went to an agent at rest: 2 s after its last
  stop or change, its record idle. Sent while it works, its turn rings as any. A `harness device notify` in it, to its
  first Stop, is answered `not needed`: no card, no row, nothing of the limits. Its end is `turn.done` and a `silent` `summary`; failed,
  `turn.error`, as any failed turn. A wait in it has its row, without `ring` or `take`, and a dial that does
  not say `needs` is not asked. Its other cards do not ring by it, and it gets no second look.
- **On doubt it rings.** Nothing is held for a start that is not surely Clarify's, and such a start is nobody being there.
  The quiet ends at any next start, once a prompt in it is over, as the session ends, after 10 minutes and at a restart.
  From its first Stop, or the report of it, notices and prompts ring; its end and that report stay silent unless a
  subagent's start, a further Stop, a failure or a yes says that the turn went on. A notice sent while it waits on a
  prompt rings as that closes. Another agent, and a session a Harness pane holds, ring as ever.

**`ask` and `ask.done`: the pet's two asks** (#5643). Two questions the person asks an agent every day, a hold on its
pet away on the Pro: **Status** (a checklist: where its tasks stand) and **Needs me** (a raised hand: what waits on the
person). The Pro sends only which one; the words the agent gets are the daemon's, so they change with no firmware
update.

| | |
|---|---|
| Feature | `ask` in `welcome.features`, beside `resync`, to a Pro or a Max (`board: "pro"` or `"max"`); 15 names at most to a Pro. A welcome without it (an older daemon) turns the hold off: a hold on the pet is then a press like any other |
| Message | `ask` (dial to daemon): `{t:"ask", agentId, ask}`, no other field. `agentId` an agent of the list the daemon last sent that dial, `ask` `"status"` or `"needs"` |
| Answer | `ask.done` (daemon to dial): `{t:"ask.done", agentId, ask, ok}`, `agentId` and `ask` as asked, `ok` a bool: `true`, the agent was sent its words |

The daemon answers every ask it takes, with `ok: false` for an agent not in the list it last sent that dial, a second
ask for the same agent within 5 s, or a send the host refused or that threw. It answers nothing for an ask before the
welcome, from a dial whose welcome did not name `ask`, or for a malformed frame, such as an `agentId` over 64 B.

On the Pro (`app/pod_glue.c`, `pod_ui_asks_on`):

- **The hold.** A finger that comes down on the pet and stays within 24 px of where it came down for 1 s
  (`POD_ASK_HOLD_MS`) opens the two: on the agent's room, resting or working, fanned above the pet as its thought; on
  its Recap, beside the small pet in its name's place. That contact records nothing and does nothing more. A quick tap
  on the pet talks, as a tap anywhere in the room; a press anywhere else records as ever; a swipe or a drag that starts
  on the pet swipes or scrolls as ever. No hold where a tap would record nothing: on an agent that asks (its question
  waits on the person), whose machine is offline or whose app takes no voice (its tap says where to see it), nor on one
  the voice gate refuses (a terminal pane, a computer to link). None while the update, a Needs you card, Talk or the
  rest screen is up, nor with the link down, nor while the last ask waits for its answer (one at a time), nor while a
  voice is out, recording or sent and waiting for its result, its screen gone or not.
- **Open.** They stay open after the lift. A tap on one sends its `ask` for the agent on the glass, the button pressed
  while the finger is on it; a finger that slides off it before the lift sends nothing, and they stay open. A tap
  anywhere else closes them and does nothing more, as does one that lands as they close; so do 5 s with no finger on
  the glass (`POD_ASK_IDLE_MS`), another screen or agent, that agent coming to ask, its machine going offline, its app
  taking no voice or the voice gate refusing it, a card, the update, the rest screen, the link going down, the glass
  going dark and a welcome without `ask`.
- **Sent.** Talk's sending screen shows at once (the pet posting a letter), as a voice's send, until the agent's turn
  begins or 30 s pass. `ok: true`: the agent shows Working until its turn speaks, as a voice the daemon took.
  `ok: false`, no answer within 10 s (`POD_ASK_ANSWER_MS`), or an `ask` the link could not take: the ask's own sending
  screen goes back to the screen it came from, and `Not sent` shows; when the person has moved on to a voice (Talk or
  a card's Reply, recording or sending), nothing shows over it, only the count and the log say so: a bare `Not sent`
  would read as the voice's. No voice is out while the ask's sending screen is up, so no voice's result or notice is
  over it. The link going down forgets the ask: Home, and no `Not sent`, counted as failed. An answer to another
  agent or ask, or a second one, changes nothing; one that is not whole (an `agentId` empty or of 48 B or more, another
  `ask`, an `ok` that is not a bool) is dropped as malformed.
- **Counted** on the glass line, since boot, with no id: `asks=status:N,needs:N,failed:N,closed:N`, the asks the cable
  took by kind, those that failed and the times the two closed with none sent. `failed` counts every ask that did not
  reach the agent, a send the link refused too, which is in neither `status` nor `needs`: `ok: false`, the link refusing
  the send, no answer within 10 s, the link going down while it waits. Each failure also logs one warning, with no id:
  `ask: failed (refused)`, `(not sent)`, `(no answer)` or `(link)`.

The Max takes the feature and sends no `ask`: it draws no pet to hold.

**`clock: "v1"`: the computer's wall clock** (#4962). The daemon sends it to a device whose hello says `clock`: at
session up, every 600 s, and when the offset changes. The Pro's rest screen shows it (#5465): no time or date before
the first frame. The Max takes it and ignores it. The round dial shows it at rest (#6433) and checks it as the Pro does;
one from before #6330 asks for it too, for its pets, and is still sent it.

| Field | Type | Limit | Meaning |
|---|---|---|---|
| `t` | `"clock"` | | |
| `epochS` | int | 0..4294967295 | UTC seconds |
| `offsetMin` | int | -720..840 | minutes east of UTC, `-new Date().getTimezoneOffset()`; local time is `epochS + offsetMin × 60` |
| `h24` | bool | | the computer shows 24-hour time; the Pro checks it and keeps none, as its rest screen always shows 24-hour time |

The Pro takes the frame whole or not at all: a field missing, of another type, not whole or out of its range drops it,
and the last clock stays. The info line names the first field that failed: `clock dropped: <epochS|offsetMin|h24>`.

A `clock` frame the guard or the parser refuses keeps the last clock too; the warning says
`frame refused by the guard: <clock|other>, <reason>, <n> B` or `frame did not parse: <clock|other>, <n> B`, with no
name, id or text. A link loss keeps the clock; a reboot clears it.

**`wake: "v1"` and `glass: "v1"`: the computer unlocked and locked** (#5553). The daemon sends `{t:"wake"}` and
`{t:"sleep"}` only to a device whose hello says both `wake: "v1"` and `glass: "v1"`: `wake` when the person is back at
the computer, `sleep` when it locks; a repeat of the last of the two is dropped, however long after. At each session
start (a greeting, or a session started again with its port open) the daemon sends that device the computer's last word, `sleep`
or `wake`; the repeat filter does not apply to that replay. In a session only: before the welcome either is counted
as an unknown frame. Neither beeps.

- `wake`: a dark glass lights, to the Needs you card that is up, else the first that waits, else the rest screen; a lit
  glass stays as it is, with no count.
- `sleep`: a lit glass goes dark, as the button's hold darkens it; a dark one stays dark. An update being written keeps
  the glass lit. So does a voice under way (Talk or a card's Reply opening its recording, recording, or its send
  awaiting the reply): dark with the mic on, the next tap would be swallowed as the wake tap. That `sleep` is counted as
  deferred and the lock stands: the glass goes dark 1 min after the voice ends.

The glass (Diego, 2026-12-16): a Pro that says `glass` goes dark only after the computer's `sleep`, the button's hold or
the locked minute, never because nobody touched it.

- Lit with nothing new for 10 min, it shows the rest screen (the clock). Something new is a new Needs you row, a card
  taking the screen, an alert, a turn starting or ending, a touch or the button: each starts the 10 min again and ends
  the rest screen. An activity line, a step or a verb inside a running turn is not.
- A Needs you that waits shows instead of the clock (Diego, 2026-12-17): a card that is up stays up, and with none up
  the first that waits, in Notices or set aside by the swipe up or the button, comes up where the clock would, as a
  card taking the screen does: once 2 s have passed since the last touch or press, and taking no touch or press in its
  first 0.7 s. So does a row that comes to wait on the person under the clock: a new one, ringing or not, one a resync
  sends again while the clock is still up included, or one the Pro holds there that the daemon gives a button; a dark glass stays dark for it. A
  tap on the clock, or the button pressed on it, shows the first Needs you card that waits, which takes a touch at
  once, else the screen under the clock.
- From a `sleep` until the next `wake`, the session's end or the next session's start, a glass lit by a touch, the
  button or an alert goes dark again after 1 min with no touch, press, alert or card taking the screen (the locked
  minute); an open voice or update holds it lit. The welcome that starts a session (after an unplug, a daemon restart
  the Pro notices, or from another computer) forgets the lock; the daemon's replay of its last word says `sleep` again
  when it has heard the computer lock since it started.
- The Desktop on macOS and Windows tells the devices each lock and unlock (`desktop/lib/devices/devices_lock.dart`),
  and the state again when a devices process starts listening; on Linux it tells neither. Harness Device tells them the
  same through `harness hardware watch` (`device-app/src-tauri/src/lock.rs`), on Linux too where the desktop's screen
  saver says it on the session bus (KDE, GNOME, Cinnamon, MATE, Xfce). With neither app running, or on another Linux
  desktop, nothing sends `sleep`, so the glass stays lit (the rest screen after 10 min). A Pro whose hello has no
  `glass` keeps its own idle sleep.

The Pro counts its wakes on the RAM line as `wakes=…,unlock:N`, and on the glass line after it what darkened the glass,
the `sleep`s a voice held off and the rest screens shown: `glass sleeps=lock:N,button:N,locked:N deferred=N rests=N`,
then the pet's asks (above): `asks=status:N,needs:N,failed:N,closed:N`.
The Max takes both frames and ignores them.

**The round dial's glass** (#6433; `devices/harness-device/firmware/main/ui/habitat/glass.h`). It says `clock`, `wake` and
`glass`, and follows the Pro's rules above: dark at `sleep` (after a voice or an update), the locked minute, lit without a
beep at `wake` with a Needs you card that waits first, and the clock after 10 min with nothing new, or the first card that
waits. Its own:

- The panel is an OLED, so at rest it is at 15 % brightness, or at the person's where that is lower, and the clock moves up
  to 12 px at each minute. A card in the clock's place is as dim, and stays where it is.
- The computer gone for 5 min turns it dark. The first `wake` of the next session lights it; a `sleep` leaves it dark.
- Turned off with the button on an unlocked computer, it stays off at the first `wake` of a session, which repeats the
  state, unless the computer had been gone for 5 min. Any later `wake` lights it, a second repeat too.
- A dial that has heard neither `wake` nor `sleep` since its session began (nobody tells this computer's lock: no app that
  does is running, or an older daemon) turns its glass off 5 min after the last touch, as it always did, and
  shows no clock. The first of the two starts the rules above.
- The daemon's replay needs no lock to have happened: the Desktop tells the state as it starts and as the devices do, so on
  an unlocked computer the dial hears `wake` as its session starts. A round dial that starts again with its port open hears
  the replay from the daemon of #6433 on; an older one leaves it at the 5 min sleep until the next lock or unlock.

**A Talk turn or a card's Reply streams** (#5666, #5916, docs/plans/2026-12-18-pro-voice-stream-design.md section 5.2).
The daemon streams every cable dial's Talk turn or card's Reply to its transcriber, the Pro's, the Max's and the round
dial's (#5916); no capability asks for it. The turn ends as a batch turn does, with one `voice.transcript` or
`voice.error`. No dial draws words while you speak (#5804): Talk and the Reply keep their listening and sending
screens, and `voice.transcript`'s `text` draws nothing. A daemon from before #5804 still sends
`{t:"voice.partial", uploadId, n, text, stable, cut, state}` to a Pro whose hello says `voiceStream` while the turn is
spoken; the Pro reads it no more and counts it as any frame it does not use (`msg_unknown` in the
heartbeat). A `voice.transcript` or `voice.error` that names another upload than the one opened last never ends the open
voice (`pro_app_voice_result`): the Pro makes the recording's upload id as Talk opens, before its `voice.begin` goes
out, and a `voice.abort` ends the open upload, so its late replies are dropped too.

**Voice to the agent the board names.** For a device whose hello says `swarms: "members-v1"` (the Pro and the Max), the
daemon never swaps a `voice.begin`'s `agentId` for the window's focused agent: the board sends the agent it shows. The
round dial, which follows the window, keeps the swap.
`voice.begin` keeps its shape.

**`swarms` on an app's ring.** A device that says `swarms: "members-v1"` keeps getting the window's `swarms`
(`selected`, `items`, `tiles`) while the view is an app's ring. A flip of the view sends no `swarms`; a real tab change
still does. So `agents.end` can say `tab: ""` while the last `swarms` still holds the window's tabs: a window is open
when the last `agents.end` has a non-empty `tab`, or the last `swarms` holds a tab. A device without `members-v1` (the
round dial) gets an empty `swarms` on an app's ring, as before.

**Welcome size.** With `appFilter`, `questionTier`, `needs` and `ask`, the welcome to a Pro lists at most 15 names in
`features` (past 16 the firmware reads none of them, `cable_features.c`).

Order of arrival the firmware tolerates: any. Every field above is optional on the device side; a missing one
leaves the Pod showing an empty body, never an error.

## 3. Port inventory

Branch commits touching `cli/` and `desktop/` since the merge base: `92283ad62` (dock companion, unrelated to Pod),
`4051f87f4` (Harness Player 1), `07ea2fd55` (every session in the Player library), `0c73edf72` (Pod). Firmware
reads below are `SRC/main/...`.

| Feature (branch files) | (a) Pod reads it | (b) On main | (c) Port |
|---|---|---|---|
| **Swarm members**: `agentIds` on `swarms` items; `swarmMembers` flag; `members` metadata (`memberMeta`, `SwarmMemberMeta`); 8 KB shrink in `swarmsMessage`; `agentIds` added to the change key; `setSwarms` also notes overview agents. From `0c73edf72` (+ metadata in the same branch). | Yes: `cable_client.c:763-790` (`agentIds`, `members`), `ui_habitat.c:7052` -> `pod_ui_swarms`. | No. `CableSwarm` has no `agentIds`; `listSwarms` drops them (`cableHost.ts:437`) though `AppSwarms.swarms[].agentIds` already exists, and desktop already sends it. The change key counts only `agents`, so a reorder or move inside a tab is not re-sent. | **Yes**, gated on `swarms=members-v1`. `cable/cableSession.ts` (`CableSwarm.agentIds`, `swarmMembers`, `memberMeta`, `swarmsMessage`, key), `cable/cableHost.ts` (`listSwarms` keeps `agentIds`). Without the flag the frame must not change (the key may include ids only when the flag is on, so a round dial's push cadence is unchanged too). |
| **Long recap**: `deriveLongRecap`; `full` on `summary`; `fullText` in `recentSummaries`/`RecentTurn` for restore; `DeviceFleet` passes `fullText`. `0c73edf72`. | Yes: `cable_client.c:1197-1202` -> `ui_project_recap_full` -> `pod_ui_recap`. | Partly. The mirror already stores full text (`recapReads.ts` `RecentRecap.fullText`, `mirror.lastFullText`); the cable layer drops it. | **Yes**, gated on `recap=long-v1`. `lib/deviceRecap.ts` (`deriveLongRecap`, 1200/3600 limits), `cable/cableSession.ts` (`summary(..., fullText)`, restore loop, `CableHost.recentSummaries` type), `cable/cableHost.ts` (`RecentTurn.fullText`, `recentSummaries`), `device/deviceFleet.ts` (`fullText` in the recap cache), `cli.ts` (pass `mirror.lastFullText(...)` to `cable.summary`). |
| **Tool step**: `cableStepFor`, `turnStep`, step tee in `cli.ts`. `0c73edf72`. | Yes: `cable_client.c:1179` -> `ui_project_step`. | No. | **Yes**, gated on `activity=steps-v1`. `cable/cableHost.ts` (`cableStepFor`), `cable/cableSession.ts` (`turnStep`, drops the frame without the flag), `cable/cableFleet.ts` (`turnStep` fan-out), `cli.ts` (tee before `cableEventFor`). The branch sends `step` to every device ("older firmware ignores it"); on main it must not reach a round dial. |
| **Player activity**: `action` + `elapsedSeconds` on `turn.activity`; `terminalActivitySnapshot`; `activitySnapshot` host hook; `CommanderMirror.latestUpdate` and the `update` field on `processing`; `update` passthrough in `cableEventFor`, `FleetEvent`, `DeviceFleet`. `4051f87f4`. | Yes: `cable_client.c:1173-1177` -> `ui_project_player_activity` -> `pod_ui_turn("activity")` (`ui_habitat.c:5919-5940`). Inventory R3. | No. `terminalActivity` returns the footer text only. | **Yes**, gated on `activity=steps-v1`. `cable/terminalActivity.ts`, `cable/cableHost.ts` (`activitySnapshot`, `cableEventFor.update`), `cable/cableSession.ts` (`sendActivity`, `readActivity`, `turnStarted(..., update)`), `cable/machineFleet.ts` + `device/deviceFleet.ts` (carry `update`), `lib/commander.ts` (`playerUpdate`, `latestUpdate`, `update` on `processing`; `latestAction` is unused by the daemon wiring and can stay behind), `cli.ts` (`activitySnapshot` wiring). Check that `update` on the `commander_event` payload does not change what other consumers (WiFi device, desktop) receive; gate or strip it if it does. |
| **Player library**: `cable/playerLibrary.ts` (`playerPage`, `PLAYER_PAGE_SIZE=6`), `player.library.get`, `syncPlayerLibrary`, welcome feature `player.library`, `host.playerLibrary` (overview sessions, else the flat agent list). `4051f87f4`, `07ea2fd55`. | Yes: `cable_client.c:1281-1283` (`pro_player_library_parse`), request at `cable_client.c:204`; feature bit in `cable_features.c`. | No. `listAgentsFlat` exists. | **Yes**, gated on `player=library-v1`. New `cable/playerLibrary.ts`; `cable/cableSession.ts` (`player.library.get` case, `syncPlayerLibrary` in the tick and after restore, `player.library` in `features`, per-session resets); `cable/cableHost.ts` (`playerLibrary()` fallback only). |
| Player overview: `player.overview`, `player.context`, `syncPlayerOverview`, `AppSwarms.overview`, `appSwarmsFrom` overview parse in `localWsServer.ts`. `4051f87f4`. | **No.** `cable_client.c:1285-1316` parses them but `ui_player_context` has no Pod code and `pro_app_context` is a no-op (owner decision 4); `player.overview` is round-only (Pro ignores it). | No. | **No.** Not on the wire for the Pro, so nothing to port. The plan's Task 8 interface lists `player.context`; this document drops it because Pod does not read it. Add it later if a Pod view needs it. |
| Library from the desktop inventory: `overview.sessions` in `app_swarms`, `playerSessions` parse in `localWsServer.ts`, `status`/`lastActivityAt` per session. `07ea2fd55`. | Partly: Pod reads `status` and `ageSeconds` from each row (`pro_player_library_parse`), but any valid value works. | No. | **Open decision** (section 6). Not ported by default: the daemon fallback lists every agent the router knows, each with the state its last card left (section 6). |
| Creature voice: `creatureVoice.ts`, `creatureVoiceConfig.ts`, `CableHost.creatureVoice`. | No. It feeds `cableSpeech`, and the Pro drops `speech` from its hello. | No. | **No.** Speech synthesis for the round dial only. |
| Speech frames: `cableSpeech.ts`, `cableSession.speech`, `CableType.Speech = 0x05`, `speech.state`. | No (`CABLE_TYPE_SPEECH` and `speech.*` are in the inventory's ignored list). | No. | **No.** Also avoids the frame-type 0x05 clash noted in memory (Pro Player Studio). |
| Models menu: `models_menu_controller.dart` `validUntil`, `models_menu_test.dart`. | No. It only feeds `player.context` allowance. | No. | **No.** |
| Desktop Player overview: `AppNotifier.playerOverview`, `_schedulePlayerAnnouncement`, `overview` in `app_swarms`, `player_overview_test.dart`. | No (see overview and library rows). | No. | **No**, unless the open decision below is taken. |
| Desktop swarms announce test, `dial_swarms_announce_test.dart` and the `dialAnnouncementSenderForTest` hook. | No, test seam only. | No test. | **No** (see section 4). |
| `CableFleet.sessionForPort`, `Speech` wiring in `cli.ts` dock companion. `92283ad62`. | No. | No. | **No.** Unrelated prototype session hook. |
| `welcome.features` stays as on main plus `player.library` (only when `player=library-v1` and the host can list). | Yes: `cable_features.c` reads it; more than 16 entries, or a non-string entry, makes the firmware read 0. | No. | Part of the library row. Keep the list <= 16. |

### Where it landed on main

Main moved the devices into their own process (`services/devices.ts`), so the branch's `cli.ts` wiring became:
the step tee and `update` pass-through in `services/devices.ts` (`card`, `toDial`); the timer through a new optional
`core.agents.activitySnapshot` (`core/api.ts`, `core/main.ts`, `core/devicesLink.ts`, `services/devicesProcess.ts`;
the timer is parsed by `elapsedSecondsOf` in `lib/terminalActivity.ts`); `action` is the latest `update` seen on that
agent's processing card (cleared at the turn's end), not read from the core. The live `summary` gets `full` from
`recentSummaries(agentId)[0].fullText` when that turn's `text` equals the card's. Not ported: the branch's
`agents` key change (`total|`) and recording the swarms key only after a send, since neither is a Pro field and both
change a round dial's cadence.

### Port order (all in `cli/src/`)

1. `cable/cableSession.ts`: hello parse of `swarms`, `recap`, `activity`, `player`, `board` (new, main parses none today); reset on new port and on close.
2. The four features above, each behind its flag, with the specs in plan Task 8 step 2: a round hello (no capabilities) gets identical frames; Pro hello gets steps, full recap, members, a 6-row library.
3. `cli.ts` wiring.

## 4. Desktop

**No desktop change is required for Pod on main.**

- Main's `AppNotifier._announceOpenPanesToDial` already builds `swarmRows` with `'agentIds'` per swarm
  (`desktop/lib/state/app_state.dart`, in the `swarmRows` block, then `sendTerminalFrame('app_swarms', {...})`),
  and `AppSwarms.swarms[].agentIds` is already parsed by `appSwarmsFrom` in `localWsServer.ts`. The daemon only
  drops it in `listSwarms`. So tabs and members come from a daemon-only port.
- Reorder and move re-send: the announce runs from the layout-change path (`_announceOpenPanesToDial()` right after
  `_layoutRevision++`), and the branch's `dial_swarms_announce_test.dart` is a test of that existing path, not of a
  new change. The branch diff in `app_state.dart` touches the announce only to add `overview` and the test seam.
  What was missing was the daemon's change key (it hid a same-count reorder), which the daemon port fixes.
- The remaining desktop diff (`playerOverview`, `_schedulePlayerAnnouncement`, `models_menu_controller.dart`) feeds
  `player.overview`, `player.context` and the library's `sessions`; Pod reads none of the first two.
- Plan Step 4 says to add the desktop test only if desktop is touched; it is not.

## 5. Messages the Pro ignores (round-only)

The Pro counts these as unknown and does nothing (debug log only): `wifi.configure` (a Pro feature, decide
separately), every `speech.*` and the speech PCM frame (`0x05`), `models`, `notif.replace`, `notif.seen`,
`question.state`, `answer.receipt`, `draft.state`, `voice.draft`, `voice.question`, `voice.search`, `voice.form`,
`selection.state`, `carry.state`, `form.state`, `visit.state`, `metrics.state` (and `metrics.get`),
`player.overview`, `player.context` (parsed in the shared firmware but unused by Pod), `machine.selected`,
`machine.error`, `voice.partial` (an older daemon's, above), and the notification fields of `summary` (`silent`, `quiet`, `name`, `machine`), though it reads `tier` (below).
The Pro does use: `welcome`, `ping`, `agents.*`, `agent.updated`, `machines.*`, `swarms`, `apps` (item B), `focus`,
`turn.started/activity/done/error`, `summary`, `question`, `question.close`, `player.library`, `voice.transcript`,
`voice.error`, `needs`, `needs.text`, `clarify.result`, `ask.done`, `toast` (its `text` in the notice pill for 3 s; while a Needs
you card or Talk is up it waits for them, the newest one only, and one older than 10 s is dropped; one shown ends when a
card or Talk comes up); and sends `hello`, `machines.list`, `agents.list`,
`player.library.get`, `agent.open` (with a row `id` on a tap, `reason: "swipe"` on a swipe), `scroll`, `app.pick` (item B), `needs.text`, `needs.ignore`, `clarify`, `ask`,
`pong`, the voice stream (`replyId` on a Reply's) and `voice.abort` (why "discarded").

## 6. Open points

1. **Library status and age.** Without the desktop `overview.sessions` port, the host gives each of this computer's
   agents the state its last device card left, as the round dial shows it (`working`, `question`, `finished` for Done,
   `failed`), and `idle` to one with no card and to another machine's. The cable session lays over it what it has seen
   itself: `working` from `turn.started` (or a step, or a live footer) until `turn.done`, `turn.error` or a non-silent
   `summary`, and `question` from `question` until `question.close` (then `working` again). Without them, the page the
   daemon resends every 10 s put a working agent to `idle` on the Pro until its next event (2026-10-11), and a Done one
   to `idle` at once (2026-12-07). A local agent's age is its last activity; another machine's is still unknown.
   Porting the rest means `desktop/lib/state/app_state.dart` (`playerOverview`), `localWsServer.ts` (`playerSessions`) and
   `AppSwarms.overview`. Owner call.
2. **`player.context` in the plan.** Plan Task 8 lists it as produced; Pod does not read it. Not ported here.
3. **`update` on `processing`.** It rides the shared `commander_event`; confirm no other consumer of the card
   changes behavior before porting `latestUpdate` (see the Player activity row).

Firmware offers: a hello with `board:"pro"` or `board:"max"` gets a `fw.offer` only when it also says `ota:"v1"`, from its
own manifest entry (`harness-pro` or `harness-max`, `fwPush.ts` `otaKeyFor`); without `ota` it gets none (no manifest
lookup, no transfer). A hello without `board` is offered as before, by its `hw`.

## 7. Losing bytes on the USB path: `seq` and `resync`

The USB-Serial/JTAG path of the Pro or the Max loses bytes host to device, each loss under one 64-byte packet. A small frame
(`ping`, `turn.done`, `focus`, `question.close`...) can vanish whole and nothing notices. Three layers catch it:

- **Count below the driver.** The firmware carries a copy of ESP-IDF 5.5.4's `esp_driver_usb_serial_jtag`
  (`firmware/components/`) with two atomic counters, and sends that no longer read the receive FIFO (#5191); the `alive` heartbeat prints `isr_rx` (bytes the ISR pulled from
  the hardware FIFO) and `ring_drop` (ring-buffer pushes that failed). If `isr_rx` is short of what the daemon wrote,
  the loss is on the wire; if `ring_drop` moves, the reader is too slow.
- **Partial frames.** A frame that stops arriving mid-way (its tail lost) is dropped after 300 ms of silence, counted as
  corrupt and resynced at once, so the next frame is not swallowed by its pending length.
- **`seq`.** The daemon adds an integer `seq` to every JSON frame it sends to a device whose hello says `board:"pro"` or `board:"max"`.
  Each `welcome` restarts the count at 0 (the welcome itself carries `seq:0`), so a keepalive hello restarts it too.
  Round dials get no `seq`: their frames are byte-identical to before. The Pro or the Max takes the first `seq` of a session as
  the base and expects each next one to be exactly +1; anything else is a gap (a frame was lost) and counts in
  `seq_gaps` on the heartbeat. A session whose welcome has no `seq` (an older daemon) is not checked. Inside one whose
  welcome had it, a JSON frame without `seq` comes from a daemon that never sent that welcome: the devices process
  restarted, and its pings come before the Pro's next hello. The Pro or the Max ends the link at its next tick
  (`session down (daemon restarted)`), keeps what the screen shows and ends a Talk or Reply quietly; the welcome to its
  next hello, at most 2 s later, relinks and asks for the machines, the agents and the library again. Before, the old
  roster stayed until the keepalive hello, up to 15 s.
- **A torn list.** An agent list with a gap between its `agents.begin` and its `agents.end`, or heard without one of
  them, is not installed: the Pro or the Max keeps the one it has, and logs `agents: torn <rows heard>` at the `agents.end` of one
  with a gap. It then sends `resync` every 2 s, outside a firmware transfer, until a whole list lands or the session
  ends. A frame lost with no later one yet is found by the CRC counter or by the next `ping` (5 s).

A gap, or a frame that failed its CRC, makes the Pro or the Max send `{t:"resync"}`, at most once per 2 s (and not during a
firmware transfer, which has its own resend). The daemon answers with a full snapshot, also rate-limited to once per
2 s: `machines.*`, `swarms`, `apps` (with `appFilter`), `agents.*`, `notif.replace` (the notices, including question rows), a `question`
frame for each question still open, and `needs` (with `needs`), its rows sent whole even when none changed; a `ring`
told before is not told again (A4 of docs/plans/2026-12-03-pro-notice-design.md). It does not replay every agent's recent `summary` history (the attach push does).
The welcome of a Pro or a Max lists `resync` in `features`; one whose welcome does not (an older daemon) sends the old
`swarms.list` and `agents.list` instead. A welcome without `seq` turns the gap check off for that session.

A lost `summary` is repaired by its range. The firmware adds the lowest and highest seq its gaps skipped since its last
resync, the frames between two gaps included: `{t:"resync", lost:[from,to]}`, two integers, `from <= to`. A resync no
gap asked for (a bad CRC alone, a torn list asked again, a seq that went backwards) has no `lost`; a welcome, the
session's end and a firmware transfer drop the range. The daemon remembers the agent of each of the last 256 `summary`
frames it numbered since the welcome, and restores the history (`summary` with `restore:true`) of only the agents whose
`summary` fell in that range, in the background. That repair is not rate-limited; the snapshot still is. A lost restore
summary had left the Pro showing "z z z" for that agent until it re-entered the ring or the cable was replugged (#4771).
Compatible both ways: a daemon without it (CLI 0.7.23 and older) reads only `t` of a resync and ignores `lost`; firmware
without it sends no `lost` and gets the snapshot alone. A `lost` that is not two whole seqs, first to last, is read as
none. Out of scope: a lost live `summary` while the Pro already holds an older live recap for that agent is not replaced
by the restore, as `pod_model_recap` keeps a live recap over a restored one.

## `summary.tier`

`summary` carries `tier`: `"alert"` (beep, wake, toast, Notices entry), `"list"` (Notices entry only: no beep,
wake or toast) or `"silent"` (the card updates, nothing else). The host still sends the older flags beside it
for firmware that predates `tier`: `alert` sets neither, `list` sets `quiet: true`, `silent` sets `silent: true`.
`turn.error` carries no `tier`, nor does `question`, but for one told again to a device that says `questionTier`
(`tier: "list"`, section 2); treat either without it as `alert`.
