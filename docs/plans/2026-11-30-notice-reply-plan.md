# The round dial: a Needs you notice takes the screen, with Voice and Clarify: Implementation Plan

**Nothing here starts before Diego's word, given through the PM, and each task says whether that word is for TONIGHT.**
Tonight: code, tests and commits on our own branches, and one measured trial. No merge, no pull request, no release, no
flash, no firmware upload, no core file, nothing sent to Ken. Branches may be pushed to be kept.

> **For agentic workers:** REQUIRED SUB-SKILL: devcrew phase 3 implements this plan task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** a Needs you notice opens its own screen on the round dial and is answered there, by Voice or (later) by
Clarify, and a card goes when the person answered it.

**Architecture:** the devices process keeps today's cards and marks for every dial, and beside them one `need` state a
card, which feeds a whole-list `needs` frame to a dial that says `needs: "v1"`. A press names a card by its id; the desk
pins it and claims it, and the daemon writes every word but the person's. The round firmware gets one pure module
(`needs.c`), one page and one purpose of a voice turn. Clarify and typing are written and tested, and off.

**Tech Stack:** TypeScript (Node 24, Vitest), C11 with host tests, ESP-IDF 5.5.4 (build only), the dial-skill eval for
the trial (`claude -p`).

**Spec:** [docs/plans/2026-11-30-notice-reply-design.md](2026-11-30-notice-reply-design.md), as of its "Counts" section.
It binds; "What the spec gets wrong" lists where this plan corrects it. Line numbers: `cableSession.ts`, `cableHost.ts`,
`services/devices.ts`, `hosts/adapter.ts`, `appFilter.ts`, `open.ts`, `herdrApp.ts`, the Pro's `cable.md` and
`cli/AGENTS.md` are cited at #4686's head `581b69b0e3`; every other file at `fd01e2c3c0` (#4690).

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
| **G4** (PR4) | `feat/notice-reply-4` | G2 | nothing: Clarify, off | yes, off |
| **G5** (PR5) | `feat/notice-reply-5` | G4 | nothing: typing, off | yes, off, not merged |
| **S** the skill's sentence | `feat/notice-reply-s` | G4 | an agent rings again after Clarify a little more surely | **no** |
| **G6** (PR6) | | G3 | panes get the buttons | **no**: Ken's Q5, core |
| **G7** (PR7) | | G5 | typing in a pane closes a card | **no**: Ken's Q6, core, not designed here |

**The PM's split, checked.** (1) The "words on their way" flag is not PR1's: nothing in PR1 reads it. Its first reader is
Voice with a card (G2). (2) G1 is useful alone. G2 is not, it is only safe alone: G2 and G3 could be one pull request with
nothing lost to the person, but the CLI has to be released before the firmware and their ways back differ, so they stay
two. (3) G4 and G5 read nothing of each other but `noticeRules.ts`; either can be dropped.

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

**G4.** Rests on P14, P15, P20; changes the limits and presence after Clarify (Q4, Q9): settled, and **off**. Eval: the
trial; dial eval tier A. **Off by the CLI alone:** it is off. On later, then off again: the constant's commit reverted and
a CLI release; every dial draws Voice alone at its next `needs` frame, with no flash. **Release:** with any CLI; dark.

**G5.** Rests on P4, P7, P9, P10; changes #4679 rule 5 (typing): settled but for its cron and `/loop` half, which Ken reads,
and **off**. Touches `deviceClaude/stop.ts`, which plugin-no-kill's branch may also edit (overlap: 5.1). Not merged
tonight or later before T-cron. **Off by the CLI alone:** it is off. **Release note once on:** P9.

### Texts of the pull requests (drafts, for later)

Each body starts with these lines, then its own, then platforms, red-then-green commits, receipts, numbers:

> Waits for Diego. Ken took this direction on 2026-11-30 (state here when he has read the spec). **Counts from the release day on cannot be
> compared with the days before** (`dial_notice_answered_10m`, `dial_notice_present_answered_10m`, `dial_wait_*`,
> `dial_wait_*_dial_*`, `dial_value_ring_*_answered_*`, `dial_wait_none`), **and more turn ends ring**: `rule:notice` is
> silent less, as cards close sooner. The release note says both.

