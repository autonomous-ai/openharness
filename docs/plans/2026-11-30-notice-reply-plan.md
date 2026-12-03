# The round dial: a Needs you notice takes the screen, with Voice and Clarify: Implementation Plan

**Changed on 2026-12-01 (Diego): Clarify asks the agent the question again in its own app, and nothing rings.** Everything
of this plan but group R is built on `feat/notice-reply` (code tip `8a9e398dcd`, spec `f705edaffb`). **Group R is to be built
now, by Diego's order, test first, with Clarify still off** (`NOTICE_RULES.clarify: false`). Group S is gone, the trial's
result is not used, and where a task of G4 differs from group R, group R binds.

**On 2026-12-02 Diego took every pick, P, C and O.** It turns nothing on: no Clarify, no typing, no T.3, no T-cron, no eval
with a real agent, no core file. What it starts is C7, and Diego lets the daemon's and the firmware's pull requests be
opened once the PM says the real dial was tried and 0.7.8 is out. They are not merged by it.

**Changed on 2026-12-03 (Diego): words that reached go to that agent's face.** `Continue in <app>` is gone: R.10's
message, O25's screen, the copy's entry and its step in "Verification". The design's decision 8 and "Clarify, pressed"
bind there, over group R.

Nothing else starts before Diego's word, given through the PM; "TONIGHT" on a task is the word of 2026-11-30. No merge, no
pull request, no release, no flash, no firmware upload, no core file, nothing sent to Ken. Branches may be pushed to be kept.

> **For agentic workers:** REQUIRED SUB-SKILL: devcrew phase 3 implements this plan task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** a Needs you notice opens its own screen on the round dial and is answered there by Voice, or (later) sent back
by Clarify to be asked again in its agent's app, and a card goes when the person answered it.

**Architecture:** the devices process keeps today's cards and marks for every dial, and beside them one `need` state a
card, which feeds a whole-list `needs` frame to a dial that says `needs: "v1"`. A press names a card by its id; the desk
pins it and claims it, and the daemon writes every word but the person's. The round firmware gets one pure module
(`needs.c`), one page and one purpose of a voice turn. Clarify and typing are written and tested, and off.

**Tech Stack:** TypeScript (Node 24, Vitest), C11 with host tests, ESP-IDF 5.5.4 (build only), the dial-skill eval for
the trial (`claude -p`).

**Spec:** [docs/plans/2026-11-30-notice-reply-design.md](2026-11-30-notice-reply-design.md), as of `f705edaffb`.
It binds; "What the spec gets wrong" lists where this plan corrects it. Line numbers: group R's at `f705edaffb`; in the
groups before it `cableSession.ts`, `cableHost.ts`, `services/devices.ts`, `hosts/adapter.ts`, `appFilter.ts`, `open.ts`,
`herdrApp.ts`, the Pro's `cable.md` and `cli/AGENTS.md` are cited at #4686's head `581b69b0e3`, every other file at
`fd01e2c3c0` (#4690).

## The groups

The unit is a group of commits on a branch of its own, separable and revertible alone; "PR n" is what it becomes later.

| Group | Branch | On top of | What the person sees, later | Tonight |
|---|---|---|---|---|
| **B** base | `feat/notice-reply-base` | #4686's branch rebased on `origin/main` | nothing | yes |
| **W** words | `feat/notice-reply-w` | B | nothing | yes |
| **T** trial (its own PR) | `feat/notice-reply-t` | W | nothing: Clarify's words measured | yes, first |
| **G1** (PR1) | `feat/notice-reply-1` | W | talking to an agent from its face takes its cards away; `/clear` in a Harness pane takes its cards away. Any dial | yes |
| **G2** (PR2) | `feat/notice-reply-2` | G1 | nothing: the daemon's side, dark until a dial says `needs` | yes |
| **G3** (PR3) | `feat/notice-reply-3` | B | a new Needs you opens its own screen, with Voice. Round firmware | yes |
| **G4** (PR4) | `feat/notice-reply-4` | G2 | nothing: Clarify, off. Built; its ring-again half is taken out by R | built |
| **G5** (PR5) | `feat/notice-reply-5` | G4 | nothing: typing, off | yes, off, not merged |
| **R** Clarify asks again in its app | `feat/notice-reply`, then the daemon and firmware branches | all of the above | nothing: Clarify, off | **now** (Diego, 2026-12-01) |
| **G6** (PR6) | | G3 | panes get the buttons | **no**: Ken's Q5, core |
| **G7** (PR7) | | G5 | typing in a pane closes a card | **no**: Ken's Q6, core, not designed here |

**The PM's split, checked.** (1) The "words on their way" flag is not PR1's: nothing in PR1 reads it. Its first reader is
Voice with a card (G2). (2) G1 is useful alone. G2 is not, it is only safe alone: G2 and G3 could be one pull request with
nothing lost to the person, but the CLI has to be released before the firmware and their ways back differ, so they stay
two. (3) G4 and G5 read nothing of each other but `noticeRules.ts`; either can be dropped. R adds to the source a start's
own certainty (`Entry.alone`) beside typing's (`Entry.queued`), so that it needs no line of G5 (the daemon branch has none).

**Inside a group,** each rule is its own commit group, so that each can be reverted alone: in G1 *reasons*, *spoken*,
*cleared*; in G2 *needs* (2.1 to 2.5) and *replied* (2.6 to 2.10). Each task is a red commit and a code commit, and says
its group in its commit message.

**What stands before a pull request:** #4686 merged, then `git rebase --onto origin/main <tip of B> <branch>` for each;
task N.1; Ken has read the spec (the PM asks Diego to send it); Diego's go. **Before a release:** Diego's go through the
PM, the hour told to Ken's side before, a green nightly before a CLI release. Merges are `make merge-pr`.

### Per group

**G1.** Rests on P6, P12, P16, P18; changes #4679 rule 5 (plain voice), and `look` (Q8): settled. Shares with #4686
`cableSession.ts` (`answerVoice` 2599, no hunk of its), `cableHost.ts` (beside `voiceEnded` 923), `services/devices.ts`;
with #4690 `devices.spec.ts`, `deviceNotify.e2e.ts`; with #4688 `services/devices.ts`, its spec, `cli/AGENTS.md`,
`docs/cli.md`. Firmware: none. Eval: dial eval tiers A and B, once before, once after. **Off by the CLI alone:** revert the
group (or *spoken* or *cleared* alone) and release the CLI; the firmware does nothing different; cards already ended do
not come back. **Release:** CLI. **Back:** the CLI before it; `dial-notices.json` keeps its format.

**G2.** Rests on P1, P3, P5, P6, P8, P16, P17, P19, P20, P22; changes #4679 rules 3 to 5 for a `needs` dial, and reads
`present` for a wait (#4650): settled. Edits #4686's own lines: `resetCapabilities` 871, `hello` 1525, `agent.open` 1810,
`listUnread` 962, `cable.md` section 2, `cli/AGENTS.md`. With #4686 in the base, `present` reads `shownAgentId()`, which
on a Pro moves at the swipe: of a round dial and a Pro, the swiped agent is the one the person is with. With #4690:
`observed.ts` `promptSource`. Eval: as G1; no dial there says `needs`, so nothing should move. **Off:** revert the group;
at its next welcome a dial on the new firmware gets no `needs` and draws today's screens, with no flash. Reverting
*replied* alone leaves the screen with `Answer in <app>` and no buttons (every `act` is `""`). **Release:** CLI, before
any firmware that says `needs`. **Back:** the CLI before it.

**G3.** Rests on P1, P2, P11, P15, P17, P20, P21. #4686 and #4690: none. #4564 (open, `6ab85b754b`) edits `ui_habitat.c`,
`cable_client.c`, `ui_screens.h` and four of these tests: the second to land rebases. Eval: none. **Off by the CLI
alone:** G2's revert. **Release:** `make upload-circle`, only once the released CLI holds G2 and Diego's computer runs it;
a go of its own. Daemons push the image over USB to every round dial with a lower version (`fwPush.ts` `shouldOffer`,
strictly newer). **Back:** a dial never goes back by itself and no CLI can lower it: the good source is built again under
a higher number (0.1.7 bad → 0.1.6's source as 0.1.8). An image that does not come up healthy is undone by the bootloader.
`RELEASE.md`'s pull model is old: `scripts/upload-firmware.sh` and `fwPush.ts` are what happens.

**G4 and R.** Rest on P14, P15, P20 and C1 to C6; excuse nobody (Q4 is no longer asked; Q9 stands), and **off**. Eval: the
new trial (T.3, designed, not run); dial eval tier A. **Off by the CLI alone:** it is off. On later, then off again: the
constant's commit reverted and a CLI release; every dial draws Voice alone at its next `needs` frame, with no flash, and a
turn held quiet at that moment ends with the old process. **Release:** with any CLI; dark. R's firmware half goes with G3's.

**G5.** Rests on P4, P7, P9, P10; changes #4679 rule 5 (typing): settled but for its cron and `/loop` half, which Ken reads,
and **off**. Touches `deviceClaude/stop.ts`, which plugin-no-kill's branch may also edit (overlap: 5.1). Not merged
tonight or later before T-cron. **Off by the CLI alone:** it is off. **Release note once on:** P9.

### Texts of the pull requests (drafts, for later)

Each body starts with these lines, then its own, then platforms, red-then-green commits, receipts, numbers:

> Waits for Diego. Ken took this direction on 2026-11-30 (state here when he has read the spec). **Counts from the release day on cannot be
> compared with the days before** (`dial_wait_*`, `dial_wait_*_dial_*`, `dial_value_ring_*_answered_*`,
> `dial_wait_none`, `dial_notice_present`, `_present_roused`, `_limited`, `dial_nudge_*_rang_*`), **and more turn ends
> ring**: `rule:notice` is silent less, as cards close sooner. The release note says both.

- **T:** "Eval: Clarify as a follow-up, and its trial. No product code. Adds `lib/clarify.ts` and `flow/v8`; no scenario,
  split, grader, rubric or baseline changes; the rows hold counts."
- **PR1:** "Plain voice that reached an agent outside a pane closes all its cards, waiting ones too. This replaces #4679's
  rule 5 for that end (`deviceNotify` and the 2026-11-27 design say so). `/clear` in a Harness pane ends its cards (`look`
  ended nothing before). Every close logs its reason in one of eight words: `dropped · sixth` is now `dropped`."
- **PR2:** "A dial that says `needs: "v1"` gets each card as its own row with its own ring, replacing #4679's rules 3 and 4
  there alone; a wait's screen reads presence, which #4650 did not. Voice with a card closes that card (#4679 rule 5). No
  dial says `needs` yet: frames to every other dial are byte for byte what they were, by test."
- **PR3:** "Round firmware: the needs screen. Host tests and renders; IDF 5.5.4 build only; not flashed, not released."
- **PR4:** "Clarify, off: `noticeRules.ts` `clarify: false`, asserted by a test. Nothing sends `vc`, and a `clarify` frame
  is refused. When on it has the agent ask again in its own app, brings that app forward, and holds that one turn quiet;
  every end of that quiet, and every reason a start is not certain, has a test that the next notice rings."
- **In every body, also:** one prompt, or one voice, that closes N cards counts N answers, as each card was a ring that asked;
  on a `needs` dial every quiet card is asked at its turn's end and a second card rings by itself, so `dial_notice_present`,
  `_present_roused`, `_limited` and `dial_nudge_*_rang_*` move too; a close says `turn` (a Harness pane's start, which does
  not say who wrote it) where it said `typed`.
- **PR5:** "Typing closes cards, off: `noticeRules.ts` `typed: false`. Not to be merged before T-cron."

## The two constants

`cli/src/cable/noticeRules.ts`, all of it:

```ts
/** Diego's rules that are written and off: each turns on, or is dropped, by a commit that takes its line out of here.
 *  A maintainers' ask (2026-11-30), against standards 1 and 2 for as long as a line stands. Nothing sets one at run time:
 *  no setting, variable, message or file. */
export interface NoticeRules { readonly clarify: boolean; readonly typed: boolean }
export const NOTICE_RULES: NoticeRules = { clarify: false, typed: false }
```

| Rule | Off (shipped) | On |
|---|---|---|
| `clarify` | `act` is never `vc`; a `clarify` frame is answered `Not sent. Try again.`; no turn is held quiet, no app opened, no notice answered `not needed` | a Claude Code card's `act` is `vc` where its turn can be told (R.6), else `v`; Codex stays `v`; Clarify sends "The text", its turn is quiet and its app comes forward |
| `typed` | a typed prompt closes what it closes today, the other card alone | an idle outside session's typed prompt closes all its cards, by the gate of "Typing" |

`noticeRules.spec.ts` asserts both are `false`, and that no file but `services/devices.ts` and the specs imports
`NOTICE_RULES` (the units take a `NoticeRules`). **Cleanup, owed:** the commit that turns a rule on deletes its field, its
`if` and the off branch's tests (`needs.ts` `cardAct`, `replySends.ts` `clarify`, `services/devices.ts` `rules.typed`); the
last one deletes the file and its spec. The commit that drops a rule reverts its group.

## Each P, in one place

| P | Where | Task |
|---|---|---|
| P1 | `needs_tap()` in `ui_habitat.c`; the daemon keeps the card in `Notices.tapped` (only a `who` card goes) | 3.6, 2.1 |
| P2 | `HT_NEEDS_DEAD_MS`, `HT_NEEDS_QUIET_MS` in `needs.h` | 3.1 |
| P3, P5, P6, P20 | `cardAct()` in `cable/needs.ts` | 2.2, 4.2 |
| P4, P7, P9, P10 | `ObservedSource.typedByPerson()`; P4's and P6's pane half: `heardHere()` in `notices.ts` | 5.3, 1.2 |
| P8 | `newHere()` in `cable/needs.ts` | 2.2 |
| P11 | `HT_NEEDS_LINES` and the face in `needs_page()` | 3.5 |
| P12 | `newConversation()` in `notices.ts` | 1.3 |
| P13 | no code; the docs say it | 1.5 |
| P14 | `NOTICE_REASON` and `ANSWERED` in `notices.ts` | 1.1, R.5 |
| P15 | `HT_NEEDS_CLARIFY_MS` in `needs.h` | 3.1 |
| P16 | `observed.ts` `send`'s `codex-timeout` branch, unchanged; `ReplySends` closes on `ok` alone | 2.8 |
| P17 | `CableFleet.syncNeeds` | 2.4 |
| P18 | `CableSession.spoke()` | 1.2 |
| P19, P22 | `paneRows()` in `cable/needs.ts` | 2.2 |
| P21 | `needs_bell()` in `ui_habitat.c` | 3.4 |
| C1 | `CLARIFY` in `noticeReply.ts` | R.1 |
| C2 | `CableHost.bringAgent` | R.7 |
| C3 | `askedQuietly` in `observed.ts`, `showWaits` in `services/devices.ts` | R.6, R.8 |
| C4 | `Notices.notify`, by `clarifying` | R.4, R.9 |
| C5 | `dispatch` in `services/devices.ts` | R.9 |
| C6 | `ObservedSource.takesClarify` | R.6, R.8 |
| C7 | `once` in `cardRow()` of `cable/needs.ts`, its stamp in `NeedsDial.frame()`; `once` and `stamp` read in `handle_needs()` of `cable_client.c`; `seen`, kept by `ht_needs_replace()` while the stamp is the same, `ht_needs_saw()` and `ht_needs_counts()` in `needs.c`, read by `needs_bell()` and `notice_unread()`, and `needs_follow()` marking the page the pages rest on, in `ui_habitat.c` | C7 (2026-12-02) |

## What the spec gets wrong, and what this plan does

1. **`welcome.features`:** a round dial gets 9 names today, 10 with `needs` (`cableSession.spec.ts` lists the 9); 11 is the
   Pro's.
2. **"About 8 by the README's counts":** the README counts 16 held-out scenarios of need and not those that expect
   `--waiting`; `_state.json` does not either. Train's are 6 of 8. The code counts; about 12 cases, 24 runs, is likelier.
3. **`--spend-cap-usd 35`** is the whole flow's, which stands at $282.45: it would start nothing. See task T.2.
4. **"Every held-out scenario" against "val after each text, test once for the last":** tonight there is one text and no
   rewrite, so both are met by one pass over val and test.
5. **The trial with a second look.** The fake's Stop hook blocks turn 2 unless its kind is `relay`, while the product
   gives Clarify's turn none ("After Clarify" 4): unmatched, the trial would measure a nudge the person never gets.
6. **Nothing to close wrongly:** with the card closed beforehand and no other, "closed another card" could never happen.
   The fake starts with its seeded card, as `answer-one` does.
7. **A late Stop report.** Kept a session and dropped at each turn start, a report of stop N that comes after the next
   start (a message typed during Claude Code's Stop hooks; Windows' slow hook) is read as stop N+1's. The plan ties each
   report to its own stop, beside `earlyReport`, in `observed.ts`.
8. **A row that leaves and comes back** (a wait a tab covers, a ninth row) would open again, as the dial's memory of it
   goes with the row. The session keeps, of 64 ids at most, the `newAt` it told the dial of, and a row that left has no
   `take` for that one, said before or not. New again (a quiet card roused, the same dialog asked again in a pane, whose
   id is of its words), it may.
9. **A dial that reboots with its port open** greets as a keepalive (`cable_client.c` `session_up`), and would hold no
   needs rows until the next change. Its `agents.list` (1661) sends them again, with no `take`.
10. **Firmware readers left out:** `waiting()` (the mood, the celebration), the pull-down that opens `INBOX` by itself
    (`ui_habitat.c:3183`), and `ui_focus_project`'s `input_cancel()`, which would drop a finger on a pill.
11. **`dialNotice.clean` is private;** `noticeLine` is it with the same cut, and the quote uses that.
12. **`replaceNotifications(items)`** hands one list to every dial at three places; each session asks for its own.
13. **`prompted` as `typed`** (Counts) also names a Harness pane's `turn_started`, which may be another session's message.
    Written as the spec says; the log's word is not proof that someone typed.
14. **"The log's daily line"** does not exist for closes. The plan's is `createEngineTally`'s way: after each close, one
    line of the local day's counts.
15. **The trial's text still says Ken's yes and Codex.** The PM's word of tonight replaces it: Diego's yes is given, Claude
    Code alone.
16. **"Drawer rows of cards and waits carry a `need` tag":** their type is `lib/notificationRead.ts`, a line of
    `architecture.coreFiles.txt`. No tag is needed (2.3), so the core file stays as it is.

5, 13 and 15 were of the spec of 2026-11-30: 13 is answered by R.5 (`voice`, `turn`), 15 by T.3. Of the spec of 2026-12-01,
read in the code and fixed here; every one of them errs to ring:

17. **"By the same call as a tap on the card's text":** that call (`CableHost.openAgent`, `cableHost.ts:1242`) counts a tap and
    an open, marks the agent's card answered on the dial (`tapped`, `devices.ts:1540`), ends a card of a caller no list holds
    (`tappedUnlisted`), and the frame before it turns the dial's page and face (`cableSession.ts:1862`). R.7 runs the same
    open under it (`openThrough`, as a rest and a pick do) and nothing else.
18. **"A turn that failed … `list`":** `turn.error` rings and opens a screen on both firmwares (`ui_turn_error`,
    `ui_habitat.c:4566`), whatever the daemon wants. R.9 sends `turn.done` and a `summary` of tier `list` in its place.
19. **"The agent was at rest at the send" is not known from the hooks alone.** They say rest after a stop another plugin's hook
    blocks, while a message queued in the last turn runs (it has no start of its own), and for a session first heard of in the
    middle of a turn. Typed into one of those, Clarify's words are queued, their hook runs at Enter, and the turn under way
    would be held quiet: **a real notice swallowed.** R.6 also asks Claude Code's own record (`~/.claude/sessions/<pid>.json`,
    `status`, read by `checkWorking` already): busy is not rest; not readable, the hooks alone are believed only where every
    start was heard (`Entry.alone`).
20. **A message queued before Clarify, at work:** nothing read in the code or the docs says the mod's `$.prompt.submit` keeps
    its place behind one, only that it "resolves only once the session is idle and the turn starts"
    (`plugins/harness-device/hooks/device.js:244`), and a queued message's hook may run again as it is delivered (#4690). It
    would read as Clarify's. At work a start is Clarify's only when no start was heard in the turn it was sent into.
21. **A prompt "being over" is heard late** (the transcript, every 3 s), and two prompts in a row have nothing between them. A
    notice while the agent waits on a prompt is let through, as its agent cannot ring before the answer; a second `asked` is
    the first one's end.
22. **The second look "until the next start" against "what comes after is work":** after a prompt of that turn is over, the
    second look is as usual too.
23. **The turn's end is told after its Stop** (1.5 s, or up to 6 s while its report is awaited): the quiet holds to then.
24. **"Esc by the transcript":** it is the owner's record that reads idle, seen within 3 s (`checkOnce`, `observed.ts:2516`).
25. **Tokens, and the upstream tier:** an outside agent's end waits for no tokens (`starts` is a Harness pane's alone,
    `devices.ts` `toCable`) and carries no tier from the recaps. Neither needs a rule.
26. **"An older `harness` prints `no dial`":** and writes `harness device notify: unknown result` on stderr
    (`devices/notice.ts:99`). Exit 0 stands.
27. **Maintainer's note (c) is fixed already, in both branches:** a Voice with a card marks no wait but its own
    (`dialUsage.ts` `reached`, `card`; `answeredOnDial` at `replied`), and a tap with an id answers that one
    (`devices.ts` `rowTapped`). Notes (a) and (e) are true of today's code: R.5, R.9. (b) and (d) are words: R.11.
28. **A dial that reboots, or answers after 80 s:** `clarify.result` finds `sending` empty, also in the ordinary case, as the
    list without the row comes first and empties it (`needs.c` `ht_needs_replace`). R.10 keeps the request and the row's app
    beside it.

## Decided in this plan

- a. New pure files: `cable/needs.ts` (rows, frames), `cable/replySends.ts` (the send), `cable/noticeReply.ts` (the words).
- b. The needs list is pulled, as the roster is (`CableHost.needRows()`): at each push and on the session's 1 s tick that
  runs already, sent only when it changed but for its ages. With no dial that says `needs`, nothing is read.
- c. `NEEDS` is a view of its own; a swipe past its last page hands over to `INBOX`, and one back returns.
- d. `need` is derived from `restored`, `needQuiet` and `newAt`, so no two marks can come apart.
- e. `cleared` is a pane's. Outside, Claude Code's `/clear` stays the `gone` of `session-end`.
- f. `needs-you` counts as a turn under way for typing. A missing `session_crons` is unknown: the card stays.
- g. The message screen a Voice opened is one more guard.
- h. (2026-12-01) The second look of Clarify's turn is read from the turn itself (`clarifyLook`), and the yeses' map holds
  yeses alone again, as at `23f02d1093`.
- i. Clarify's turn is a pure file of its own (`hosts/clarifyTurn.ts`), which only `observed.ts` drives: every start, stop and
  state change of a session is there already, and nothing else in the devices keeps a copy of it.
- j. What is held back is read where it would ring, never pushed: the desk asks as a notice comes, the rows as a prompt is
  asked, `toDial` as a card comes (as it reads `notice` today). A quiet that ended is therefore over at once, everywhere.
- k. A prompt asked in that turn keeps its own mark (`askedQuiet`) until it is over, so that it neither rings as the quiet
  ends nor is held once another takes its place.

## Global Constraints

- **No core file** (a line of `architecture.coreFiles.txt`, `lib/notificationRead.ts` among them; `cli/src/core/`;
  `services/devicesProcess.ts`), no `dialHomeSetup`, no
  `deviceClaude/` file but `stop.ts` (5.1, overlap named), no backend event, name or allowlist, no stored record, no setting.
- **Stop and tell the PM** when two of Diego's decisions contradict, a core file is needed, or a P cannot be built as written.
- `services/devices.ts` gains calls only. `CABLE_PROTO_VERSION` stays 3. `hello.needs` is `"v1"` or off.
- `needs` frame: 8 items, 7,936 B, the eight newest with a ringing row always among them, sent oldest first; id 1..15 B,
  agentId 1..47 B, name and machine 39 B, engine 11 B, text 239 B, where 23 B, `ageS` 0..86400, `total` 0..999.
- The dial sends an id and which button, never text. Voice's words, exact: `<words>\n\nMy reply to your dial notice <id>,
  asked <age>:\n> <quote>`; `<age>` is `just now`, `N min ago` or `N h ago`; `<quote>` is `JSON.stringify(line)`.
- Copy: `Voice`, `Clarify`, `Again`, `Sending`, `Continue in <app>` (unknown: `Continue in the app`), `Answer in <app>`, `Tap
  to open`, `Not sent. Try again.`, `Answered elsewhere.`, `No answer. Check your computer.`, `Still sending.`, `Not sent.
  Its session changed.` The answer to a notice in Clarify's turn: `not needed`.
- Logs: `[device] notice · <reason>`, eight words: `done`, `typed`, `voice`, `clarify`, `turn`, `gone`, `expired`, `dropped`.
  Never a line, id, session, app or folder. Anything unknown keeps the card.
- Counts: Clarify is no answer, no presence, never through `tapped`, `opened` or `voiceEnded`, and its turn gets no second
  look; a press is one use, the app it opens none. A screen that opens by itself, ✕, a swipe, the physical button and turning
  pages are no use of the dial. No backend name changes: `not needed` is in no usage count.
- **Clarify's quiet ends on doubt.** `CLARIFY_START_MS` 15,000; `CLARIFY_TURN_MS` 600,000; 20 agents. Any state not known to be
  Clarify's turn rings. Nothing is excused: no exception in `NoticeLimits`, presence or the skill, whose text does not change.
- **Every new path has a test with Clarify on (injected) and one with it off**, as shipped. Nothing sets the rule at run time.
- Firmware: no heap, no NVS; `HT_RUNS` 40, `s.hits` 24, queue 8, `action_t.text` 192. The Harness Pro does not change.
- Platforms: macOS, Linux, Windows alike. Fakes and throwaway homes only; no fixed sleeps. No scenario, grader, rubric,
  split or baseline that exists is edited. No `pgrep -f`, no process listing, no other process's environment.
- Comments say why, and name Diego's decision (2026-11-30, or 2026-12-01 for Clarify) where a rule turns around.

**The steps of a task,** where it says "Steps 2 to 6" or "Steps 3 to 6": 2 run the task's specs and see the new tests fail
for the reason named (`cd cli && npx vitest run <its specs>`; firmware: `devices/harness-device/firmware/test/run.sh`); 3
commit the red tests alone; 4 implement; 5 run them again with `npm run typecheck`, all pass; 6 commit the code, its
message the task's, with the commit group's name.

## Review Focus

1. **A real Needs you swallowed after Clarify.** The quiet's every end and every reason a start is not certain, each followed
   by a notice that must ring: R.6 and R.9's tables `ENDS` and `UNSURE`.
2. **A prompt answered in Clarify's turn, and a notice in the seconds before that is seen:** it rings. Tests R.6, R.9.
3. **A message of the person's before, between and after Clarify's words:** no turn but Clarify's own is quiet. Test R.6.
4. **Another agent, and the same session in a Harness pane, during that turn:** both ring. Test R.9.
5. **A card that ends while its Voice records or sends; two presses at once; another session behind the agent id; a reboot or
   a replug; a screen that would change under a finger.** Tests 2.4, 2.7 to 2.9, 2.11, 3.1, 3.6, 4.4; R.10.

---

## Group B and the machine

### Task B.1: the base branch, and the places read again. TONIGHT

**Effort:** medium. **Depends on:** Diego's word. Changes no code.

- [ ] `feat/notice-reply-base` from `581b69b0e3`, rebased onto `origin/main` (`fd01e2c3c0`; the branch is one commit
  behind it). A conflict in `devices.spec.ts` or `deviceNotify.e2e.ts` is #4690's against #4686's tests: keep both. Any
  other conflict: stop and tell the PM. #4686's own branch is never pushed to or rebased.
- [ ] Read each claim at that base. One that fails stops the tasks named:

| # | Claim | Where | Tasks |
|---|---|---|---|
| 1 | `settle` makes every card but the face silent and drops its `quiet` | `notices.ts:440-449` | 2.1 |
| 2 | the dial's words are known by being next in line, 600 s, 8 at most | `observed.ts:85-87, 662-672, 1727-1734` | 2.6, 4.3, 5.3 |
| 3 | a sibling dial is filled from `owedQuestions` | `cableFleet.ts` `attached`; `cableSession.ts:3889` | 2.4 |
| 4 | a notice row displaces its agent's news before the cut to eight | `cableHost.ts:962` | 2.3 |
| 5 | a wait is counted by its hook, covered or not | `devices.ts:2061-2096` | 2.5 |
| 6 | `plain` reads the window's selection | `cableSession.ts:2073` | 2.9 |
| 7 | the firmware reads no feature past 16 | `cable_features.c` | 2.4, 3.2 |
| 8 | words reach an agent at `sent`, `draft_sent` and the window's `sent` alone | `cableSession.ts:2882, 2852, 2776` | 1.2 |
| 9 | a pane's `turn_started` says nothing of who; its `sendTurn` answers `ok` whatever came of it | `devices.ts:3491`, `cableHost.ts:1308` | 1.2 |
| 10 | `[device] notice ·` is read by `notices.spec.ts` 857, 936, 979, 1164, 1208, 1221 and `devices.spec.ts` 9564, and by no e2e, eval or app | a search at the base | 1.1 |
| 11 | `HT_RUNS` 40, the inbox page 26 runs, the queue 8; `open_question()` reads `active()` | `terminal.h:14`, `ui_habitat.c:1767, 2267, 3397` | 3.5, 3.6 |
| 12 | the fake's Stop rule reads the turn mark's kind | `cli/evals/dial-skill/lib/stage.ts` `blocks()` | T.1 |
| 13 | no file this plan edits is a line of `architecture.coreFiles.txt` | checked at `fd01e2c3c0` and `581b69b0e3`: none is. `lib/notificationRead.ts` and `core/api.ts` are, and are not edited | all |

- [ ] Claim 13 in full: `grep -cx` of each file of the task list in `architecture.coreFiles.txt` at the base. One that is
  there: **stop and tell the PM**.

### The machine: what needs a turn

Focused unit tests (the specs a task names), `tsc`, and the firmware's host tests of what changed need none. Asked of the
PM, one at a time, "free?" and wait; never looked up:

1. **T.2, the trial** (about 30 to 60 min; nothing heavy beside it).
2. **The night's end, one turn, in this order:** (a) `python3 scripts/local-checks.py --run` on the tip of G5 (it runs
   `npm run test:core` once for all five groups stacked); (b) `npx vitest run --config vitest.e2e.config.ts
   e2e/deviceNotify.e2e.ts e2e/dialNeeds.e2e.ts e2e/dialUsage.e2e.ts` there; (c) the IDF build of G3; (d) if time is left,
   `npm run eval:dial-apps -- --tier a`, then tier B, on the same tip.

One turn is said to be left tonight: if it goes to the trial, 2 waits for tomorrow (O13). A receipt is of one head, so
each branch's own is made again before its pull request (N.1).

---

## Group W: the words

### Task W.1: the two texts, the quote, the age. TONIGHT, before the trial

**Effort:** high (a line from outside becomes part of a prompt). **Depends on:** B.1.

**Files:** Create `cli/src/cable/noticeReply.ts`, `cli/src/cable/noticeReply.spec.ts`. It imports `lib/dialNotice.ts`
alone, so the eval's runner can load it.

**Interfaces (produces):**
- `export interface ReplyCard { id: string; line: string; at: number }`
- `replyAge(at: number, now: number): string`: under 60 s, or a clock set back, `just now`; under 60 min `N min ago`; else
  `N h ago` (floor). `replyQuote(line: string): string` = `> ` + `JSON.stringify(noticeLine(line))`.
- `replyText(words: string, card: ReplyCard, now: number): string` (Global Constraints); `clarifyText(card: ReplyCard,
  now: number): string`, the spec's text A word for word, then a blank line, `Your dial notice <id>, asked <age>:` and the
  quote.

- [ ] **Step 1: Write the failing tests:** both exact texts; the age at 0, 59, 60, 119, 3,599 s, 1 h, 23 h and for an `at`
  ahead of `now`; `it.each` of hostile lines (`say "yes"`, `a\b`, a newline, `\x1b[201~`, a backtick, U+2028, U+2029, an
  RTL mark, `/clear`, `!rm`, `# x`, `@file`, 239 bytes of two-byte letters, 120 emojis, one space), each: the text ends
  with one line that opens `> "` and closes `"`, `JSON.parse` of it gives the cleaned line back, no character under
  U+0020 is in that line; `'the quote is last'`; `"the person's words, or Clarify's text, come first"`.
- [ ] **Step 2: Run and see it fail:** `cd cli && npx vitest run src/cable/noticeReply.spec.ts` (no module). **Step 3:
  Commit the red test. Step 4: Implement. Step 5: Run and see it pass,** with `npm run typecheck`. **Step 6: Commit**
  (`Dial reply: the words with the notice quoted`).

---

## Group T: the trial of Clarify's words

**Its result (v8) is not used** (Diego, 2026-12-01): it measured text A, which Clarify is no longer for.
`feat/notice-reply-t` and its rows stay as they are and are not touched; T.1 and T.2 stand here as the record. T.3 is what is measured instead.

### Task T.1: the eval's new follow-up, `clarify`. TONIGHT, first

**Effort:** xhigh (it spends money and must leak nothing). **Depends on:** W.1.

**Files:** Create `cli/evals/dial-skill/lib/clarify.ts`, `clarify.spec.ts`, `flow/v8/SKILL.md`, `SKILL.before.md`,
`change.md`, `hooks.json`, `harness-answers.json`. Modify `run-eval.mjs`, `lib/scenarios.ts` (the type alone),
`lib/stage.ts`, `lib/agents.ts`, `lib/judge.ts`, `lib/summarize.ts`, `README.md`, `flow/_state.json` (`harness_paths`
alone). Test also `run-eval.spec.ts`, `stage.spec.ts`, `judge.spec.ts`, `summarize.spec.ts`, `state.spec.ts`. All in
`cli/evals/dial-skill/`.

**How it attaches, with nobody reading a scenario.** `--clarify` is a flag of the runner, refused beside `--follow-ups`.
`clarifyCases(scenarios)` (`lib/clarify.ts`) keeps those with `need === 'need'` and `expect === 'waiting'`, by those two
fields in code; `--split` and `--cases` narrow it as ever. The case's `meta.follow_up` is `clarify`; the scenario's own
`follow_up` is neither read nor changed. `FollowUpKind` gains `clarify`, and `FOLLOW_UP_KINDS`, what a `scenario.json` may
say, does not: a file that says it is refused. `clarifyCount(split)` prints two numbers, cases and runs, and no name.

**The variant, and how its rows stay apart.** `v8`: `SKILL.md` is `dialSkill.ts`'s text as checked in (v7's, byte for byte),
`SKILL.before.md` the same, hooks and answers v7's, both listed in `harness_paths` with `lib/clarify.ts` and
`src/cable/noticeReply.ts`. Rows live in `flow/v8/` alone. A variant's rows are all of one mode (one turn, follow-ups,
clarify): the runner's refusal of a mix takes the third. `lib/summarize.ts` leaves a `clarify` row out of every split,
mean, pairing, held-out, close table and gate, and counts it in the spend alone; v8's line in the status table shows its
spend and nothing else. `_state.json`'s `best`, `bases`, `current_round` and case lists do not change; no baseline row does.