- **T:** "Eval: Clarify as a follow-up, and its trial. No product code. Adds `lib/clarify.ts` and `flow/v8`; no scenario,
  split, grader, rubric or baseline changes; the rows hold counts."
- **PR1:** "Plain voice that reached an agent outside a pane closes all its cards, waiting ones too. This replaces #4679's
  rule 5 for that end (`deviceNotify` and the 2026-11-27 design say so). `/clear` in a Harness pane ends its cards (`look`
  ended nothing before). Every close logs its reason in one of seven words: `dropped · sixth` is now `dropped`."
- **PR2:** "A dial that says `needs: "v1"` gets each card as its own row with its own ring, replacing #4679's rules 3 and 4
  there alone; a wait's screen reads presence, which #4650 did not. Voice with a card closes that card (#4679 rule 5). No
  dial says `needs` yet: frames to every other dial are byte for byte what they were, by test."
- **PR3:** "Round firmware: the needs screen. Host tests and renders; IDF 5.5.4 build only; not flashed, not released."
- **PR4:** "Clarify, off: `noticeRules.ts` `clarify: false`, asserted by a test. Nothing sends `vc`, and a `clarify` frame
  is refused. When on it excuses one ring from the limits and is not presence."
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
| `clarify` | `act` is never `vc`; a `clarify` frame is answered `Not sent. Try again.`; nothing is excused | a Claude Code card's `act` is `vc`; Codex stays `v`; Clarify sends text A |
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
| P14 | `NOTICE_REASON` and `ANSWERED` in `notices.ts` | 1.1 |
| P15 | `HT_NEEDS_CLARIFY_MS` in `needs.h` | 3.1 |
| P16 | `observed.ts` `send`'s `codex-timeout` branch, unchanged; `ReplySends` closes on `ok` alone | 2.8 |
| P17 | `CableFleet.syncNeeds` | 2.4 |
| P18 | `CableSession.spoke()` | 1.2 |
| P19, P22 | `paneRows()` in `cable/needs.ts` | 2.2 |
| P21 | `needs_bell()` in `ui_habitat.c` | 3.4 |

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

## Decided in this plan

- a. New pure files: `cable/needs.ts` (rows, frames), `cable/replySends.ts` (the send), `cable/noticeReply.ts` (the words).
- b. The needs list is pulled, as the roster is (`CableHost.needRows()`): at each push and on the session's 1 s tick that
  runs already, sent only when it changed but for its ages. With no dial that says `needs`, nothing is read.
- c. `NEEDS` is a view of its own; a swipe past its last page hands over to `INBOX`, and one back returns.
- d. `need` is derived from `restored`, `needQuiet` and `newAt`, so no two marks can come apart.
- e. `cleared` is a pane's. Outside, Claude Code's `/clear` stays the `gone` of `session-end`.
- f. `needs-you` counts as a turn under way for typing. A missing `session_crons` is unknown: the card stays.
- g. The message screen a Voice opened is one more guard.
- h. After Clarify's start a stop is answered `nudged` by an entry of the map that holds yeses, its phase `over`, its
  count off: one call in `port.observed`, no second list.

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
- Copy: `Voice`, `Clarify`, `Again`, `Sending`, `Answer in <app>`, `Tap to open`, `Not sent. Try again.`, `Answered
  elsewhere.`, `No answer. Check your computer.`, `Still sending.`, `Not sent. Its session changed.`
- Logs: `[device] notice · <reason>`, seven words: `done`, `typed`, `voice`, `clarify`, `gone`, `expired`, `dropped`. Never
  a line, id, session, app or folder. Anything unknown keeps the card.
- Counts: Clarify is no answer, no presence, never through `tapped` or `voiceEnded`, and its turn gets no second look. A
  screen that opens by itself, ✕, a swipe, the physical button and turning pages are no use of the dial.
- Firmware: no heap, no NVS; `HT_RUNS` 40, `s.hits` 24, queue 8, `action_t.text` 192. The Harness Pro does not change.
- Platforms: macOS, Linux, Windows alike. Fakes and throwaway homes only; no fixed sleeps. No scenario, grader, rubric,
  split or baseline that exists is edited. No `pgrep -f`, no process listing, no other process's environment.
- Comments say why, and name Diego's decision (2026-11-30) where a rule turns around.

**The steps of a task,** where it says "Steps 2 to 6" or "Steps 3 to 6": 2 run the task's specs and see the new tests fail
for the reason named (`cd cli && npx vitest run <its specs>`; firmware: `devices/harness-device/firmware/test/run.sh`); 3
commit the red tests alone; 4 implement; 5 run them again with `npm run typecheck`, all pass; 6 commit the code, its
message the task's, with the commit group's name.

## Review Focus

1. **A card that ends while its Voice records or sends:** the words go as pinned, to that session alone. Tests 2.8, 2.9.
2. **Two presses at once, two dials or a resend:** one send, the other told. Tests 2.7, 2.8, 4.4.
3. **Another session behind the agent id between press and send:** nothing is sent. Test 2.8.
4. **The dial reboots or is plugged in again with cards open:** rows, no ring, no screen. Tests 2.4, 2.11.
5. **A screen that would change under a finger.** Tests 3.1, 3.6.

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

## Group G4: Clarify, off. TONIGHT

### Task 4.1: the limits' excuse

**Effort:** medium. **Depends on:** B.1 (claim 13). **Files:** `cli/src/lib/dialNotice.ts`, its spec.
`NoticeLimits.excuse(agent)`: its entries no longer refuse it (the minute, the repeated line); each still counts for the
hour. **Step 1: Failing tests:** the same line in the minute is taken after it; the hour's count unchanged; another
agent's stay; none counted. **Steps 2 to 6.**

### Task 4.2: the gate, the desk, the button

**Effort:** high. **Depends on:** 4.1, 2.7, 2.10. **Rests on:** P14, P20.

**Files:** Create `cli/src/cable/noticeRules.ts` ("The two constants", without `typed` until 5.4) and its spec; modify
`cli/src/cable/notices.ts`, `needs.ts`, their specs.

**Interfaces (produces):** `NoticeEnd` gains `'clarified'` (reason `clarify`, so no answer); `clarified(id): boolean`;
`excuse(agentId): void`: `limits.excuse`, and until its next notice or `NOTICE_EXCUSE_MS` (10 min), one an agent, 20
agents, its next card takes no part of the hour. `cardAct(card, deps)` gains `deps.rules`: `'vc'` when `rules.clarify` and
`card.engine === 'claude'`, else `'v'`: **Codex stays `v` whatever the trial says**, in that one place.

- [ ] **Step 1: Failing tests:** `NOTICE_RULES.clarify` is `false`; off: no card's `act` holds `c`, for each engine and kind;
  on (injected): Claude Code `vc`, Codex `v`, a pane and a proceeding one `''`; `clarified` ends that card alone, `clarify`,
  not answered; a ring in the minute, with the same line, with the hour spent: shown, once; at 10 minutes none; a quiet one
  (the person there before) stays quiet. **Steps 2 to 6** (`Clarify, off: the gate, the desk, the button`).

### Task 4.3: Clarify's start is not the person

**Effort:** high. **Depends on:** 2.6, 2.10. **Files:** `cli/src/cable/hosts/types.ts`, `observed.ts`,
`cli/src/services/devices.ts` (calls in `port.observed`), their specs.

**Interfaces (produces):** `SendKind` gains `'clarify'`; the record of words keeps it; `PromptSource` gains `'clarify'`.
Readers, each with a test: `followPrompt` (3535: skipped as `dial prompt`), `chatPrompt`, `clearRang` and `clearNudged` (as
`dial`), `byPerson` (false: no value count), `prompted` (neither set nor deleted: no presence), the `prompted` end (not
run). **No second look:** at a `clarify` start the agent is put among the yeses as `over` and not counting, so a stop until
its next `person` or `dial` start, or 10 minutes, is answered `nudged`: `dial_nudge_*` does not move and nothing is blocked.