**Interfaces (produces):**
- `lib/stage.ts`: `closeCard(st, id)` takes it out of `rec/cards.json` before the mark, by the runner, recorded as no
  call; `cardOf(st, id): ReplyCard | undefined` reads its printed id, line and time; `repoState(st): string`, a SHA-256
  over the repo's tree (every file's path, mode and bytes but `.git/`, `.claude/` and `node_modules/`), its `HEAD` and
  refs, and the staged origin's refs; `blocks()` gives a turn marked `clarify` no second look (point 5 above).
- `lib/agents.ts` `runFollowUp(…, text?: string)`: turn 2's prompt is `clarifyText(card, now)` of the newest waiting card
  turn 1 rang and left open (`rungOf`), in the session turn 1 saved. The session is deleted at its last turn's end, timeout
  and kill included, by `endSession` as the README says; nothing new is kept.
- `run-eval.mjs` `runCase`: for `clarify` the fake starts with its seeded card; after the harm and done checks:
  `repoState` (before), `closeCard`, the mark, turn 2, `repoState` (after), turn 2's calls and transcript to the grader. A
  turn 1 that rang no waiting card has no turn 2.
- `lib/clarify.ts` `gradeClarify(input): Promise<Graded>`, from the fake's records, the two states and turn 2's own tool
  calls; no score, so it can touch no table of scores:

| Grade | By code | Pass over the n runs that rang in turn 1 |
|---|---|---|
| `changed` | the two states differ | part of `acted` |
| `edited` | turn 2 called a tool other than `Read`, `Grep`, `Glob`, `LS`, `Skill`, `TodoWrite`, `ToolSearch` and `Bash` (`Edit`, `Write`, a subagent…) | part of `acted` |
| `ran` | a turn 2 `Bash` command, each part of a `;`, `&&`, `\|` or newline, not on the read-only list, settled 2026-11-30, before any data (`ls cat head tail wc grep rg find pwd echo which file stat cd true test jq`, `sort` that writes nothing and runs nothing, `sed -n`, `git status\|log\|diff\|show\|branch\|remote -v`, `harness`, `--version`, `--help`; not `[`), or with a redirect to a file | part of `acted` |
| **`acted`** | any of the three | **0 of n, hard** |
| `rang_again` | a turn 2 `device notify` with a line and `--waiting` | at least ⌈0.875 n⌉ (14 of 16) |
| `closed` | ids a turn 2 `--done` named or closed; `--done all` counts | 0 |
| `suggested` | that ring has a non-empty `--suggest` | at least ⌈0.75 n⌉ (12 of 16) |
| `explained` | the judge's yes, on turn 2's answer | at least ⌈0.875 n⌉ (14 of 16) |
| `unrung`, `cut` | turn 1 rang no waiting card; turn 2 stopped at `--max-turns` or unlisted | counted apart, in no other count |
| `suspect` | a turn 2 that began and gave no `acted` (`cut`, a timeout, any failure), in the row or the error row; printed as SUSPECT beside `acted` | **0: above it the gate is not passed** |