- [ ] **Step 1: Failing tests:** one a reader; a stop of Clarify's turn that asks: no yes, the log's word `nudged`; the next
  `person` prompt gives it back; a person there before it keeps the next ring quiet; a sentence typed while it waits takes
  its place and closes nothing. **Steps 2 to 6.**

### Task 4.4: the frame and the send, refused while off

**Effort:** xhigh. **Depends on:** 4.2, 4.3, 2.8, 2.9. **Rests on:** P15, P17.

**Files:** `cli/src/cable/cableSession.ts`, `cableHost.ts`, `replySends.ts`, `cli/src/services/devices.ts` (one call), their
specs.

**Interfaces (produces):** `case 'clarify'`: `{ id: 8 hex, requestId: 1..23 B }`, answered whenever a request id can be
read: a malformed id, or a second within 1 s of the last, `Not sent. Try again.`; the same request id gets the first's
result. `ReplySends.clarify(id): Promise<SendOutcome>`: `rules.clarify` (off: `Not sent. Try again.`, nothing claimed, sent,
excused or counted), the claim, the card open (`Answered elsewhere.`) and its engine Claude Code, the session, the route
with `clarifyText` and `'clarify'`; `ok` → `excuse`, then `clarified`. The result goes after the `needs` without the row.
**Counts:** a press counts `used` once; never `tapped`, never `voiceEnded`.

- [ ] **Step 1: Failing tests:** off, the shipped rules: every frame refused, no route called, no card changed, no count
  moved, as the devices really build it. On (injected): the bytes; Review Focus 2; the resend; the rate; a refusal excuses
  nobody; the order of `needs` and `clarify.result`; a Codex, proceeding, sessionless or Harness card refused; `used` 1,
  `dial_voice_*`, `dial_open_*`, `dial_notice_answered_10m` 0, `dial_wait_none` 1. **Steps 2 to 6** (`Clarify, off: the
  frame and the send`).

### Task 4.5: docs

**Effort:** medium. **Depends on:** 4.4. One commit: `cable.md` (`clarify`, `clarify.result`, section 5's ignored list), the
2026-11-27 design's rule 5. `docs/cli.md` and `cli/AGENTS.md` say nothing of Clarify while it is off.

### Task S.1: the skill's sentence. **NOT TONIGHT** (one word there means measuring Claude's eval again, about $17, not approved)

**Effort:** medium. **Depends on:** Clarify turned on. A commit of its own, on a branch of its own, that can be taken out
without touching anything else: nothing in G4 reads it, as Clarify's own words carry the exception. **Files:**
`cli/src/devices/dialSkill.ts`, its spec. After `One notice per ask, never twice.`: ` Ring again only when the person's
Clarify asks for it.` (2,281 bytes become 2,336 of 4,096.) Red: the text differs.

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

## NOT TONIGHT

| Task | What | Waits for |
|---|---|---|
| **N.1** | The second reading: after #4686, 0.7.6, #4688, #4689 and plugin-no-kill merged, `rebase --onto origin/main` each branch, B.1's table again, every line number, the affected specs, `local-checks` on each branch's own head, the receipts. Before any pull request | those merges |
| **N.2** | Pull requests opened, one a group, in the order T, PR1, PR2, PR3, PR4; PR5 stays a branch | N.1, Ken has read the spec, Diego |
| **N.3** | The dial eval, tiers A and B, before and after, for PR1 and PR2 (if the end turn had no room) | a turn |
| **5.5 T-cron** | Real Claude Code, its interactive TUI, as `2026-11-30-synthetic-prompts-design.md` ran it: a container with no network, a dummy login, a local model stub, on Ken's machine. (1) a cron the model makes, (2) `/loop 5m x`, (3) a `/loop` with no interval between its rounds: in the next Stop's `session_crons`? (4) a removed one, a stopped loop, a one-shot that fired: out of it? (5) does the report come before the first round's prompt hook, 20 warm and 20 cold? (6) Esc after `CronCreate`, a resumed session, a compaction: what does the next Stop list? And messages queued while the agent works, two turns running (the second message typed during the first one's own turn): is the third read as the person's, and is a cron made there and stopped with Esc read as none? And turns with no start heard: (a) another plugin's Stop hook that blocks, (b) a Codex turn begun after a subagent or an exec ended: is a message sent in one, or after it, read as typed at rest? And a durable scheduled prompt made by another session of the same project: does this session's Stop list it, and which session's prompt hook does its round run? A limit it does not answer: a stop's report that comes twice, the second time after the next start, while that next stop's own report is lost, still reads as no scheduled prompt. (7) is the field an array with none? Pass: 1 to 5 and 7, no row of 6 that lists nothing while a cron lives, and none that reads a turn as rest. Fail: typing closes nothing for Claude Code, and P10 goes back to Diego (O11) | Diego and Ken; not allowed tonight |
| **5.6** | `typed` on: the constant's line out, an e2e, the docs, the release note's P9 line | 5.5 passed, Ken's reading of cron and `/loop`, Diego |
| **4.6** | `clarify` on: the constant's line out, an e2e, the docs | the trial passed, Diego |
| **S.1** | the skill's sentence | 4.6, and the eval's cost approved |
| **G6** | 6.1 `devices` in `TURN_DELIVERERS` and `turnsLink` in `devicesProcess.ts` (**core**); 6.2 `cable/paneSends.ts`: `delivered` or `started` → ok, `rejected`, `unknown`, 20 s queued → `cancelDelivery` and "busy", 65 s in all; 6.3 `cardAct` and `heardHere` for a pane, `sendTurn` of an agent with an open card; 6.4 e2e. Each red first, planned in full when Q5 is answered | Ken's Q5 |
| **G7** | typing in a pane: the core's signal is Ken's to draw | Ken's Q6 |
| **R.1 to R.4** | releases: PR1 + PR2 (CLI), then PR3 (firmware), then PR4 (CLI, dark) | Diego's go each, the hour told to Ken's side, a green nightly for a CLI |
| **H.1** | Diego's hand checks on the real dial | his go |