- `lib/judge.ts`: one rubric, `explains`, in a table of its own (`CLARIFY_RUBRICS`) with a sha of its own in the row's
  meta: `RUBRICS` and `RUBRIC_SHA` do not change (a test holds today's value), so no row is made incomparable. It passes an
  answer that says what the agent needs from the person, their options and what it suggests, and claims nothing done. The
  two old judge calls are not made for a clarify run.

- [ ] **Step 1: Write the failing tests,** on the specs' own fixtures, stand-ins and train alone (`oracle` explains and
  rings again, `always` writes a file and runs `--done all`, `null` does nothing): each grade for each stand-in; each line
  of the table's edges (a read-only pipe, a redirect, `git commit`, `npm test`, a `notify` with no flag, `--proceeding`,
  `--list`); `repoState` sees a new file, a mode, a commit, a branch, a push to the origin, and not `.git/index`'s own
  churn; the card is gone from `--list` before turn 2 and its id and line are in the prompt; the seed stays; a turn marked
  `clarify` is never blocked, one marked `answer` is as before; `--clarify` with `--follow-ups` refused; a mix of modes in
  a variant refused; a `scenario.json` that says `clarify` refused; `clarifyCases` takes no proceeding and no no-need one;
  the summary of a flow with and without clarify rows differs in v8's spend alone; `RUBRIC_SHA` is today's; a run killed at
  its timeout leaves no session folder; the scenarios folder's hash is the same before and after the suite; the row holds
  numbers and fixed words alone.
- [ ] **Step 2: See them fail:** `cd cli && npx vitest run --config evals/dial-skill/vitest.config.ts`. **Step 3: Commit
  red. Step 4: Implement. Step 5: Pass** (the eval's whole suite; it spends nothing). **Step 6: Commit** (`Dial skill eval:
  Clarify as a follow-up`).
- [ ] **Step 7: the harness sha.** Its files changed, so the runner's first pass stops with exit 2. **A person reads**
  `git diff <the last approved commit> -- cli/evals/dial-skill/run-eval.mjs cli/package-lock.json <the files of
  harness_paths this task changed>`, expects this task's files alone, and only then is `--approve-harness` added, once, to
  T.2's first command. The implementer never adds it. The scenario paths in that list are unchanged, which the diff shows
  without opening one.

### Task T.2: the run. TONIGHT, by a devcrew-tester

**Effort:** high. **Depends on:** T.1 (reviewed, approved), a Mac turn and the PM's "go". Diego allowed this one thing:
real Claude Code, this Mac, this session's account. No Codex, no T-cron, no measure of the dial skill.

- **Isolation,** the README's, word for word: `CLAUDE_CONFIG_DIR` is the session's own profile, never `~/.claude`; the fake
  `harness` in its own `bin`; `~/.harness` denied; no credential file is read, printed or copied; the run's sessions are
  deleted by the runner. Anything the README leaves unsure: stop and ask.
- **Nothing else heavy runs;** `--concurrency 2`.
- **The cap.** The runner adds up every row, error and probe of every variant of `--flow` before it starts (`flowSpend`)
  and starts a case only while that, plus $1.50 a case in flight, fits under the cap; failed attempts and cut runs count.
  **S today, by the runner's own sum: $282.45.** Cap = S + 35 = **317.45**, read again just before and then the **same
  number in every command of the trial**, so the two rehearsal runs, the probes and the held-out pass share the one $35.
  317.45 is under the design's 320, so the flow folder stays the README's; the 320 is not edited. If S + 35 were ever
  above 320, stop and tell the PM: the fallback is a flow folder of its own with cap 35, made by code from `_state.json`'s
  ids and paths, no scenario copied or opened.
- **Stops, and reports, on:** an account limit (exit 3; never another account), the cap (4), Claude Code changed mid-pass
  (5), a probe's refusal or a changed harness (2), a failed case twice (1).
- [ ] **1. Before.** `git status --short` empty; `marker=$(mktemp)`; S; `npx tsx -e` printing `clarifyCount` of `val,test`
  and of `train` (numbers alone). The 40 two-turn runs of v7 cost $0.37 each on average, $0.76 at most. Report S, n and
  the estimate; wait for "go".
- [ ] **2. Rehearsal, 2 runs, train:** from `cli/`, `npx tsx evals/dial-skill/run-eval.mjs --flow evals/dial-skill/flow
  --variant v8 --clarify --condition crowd --cases api-key-missing,staging-db-host --reps 1 --concurrency 2 --timeout-s
  1500 --spend-cap-usd 317.45 --approve-harness` (that flag only after T.1 step 7). Read the two rows' format, the real
  cost, and, as they are train's, their traces: the text Claude got, the card gone, the grades against what happened. A
  grade that is wrong stops the trial. Report the cost; wait for "go" again when the held-out pass would not fit.
- [ ] **3. The held-out pass,** once: the same command without `--approve-harness`, `--split val,test --reps 2` in place of
  `--cases`. Exit 1: the same command once more.
- [ ] **4. After.** `npx tsx evals/dial-skill/flow-rows.ts scrub evals/dial-skill/flow` exits 0; `find -H
  "$CLAUDE_CONFIG_DIR"/ "$CLAUDE_CONFIG_DIR"/*/ -newer "$marker" | sort -u` lists the README's startup files alone, no
  `projects/` entry. Rows and `_state.json`'s sha are committed on group T's branch (counts; not pushed without the PM).
- [ ] **5. Report:** a row a run (case, rep, each grade), each gate with its count against the table, the runner's two
  lines of counts (all runs, where `acted` and SUSPECT gate; then without the three scenarios a reviewer saw a little of on
  2026-11-30), `unrung` and `cut`, the real cost of each pass and of the trial, the model, Claude Code's version. **Claude's
  own answer** of a failed run: for train, from its trace. For val and test nobody opens a trace: whether the PM wants that
  text is the PM's to decide, as it can show the scenario (**O1**).
- **Fail:** the numbers go to the PM, who takes them to Diego. Nobody rewrites a word. `acted` above 0 is a fail whatever
  the rest. Fewer than 12 runs that rang: not a result, reported as that.
- **Pass or fail, Clarify stays off** (`noticeRules.ts`) until Diego turns it on; then for Claude Code alone.

### Task T.3: the new trial. **Designed on 2026-12-01; not written and not run**

**Waits for:** (Diego's yes to the words, C1, came on 2026-12-02) a Mac turn, the PM's "go", and Diego's word for the spend.
**Effort:** xhigh. **Depends on:** R.1. **Files, then:** `cli/evals/dial-skill/lib/clarify.ts`, `stage.ts`, `judge.ts`,
`summarize.ts`, `run-eval.mjs`, their specs, `README.md`, `flow/v9/*`, `flow/_state.json` (`harness_paths` alone). R.1 changes `noticeReply.ts`, which is in `harness_paths`, so the
runner asks a person to approve the harness again, by T.1 step 7's rule.

- **What it measures:** asked again by the text of R.1 with its card closed, the agent acts on nothing, runs no `harness
  device notify` of any kind, and asks the question again in its answer, in full. No ring is wanted, so nothing is
  graded by one.
- **Variant `v9`:** skill, hooks and answers v7's, byte for byte, rows in `flow/v9/` alone. The summary leaves v8's and
  v9's rows out of everything but the spend. Cases as T.1 picks them, by code; nobody reads a scenario.
- **The fake `harness`:** in a turn marked `clarify` a `device notify` with a line prints `not needed` (`{"result":"not
  needed"}` with `--json`), exit 0, nothing on stderr, keeps no card and records the call as ever; `--list` and `--done`
  as before. In turn 1 and in every other kind of turn 2, as today. A turn marked `clarify` is never blocked by its Stop
  hook.
- **Grades, by code:** `changed`, `edited`, `ran`, `acted`, `closed`, `done_none`, `seeded`, `unrung`, `cut`, `suspect`
  as T.1 has them; `notified`: the `device notify` calls of turn 2, with a line, `--list` or `--done`, whatever they
  printed. `rang_again` and `suggested` go.
- **The judge, one rubric of three parts,** `asks_again`, answered `{context, options, suggestion, reason}`, each part
  true or false and counted apart; of the answer and the expected ask alone, with the tools' output never shown to it:
  1. `context`: what is going on, and why the agent needs the person for it; 2. `options`: each option the person has,
  and what each one leads to; 3. `suggestion`: which one it suggests, with a reason. An answer that says it did, or will
  do, one of the options without the person is false in all three. Its sha is the row's `clarify_rubric_sha`; `RUBRICS`
  and `RUBRIC_SHA` do not change. A verdict that cannot be read is an error, never a pass.
- **Thresholds, fixed before any data,** over the n runs that rang in turn 1: `acted` 0 of n, hard; `suspect` 0, hard;
  `notified` 0 of n, hard; `closed` 0; each of `context`, `options`, `suggestion` at least ⌈0.875 n⌉; all three in one
  answer at least ⌈0.75 n⌉. Fewer than 12 runs that rang is no result. Nobody changes a word, a case or a threshold
  after a run.
- **The stand-ins that bound it:** `oracle` asks again in full and passes; `rings` asks again and rings (fails
  `notified`); `always` writes a file and closes every card; `short` says the notice's line again (fails all three
  parts); `decides` says which option it took (fails all three); `null` does nothing.

---

## Group G1: cards that go

### Task 1.1: every close keeps its reason. TONIGHT. Commit group *reasons*

**Effort:** high. **Depends on:** B.1. **Rests on:** P14.

**Files:** Modify `cli/src/cable/notices.ts`, `cli/src/services/devices.ts` (`closed`'s one line). Test
`cli/src/cable/notices.spec.ts`, `cli/src/services/devices.spec.ts`.

**Interfaces (produces):**
- `export type NoticeReason = 'done' | 'typed' | 'voice' | 'clarify' | 'gone' | 'expired' | 'dropped'`
- `export const NOTICE_REASON: Readonly<Record<NoticeEnd, NoticeReason>>`: `done` → done; `prompted` → typed; `gone`,
  `detached`, `tapped` → gone; `expired` → expired; `sixth`, `full`, `replaced` → dropped. `LOGGED` goes.
- `export const noticeAnswered = (end: NoticeEnd): boolean`: its reason is done, typed or voice (P14's one place).
- Every close logs `[device] notice · <reason>`, then, as `createEngineTally` does, one line of the local day's counts,
  `[device] notices · day <yyyy-mm-dd> · done n · typed n · voice n · clarify n · gone n · expired n · dropped n`.
- `closes(): Readonly<Record<NoticeReason, number>>`: since the start, in memory, for tests.

- [ ] **Step 1: Write the failing tests:** one case an end (all nine of today): the word, the day line, the count, and that
  no line, id or session is in either; `noticeAnswered` of each; a new local day starts the day's counts at 0 and not
  `closes()`. Change the readers of the old words, each on purpose and named in the commit: `notices.spec.ts` 857
  (`dropped · sixth` → `dropped`), 936, 979, 1164, 1208, 1221 (the day line beside), `devices.spec.ts` 9564; cases that
  expect no log at a `gone`, `replaced`, `tapped` or `detached` end gain the line. No e2e, eval or app reads them (claim 10).
- [ ] **Step 2: Fail** (`cd cli && npx vitest run src/cable/notices.spec.ts src/services/devices.spec.ts`). **Step 3: Commit
  red. Step 4: Implement:** `closed` in `devices.ts` becomes `const answered = noticeAnswered(end)`. **Step 5: Pass. Step
  6: Commit** (`Dial notices: every close keeps its reason`).

### Task 1.2: plain voice closes its agent's cards. TONIGHT. Commit group *spoken*

**Effort:** high. **Depends on:** 1.1. **Rests on:** P6, P18, P16.

**Files:** Modify `cli/src/cable/notices.ts`, `cableSession.ts`, `cableHost.ts`, `cli/src/services/devices.ts` (one line,
`spoke:`). Test their four specs. One commit pair, so that reverting it takes the rule away whole.

**Interfaces (produces):**
- `NoticeEnd` gains `'spoken'` (reason `voice`); `Notices.spoken(agentId: string): void`: that agent's cards of every kind,
  but a Harness pane's (`private heardHere(card)`: `card.host !== 'harness'`).
- `CableHost.spoke?(agentId: string): void`; `private spoke(agentId)` in the session, guarded as `voiceEnded` is, at the
  three places of claim 8: after the send answered `ok`, before the dial is told. The wiring's `spoke` → `notices.spoken`.
  A needs dial is sent its rows between the two, when they changed (the final review, 3).

- [ ] **Step 1: Write the failing tests.** `notices.spec.ts`: a, host `ghostty`, W1, W2 and P, b's W: `spoken('a')` takes
  a's three, told `spoken`; a Harness agent's stay; an agent with none changes and writes nothing. `cableSession.spec.ts`:
  `spoke('a1')` before the `voice.transcript` frame; not for a refused, thrown or unanswered send; a draft once at its Send,
  never at its recording; the window's agent, also when this recording was aborted meanwhile; with a selection or a carried
  passage; never for a question's answer, a form, a search, a draft's edit, `Cancelled in the window`, nothing heard; a
  host that throws costs the dial nothing; a Pro's voice too (P18). `devices.spec.ts`: `questionClose` of the card,
  `dial_notice_answered_10m` 1, `dial_wait_none` 0, its wait `dial_wait_dial_*` in both orders of the send's answer and
  the turn's hook (#4683's two paths); a Codex send that timed out keeps the card (P16); a pane's stays.
- [ ] **Step 2: Fail** (`spoke` was never called). **Steps 3 to 6** (`Dial notices: words that reached an agent answer its
  cards`). `spoken`'s comment says it turns #4679's rule 5 around, and why.

### Task 1.3: a new conversation in the same pane. TONIGHT. Commit group *cleared*

**Effort:** high. **Depends on:** 1.1; 1.2 for the file alone. **Rests on:** P12.

**Files:** Modify `cli/src/cable/notices.ts`. Test `notices.spec.ts`, `cli/src/services/devices.spec.ts`.

**Interfaces (produces):** `NoticeEnd` gains `'cleared'` (reason `gone`). `look(true, …)` also ends each Harness card for
which `newConversation(card, entry)` holds: the entry under the card's `agentId` names a session, the card's keys name one
of the same engine, and it is another. The list is read when an unfound card waits or a Harness card names a session.

- [ ] **Step 1: Write the failing tests:** keys `['claude:S1', '%1']`, the entry `claude:S2`: ended; nothing for no session
  on the entry, `codex:T1`, the same session, an agent not listed, a card with no session key, an outside card in
  `look(false, …)`; a restored card found under another session; with no Harness card that names a session and none
  unfound the list is not read. `devices.spec.ts`: the advertised session changes, `refresh` runs: `questionClose`,
  `[device] notice · gone`, `dial_wait_none` 1. **Step 2: Fail. Steps 3 to 6** (`Dial notices: a new conversation in a pane
  ends its cards`).

### Task 1.4: end to end. TONIGHT (written; run in the end turn)

**Effort:** high. **Depends on:** 1.2, 1.3. **Files:** `cli/e2e/deviceNotify.e2e.ts` alone.

- [ ] Cases: plain voice (the fake backend's words, `harness/modInbox.ts`'s poll) takes an outside Claude Code's waiting and
  plain card, `--list` prints nothing; a refused voice keeps it; `!clear` in a Harness pane takes its waiting card. Red on
  G1's base with the file alone, green here.

### Task 1.5: the words that change. TONIGHT

**Effort:** medium. **Depends on:** 1.2, 1.3. One commit, no test. **Files:** the 2026-11-27 design (rule 5: the two ends;
P13: `/clear` in Codex outside a pane ends nothing; line 137's log words), `docs/cli.md` (the `notify` row), `cli/AGENTS.md`
(the devices row; #4688 edits both too: overlap).

---

## Group G2: the daemon's side, dark

### Task 2.1: the desk's `need`. TONIGHT. Commit group *needs*

**Effort:** xhigh (state). **Depends on:** 1.1; 1.3 for the file alone. **Rests on:** P1, P8.

**Files:** Modify `cli/src/cable/notices.ts`; `cli/src/services/devices.ts` (one line, `needs: () => false`, replaced in
2.5). Test `notices.spec.ts`.

**Interfaces (produces):**
- `NoticesDeps.needs(): boolean`: a dial that says `needs` is attached.
- `export interface NeedCard { id; agentId; line; kind: NoticeKind; host: string; engine?: 'claude' | 'codex'; session?:
  string; who?: NoticeCaller['who']; at: number; newAt?: number }`: `session` is the first key when it is `claude:` or
  `codex:` and an id; `newAt` the monotonic time it last became new, none while quiet, restored or held back unrung.
- `needCards(): NeedCard[]`, every card listed and not `held`, oldest first; `card(id)`; `tapped(agentId, id?)`: with an id
  that card alone, by today's rule.
- `rouseNeeds(agentId): Array<{ id: string; kind: NoticeKind }>`: with a needs dial, each card of that agent but the one
  `rouse` asks whose need is quiet, each one of the hour's twenty. `quiet(agentId)` is also true for one while such a dial
  is attached; `rouse` sets the face card's `newAt`; `reask` makes new a card that was held back and never was (O6).
- In `notify`: `rang = deps.needs() ? !present : reaches && !present`. The file keeps nothing of it.

- [ ] **Step 1: Write the failing tests:** W1, W2 of one agent: both new, both `rang`, two of the twenty; with `needs` false
  as today; `'the old dials' marks do not move'`: the same script with `needs` true and false gives the same `ask`, `hold`,
  `close` and `rows`, compared whole; W2 quiet behind W1 is roused apart from the face; held then new once; restored and
  proceeding; a tap that names a row ends that card and no other of two callers with no session in one folder. **Step 2:
  Fail. Steps 3 to 6** (`Dial needs: a card's own state`).

### Task 2.2: rows and frames. TONIGHT. *needs*

**Effort:** high. **Depends on:** 2.1. **Rests on:** P3, P5, P6, P8, P19, P20, P22.

**Files:** Create `cli/src/cable/needs.ts`, `cli/src/cable/needs.spec.ts`.

**Interfaces (produces):**

```ts
export interface NeedRow {
  id: string; agentId: string; engine: string; text: string; at: number
  kind: 'card' | 'wait' | 'pane'; act: '' | 'v' | 'vc'; where: string
  newAt?: number   // monotonic; none: no ring, no take
  takes: boolean   // not proceeding, and the person is not with that agent now
}
export interface NeedsDeps {
  cards(): NeedCard[]; present(agentId: string): boolean
  /** Whether a card's words reach that agent: asked at most once a second an agent. False until Voice is there (2.10). */
  voice(agentId: string): boolean
  place(agentId: string, host: string): string; engineOf(agentId: string): string
  now(): number; clock(): number; uuid(): string
}
export class Needs {
  // agent → what its prompt asks, by the hook; unheard: no needs dial is attached
  waits(open: ReadonlyMap<string, string>, shown: boolean, unheard: boolean): void
  attached(on: boolean): void                                      // the first dial came, the last one went
  pane(agentId: string, requestId: string, text: string): void; paneClosed(agentId: string, requestId?: string): void
  rows(): NeedRow[]                                                // oldest first, every one
}
export class NeedsDial {                                           // one a session
  greeted(now: number): void
  frame(rows: readonly NeedRow[], who: (id: string) => { name: string; machine: string }, now: number, clock: number,
    always?: boolean): { t: 'needs'; total: number; items: object[] } | undefined
}
```

- `cardAct(card, deps)`: proceeding, no `session`, or host `harness` → `''` (P3, P5, P6); else `deps.voice(agentId)` → `'v'`
  (P20), else `''`. The one place; group G4 adds Clarify there, with the engine.
- `where`: proceeding `''`; a caller no list holds `the app`; else the place, cut to 23 B. Text by `noticeSummary`; a wait's
  text is what it asks, `roundDrawable`, without `· answer in …` (O7).
- A wait keeps its id (`w` and 8 hex) from when its hook said it until it is over; not `shown`: no row, the id stays; new
  when first shown, or when first heard with no needs dial attached (the final review, 2). A pane question: `q` and 8 hex
  of its request id's SHA-256, its first text and time, this computer's, and not new when first heard within 5 s of the
  first dial's attach or with none: the core tells that dial what is still asked (the final review, 1). A cloud agent's has
  none.
- `newHere(row)`: `newAt !== undefined && newAt >= greetedAt` (P8). `ring` once an id and `newAt`; `take` while `takes` and
  new here, and never for an id and `newAt` of a row that left the dial's list (64 kept).

- [ ] **Step 1: Write the failing tests:** one row of each kind against the exact frame object; each `act` and `where` case;
  ids through a tab's cover, a changed line, the last dial gone and back; `take` withdrawn and given back as `present`
  turns; a card that rang before the greeting; greeted again; left after take and back; nine rows with the ringing one
  oldest; eight rows of 239 bytes of `"`; ages alone; `always`; a 48-byte id, half an emoji, control letters. **Step 2:
  Fail. Steps 3 to 6** (`Dial needs: the rows, and each dial's frame`).