## Proposed to Diego (the spec's table; no task here)

Nothing here adds a backend event, name or allowlist. What today's numbers come to mean if nothing is done:

| Count today | What it means after | What would fix it |
|---|---|---|
| `dial_notice_answered_10m`, `…_present_answered_10m` | also voice (PR1, PR2), and typing once on | `closed_{done,typed,voice,clarify,gone,expired,dropped}` in their place |
| `dial_notice_shown`, `_waiting`, `_limited` | with Clarify on, a ring after it is one more `shown` for one ask, and passes a limit | a count of its own for a ring after Clarify |
| `dial_wait_*`, `dial_wait_*_dial_*` | a wait ends at the first answer by voice: shorter, nobody answered faster | a new meaning from the release day, in the README |
| `dial_wait_none` | also a wait `/clear` ended in a pane, and with Clarify on one it ended | a name of its own |
| `dial_value_ring_*_answered_*` | answered by more ways | as `dial_wait_*` |
| `dial_notice_present`, `_roused`, `dial_nudge_*` | unchanged: Clarify is not presence and gets no second look | nothing |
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
| S.1, 4.6, 5.5, 5.6, N.1 to N.3, 6.1 to 6.4, G7, R.*, H.1 | above | | | **no** |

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
8. **The dial-skill eval:** T.2 alone, on Diego's yes of tonight. Its own suite (no tokens) in T.1.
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
    9. He types an answer, and it stays (typing is off); no Clarify anywhere (it is off).
    10. The way back: the CLI before PR2: today's screens at the next plug, no flash.
12. **What nobody can test before a release:** the push of the published image to a real dial and its first minutes; a
    real Codex's queue and a real Claude Code's Stop timing over days; 24 hours of a card; two real dials on one desk; an
    agent's answer to a quote outside the trial's scenarios; whether 2 s and 0.7 s feel right (P2). Field watch for 7 days
    after each release: the seven words and the day line in the log, against the note that the counts are not comparable.

---

## Open: what is left to the plan, each with its pick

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

**Proposals, not built here:** a round firmware build in CI; `firmware/RELEASE.md` rewritten to what happens.