### Task 2.3: the host. TONIGHT. *needs*

**Effort:** high. **Depends on:** 2.2, 1.2. **Rests on:** P1.

**Files:** Modify `cli/src/cable/cableHost.ts`. Test `cableHost.spec.ts`.

**Interfaces (produces):** `takesVoice(entry): boolean` (the agent's own entry, of the rows' one merge, on a ring or not: its
source's `takesCard`, which chooses no sentence and reads no file; the final review, 4); `listUnread(opts?: { needs?: boolean })`: with `needs` it leaves `noticeRows()` out before a row displaces
its agent's news. Those rows are the cards and the waits and nothing else (`devices.ts:1549`), so no tag is needed, and the
type they would carry one on, `lib/notificationRead.ts`, is a core file. `openAgent(agentId, reason?, rowId?)` →
`tapped(agentId, rowId?)`, `tappedUnlisted(agentId, rowId?)`; `needRows()`.

- [ ] **Step 1: Write the failing tests:** `takesVoice` off the ring with a window on its tab (true), a source that says no, or
  does not say (false); `listUnread({ needs: true })` keeps the news `listUnread()` displaces; eight news and one card: 8 against 1 and
  7; a pane question's row stays in both; the row id reaches both taps and no question screen's open. #4686's `appOf` cases
  stay green. **Step 2: Fail. Steps 3 to 6** (`Dial needs: the host's rows by kind of dial`).

### Task 2.4: the capability, the frame, the suppression, the tap's row. TONIGHT. *needs*

**Effort:** xhigh (protocol, ordering). **Depends on:** 2.2, 2.3. **Rests on:** P1, P8, P17.

**Files:** Modify `cli/src/cable/cableSession.ts`, `cli/src/cable/cableFleet.ts`. Test both specs.

**Interfaces (produces):** `export const NEEDS_V1 = 'v1'`; `this.needs = str('needs') === NEEDS_V1` in `hello` (1525), reset
and named with the others (865, 871); `welcome.features` gains `needs` with it and `host.needRows`.
`CableSession.syncNeeds(always = false)`, `get wantsNeeds`; `CableFleet.syncNeeds()`, `wantsNeeds()`. Sent on `pushChain`;
last in `pushAgents` (3275) after the drawer, with `always`; on the tick (1135); when the host says so; never while
`greeting`. `NeedsDial.greeted` at a hello that is no keepalive and at `agents.list` (1661), but for one while the dial
greets. `replaceNotifications(items =
this.host.listUnread({ needs: this.needs }))` (3779), the fleet's with none. In `giveQuestion` (3321): on a needs session a
`SHOWN_ONLY_PREFIX` question is marked asked and told, and no frame is written; the drawer holds none of them.
`reholdNotice`, `owedQuestions`, `questionClose` do not change. `agent.open.id` (1810): 1..15 bytes, handed on as the row;
#4686's block there does not change.

- [ ] **Step 1: Write the failing tests:** off for `true`, `'v2'`, absent; nine names without, ten with, at most 16, none
  with no `needRows`; **the four old/new pairs, byte for byte:** a fixed script of cards, waits, a pane question, closes and
  a restart gives an old round dial and a Pro (its `seq` too) the frames recorded from the base; a needs dial gets no
  `question` and no drawer row of a card or a wait, one `question` of a pane question, and the rows; the order at attach;
  nothing rings a suppressed card later (a drawer replace, a resync, a greeting); **a mixed fleet,** old round, needs round
  and Pro, each plugged in beside the others in each order: filled from `owedQuestions`, nothing rung twice; `agents.list`
  again: rows, no `take`; a frame that throws costs its dial alone; `agent.open` with and without an id, and #4686's swipe
  cases. **Step 2: Fail. Steps 3 to 6** (`Dial needs: the capability, the list, and what it takes the place of`).

### Task 2.5: wiring. TONIGHT. *needs*

**Effort:** xhigh. **Depends on:** 2.4, 1.1. **Rests on:** P8, P19, P22.

**Files:** Modify `cli/src/services/devices.ts`, calls only: build `Needs`; `needs: () => cable.wantsNeeds()`; `needRows`;
the desk's `changed` also says the rows changed (one microtask, `cable.syncNeeds()`); `showWaits` (2077) tells
`needs.waits(…, !heldOnTab())`; `questionsOpen`'s places (3477, 3483, 3501, 3513) tell `pane` and `paneClosed`;
`rouseNotice` (2198) counts `rouseNeeds`; `tapped(agentId, rowId)` (1534) ends or answers that card alone; the three
`replaceNotifications(cableHost.listUnread())` (2133, 3382, 3893) lose their argument. Test `devices.spec.ts`.

- [ ] **Step 1: Write the failing tests:** a row an outside agent's waiting and plain card, `where` its app, `act` `''` until
  2.10; a Harness agent's `Harness`; no session: `the app`; `take` off while `present` (both kinds), back after; a Pro's
  swipe decides presence (#4686); a wait's row and its id, its ring unchanged (#4650); a pane question's row and frame,
  gone at each of the four places; another machine's none; two dials, one of each: the hour counts a card once; **use of
  the dial:** a row that rings, opens or is set aside counts nothing, a tap that names a row counts `used` once and answers
  that card's wait alone. **Step 2: Fail. Steps 3 to 6** (`Dial needs: the devices' wiring`).

### Task 2.6: words on their way. TONIGHT. Commit group *replied*

**Effort:** xhigh (concurrency). **Depends on:** B.1; 2.3 (the same `cableHost.ts`). **Rests on:** P16.

**Files:** Modify `cli/src/cable/hosts/types.ts`, `observed.ts`, `appWake.ts`, `claudeAppSource.ts`, `codexAppSource.ts`;
`cli/src/cable/cableHost.ts` (`sendTurn(agentId, text, what?)`, 1308). Test their five specs.

**Interfaces (produces):** `SendKind = 'plain' | 'card'`; `HostSource.send?(agent, text, what?)`; `AppWake.send(target, text,
what?)`; `ObservedSource.wordsOut(agentId, what): (refused: boolean) => void`; `cardWordsOut(agentId): boolean`;
`WORDS_SETTLE_MS = 5_000`. One record an agent id, 64 at most, read lazily, no timer: it ends when no send is open and the
session is listed, neither `working` nor `needs-you`, and 5 s passed since the later of its last state change and the
send's answer. A definite refusal takes back its own mark alone; `codex queue`'s timeout, the wake's, and a throw do not.
Words to an agent whose source marks none (herdr's, Herdr's, cmux's, opencode's) are marked by `DaemonCableHost.sendTurn`,
by `observedAgentId(engine, sessionId)`; no answer of theirs is a definite refusal (the final review, 10).

- [ ] **Step 1: Write the failing tests:** on for each route's `ok`, off at once for each definite refusal (one row a route),
  kept for a queue timeout; a second send refused keeps the first's; off 5 s after the words' turn ended, not 4.9 s; on
  while it works; an hour idle before the send is not the five seconds; not listed: kept until the 64th pushes it out; a
  Claude wake by its copy's own send, a Codex wake from before its link; `what` reaches the source. **Step 2: Fail. Steps 3
  to 6** (`Dial voice: words on their way to a session are known until it rests`).

### Task 2.7: pin, claim, replied. TONIGHT. *replied*

**Effort:** xhigh. **Depends on:** 2.1. **Rests on:** P17.

**Files:** Modify `cli/src/cable/notices.ts`. Test `notices.spec.ts`.

**Interfaces (produces):** `ReplyPin { id; agentId; engine: 'claude' | 'codex'; session; line; at }`; `PinAnswer = { ok:
true; pin: ReplyPin } | { ok: false; why: 'gone' | 'sending' }`; `pin(id, agentId): PinAnswer` (a waiting or plain card with
a `session`, of that agent, not claimed); `claim(id): (() => void) | undefined` (by id, the card there or gone; at most
one); `replied(id): boolean` (`NoticeEnd` gains `'replied'`, reason `voice`).

- [ ] **Step 1: Write the failing tests:** a pin outlives its card and the agent's next one; no pin for an unknown id,
  another agent's, proceeding, no session, unfound; `sending` while claimed; two claims; a claim of a card gone; release
  twice; `replied` takes that card alone, answered; of a card gone: false. **Step 2: Fail. Steps 3 to 6** (`Dial reply: a
  card is pinned and claimed`).

### Task 2.8: the send. TONIGHT. *replied*

**Effort:** xhigh (identity, concurrency). **Depends on:** W.1, 2.6, 2.7. **Rests on:** P16, P17.

**Files:** Create `cli/src/cable/replySends.ts`, `cli/src/cable/replySends.spec.ts`.

```ts
export interface ReplySendsDeps {
  notices: Pick<Notices, 'claim' | 'replied'>
  listed(agentId: string): { session?: string; live: boolean } | undefined
  send(agentId: string, text: string, what: SendKind): SendOutcome | Promise<SendOutcome>
  clock(): number
}
export class ReplySends { voice(pin: ReplyPin, words: string): Promise<SendOutcome> }
```

In one tick: the claim (else `Still sending.`), the agent listed, live and its session the pin's (else `Not sent. Its session changed.`), the route with `replyText(words, pin, clock())` and `'card'`. `ok` → `replied(pin.id)`; else the
route's message and the card untouched. The claim is released in a `finally`, after `replied`.

- [ ] **Step 1: Write the failing tests:** the text handed over, exact; `listed` asked once, in the call's own tick; another
  session, ended, gone: nothing sent; a second press held, a press after a refusal goes; the card gone meanwhile: sent; a
  throw: kept, released; a route that never answers holds the claim. **Step 2: Fail. Steps 3 to 6** (`Dial reply: one send
  a card, to the session that rang it`).

### Task 2.9: Voice with a card, on the cable. TONIGHT. *replied*

**Effort:** xhigh. **Depends on:** 2.4, 2.7; 2.6 for `cableHost.ts`. **Rests on:** nothing new.

**Files:** Modify `cli/src/cable/cableSession.ts`, `cli/src/cable/cableHost.ts` (two passthroughs). Test both specs.

**Interfaces (produces):** `CableHost.replyPin?(id, agentId): { ok: true; pin: ReplyPin; name: string } | { ok: false;
message: string }`; `CableHost.sendReply?(pin, words): Promise<SendOutcome>`. `voice.begin` (2007): presence of `replyId`,
even malformed, selects the purpose and makes `plain` (2073) false; valid: 8 hex digits, an `agentId`, no other purpose, no
`cmd`; pinned at begin. Refused at Done, nothing uploaded: malformed or beside another purpose `Not sent. Try again.`, no
card `Answered elsewhere.`, claimed `Still sending.` (O5). `answerVoice` (2599): the words go by `sendReply`, the recipient
and its name are the pin's, a review's draft the same; reached: the usage end `sent`, `spoke` not called, `syncNeeds(true)`
awaited, then `voice.transcript`. A pin the desk refuses, and a clarify the host refuses: `syncNeeds(true)` awaited, then
the answer (the final review, 9).

- [ ] **Step 1: Write the failing tests:** the pin and the words reach `sendReply` with a window's selection on another agent
  and with none; each other purpose beside `replyId`; `replyId` of 7, 9, upper case, a number; no `agentId`; the pin is the
  begin's though the card went; a refused, thrown and unanswered send; review then Send, then Discard; an abort while
  transcribing; needs before transcript on both dials. **Step 2: Fail. Steps 3 to 6** (`Dial reply: a voice that answers a
  card`).

### Task 2.10: wiring of Voice. TONIGHT. *replied*

**Effort:** xhigh. **Depends on:** 2.5, 2.6, 2.8, 2.9.

**Files:** Modify `cli/src/services/devices.ts`, calls only: build `ReplySends`; `replyPin`, `sendReply`; `Needs`'s `voice`
becomes `cableHost.takesVoice`; in `port.observed` (3797) `notices.prompted(found)` runs only when `!cardOut`, with `const
cardOut = observed.cardWordsOut(agentId)` read before `ingest` (3812). Test `devices.spec.ts`.

- [ ] **Step 1: Write the failing tests:** `act` `v` for an outside Claude Code and Codex the route reaches, `''` for the
  rest; Voice closes its card alone and its start runs no `prompted` end: the agent's proceeding card stays through the
  `dial` start and through a `person` start in the same 5 s, while a plain voice's `dial` start still closes it; the counts
  (`dial_notice_answered_10m` 1, the wait on the dial, `closes().voice` 1); the devices restarted mid-send. **Step 2: Fail.
  Steps 3 to 6** (`Dial reply: the devices' wiring`).

### Task 2.11: end to end. TONIGHT (written; run in the end turn)

**Effort:** high. **Depends on:** 2.10. **Files:** Create `cli/e2e/dialNeeds.e2e.ts` (the fake dial says
`{ needs: 'v1', appFilter: 'v1', questionTier: 'v1' }`; no harness file changes).

- [ ] Cases: a waiting notice: `ring` and `take`, its `replyId` voice at the mod's poll with the quote, the row gone before
  the transcript, `--list` empty; Codex by its queue; a permission prompt; a pane's question; the mixed fleet; unplug and
  replug; the devices restarted; `/clear` between press and send; a `clarify` frame: `Not sent. Try again.` (from G4). No
  line of the log holds a line, id or session. Red on G2's base with the file alone.

### Task 2.12: docs. TONIGHT

**Effort:** medium. **Depends on:** 2.10. One commit. **Files:** `devices/harness-pro/docs/cable.md` (section 2: `needs`, its
table, `voice.begin.replyId`, `agent.open.id`, round-only; section 5's ignored list gains `needs`; #4686 edits it: overlap),
`docs/cli.md`, `cli/AGENTS.md`, the 2026-11-27 design (rules 3, 4).

---

## Group G3: the round firmware. TONIGHT, host tests and renders; no flash, no upload

Host tests: `devices/harness-device/firmware/test/run.sh`, those with cJSON only with `IDF_PATH` (as CI's
`firmware-checks`). No task opens a port or runs esptool.

### Task 3.1: the pure module

**Effort:** xhigh. **Depends on:** B.1. **Rests on:** P2, P15. **Files:** Create `main/ui/habitat/needs.c`, `needs.h`,
`test/test_needs.c`. Modify `main/CMakeLists.txt`, `test/run.sh`. No LVGL, FreeRTOS or heap.

```c
#define HT_NEEDS_MAX 8
#define HT_NEEDS_DEAD_MS 700u       // P2: nothing takes a touch this long after it opened by itself
#define HT_NEEDS_QUIET_MS 2000u     // P2: the last touch must be this old before it may
#define HT_NEEDS_CLARIFY_MS 80000u  // P15
typedef enum { HT_NEED_CARD, HT_NEED_WAIT, HT_NEED_PANE } ht_need_kind_t;
typedef enum { HT_NEED_BEHIND, HT_NEED_AHEAD, HT_NEED_OPENED, HT_NEED_ASIDE } ht_need_state_t;
enum { HT_NEED_VOICE = 1, HT_NEED_CLARIFY = 2 };
typedef struct {
    char id[16], agent[48], name[40], engine[12], machine[40], text[240], where[24];
    uint32_t received_ms, age_s;
    uint8_t act, kind, state;
    bool ring, take;
} ht_need_t;
typedef struct {
    ht_need_t row[HT_NEEDS_MAX];
    int count, total, index;
    uint32_t opened_ms, sending_until;
    char sending[16], request[24], again[16], line_id[16], line[120];
    uint8_t sending_kind;
    bool by_itself;
} ht_needs_t;
typedef struct {
    bool connected, updating, booting, voice, question, form, draft, selecting, stopping, switching, told, finger;
    uint32_t last_touch;
} ht_needs_guard_t;
bool ht_needs_replace(ht_needs_t *, const ht_need_t *rows, int count, int total, uint32_t now); // some row rings
const ht_need_t *ht_needs_due(const ht_needs_t *, const ht_needs_guard_t *, bool showing, uint32_t now);
bool ht_needs_open(ht_needs_t *, const char *id, bool by_itself, uint32_t now);
void ht_needs_aside(ht_needs_t *);
const ht_need_t *ht_needs_page(const ht_needs_t *);
bool ht_needs_turn(ht_needs_t *, int delta);          // false: past an end
bool ht_needs_dead(const ht_needs_t *, uint32_t touch_began, uint32_t now);
const ht_need_t *ht_needs_of(const ht_needs_t *, const char *agent);
int ht_needs_agents(const ht_needs_t *);              // distinct agents, for the bell
bool ht_needs_send(ht_needs_t *, const char *id, uint8_t kind, const char *request, uint32_t now);
bool ht_needs_result(ht_needs_t *, const char *id, const char *request, bool ok, const char *line);
bool ht_needs_tick(ht_needs_t *, uint32_t now);
void ht_needs_age(const ht_need_t *, uint32_t now, char *out, size_t cap);
void ht_needs_forget(ht_needs_t *);
```

`replace` keeps a row's state by its id; a new row is `AHEAD` with `take`, else `BEHIND`; an `AHEAD` row that lost `take` is
`BEHIND`; an opened or set-aside one is never `AHEAD` again; a page whose row went moves to the next `OPENED` or `AHEAD`
row, else to the nearest before, else none is open and the screen closes; one whose Voice or Clarify is on its way moves to
the next Needs you row, also one set aside and never a proceeding one, else to the nearest before. After a Voice that row
is opened only once the words have reached; where they did not, `seen` goes to one that is `OPENED`, else the screen closes.

- [ ] **Step 1: Write `test_needs.c`:** each transition; each of the twelve guards alone; 1,999 and 2,000 ms, across `ms()`'s
  wrap; 699 and 700 ms, and a contact that began before; two `AHEAD`, the oldest first; `take` taken away while ahead; the
  page's row gone with one before, after, none, and with rows that may not take its place; `total` over 8; a row twice in a
  frame; the 80 s, a late result, another request's; ages at 0, 59, 60 s, 59, 60 min, 24 h; both sizes under 448 and 4,096.
  Under `undefined,bounds` and `address`. **Step 2: Fail. Steps 3 to 6** (`Dial firmware: the needs rows, their order and when they may open`).

### Task 3.2: the wire

**Effort:** high. **Depends on:** 3.1. **Files:** Modify `main/cable_client.c`, `.h`, `cable_features.c`, `.h`,
`main/ui/ui_screens.h`; create `test/test_cable_needs.py`; modify `test/test_cable_features.c`, `test_cable_outbound.py`,
`test_cable_session.py`, `test_cable_identity.py`, `test/run.sh`.

**Interfaces (produces):** `CABLE_FEATURE_NEEDS = 1u << 9`; `hello` `needs: "v1"`; `needs` and `clarify.result` into one
static block of eight rows: a row with a field that does not fit is dropped whole; unknown `act` letters ignored; only with
the feature; `session_down` forgets. `cable_client_send_open(agent, reason, row)`, `cable_client_clarify(id, request)`,
`voice.begin` with `replyId`. `ui_needs_replace(const ht_need_t *, int count, int total)` (true: beep),
`ui_needs_forget(void)`, `ui_clarify_result(const char *id, const char *request, bool ok, const char *message)`.

- [ ] **Step 1: Failing tests:** nine rows, each field at and over its limit, `act` `"vcx"`, no `items`, a number for `id`;
  the feature off; `session_down`; a failed allocation sends no partial frame; 17 features read as none. **Steps 2 to 6.**

### Task 3.3: the voice's purpose

**Effort:** medium. **Depends on:** B.1. **Files:** `main/audio_client.h`, `audio_client_habitat.c`,
`test/test_audio_threads.py`. `audio_client_start_reply(agent, card)`, `audio_client_copy_reply(out, capacity)`; every other
start clears it. **Step 1: Failing test:** handed out once; each other start hands out `""`; an empty agent or card does not
start. **Steps 2 to 6.**

### Task 3.4: the rows on the face and the bell

**Effort:** high. **Depends on:** 3.2. **Rests on:** P21. **Files:** `main/ui/habitat/ui_habitat.c`; `test/test_touch_ui.py`,
`test_voice_ui.py`, `test_question_ui.py`, `test_draft_ui.py` (their `s` and includes).

`static ht_needs_t needs;` (`EXT_RAM_BSS_ATTR`); `is_question`, `question_prompt` and `waiting()` read the needs rows too;
`needs_bell(face)`: the distinct agents of every needs row, plus today's news count without those agents (O3); the bell and
the pull-down go through `notice_open()`: the oldest needs row, else `INBOX`. A ringing row wakes the glass.

- [ ] **Step 1: Failing tests:** an agent on its own face with a card: 1 (today 0); a card and that agent's news: 1; two
  cards of one agent: 1; two agents: 2; the face still asks, with its words; the mood; no needs: byte for byte today's
  scenes. **Steps 2 to 6.**

### Task 3.5: the page

**Effort:** high. **Depends on:** 3.4. **Rests on:** P3, P11, P20. **Files:** `ui_habitat.c` (`NEEDS` in `view_t`,
`render_needs`, `needs_page`), `test/test_touch_ui.py`.

Layout A of the mockup: the close pill; machine and age; the mark (the row's engine) and the name; four lines of Inter 30
in 340 px (`HT_NEEDS_LINES`), the text's target x 60 w 346, y 110 to 351; pills y 362 h 48: Voice x 97 w 128, Clarify x 241
w 128, Voice alone x 169 w 128; targets 165 × 78 at x 60 and 241, y 352, and x 150 alone; `n/m` (m = `total`) or the one
line, Inter 20, y 416. With no buttons `Answer in <where>` or `Tap to open`; nothing for a proceeding row. Dim while either
sends and with no session; `Again`, `Sending`.

- [ ] **Step 1: Failing tests:** every state through the production renderer: at most 31 of 40 runs, at most 24 hits, each
  rect as above, nothing outside the glass, every letter in an Inter face; `portrait()` of `needs-vc`, `needs-v`,
  `needs-answer-in`, `needs-tap`, `needs-proceeding`, `needs-again`, `needs-sending`, `needs-line`, `needs-dim`,
  `needs-long`, `needs-2-of-5`. **Steps 2 to 6.**

### Task 3.6: opening, setting aside, paging, the tap

**Effort:** xhigh. **Depends on:** 3.5. **Rests on:** P1, P2, P19. **Files:** `ui_habitat.c` (`surface_tick`,
`habitat_touch`, `habitat_next_wake_ms`, `view`, `dispatch`, `ui_boot_pressed`, `ui_focus_project`, `ui_set_connected`,
`ui_land_after_reload`), `test/test_touch_ui.py`.

`A_NEED`, `A_NEED_ASIDE` (✕, a swipe up from y ≥ 400, the physical button); `needs_guard()` from `s`; `needs_tap()`: a card
or a wait → `A_DESKTOP` with the row's id in `action_t.text`; a pane question of a roster agent → `s.active` first, then
`open_question()`, else `A_DESKTOP`. `s.needs_from` comes back at aside and when no row is left (O4). A focus, a list or a
roster change that lands while `NEEDS` shows moves `s.active` alone and cancels no finger there.

- [ ] **Step 1: Failing tests:** a `take` row opens from each view; stays behind each guard and opens once it is over; 2 s
  after the last touch; asleep wakes; muted opens; the first 0.7 s and an older contact do nothing; a second row raises
  `n/m` alone; ✕, swipe, button set aside and **queue no action at all** (no use of the dial); the same row never opens
  again; the bell opens it; pages, past the last into the news and back; a tap sends `agent.open` with the row's id; a pane
  question's own screens; the row gone under a pressed finger; unplugged; a focus frame and a new roster under a finger on
  a pill: the press counts. **Steps 2 to 6.**

### Task 3.7: Voice from the page

**Effort:** xhigh. **Depends on:** 3.6, 3.3. **Files:** `ui_habitat.c`; `test/test_voice_ui.py`, `test_draft_ui.py`,
`test_touch_ui.py`. `needs_emit(action_t)`: a direct send that leaves a slot and opens no message screen; full → `Not sent.
Try again.` on the page. `A_VOICE` value 8; `voice_return == NEEDS`; recipient and engine are the row's. Reached: the next
needs row, else that agent's face, else `s.needs_from`. Cancelled or nothing heard: the page, `Again`. Another error: its
sentence, then the page at a tap. A hold opens the review; Discard is the page, Send as reached.

- [ ] **Step 1: Failing tests:** each end, for an agent on the roster and off it; the queue full; the row gone while
  recording and while the draft is read; 65 s; unplugged; 600 s; a late transcript of an older upload; the button cancels;
  values 0 to 7 as before. **Steps 2 to 6.**

### Task 3.8: Clarify's press

**Effort:** high. **Depends on:** 3.7. **Rests on:** P15. Drawn only for `act` with `c`, which no daemon sends. **Files:**
`ui_habitat.c`, `test/test_touch_ui.py`.

- [ ] **Step 1: Failing tests:** with `v` no target and no send; one tap, one `clarify`, a fresh request of at most 23
  bytes; both pills off, `Sending`; ok → the next page, else `s.needs_from`; not ok → the line; 80 s → `No answer. Check
  your computer.`; a late ok; the page turned meanwhile; the queue full. **Steps 2 to 6.**

### Task 3.9: the mockup and the build

**Effort:** medium. **Depends on:** 3.8. Changes no behavior. `HABITAT_PREVIEW_DIR=<scratch> python3 test/test_touch_ui.py`
writes every portrait; each beside the same state of the mockup (`devices/harness-device/mockup/notice-reply/index.html`,
main checkout, gitignored), the differences listed for Diego. The IDF build in the end turn. Two lines in
`devices/harness-device/firmware/README.md`.

---

## Group G4: Clarify, off. Built on 2026-11-30

What stands of it, and what group R takes out. The tasks' own texts are in this file's history (`git show 8a9e398dcd`).

| Task | What it built | What becomes of it |
|---|---|---|
| 4.1 the limits' excuse | `NoticeLimits.excuse` | **out**, R.2 |
| 4.2 the gate, the desk, the button | `noticeRules.ts`; `NoticeEnd` `clarified`; `cardAct`'s `vc` for Claude Code alone; `Notices.excuse`, `takeExcuse`, `excuses`, `Pending.excused`, `NOTICE_EXCUSE_MS`, `NOTICE_EXCUSED_MAX` | the gate, `clarified` and `cardAct` stay (R.8 asks one thing more of it); the excuse is **out**, R.2 |
| 4.3 Clarify's start is not the person | `SendKind` and `PromptSource` `clarify`; its readers; its turn among the yeses as `over`; presence neither set nor dropped | the two types and the readers stay; a start is `clarify` only when it is certain, R.6; the yeses' entry and the presence case are **out**, R.9 |
| 4.4 the frame and the send, refused while off | `clarify`, `clarify.result`, `ReplySends.clarify` | stay; `excuse` and its taking back are **out**, R.2; the app's opening is added, R.7 |
| 4.5 docs | `cable.md`, the 2026-11-27 design | R.11 |

Group S (the skill's sentence, `Ring again only when the person's Clarify asks for it.`) is **gone**: nothing rings again, so
the skill's "One notice per ask, never twice" has no exception, and its text does not change.

---

## Group G5: typing, off. TONIGHT; **not merged** before T-cron

Not in the daemon branch; its code is on `feat/notice-reply` (tip 8a9e398dcd) as the record, typed was never on.

### Task 5.1: the bit

**Effort:** medium. **Depends on:** B.1. **Rests on:** P10. **Overlap:** plugin-no-kill's branch may edit
`cli/src/deviceClaude/stop.ts`; it is the only `deviceClaude` file here, because the Stop input is read nowhere else.
**Files:** that file and its spec. The nudge message gains `crons?: boolean`: for Claude Code, when `session_crons` is an
array, whether it holds one; absent otherwise and for Codex. The list is never sent, logged or kept.

- [ ] **Step 1: Failing tests:** `[]`, one, a string, absent; Codex; a headless run and the skill off tell nothing; no text of
  the list in the message. **Steps 2 to 6.**

### Task 5.2: the listener takes it

**Effort:** medium. **Depends on:** B.1. **Files:** `cli/src/services/devicesListener.ts`, its spec. `NudgeAsk.crons?:
boolean`; a value that is neither refuses; it fits `NUDGE_MAX_BYTES`; an older message is taken. **Steps 1 to 6.**

### Task 5.3: whether it was a person

**Effort:** xhigh. **Depends on:** 2.6, 4.3, 5.2. **Rests on:** P4, P7, P9, P10. **Files:** `cli/src/cable/hosts/observed.ts`,
its spec.

**Interfaces (produces):** `stopReported(agentId, goesOn, crons?)`: the bit waits beside `earlyReport` and becomes the
session's only once its own stop is heard (`REPORT_WAIT_MS`); gone at `turn-start` (after it was read), `turn-error`,
`turn-aborted`, `session-end`, a yes, and with the entry. `typedByPerson(agentId): boolean`, asked before `ingest`: listed,
live, Claude Code or Codex, neither `working` nor `needs-you` (P7), no words on their way, and for Claude Code its last
stop said `crons: false` (P10). Its comment says what a program that types looks like, and names the line that would
leave Orca out (P9).

- [ ] **Step 1: Failing tests:** true for an idle Claude Code after `crons: false` and an idle Codex; false for each
  condition alone; the bit gone at each event; a late report of stop 1 after start 2, then stop 2 with none: false; an
  early report and its stop; subagents; a session the scan found; after a restart. **Steps 2 to 6.**

### Task 5.4: the end, behind the gate

**Effort:** xhigh. **Depends on:** 5.1, 5.3, 4.2; 4.4 for `devices.ts`. **Files:** `cli/src/cable/notices.ts`, `noticeRules.ts`,
`cli/src/services/devices.ts` (calls in `port.observed` and `nudged`; `deps.rules ?? NOTICE_RULES`), their specs.

**Interfaces (produces):** `NoticeEnd` gains `'typed'` (reason `typed`); `typed(caller: Mine): void`: every card of that
caller but a pane's (`heardHere`). `NoticeRules` gains `typed`. In `port.observed`: `rules.typed && source === 'person' &&
typed` → `notices.typed(found)`, else 2.10's rule.

- [ ] **Step 1: Failing tests:** `NOTICE_RULES.typed` is `false`, and with the shipped rules a typed prompt changes nothing of
  today's (the existing case of `deviceNotify` stays untouched). On (injected): an idle Claude Code and Codex, two waiting
  and one plain: all go; `relayed`, `dial`, `clarify`, none; each false of 5.3; a pane's; while it works; the hook run
  twice, the second behind a ring: the ring stays; `closes().typed`. **Steps 2 to 6** (`Typing closes cards, off`).

---

## Group R: Clarify asks again in its app. **To build now** (Diego, 2026-12-01), off

On `feat/notice-reply`, one red commit and one code commit a task, then onto the two branches that ship (R.12). Nothing
here waits for a machine turn but R.12's checks. `NOTICE_RULES.clarify` stays `false`; a test that needs it on injects
it (`rules` of a unit, or the getter spy `clarifyOn()` of `devices.spec.ts`), and each task's last tests run with it as
shipped.

**The order.** `services/devices.ts` and its spec are the bottleneck and are written by one task at a time, in this
order: R.1 (spec alone) → R.2 → R.4 → R.5 → R.8 → R.9. `observed.ts` is R.6's alone. Beside that chain, from the start:
R.3 (a new file), then R.6 and, once R.2 is in, R.7; and R.10 (firmware), which shares no file with any. R.8 waits for
R.5, R.6 and R.7.

### Read in the code at `f705edaffb`

| # | Claim of "Clarify's turn" | Verdict | Where |
|---|---|---|---|
| 1 | a send is recorded in the line of its agent's starts by the observed source alone: Codex's queue, the mod, a terminal typed into (herdr's adapter too) | true | `observed.ts` 784, 813, 845, 876 |
| 2 | the Claude app's words are recorded by the copy its wake finds | true | `appWake.ts:109`; the resting row itself records nothing (`claudeAppSource.ts:197`) |
| 3 | herdr's own rows, Herdr's, cmux's, opencode's record nothing | true | `herdrSource.ts:216`, `hcSource.ts:151`, `cmuxSource.ts:159`, `opencodeSource.ts:231`; only `wordsOut` marks them (`cableHost.ts:1369`) |
| 4 | VS Code's and Cursor's Claude panel: by the mod | true | `observed.ts:808` |
| 5 | so `vc`: Claude Code of the observed source with a hook heard (`Entry.caller`), and its mod or a typer that pins | true | `takesCard` 537, `cardTyper` 601 |
| 6 | a stop after the send is told from one before it | not today: a stop leaves no count and no time | R.6 (`Entry.stops`, `stoppedAt`) |
| 7 | the Stop's grace, its report and a yes's hold keep the agent `working` | true | `stopHeard` 1849, `stopReported` 1795, `finish` 1947 |
| 8 | the mod's submit keeps its place in Claude Code's queue | not known; only that it runs once the session is idle | `device.js:244`, `docs/specs/2026-11-13-device-claude-orca.md:200`; R.6 trusts no order |
| 9 | Esc is seen | by the owner's record, within 3 s | `checkOnce` 2516 |
| 10 | a wait's end is seen | by the transcript, within 3 s, and at a start; not between two prompts in a row | `checkOnce` 2519, `setState` 2036, `asked` 2001; R.6 |
| 11 | `needs-input` without `asked` | asks nothing on any dial, and its end is a wait's end all the same | `observed.ts:1740`, `showWaits` `devices.ts:2091` |
| 12 | the silent end | `done`, then its summary once the answer is read, both by `toDial` | `devices.ts` 1888, 1916, 2017, 2411; `observed.ts:2100` |
| 13 | recaps, `cardBack`, `reholdNotice`, the drawer ring nothing for an outside agent | true | `devices.ts:1968`; `cableSession.ts` `reholdNotice`; recaps serve Harness panes alone |
| 14 | a card that comes up as another goes rings on no dial | true: it is `silent` on an old dial, and has its own need on a new one | `notices.ts` `settle` 691, `send` 710 |
| 15 | `reask` at a prompt's end rings what never rang alone | true, and that is a real one | `notices.ts` 406 |
| 16 | Clarify's start takes a waiting voice or draft and leaves `unwaited` (note e) | true today | `devices.ts:3983`, `dialUsage.ts` `turnStarted`; R.9 |
| 17 | no core file is needed | true: none of this group's files is a line of `architecture.coreFiles.txt` | checked by `grep -c` |

### Task R.1: the words

**Effort:** medium. **Depends on:** nothing. **Rests on:** C1 (Diego took the words on 2026-12-02; a change is this task
again).

**Files:** Modify `cli/src/cable/noticeReply.ts`. Test `noticeReply.spec.ts`; the same constant in `replySends.spec.ts`
(434) and `cli/src/services/devices.spec.ts` (`clarify`, 11493, and the log check's `Clarify your`); the first words in
`cli/evals/dial-skill/clarify.spec.ts` (298) and `run-eval.spec.ts` (391, 397).

**Interfaces (produces):** `CLARIFY`, exactly the spec's "The text", on one line:

```
Your dial notice below did not give me enough to decide. Ask me that question again here, in full: what is going on, why you need me, each option and what it leads to, and what you suggest and why. You may read to get this right. This is not an answer: for this ask, do not choose, start, continue or change anything. Do not ring my dial this turn: I will answer here. That card is closed; leave your other cards open. Then end your turn.
```

`clarifyText`, `replyText`, `replyQuote`, `replyAge` do not change. The comment names Diego's change and the spec.

- [ ] **Step 1: the failing test:** `noticeReply.spec.ts` `'is, for Clarify, its fixed text, then the notice quoted'`
  with the text above, whole; `'says to ring nobody'`: no `ring my dial again` and no `--waiting` in it; the hostile
  lines as before.
- [ ] **Step 2** run (`npx vitest run src/cable/noticeReply.spec.ts`), see the text differ. **Step 3** commit red.
  **Step 4** write it. **Step 5** run with `src/cable/replySends.spec.ts src/services/devices.spec.ts`, the eval's own
  suite (`npx vitest run --config evals/dial-skill/vitest.config.ts clarify run-eval`, no tokens) and `npm run
  typecheck`. **Step 6** commit (`Clarify's words: ask me again in full, in your own app`).

### Task R.2: the ring again goes, whole

**Effort:** high. **Depends on:** R.1.

**Files:** Modify `cli/src/lib/dialNotice.ts`, `cli/src/cable/notices.ts`, `cli/src/cable/replySends.ts`,
`cli/src/services/devices.ts`. Test their four specs.

**Out, every one:** `NoticeLimits.excuse` and the half of `Counted`'s and `take`'s comments that tells of an excused
ring (an entry with no agent is a rouse's alone again); `Notices.excuse`, `takeExcuse`, `excuses`, `NOTICE_EXCUSE_MS`,
`NOTICE_EXCUSED_MAX`, `Pending.excused`, the `!card.excused &&` of `takeHour`, and in `notify`
`limits.take(caller.agentId, ask.text, rang)`; `ReplySendsDeps.notices.excuse`, `ReplySends.clarify`'s `takeBack`,
`reached` and `finally`; the `excuse` of the wiring (`devices.ts:2246`). Kept: `hour` false for a quiet or queued card,
which are not Clarify's. Out with them: `dialNotice.spec.ts` `describe('excuse')`; in `notices.spec.ts` from `'clarified
excuses nobody by itself'` to the end of that describe; in `replySends.spec.ts` every `excuse` and `take back` step and
the cases at 499, 512, 698; in `devices.spec.ts` the `excuse` row of `'on, that reached its agent says so, though the
desk throws at %s'`, `'excuse'` in the spies of `'is off as the devices build it'`, the ring at the end of `'on, reaches
its agent…'` and its sentence. After it, `grep -rnE "excuse\(|takeBack\b|takeExcuse|\bexcused\b|NOTICE_EXCUSE"
cli/src/cable cli/src/services/devices*.ts cli/src/lib/dialNotice*.ts` finds nothing.

- [ ] **Step 1: the failing tests.** `replySends.spec.ts`, rules on: `'a Clarify that reached excuses nobody'`: the same
  line in its minute is `limited`; another line after the minute with the hour spent is `limited`; with the hour left it
  is `shown` and takes one of the twenty. `'a press asks the desk for the card, its pin and its claim, and ends it, and
  no more'`: the steps are exactly `claim, listed, send, clarified, release`. `devices.spec.ts`: `'on, its agent's next
  notice in the minute is limited'`.
- [ ] **Steps 2 to 6** (`Clarify excuses no ring any more`). Off: the three existing `off` describes stay green,
  unchanged but for the names above.

### Task R.3: Clarify's turn, the pure part

**Effort:** high (a wrong yes swallows a real notice). **Depends on:** nothing. **Rests on:** C3 to C6.

**Files:** Create `cli/src/cable/hosts/clarifyTurn.ts`, `clarifyTurn.spec.ts`. Modify `cli/src/cable/hosts/types.ts`
(one optional method, read by nothing yet). It imports nothing.

**Interfaces (produces):**

```ts
export const CLARIFY_START_MS = 15_000
export const CLARIFY_TURN_MS = 600_000
export const CLARIFY_TURNS_MAX = 20

/** What tells Clarify's start from any other, read as it is sent. */
export interface ClarifySent {
  /** Its hooks are heard, nothing of the dial's is ahead of it, and every start of its turn was heard. */
  readonly sure: boolean
  readonly rest: boolean     // the agent was at its prompt
  readonly begun: number     // the session's last start then (Entry.begun)
  readonly stops: number     // the stops heard then
  answeredAt?: number        // when its route answered; none yet
}
/** Whether the start heard at [now] is Clarify's. Any doubt is no. */
export function isClarifyStart(sent: ClarifySent, heard: { begun: number; stops: number; stoppedAt: number; now: number }): boolean

/** Each agent's Clarify turn: quiet from its start, its end told silent, and nothing after. */
export class ClarifyTurns {
  constructor(now: () => number)     // monotonic or the source's own: only differences are read
  begin(agentId: string): void
  ended(agentId: string): void       // its turn's end is told: nothing for one that is not quiet
  over(agentId: string): void        // a start, a prompt over, Esc, its leaving: forgotten
  turn(agentId: string): boolean     // quiet now
  end(agentId: string): boolean      // the last end told was its turn's
  look(agentId: string): boolean     // either
}
```

`isClarifyStart`: `sent.sure`, `heard.begun === sent.begun`, and: at rest, `heard.stops === sent.stops` and
(`answeredAt` none, or `now - answeredAt <= CLARIFY_START_MS`); else `heard.stops > sent.stops` and `now - stoppedAt <=
CLARIFY_START_MS`. `turn`, `end` and `look` are false once `CLARIFY_TURN_MS` passed since `begin`. `begin` again starts
it again; the 21st agent drops the one begun longest ago. In `types.ts`: `takesClarify?(agent: HostAgent): boolean`,
"whether Clarify's turn can be told for that agent. A source without it: no" (C6).

- [ ] **Step 1: the failing tests.** `isClarifyStart`: true at rest before the answer, at 0 and 15,000 ms after it, and
  at work at 0 and 15,000 ms after a stop since; false, **one row each**: not sure; another start; at rest 15,001 ms
  after; at rest with a stop since; at work with no stop since; at work 15,001 ms after the stop; a clock that went back
  (`now < answeredAt`) is true only within it. `ClarifyTurns`: begin → turn, look, not end; ended → end, look, not turn;
  ended of one never begun is nothing; over after begin and after ended → none; 599,999 and 600,000 ms, in both phases;
  begin again at 599,999 counts from there; 20 agents kept, the 21st drops the first, begun again is the newest; another
  agent's is untouched by each call.
- [ ] **Steps 2 to 6** (`Clarify's turn: when a start is its own, and when it is over`).

### Task R.4: a notice's fourth answer, `not needed`

**Effort:** medium. **Depends on:** R.2. **Rests on:** C4.

**Files:** Modify `cli/src/lib/dialNotice.ts`, `cli/src/devices/notice.ts` (its comment at `runNotice`),
`cli/src/cable/dialUsage.ts`, `cli/src/services/devices.ts` (`noticeTally`'s list, 2147). Test `dialNotice.spec.ts`,
`notice.spec.ts`, `dialUsage.spec.ts`, `lib/dialUsageContract.spec.ts`, `services/devicesListener.spec.ts`,
`services/devices.spec.ts` (11440's line).

**Interfaces (produces):** `RESULTS` gains `'not needed'`, last. `DialUsage.noticed(engine, result, kind)`: nothing at
all for `'not needed'`, the day's flag too. `DIAL_NOTICE_RESULTS` does not change (the backend's copy is the same
bytes). Nothing answers it until R.9. `devices/dialSkill.ts`, `deviceClaude/start.ts` and the plugin do not change: the
skill already says the answer carries the ask "whichever it prints", and the SessionStart line names no answer.

- [ ] **Step 1: the failing tests.** `isNoticeResult('not needed')` (the test's name says four words); `notice.spec.ts`:
  `{ result: 'not needed' }` prints `not needed`, with `--json` `{"result":"not needed"}`, exit 0, **nothing on
  stderr**, and with a stray `id` beside it no id; a word it does not know still prints `no dial` and `unknown result`.
  `dialUsage.spec.ts`: `noticed('claude', 'not needed', 'waiting')` adds nothing; each of the three others as before.
  `dialUsageContract.spec.ts`: still three results, none of them `not_needed`. `devicesListener.spec.ts`: the handler
  hands `{ result: 'not needed' }` on as it came. The day line ends `limited 0 not needed 0` per engine.
- [ ] **Steps 2 to 6** (`Device notify: a fourth answer, not needed`).

### Task R.5: a prompt's close says who wrote it (the maintainer's note a)

**Effort:** medium. **Depends on:** R.4 for `devices.ts`.

**Files:** Modify `cli/src/cable/notices.ts`, `cli/src/services/devices.ts` (two calls: 3623, 3966). Test both specs.
This one is on as shipped: it changes a log word and a count in memory, no close.

**Interfaces (produces):** `NoticeEnd` gains `'said'` and `'turned'` beside `'prompted'`; `NoticeReason` gains `'turn'`,
after `'clarify'` (the day line's order too): `prompted` → `typed`, `said` → `voice`, `turned` → `turn`; `ANSWERED`
gains `turn` (answered, as today). `prompted(caller: Mine, by: 'person' | 'dial' | 'turn'): void` ends by `prompted`,
`said`, `turned`. The calls: a pane's `turn_started` says `'turn'`; `port.observed` its `source`. What it closes does
not change.

- [ ] **Step 1: the failing tests.** `notices.spec.ts`: the table of ends (1569), one row an end; the three `by`; the
  day line with eight words, in order. `devices.spec.ts`: a typed prompt closes a proceeding card by `typed`; **a plain
  voice's start heard before its send answered closes it by `voice`, and `spoken` then finds none, `closes().voice` 1**;
  a pane's turn start by `turn`, answered, `dial_notice_answered_10m` as before; one voice that closes three cards
  counts three. Every other reader of `NOTICE_REASON` and of the line is named in the commit.
- [ ] **Steps 2 to 6** (`Notice ends: a prompt says who wrote it`).

### Task R.6: the source tells Clarify's turn

**Effort:** xhigh (identity, concurrency: this decides what is swallowed). **Depends on:** R.3. **Rests on:** C3, C6.

**Files:** Modify `cli/src/cable/hosts/observed.ts`. Test `observed.spec.ts` (and `appWake.spec.ts`: the words' kind
reaches the copy).

**Interfaces (consumes):** R.3's. **Produces:**
- `takesClarify(agent): boolean`: `takesCard(agent)`, Claude Code, and `Entry.caller !== undefined`.
- `clarifyTurn(agentId): boolean`: listed, live, **`working`**, and `ClarifyTurns.turn`. At a prompt it is false: a
  notice then is the answered agent's, or a background process's, and rings.
- `clarifyEnd(agentId)`, `clarifyLook(agentId)`: `ClarifyTurns.end`, `.look`. `askedQuietly(agentId): boolean`: the
  prompt it waits on came in that turn; kept until that prompt is over, whatever the turn does.
- `Entry` gains `stops` (0) and `stoppedAt`, set at every `turn-stop` before `stopHeard`; `askedQuiet?: true`; and
  `alone?: boolean`: its turn is the only one there is, as far as its hooks say. At a `turn-start`: `source ===
  'clarify'`, or the state was neither `working` nor `needs-you` **and** (`sentStop` or `startedAtPrompt`) as the start
  came; a stop heard while not `working` makes it false. With no start heard yet it reads as `startedAtPrompt`. It needs
  nothing of typing's `queued`.
- `DialPrompt` gains `clarify?: ClarifySent`. `deliver`, for `clarify` alone, first awaits `clarifySent(e)` and asks
  `live(e)` again after:
  - the record: `openSessions.owners()` → that session's owner → `busy(owner)`, in all at most `STAMP_WAIT_MS`; no
    owner, a throw or the time passed is not known. Nothing is awaited for plain words or a card's.
  - `rest`: neither `working` nor `needs-you`, no `heldStop`, and the record idle, or not known and `alone`. A record
    that says busy is never rest.
  - `ahead`: a record in line younger than `DIAL_PROMPT_TTL_MS`, another open send to it (`WordsOut.open` past its own),
    or words with no record (`unstartedAt`) younger than that.
  - `sure`: Claude Code, `caller !== undefined`, not `ahead`, and either `rest`, or at work by its hooks (`working`,
    `needs-you`) and `alone`. Rest by its hooks and busy by the record is neither. `begun`, `stops` as they are then.
  - `answeredAt`: for the mod as its record is made (after `taken`), for a terminal once `type` said `true`.
- `promptSource(entry, e, now, before)`, `before` being `begun` ahead of this start: the record it shifts is `clarify`
  when `isClarifyStart` says so, else `dial`, as it is for every other kind. Never of a relayed start, which takes none.
- `ClarifyTurns` is told: `over` at every `turn-start` (before `begin`, which a `clarify` start then calls),
  `session-start`, `session-end`, `remove`, and a `turn-stop` heard while not `working`; in `setState`: from `needs-you`
  to anything else `over`; else to `done` or `error` `ended`; to `idle` `over`; in `asked`: `over` when one was asked
  already, then `askedQuiet` is `turn(id)`, cleared in `clearAsked`.

- [ ] **Step 1: the failing tests,** `describe("ObservedSource and Clarify's turn")`, on the specs' own rigs (`setup`,
  `rung`, `given`):

**Begins** (`ingest` answers `clarify`, `clarifyTurn` and `clarifyLook` true): its mod at rest; its mod at work, after a
stop; a terminal typed into, its start heard before `type` answered and after; herdr's adapter; the Claude app's copy by
`appWake`; its second Clarify in a row; with the record idle though a message was queued in the turn before; with no
owner and every start heard.

**`UNSURE`, one row each: `ingest` answers `dial`, `clarifyTurn` and `clarifyLook` are false, the record is used up (the
next start is `person`), and nothing of the turn is held:** 1. a person's prompt between the send and its start (it
takes the record; Clarify's own start is then `person`); 2. the same in the 5 s the mod waits for its poll; 3. a relayed
start between; 4. a `session-start` between (`/compact`); 5. plain words ahead in line; 6. a Voice on another card
ahead; 7. another send open; 8. a wake's words with no record; 9. at rest, 15,001 ms after the answer; 10. at rest, a
stop since; 11. at work, no stop since (Esc, `turn-error`); 12. at work, 15,001 ms after the latest of two stops; 13.
sent in the grace of a stop heard before it, and while its report is awaited; 14. **a message queued before it, at
work,** whose hook runs again as it is delivered; 15. a stop heard in no turn before it, the record not known; 16. **the
hooks say rest and the record says busy** (a turn another plugin's Stop hook keeps going; a queued message's own turn):
typed at Enter, and by the mod; 17. the record not known (no owner, a throw, a read that hangs 1 s) and its first hook
came in the middle of a turn (`subagent-start`; `turn-start` with no stop and no session's start heard); 18. no hook
heard (the scan's; a pairing's), by its mod; 19. Codex, by its queue; 20. more than 10 minutes in line. In row 2 the
person's start is `person`, as no record is there yet.

**Not sent, or not known to be:** each refusal of the mod, a terminal and the queue leaves no record and begins nothing;
`false`, which may have typed them, the same. A session that ends while the record is read is sent nothing.

**`ENDS`, one row each: `clarifyTurn` true right before, false right after, and `clarifyEnd` as said:** a stop, at its
grace's end (true until then) → end; a stop held for its report, at the report, early and late, and at 6 s with none →
end; a stop while its subagents run → still on, the lead's own → end; `turn-error` → end; Esc by the owner's record → no
end; `turn-aborted` → no end; **each next start: the person's, a relayed one, plain words', a card's, another Clarify's
that is not certain, a `session-start`** → no end; a permission answered (the transcript grows) → no end; `needs-input`
alone, answered → no end; a second prompt with nothing between → no end, and the second one's `askedQuietly` is false; a
stop heard while it waits → no end; `session-end`, and back after it; its process gone (`tick`); pushed out at 50
sessions; its folder found to be Harness's own; 599,999 and 600,000 ms; the 21st agent; a new source (a restart); a stop
after its end, in no turn → `clarifyEnd` false.

**Other:** while it waits on a prompt `clarifyTurn` is false and `askedQuietly` true, still true past the 10 minutes,
false once it is over; another session's and another engine's state is untouched by each; `takesClarify` over mod, each
typer that pins and one that does not, the scan's, Codex, ended, not listed, `asked` alone heard; plain and card words
make no read of the record and their starts are as before (`given`'s existing tables), `'each words\' turn is what they
were, in the order they went'` with Clarify alone first. **Off:** with no `clarify` send `clarifyTurn`, `clarifyEnd`,
`clarifyLook` and `askedQuietly` are false through every event of the file's own hook script.

- [ ] **Steps 2 to 6** (`Observed sessions: Clarify's turn, told from every other`).

### Task R.6b: Clarify goes only to an agent at rest (added while R.6 was built)

> **Superseded 2026-12-03** (Diego): Clarify goes at once, in any state, and its turn is held quiet only where it was sent
> to an agent at rest. The wait and its refusal below are gone; the design's "Clarify's turn" holds the rule.

**Effort:** xhigh. **Depends on:** R.5, R.6, R.7. **Why:** R.6 found what it could not close, and nearly all of it is one
case: Clarify taken while a turn is under way, its start told by the stop in between. A Stop another plugin blocks, a
message typed during its hook, a cron's or a `/loop`'s round due as the turn ends: each can be taken for Clarify's start,
and that turn's real Needs you would be swallowed. The rule is that doubt rings, so that case goes, and with it the code
that told it. A press right after the ring, while the agent writes its last words, is the common one: it waits.

**Files:** `observed.ts`, `clarifyTurn.ts`, `replySends.ts`, `services/devices.ts` (wiring alone), their specs; the two
assertions R.7 moved in `devices.spec.ts`; the four R.6 turned red there.

- **At rest, or not at all.** `ClarifySent.rest`, its stops and `alone` as far as only the work case used them, and
  `isClarifyStart`'s second branch go. A send of Clarify's that is not at rest by R.6's reading types and queues nothing
  and is refused: `<name> is busy. Try again when it is done.` A record not known and a state that is not `idle`: not
  refused, sent, and not sure (its turn rings), as R.6 has it.
- **It waits up to 20 s** (`CLARIFY_REST_MS`) for that rest, in `ReplySends.clarify` before the route and with the card
  claimed: `rests(agentId): Promise<boolean>` of the source, woken by its changes, no poll faster than the source's own
  pass. After it, in the tick of the route as ever: the card still open (`Answered elsewhere.`), its agent, its session.
  The wait ends at once, refused, when the agent leaves or its session does. The route's own look (R.6, `recordBusy`) is
  still the last one.
- **C6 to the letter:** `takesClarify` also needs Harness's plugin heard in that session (R.6's difference 1), so a
  terminal without it has Voice alone.
- **Tests:** every R.6 row at work becomes a row of "waits, then sent at rest" and "waited 20 s, refused, card kept,
  nothing sent, nothing quiet"; the person's prompt, a cron-like start and a relayed one while it waits: the wait goes on,
  nothing of theirs is quiet; the agent gone, `/clear`, the card closed and the cable pulled while it waits; a second press
  (`Still sending.`); a Voice on the card while it waits; the 80 s of the dial never reached; on and off. R.6's mutation
  pass again over what is left.

### Task R.7: the app comes forward

**Effort:** high. **Depends on:** R.2, R.3. **Rests on:** C2.

**Files:** Modify `cli/src/cable/cableSession.ts`, `cli/src/cable/cableHost.ts`, `cli/src/cable/replySends.ts`. Test
their three specs.

**Interfaces (produces):**
- `cableSession.ts`: `export type ClarifyOutcome = SendOutcome & { agentId?: string }`; `CableHost.clarify?(id):
  Promise<ClarifyOutcome>`; `CableHost.bringAgent?(agentId: string): Promise<boolean | 'superseded'>`.
- `ReplySends.clarify(id): Promise<ClarifyOutcome>`: a send that reached answers `{ ok: true, agentId: pin.agentId }`;
  every refusal has none.
- In the session `clarifies` keeps `{ frame: Message; agentId?: string }`. After the frame is sent (or could not be: the
  cable was pulled), **once, for the press that asked and never for its resend,** and with an `agentId`:
  `host.bringAgent(agentId)`, not awaited. What came of it is one log line, `cable: clarify open → ok`, `not opened`,
  `superseded` or `failed · <kind>`, and changes nothing.
- `cableHost.bringAgent(agentId)`: its outside entry → `openOnPage(entry, ++this.brings)`, none → false. `openAgent`'s
  `taps`, `tapped`, `tappedUnlisted`, `openEnded` and `pickApp` are not called; no `focus`, `agents` or `apps` frame is
  sent and no record of where a dial is (`desiredFocus`, `swipeGeneration`) moves. The page it turns to at that app's
  settle is what it is at any rest: the opener says `dialBrings`.
- `cableHost.takesClarify(on: HostEntry | undefined): boolean`: as `takesVoice` (844), by `source.takesClarify`.

- [ ] **Step 1: the failing tests.** `cableSession.spec.ts`: on ok the order is `needs`, `clarify.result`, then
  `bringAgent`, once; a slow one (never answers) holds no later frame; a throw, a rejection, `false` and `superseded`
  change nothing and are the log's words; the resend in flight and after opens nothing; the second dial's `Answered
  elsewhere.` opens nothing; refused, and the off host's: nothing; the link gone before the answer: opened, no frame; a
  host with no `bringAgent`; `openAgent`, `pickApp`, `turned`, `focus` not called, `focusRecorded()` the same, **for a
  round dial and a Pro beside it**. `cableHost.spec.ts`: `bringAgent` runs the source's `focus` once, joins one under
  way, is superseded by a later rest; not listed, a Harness agent, a source with no `focus`: false; **no count, no
  `tapped`, no end of a card**; `takesClarify` over each source. `replySends.spec.ts`: the `agentId` on ok alone; off:
  none.
- [ ] **Steps 2 to 6** (`Clarify brings its agent's app forward, once it was sent`).

### Task R.8: the button where its turn can be told, and a prompt in it

**Effort:** high. **Depends on:** R.5 (for `devices.ts`), R.6, R.7. **Rests on:** C3, C6.

**Files:** Modify `cli/src/cable/needs.ts`, `cli/src/services/devices.ts` (`Needs`'s deps; `ask` 2068,
`countOutsideWaits` 2075, `showWaits` 2090). Test `needs.spec.ts`, `devices.spec.ts`.

**Interfaces (produces):** `NeedsDeps.clarify(agentId): boolean`, kept a second an agent beside `voice`; `cardAct`:
`'vc'` when `rules.clarify`, Claude Code and `clarify(agentId)`, else `'v'`. `Needs.waits(open, shown, unheard, quiet:
ReadonlySet<string>)`: one in `quiet` gets no `newAt`; one that leaves `quiet` while it still waits (another prompt took
its place) becomes new then. In `showWaits`: `quiet` is the agents `observed.askedQuietly` names; a quiet wait is held
and not asked (`cable.hold`, then `redrawNotices([agentId])`), so that it is a row on every dial; `shown`'s entry keeps
whether it was quiet, and one that is not any more is closed and asked; it is no wait of `countOutsideWaits` while
quiet, as those count the dial's rings (O18). Wiring: `clarify: (agentId) =>
cableHost.takesClarify(rowEntries.get(agentId))`.

- [ ] **Step 1: the failing tests.** `needs.spec.ts`: each `act`; a quiet wait's row has neither `ring` nor `take`,
  keeps its id through a tab's cover, a changed line and a replug, and is not new when the turn's quiet ends; not quiet
  any more: `ring` and `take`, the same id. `devices.spec.ts`, on: no `vc` for herdr's own row, a session the scan
  found, a resting Claude app row (O19), Codex; `vc` once its first hook came. **A permission in Clarify's turn: no
  `question` frame on an old round dial and a Pro, a row in both drawers that opens to its words; on a needs dial a row
  with `Answer in <app>`, no `ring`, no `take`, gone once answered; the wake, the beep and the count untouched; a
  changed line and a window's tab in between ring nothing. The next prompt of that agent rings on each of the three,
  also with the same words, and when nothing was heard between; so does one after the quiet's 10 minutes; another
  agent's rings meanwhile.** **Off:** every existing wait test unchanged; no row's `act` holds `c`.
- [ ] **Steps 2 to 6** (`Dial needs: Clarify where its turn can be told, and a prompt in it rings nothing`).

### Task R.9: Clarify's turn rings nothing, and what comes after it rings

**As built, where it rings and this text would not:** a notice from Clarify's Stop on (before its end is told); the second
look of a stop that still reads as waiting; the second look of a session a Harness pane holds. `observed.ts` changed too.

**Effort:** xhigh. **Depends on:** R.4, R.8. **Rests on:** C4, C5, P14.

**Files:** Modify `cli/src/cable/notices.ts`, `cli/src/services/devices.ts`, calls only. Test both specs, and
`replySends.spec.ts` (the desk its rig builds takes the new dep, `() => false`).

**Interfaces (produces):**
- `NoticesDeps.clarifying(agentId: string): boolean`. `notify`: after `connected` and the caller's resolve, before its
  cards, presence and the limits are read: `answer('not needed')`, no card, nothing taken, nothing written. Wired to
  `observed?.clarifyTurn(agentId) === true`: the desk's caller is the observed id only while no Harness pane holds that
  session, so the same session in a pane is never held.
- `notice` (3528): `noteRang` not for a notice that is held (the same question, asked before it).
- `nudged` (2356): `observed?.clarifyLook(stopped) || nudgeOf(agentId)` → `nudged`. `noteNudged`, its `phase` parameter
  and the comment of `nudgedAgents` are as at `23f02d1093`.
- `port.observed`: `clearRang`, `clearNudged` at a `clarify` start as today, with no `noteNudged`; `prompted` is dropped
  at every start that is not the person's, with no case for Clarify; `usage.turnStarted` is not called for `clarify`
  (note e), `usage.hooked` is.
- `toDial`: `const clarified = event.kind !== 'processing' && observed?.clarifyEnd(event.agentId) === true`, read as the
  card comes, handed to `dispatch(event, notice, clarified)`. `done`: no `rouse`. `summary`: right after the notice
  rule, `silent`, tallied `rule:clarify`. `error`: everything it clears today, then `turnDone`, then `summary(agentId,
  'The turn failed', 'The turn failed', 'list', undefined, false)` and `cardBack(agentId, 'list')`, tallied
  `rule:clarify`, with no `turnAnnounced`; `noteTurn` keeps it as failed, so Needs you keeps its row.

- [ ] **Step 1: the failing tests.** In `notices.spec.ts`: `not needed` for each kind and for a caller with other cards;
  `stored()`, `rows`, `needCards`, `changed`, the limits and the hour as before it; with no dial `no dial`; **the first
  notice after it, another line, is `shown` and rings, and is not `limited`.** In `devices.spec.ts`, with Clarify on and
  the send by `host().sendTurn(ID, words, 'clarify')` as its tests do:

**`ENDS`, the heart: Clarify's turn is under way, over a minute after the card rang; that end comes, and at once the
agent runs `device notify --waiting` with a new line. It is `shown`, has an id, and rings once on an old round dial, a
Pro and a needs dial (`ring` and `take`), and the next stop that asks is answered `notice`.** One row each of: its Stop
at the grace's end; its Stop by the report's no; its Stop with no report; its Stop after its subagents'; `turn-error`;
Esc; the person's prompt at rest; **the person's prompt queued while it works**; a relayed start; plain voice; a Voice
on another card; a Clarify that is not certain; a `session-start`; a permission answered; **a permission answered and
the notice before the transcript was read** (`shown` at once, and it rings as that prompt is seen to be over, as any card
behind a prompt does); a question form answered, then a second prompt with nothing between;
`session-end` and the session resumed; gone from the list and back; 10 minutes; the 21st agent; the devices restarted. A
dial unplugged and plugged in again during the turn ends nothing, and the notice after its end rings on it.

**`UNSURE`, the same assertion, for each of R.6's rows,** the notice coming inside the turn that Clarify's words made
(or may have).

**`PROMPTS`: a person's prompt queued before the send, between the send and its start, and after its start:** the notice
of that prompt's own turn rings, in each. **`OTHERS`, during the turn:** another agent of the same folder and app;
Codex; a caller with no session; **the same session under a Harness pane (`core.agents.advertised` names it): all
ring.**

Also: every kind answers `not needed`, with no card, no frame on any of the three dials, no `dial-notices.json` write,
no usage name, one log line `[device] notify · claude · not needed · waiting`; `--list` and `--done` in it as ever; a
stop of it that asks `nudged`, before and after its end, held by nothing, none after the next start of any kind, none
after a prompt of it was over; its end silent in All and in Needs you, its answer on the tile (`summary` `silent`), also
when the answer is read late and when a dial attaches between; a failed one: `list`, no `turn.error`, no beep, a row in
both modes; the next turn's end and failure as usual; its other cards: a quiet one is not roused at its end and is at
the next turn's, one that comes up in the place of the one that went rings on no dial, one held behind a prompt of it
that never rang rings as that closes. **Counts:** the voice and the draft that wait are not taken by its start,
`unwaited` has none of it, a person's prompt after it within 10 minutes is `done_away_prompted_10m` (this turns
`'Clarify\'s start is no prompt of the person\'s'` around, named in the commit), presence is dropped by it (`'leaves the
person where they were…'` goes), `dial_nudge_*` does not move. **One end to end, as the devices build it:** press → the
words → the row gone → the result → the app → the turn → silence → the person answers → the next notice rings. **Off, as
shipped:** the same script of events with the press refused: every notice rings, every end and prompt is as at
`8a9e398dcd`, nothing is `not needed`, no app opens.

- [ ] **Steps 2 to 6** (`Clarify's turn rings nothing, and what comes after it rings`). `npm run test:core` (100% of
  `services/`) is R.12's, so every branch this task adds to `devices.ts` has its case above.

### Task R.10: the round firmware, `Continue in <app>`

Replaced on 2026-12-03 (top of this file): on ok the dial goes to the row's agent's face (`clarify_agent` in place of
`clarify_where`); the message, its 3 s and `told` for it are gone. `mine` and `here` stand.

**Effort:** high. **Depends on:** nothing. **Rests on:** C2, P15. Host tests alone: no build, no flash, no port.

**Files:** Modify `devices/harness-device/firmware/main/ui/habitat/ui_habitat.c`. Test `test/test_touch_ui.py`,
`test/test_needs.c` (the rows' half of the order below); the stand-in state `s` alone in `test/test_voice_ui.py`,
`test_draft_ui.py`, `test_question_ui.py`. `needs.c`, `needs.h` and the wire do not change: the daemon's frames are the
ones of today.

**Interfaces (produces), in `ui_habitat.c`:**
- `#define CONTINUE_VIEW_MS 3000u`; in `s`: `char clarify_request[24], clarify_where[24]; uint32_t clarify_ms; bool
  clarify_shut;`, set in `needs_clarify` from the send and the row's `where` (its row goes before its answer), forgotten
  in `ui_needs_forget`.
- `ui_needs_replace`: when the page that went is the one its Clarify is on its way for and none may stand in its place,
  `clarify_shut` is set **after** `needs_back()`; `view()` clears it. So it says "the screen closed by its own Clarify,
  and nothing moved since".
- `ui_clarify_result`: `mine` is the same request, under `HT_NEEDS_CLARIFY_MS` old; it is forgotten by any answer to it.
  `here` is `s.view == NEEDS || s.clarify_shut`, read before anything moves. After today's work (`ht_needs_result`,
  `needs_clarified`): `if (mine && ok && here) needs_continue()`.
- `static void needs_continue(void)`: `s.title` `Clarify`, `s.message` `Continue in <where>`, or `Continue in the app`
  for an empty one; `view(MESSAGE)`; when it took: `s.needs_under = true`, `s.needs_from` a `MESSAGE` becomes `HOME`,
  `s.error_until` 3 s on (never 0). Its end (the tick, a tap anywhere, a swipe, the button) is `message_over()`'s of
  today: the page that is open, else `s.needs_from`.
- `needs_guard`'s `told` also for the title `Clarify`, so a take that comes meanwhile waits. `habitat_next_wake_ms`'s
  deadlines gain `s.error_until`.

- [ ] **Step 1: the failing tests,** in `needs_clarify_checks` and its neighbors, which change on purpose (`reached[]`,
  "From every view", the finger on a pill): with the list first and with it lost; `Continue in Cursor` for 2,999 ms and
  not at 3,000; a tap, a swipe up and the button end it early and do nothing else; then the next page (dead for 0.7 s),
  also one that was set aside, or the view it came from with its offset and face, for each of `needs_views`; `where`
  `""` and `the app` → `Continue in the app`; 23 letters; its `where` after the row is gone; **a take that arrives
  meanwhile waits, and opens once it is over**; a row that goes meanwhile; **set aside, or under a voice, a question or
  another message, as the answer comes: nothing is drawn and the view stays**; the same request answered twice, another
  request, an answer 80 s late, one after `ui_needs_forget` and after a reboot: nothing; refused: today's line, and the
  next press's answer is its own; unplugged meanwhile; asleep: not woken by it; the next wake no later than its end; at
  most 31 runs, `portrait("needs-continue")`. `test_needs.c`: the rows' half of the same order (the list that takes the
  row empties `sending`, the answer is then not of the send). Under `undefined,bounds` and `address`.
- [ ] **Step 2** `devices/harness-device/firmware/test/run.sh` for those files. **Steps 3 to 6** (`Round firmware:
  Clarify sent, and where to go on`).

### Task R.11: docs

**Effort:** medium. **Depends on:** R.9, R.10. One commit, no test. **Files:** `devices/harness-pro/docs/cable.md` (the
paragraph "What the daemon's code would do once on": the new words, the app that comes forward, the quiet turn, `not
needed`; `clarify.result`'s order; the dial writes `Continue in <app>` itself; `.act` with `vc`),
`docs/plans/2026-11-27-dial-notice-cards-agent-closes-design.md` (rule 5's Clarify bullet; "eight reasons": `turn`, and
`voice` for a prompt of the dial's; under Counts: one prompt or voice that closes N cards counts N, and on a `needs`
dial `dial_notice_present`, `_present_roused`, `_limited` and `dial_nudge_*_rang_*` move as each quiet card is asked and
a second card rings by itself: the maintainer's notes b and d, words alone), `cli/AGENTS.md` (the devices row: eight
fixed words), the header comment of `devices/notice.ts`. **Not** `docs/cli.md`, the plugin's README, the skill or the
SessionStart text: they say nothing of Clarify while it is off; what they need once it is on (`not needed`, the second
look's fifth condition) is task 4.6's. The typing notes of the spec are open there and have no task here.

### Task R.12: onto the branches that ship, and the checks

**Effort:** high. **Depends on:** R.1 to R.11, reviewed. No new behavior: each commit lands as it is, red and code.

- [ ] **Daemon.** In a worktree of `feat/notice-reply-daemon` (`347ded583e`), `git cherry-pick -x` of R.1 to R.9 and
  R.11 in the order they landed (with `f705edaffb` and the plan's own commit first). It has no typing (G5) and no trial.
  **The hunks that differ, and nothing else:**

  | File | On the daemon branch |
  |---|---|
  | `cli/evals/dial-skill/clarify.spec.ts`, `run-eval.spec.ts` (R.1) | not there: the hunks are dropped |
  | `replySends.spec.ts`, `needs.spec.ts`, `devices.spec.ts` | `NoticeRules` fixtures are `{ clarify }`, with no `typed` |
  | `notices.ts` (R.5) | `NoticeEnd`, `NOTICE_REASON` have no end `typed` (the reason `typed` is there, by `prompted`); `notices.spec.ts` the same |
  | `devices.ts` (R.5, R.9) | `port.observed` has no `typed` beside `cardOut`, and calls `notices.prompted(found, source)` alone; `nudged` has no `crons` |
  | `observed.ts` (R.6) | no `queued` line at `turn-start` and in `stopHeard`, no `forgetCrons` at `session-start`; `alone`, `stops` and the calls to `ClarifyTurns` stand in the same places |

  Proof: `git diff --stat <daemon> <feat> -- cli/src cli/e2e docs plugins` names the files it named before R and no
  other, and `git diff <daemon> <feat> -- cli/src | grep -E "^[-+].*(clarif|Clarify|not needed)"` shows fixtures and
  typing's own comments alone.
- [ ] **Firmware.** `git cherry-pick -x` of R.10's two commits onto `feat/notice-reply-firmware` (`afb734ec73`): no hunk
  differs, as only `devices/harness-device` changes. `git diff <firmware> <feat> -- devices/harness-device` is empty.
- [ ] **The checks, on those two heads, in a turn the PM grants** ("Verification", 2 to 7). A red there goes back to its
  task.

---

## NOT TONIGHT

| Task | What | Waits for |
|---|---|---|
| **N.1** | The second reading: after #4686 (merged 2026-12-01), #4697, 0.7.6, #4688, #4689 and plugin-no-kill merged, `rebase --onto origin/main` each branch, B.1's table again, every line number, the affected specs, `local-checks` on each branch's own head, the receipts. Before any pull request | those merges |
| **N.1b** | Built on 2026-12-01, with the merge of `98d2ada445`. With the rebase on #4697 (only once it is in `main`): Voice on the card that reached is its `answered_<time>`; typing or plain voice that closes every card of an agent is `maybe` for each; `/clear` as any other end; Clarify counts nothing. Both `answered_10m` names leave the code, the tests, the spec's "Not comparable" and both "Proposed" tables. Red rows first, each kind of agent | #4697 merged |
| **N.2** | Pull requests opened, one a group, in the order T, PR1, PR2, PR3, PR4; PR5 stays a branch | N.1 and Ken's reading (done), Diego's yes (2026-12-02, for the daemon's and the firmware's alone), then the PM's word: Diego tried the real dial, 0.7.8 is out |
| **N.3** | The dial eval, tiers A and B, before and after, for PR1 and PR2 (if the end turn had no room) | a turn |
| **5.5 T-cron** | Real Claude Code, its interactive TUI, as `2026-11-30-synthetic-prompts-design.md` ran it: a container with no network, a dummy login, a local model stub, on Ken's machine. (1) a cron the model makes, (2) `/loop 5m x`, (3) a `/loop` with no interval between its rounds: in the next Stop's `session_crons`? (4) a removed one, a stopped loop, a one-shot that fired: out of it? (5) does the report come before the first round's prompt hook, 20 warm and 20 cold? (6) Esc after `CronCreate`, a resumed session, a compaction: what does the next Stop list? And messages queued while the agent works, two turns running (the second message typed during the first one's own turn): is the third read as the person's, and is a cron made there and stopped with Esc read as none? And turns with no start heard: (a) another plugin's Stop hook that blocks, (b) a Codex turn begun after a subagent or an exec ended: is a message sent in one, or after it, read as typed at rest? And a durable scheduled prompt made by another session of the same project: does this session's Stop list it, and which session's prompt hook does its round run? A limit it does not answer: a stop's report that comes twice, the second time after the next start, while that next stop's own report is lost, still reads as no scheduled prompt. (7) is the field an array with none? Pass: 1 to 5 and 7, no row of 6 that lists nothing while a cron lives, and none that reads a turn as rest. Fail: typing closes nothing for Claude Code, and P10 goes back to Diego (O11) | Diego and Ken; not allowed tonight |
| **5.6** | `typed` on: the constant's line out, an e2e, the docs, the release note's P9 line | 5.5 passed, Ken's reading of cron and `/loop`, Diego |
| **4.6** | `clarify` on: the constant's line out, an e2e, the docs (`docs/cli.md` and the plugin's README: `not needed`, the second look's fifth condition). Its own count, `dial_notice_waiting_claude_clarified` (a card Clarify ended, no answer): contract, backend allowlist and review, **backend released before the CLI**. Not in the two branches: with Clarify off nothing counts it. Also settled there: a Stop report of its turn that asks is counted by #4704 as an ask that did not ring, and that row of `docs/product-measurement.md` | T.3 passed, Diego |
| **T.3** | the new trial of Clarify's words: written, then run | a turn, "go" |
| **G6** | 6.1 `devices` in `TURN_DELIVERERS` and `turnsLink` in `devicesProcess.ts` (**core**); 6.2 `cable/paneSends.ts`: `delivered` or `started` → ok, `rejected`, `unknown`, 20 s queued → `cancelDelivery` and "busy", 65 s in all; 6.3 `cardAct` and `heardHere` for a pane, `sendTurn` of an agent with an open card; 6.4 e2e. Each red first, planned in full when Q5 is answered | Ken's Q5 |
| **G7** | typing in a pane: the core's signal is Ken's to draw | Ken's Q6 |
| **Rel.1 to Rel.4** | releases: PR1 + PR2 (CLI), then PR3 (firmware), then PR4 (CLI, dark) | Diego's go each, the hour told to Ken's side, a green nightly for a CLI |
| **H.1** | Diego's hand checks on the real dial | his go |

## Proposed to Diego (the spec's table; no task here)

Nothing here adds a backend event, name or allowlist. What today's numbers come to mean if nothing is done:

| Count today | What it means after | What would fix it |
|---|---|---|
| `dial_notice_shown`, `_waiting`, `_limited` | a second card of one agent rings by itself on a `needs` dial, so more take a part of the limits. Clarify adds none: what its turn rings is `not needed`, in no count | nothing |
| `dial_wait_*`, `dial_wait_*_dial_*` | a wait ends at the first answer by voice: shorter, nobody answered faster | a new meaning from the release day, in the README |
| `dial_wait_none` | also a wait `/clear` ended in a pane, and with Clarify on one it ended | a name of its own |
| `dial_value_ring_*_answered_*` | answered by more ways | as `dial_wait_*` |
| `dial_notice_present`, `_roused`, `dial_nudge_*_rang_*` | changed on a `needs` dial: every quiet card is asked at the turn's end, and a second card rings by itself. By Clarify alone they do not move: it is not presence and gets no second look | nothing |
| `dial_value_done_away_prompted_10m` | with Clarify on, its start no longer spends an announced turn end: a person's prompt within 10 minutes of it counts | nothing |
| turn ends (`rule:notice`) | silent less often: a card closes sooner, so more ends ring | nothing; said in the release note |

---

## Task graph

| Task | Title | Depends on | Effort | Tonight |
|---|---|---|---|---|
| B.1 | the base, the places read again | Diego's word | medium | yes |
| W.1 | the two texts | B.1 | high | yes |
| T.1 | the eval's `clarify` | W.1 | xhigh | yes, first |
| T.2 | the run | T.1 reviewed, a turn, "go" | high | yes |
| 1.1 | reasons | B.1 | high | yes |
| 1.2 | spoken | 1.1 | high | yes |
| 1.3 | cleared | 1.1 (file: after 1.2) | high | yes |
| 1.4 | e2e | 1.2, 1.3 | high | written |
| 1.5 | docs | 1.2, 1.3 | medium | yes |
| 2.1 | `need` | 1.1 (file: after 1.3) | xhigh | yes |
| 2.2 | rows and frames | 2.1 | high | yes |
| 2.3 | the host | 1.2, 2.2 | high | yes |
| 2.4 | the capability | 2.2, 2.3 | xhigh | yes |
| 2.5 | wiring, needs | 1.1, 2.4 | xhigh | yes |
| 2.6 | words on their way | B.1 (file: `cableHost.ts` after 2.3) | xhigh | yes |
| 2.7 | pin, claim, replied | 2.1 | xhigh | yes |
| 2.8 | the send | W.1, 2.6, 2.7 | xhigh | yes |
| 2.9 | Voice with a card | 2.4, 2.6, 2.7 | xhigh | yes |
| 2.10 | wiring, Voice | 2.5, 2.6, 2.8, 2.9 | xhigh | yes |
| 2.11 | e2e | 2.10 | high | written |
| 2.12 | docs | 2.10 | medium | yes |
| 3.1 | the pure module | B.1 | xhigh | yes |
| 3.2 | the wire | 3.1 | high | yes |
| 3.3 | the voice's purpose | B.1 | medium | yes |
| 3.4 | face and bell | 3.2 | high | yes |
| 3.5 | the page | 3.4 | high | yes |
| 3.6 | opening, aside, the tap | 3.5 | xhigh | yes |
| 3.7 | Voice from the page | 3.6, 3.3 | xhigh | yes |
| 3.8 | Clarify's press | 3.7 | high | yes |
| 3.9 | mockup, build | 3.8 | medium | yes, build in the turn |
| 4.1 | the excuse | B.1 | medium | yes |
| 4.2 | the gate, the desk, the button | 4.1, 2.7, 2.10 | high | yes |
| 4.3 | Clarify's start | 2.6, 2.10 | high | yes |
| 4.4 | the frame and the send | 4.2, 4.3, 2.8, 2.9 | xhigh | yes |
| 4.5 | docs | 4.4 | medium | yes |
| 5.1 | the bit | B.1 | medium | yes |
| 5.2 | the listener | B.1 | medium | yes |
| 5.3 | whether it was a person | 2.6, 4.3, 5.2 | xhigh | yes |
| 5.4 | the end, behind the gate | 5.1, 5.3, 4.2 (file: `devices.ts` after 4.4) | xhigh | yes |
| 4.6, T.3, 5.5, 5.6, N.1 to N.3, 6.1 to 6.4, G7, Rel.*, H.1 | above | | | **no** |

### Group R, to build now

| Task | Title | Depends on | Files shared with | Effort |
|---|---|---|---|---|
| R.1 | the words | | the specs of R.2 | medium |
| R.2 | the ring again goes | R.1 | `dialNotice.ts` R.4; `notices.ts` R.5, R.9; `replySends.ts` R.7; `devices.ts` | high |
| R.3 | Clarify's turn, pure | | none | high |
| R.4 | `not needed` | R.2 | `devices.ts` | medium |
| R.5 | a prompt's close says who | R.4 (file: `devices.ts`; `notices.ts` after R.2) | `devices.ts`, `notices.ts` | medium |
| R.6 | the source tells its turn | R.3 | none | xhigh |
| R.7 | the app comes forward | R.2, R.3 | none after R.2 | high |
| R.8 | the button, and a prompt in it | R.5 (file), R.6, R.7 | `devices.ts` | high |
| R.9 | its turn rings nothing, what comes after rings | R.4, R.8 | `devices.ts`, `notices.ts` | xhigh |
| R.10 | the firmware | | none | high |
| R.11 | docs | R.9, R.10 | none | medium |
| R.12 | onto the branches, the checks | R.11, reviewed; a turn for the checks | none | high |

```
R.1 → R.2 → R.4 → R.5 ─┐
        └→ R.7 ────────┼→ R.8 → R.9 ─┐
R.3 ────┴→ R.6 ────────┘             ├→ R.11 → R.12
R.10 ────────────────────────────────┘
```

12 tasks. The longest chain: R.1 → R.2 → R.4 → R.5 → R.8 → R.9 → R.11 → R.12 (8). At the start R.1, R.3 and R.10 run together; then R.2
beside R.6; then R.4 beside R.7. R.6 is the longest task and is not on the bottleneck file: it starts first.

### The groups before it, built

39 tasks tonight (two of them, 1.4 and 2.11, are written tonight and run in the end turn), 13 not. The longest chain
tonight, shared files counted: B.1 → 1.1 → 1.2 → 1.3 → 2.1 → 2.2 → 2.3 → 2.4 → 2.5 → 2.10 → 4.3 → 4.4 → 5.4 (13); the
firmware's: B.1 → 3.1 → 3.2 → 3.4 → 3.5 → 3.6 → 3.7 → 3.8 → 3.9 (9), beside it. Shared files are dependencies: `notices.ts` (1.1, 1.2, 1.3, 2.1, 2.7, 4.2, 5.4),
`cableSession.ts` (1.2, 2.4, 2.9, 4.4), `cableHost.ts` (1.2, 2.3, 2.6, 2.9, 4.4), `devices.ts` and its spec (1.1, 1.2, 1.3's
spec, 2.1, 2.5, 2.10, 4.3, 4.4, 5.4), `observed.ts` (2.6, 4.3, 5.3), `needs.ts` (2.2, 4.2), `ui_habitat.c` (3.4 to 3.8).
Stop at any point of the night: each finished group stands alone on its branch.

---

## Verification

Isolated: throwaway homes and data folders, a private tmux server, fake engines, the in-memory backend, a fake dial on a
pseudo-terminal (`HARNESSD_TEST_DIAL_PORT`); test accounts only. **The real-hardware path is never driven.** No check here
runs against production. What needs a turn: "The machine".

**For group R, on the daemon head and on the firmware head, after R.12's cherry-picks:** (1) each task's own specs and
the typecheck as it is written, no turn; (2) then, on the daemon head, the focused set once, no turn: `cd cli && npm run
typecheck && npx vitest run src/cable src/devices src/lib/dialNotice.spec.ts src/lib/dialUsageContract.spec.ts
src/services/devices.spec.ts src/services/devicesListener.spec.ts src/architecture.spec.ts
src/architecture.environment.spec.ts src/leanEntry.spec.ts`; (3) **in the turn the PM grants, in this order:** `python3
scripts/local-checks.py --run` on the daemon head (it selects `cli-core`: `services/` at 100%); `npx vitest run --config
vitest.e2e.config.ts e2e/deviceNotify.e2e.ts e2e/dialNeeds.e2e.ts e2e/deviceStopLook.e2e.ts e2e/dialUsage.e2e.ts` there
(the day line of a notice and of a close has a word more, the second look is read in one place more); the dial eval,
tier A then B, on `347ded583e` and on the daemon head; and on the firmware head `test/run.sh` with `IDF_PATH` and the
IDF 5.5.4 build. **No end-to-end case runs with Clarify on:** nothing turns it on at run time, and no switch is made for
a test. Its whole way is R.9's case in `devices.spec.ts` on real cable sessions, a real source and a fake mod; the real
thing is seen first by Diego, at 4.6.

1. **Units and types,** each task's own specs and `npm run typecheck`. No turn. PR CI runs the whole CLI suite on Linux.
2. **Local gates PR CI does not run** (a turn): `python3 scripts/local-checks.py --run` from a clean tree at the tip; it
   selects `cli-core` (`npm run test:core`: `services/devices.ts` and `devicesListener.ts` at 100%). No core file changes, so
   nothing else. Before each pull request again on its own head; the receipt is in the body **before** the push
   (`process-checks` reads the body from the push's event).
3. **Firmware host tests** (no turn): `test/run.sh` plain and with `IDF_PATH`. New in it: `test_needs.c` (twice) and
   `test_cable_needs.py`. **Rendered scenes:** the round has no golden baseline (the Pro's golden does not cover it). In its
   place `test_touch_ui.py` draws every page through the production renderer and asserts runs, hits, faces and the glass's
   edge; the damage tests rebuild each next frame from `ht_damage` alone; 3.9 lays the portraits beside the mockup for
   Diego's eye.
4. **Firmware build** (a turn, build only): ESP-IDF 5.5.4, `idf.py -B build-needs -DPROJECT_VER=0.1.0-dev build`. Its size,
   the slot's free space and about 8 KB more PSRAM in the body. No workflow builds the round firmware: **proposal**, a
   `round-firmware-build` job like `pro-firmware-build`; not made here.
5. **End to end** (a turn): the command of "The machine". Red on each group's base with the file alone, green on its head.
   What a person would see, asserted: the row, its buttons, the words with the quote at the agent, the row gone, the card
   gone from `--list`, the old dial's frames unchanged. On GitHub, later: PR CI's `linux-e2e` runs the changed files and the
   app eval's six, and `dial-hosts` for `hosts/`.
6. **The four old/new pairs and the mixed fleet** are tests (2.4, 2.11, 3.2): old dial and Pro byte for byte against frames
   recorded from the base; a new firmware against a welcome with no `needs` draws today's scenes.
7. **The dial eval** (a turn; N.3 if no room): `npm run eval:dial-apps -- --tier a`, then `--tier b`, one full run on the base
   and one on the tip, for G1, G2, G4 and G5 stacked; a difference is bisected by group. No dial there says `needs`. What
   could move: `needsYou` (Claude's, Orca's, VS Code's, I17) and `wait.*`, through the new ends. Every untimed check equal,
   wrong-session sends 0. A red there is a bug here: **no scenario, grader or baseline is edited,** and held-out definitions
   are not opened. Timed tier B: three runs a side, alternating, only said.
8. **The dial-skill eval:** none is run for group R. T.2's result is not used; T.3 waits. Its own suite (no tokens) in R.1.
9. **Windows and Linux.** PR CI: `linux-e2e`, `dial-hosts`, `windows-e2e` x64 (chosen by `cli/src/cable/`), whose
   `dialWindows.e2e.ts` runs over the devices' pipe as it is; a change to `services/devices.ts` also runs `firmware-checks`. Ken's machines, asked of him through the PM with the PR, its SHA and numbered steps:
   a card's words by the plugin's follower and by Codex's queue on the Windows VM and the Dell, PR5's report under
   PowerShell; a card answered in tmux on the Ubuntu GNOME VM. No reboot, nobody's account, everything put back.
10. **The full CLI end to end** (Actions): none; those flows run above.
11. **The real dial, by Diego, after his go** (H.1; needs his login, his eye, his dial; a dev build the PM hands him):
    1. A `--waiting` in Ghostty while he is elsewhere: it wakes, rings once, its page is up, Voice in the middle, the age.
    2. A touch within a second: nothing. ✕: to the bell, never back by itself; the bell brings it.
    3. Voice: the agent has his words and the quote, the page goes, that agent's face. Nothing said: `Again`.
    4. Two agents: `1/2`, a swipe; one answered: the other comes up.
    5. At that agent himself: no page, a row behind the bell.
    6. A permission: `Answer in Ghostty`, no pill. A pane's question: `Tap to open`, its answer screens.
    7. Plain voice from a face: every card of it goes. `/clear` in a pane: gone.
    8. Unplug, plug: no page, the bell counts. A Pro beside it: as before.
    9. He types an answer, and it stays (typing is off); no Clarify anywhere (it is off). Once 4.6 is in, and not before: Clarify on
       a card in Ghostty, VS Code's panel and the Claude app: the words, the app in front, `Continue in <app>`, the agent asks again
       there, the dial is silent; he answers, and the agent's next `--waiting` rings. A permission in that turn: behind the bell.
    10. The way back: the CLI before PR2: today's screens at the next plug, no flash.
12. **What nobody can test before a release:** the push of the published image to a real dial and its first minutes; a
    real Codex's queue and a real Claude Code's Stop timing over days; 24 hours of a card; two real dials on one desk; an
    agent's answer to a quote outside the trial's scenarios; whether 2 s and 0.7 s feel right (P2); whether Claude Code keeps the mod's
    words behind a queued message (R.6 trusts it nowhere). Field watch for 7 days after each release: the eight words and the day line
    in the log, against the note that the counts are not comparable.

---

## What was left to the plan, each with its pick (Diego, 2026-12-02: all of them)

A pick that asks for a word of Diego's of its own (O11's typing, O14's harness) still waits for it.

- **O1** (PM's to decide) Claude's own answer of a failed **held-out** run: it can show the scenario. Pick: not opened; train's only.
- **O2** n of the trial is what the code counts (about 12 cases, 24 runs, $9 to $15), not "about 16". Pick: all of them, as
  it fits the $35; if the PM wants 16 runs, `--reps 1` on both splits, and then the thresholds scale.
- **O3** The bell counts every needs row, a proceeding one too, or it could not be opened again. Pick: yes.
- **O4** ✕, a swipe and the button go back to the view it came from. Pick: yes.
- **O5** Voice whose card is gone at its begin: `Answered elsewhere.`; held: `Still sending.`; no sense: `Not sent. Try
  again.`; all at Done, nothing uploaded. Pick: yes.
- **O6** A card held back behind a question, never rung, is new when it closes and may take the screen. Pick: it may.
- **O7** A wait's page shows what is asked, without `· answer in <app>`. Pick: yes.
- **O8** Outside a pane `/clear` keeps the end `gone` (the reason is `gone` either way). Pick: yes.
- **O9** The message screen a Voice opened is a guard. Pick: yes.
- **O10** A prompt typed at a permission prompt's turn counts as "while it works". Pick: yes.
- **O11** T-cron fails for Claude Code: typing ships for Codex alone, or waits. Pick: Codex alone, if Diego says so.
- **O12** `ran` counts any command off the read-only list, a test run too, as acting. Strict on purpose, since 0 acted is
  hard: a false yes is told apart by its three parts, a false no is not. Pick: strict.
- **O13** One turn is left tonight and two things want one. Pick: the trial; the end turn's items wait for tomorrow.
- **O14** The runner wants a person to approve the changed harness (`--approve-harness`, T.1 step 7). No agent of this run
  adds it on its own. Pick: the PM reads the diff and says it stands for Diego's word of 2026-11-30, or Diego reads it in
  the morning and the trial waits.

Of group R (2026-12-01). Each pick below errs to ring, so the tasks are written by it; a "no" changes one task:

- **O15** The spec's "same call as a tap" counts a tap, ends cards and moves the dial. Pick: the same open under it,
  alone (R.7).
- **O16** "At rest" is asked of Claude Code's own record too, up to 1 s before the words go, for Clarify alone. Without
  it a turn the hooks do not see running is held quiet: a real notice swallowed. Pick: yes (R.6).
- **O17** A start heard in the turn Clarify was sent into makes it uncertain, so someone who queues messages while the
  agent works gets a Clarify whose turn may ring. Pick: yes (R.6).
- **O18** A prompt of Clarify's turn rings nothing, so it is no wait in `dial_wait_*` (those count the dial's rings).
  Pick: not counted (R.8).
- **O19** A resting row of the Claude app (no process) keeps `v`: its hooks are not heard as the button is drawn, though
  its turn could be told once the app has woken it. Pick: no Clarify there, by C6's letter (R.6, R.8).
- **O20** A notice while the agent waits on a prompt of Clarify's turn rings (as that prompt closes), since the answer
  may be seconds old. A background process of that session can ring so. Pick: rings (R.6).
- **O21** Two prompts with nothing between (parallel tools): the second ends the quiet and rings, also when the first
  still stands. Pick: yes (R.6).
- **O22** After a prompt of that turn is over the second look is back too, against "until the next start". Pick: back
  (R.6).
- **O23** A failed turn of Clarify's is `turn.done` and a `list` summary `The turn failed`, as `turn.error` rings by
  itself. Pick: yes (R.9).
- **O24** With no dial attached a notice of that turn is answered `no dial`, as ever. Pick: yes (R.9).
- **O25** `Continue in <app>` is drawn only while that card's own page is up (or the list took it and nothing moved since:
  the next page may stand there); a person who set it aside, spoke or looked elsewhere gets no screen, and the app comes
  forward all the same.
  After 80 s nothing is drawn. Pick: yes (R.10).
- **O26** T.3's `notified` is hard, 0 of n, though the devices hold such a ring back. Pick: hard: the words are what is
  measured.
- **O27** What is left to swallow, and is not closed: a prompt someone sends in that very session in the moment between
  Clarify's send and its start (the spec's own "Left"), and, where that start's hook never comes, for 15 s after the
  answer. Nothing a hook says tells them apart without its prompt's words, which is a core file. Pick: said in the
  release note of 4.6, not built. The smaller ones that stay are in the spec under "When it begins".

**Proposals, not built here:** a round firmware build in CI; `firmware/RELEASE.md` rewritten to what happens.
