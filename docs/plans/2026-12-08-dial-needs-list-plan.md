# The dial lists everything an agent needs: implementation plan

> **For agentic workers:** run this plan as docs/joining.md phase 3 says: each task test-first, in its own worktree,
> landed by cherry-pick. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent rings one card for each open need, helping ones too, and closes each once the need is gone. Harness
reminds it at a Stop in code. The card desk keeps those cards. It refuses a card at a limit and never drops an open one.
Its limits gate only the sound.

**Architecture:** Two areas of `cli/` and the eval kit, with no core change:
- **The card desk** (`cable/notices.ts`, `cable/needs.ts`, `cable/noticeFile.ts`, `cable/dialUsage.ts`) in the devices
  process. It takes the new kinds, limits and measures. A new `cable/noticeReminder.ts` decides each reminder.
  `services/devices.ts` wires them in one task.
- **The hook and the agent's texts** (`deviceClaude/stop.ts`, `devices/dialSkill.ts`). A new pure
  `lib/dialReminder.ts` holds the reminder's words. The hook, the devices and the eval kit's fake all share it.
- **The eval kit** (`cli/evals/dial-skill/`). It gets the new needless definition (graded by program), the `needs`
  scenario set, a fake that keeps cards and reminds as the product does, the new text variant (`flow/v14`), and the
  `seen` read of holdout5's regression check. Another builder runs the held-out pass.

**Tech Stack:** TypeScript (Node 24), vitest; the backend's copy of the measure names (TypeScript).

**Spec:** `docs/plans/2026-12-08-dial-needs-list-design.md`, with every decision in it, its last section "Decided (PO
and PM, 2026-12-08, the plan's questions)" included. GitHub issue #4830.

## Global Constraints

- Nothing in `cli/src/core/`. `src/architecture.coreFiles.txt` does not grow. The devices service is not core.
- Per agent, at most `NOTICE_OPEN_MAX = 10` waiting and plain cards together (was `NOTICE_WAITING_MAX = 5`).
  `NOTICES_PENDING_MAX = 40` cards in all (was 20). A proceeding card: one per agent, the newest kept (`replaced`).
- At a limit, the new card is refused: the devices answer `limited`, and nothing is stored or dropped. No end `sixth` or
  `full` is left.
- A plain card stays until `--done` or 24 h (`NOTICE_MAX_AGE_MS`). The person's next prompt and the dial's words do
  not close it. Its agent's leaving keeps it, as it keeps a waiting card.
- `NoticeLimits` (60 s an agent, the same line 10 min, 20 an hour) decides only whether a shown card sounds.
- A notify whose composed line and whole text equal an open card of the same caller is no new card. It answers
  `shown <that id>`, rings nothing and counts nothing: no `dial_notice_shown`, no `[device] notify` tally line, no
  waiting shown, no open bucket, no new measure.
- Reminder words, exactly: `Dial: you have open cards: <id> <head>; <id> <head>. Close each whose need is gone
  (`harness device notify --done <id>`), and ring any new need.`. At most 10 cards, oldest first. A head is the card's
  line, at most 80 code points (`noticeLine(line, 80)`).
- At one stop with both an ask nudge and a reminder, the output is one line: `<DIAL_STOP_REASON> <reminder>`. Claude
  Code gets it as `hookSpecificOutput.additionalContext`, Codex as `decision: 'block'`'s `reason`.
- Reminder rules: a dial attached; at least one open waiting or plain card; no ring and no `--done` by that agent since
  its turn's mark; not `stop_hook_active`; not Clarify's turn; at most once per agent per 30 min. Presence does not
  matter. Kept in memory for at most 64 agents.
- Hook to devices: `{ type: 'nudge', engine, sessionId, ask: boolean, again: boolean }`, where `again` is
  `stop_hook_active === true` (absent reads as `false`). Devices to hook: `{ nudge: boolean }`, or
  `{ nudge: boolean, cards: [{ id, head }] }` with 1 to 10 cards. `ASK_ANSWER_MAX` = 4096 bytes.
- The needs frame keeps 8 rows (`NEEDS_ROWS`, firmware `HT_NEEDS_MAX` 8, no firmware change): ringing rows first, then
  one row per agent, then the newest. `total` counts every row.
- New measures, counts only, no content or identifier: `dial_notice_reminded`, `dial_notice_reminder_closed`,
  `dial_notice_reminder_rang`, `dial_notice_open_max_1`, `dial_notice_open_max_2_3`, `dial_notice_open_max_4_10` and
  `dial_notice_limited_full`. `cli/src/lib/dialUsageContract.ts` and `backend/src/types/dialUsage.ts` stay byte for byte
  the same.
- The skill files stay under 4096 bytes (`MAX_SKILL_BYTES`). The description line (`DIAL_SKILL_DESCRIPTION`) changes
  once, to Task 3's text, about today's length; the byte-for-byte tests hold it. `DIAL_START_LINE` (the SessionStart
  line) adds "or give" in Task 3 too.
- Eval kit: this item's builder writes the definition, the scenarios and the variant. No task here runs the eval for
  scores or reads eval results. The kit's own unit specs run as usual.
- Copy follows `docs/naming-system.md`. Comments say why. No secrets or personal content in logs.

## Review Focus

1. **Mixed versions.** A new hook can meet an older devices process (an answer with no `cards`). An old hook can meet
   new devices (an answer with `cards`, which the old `isYes` rejects). Expected: never a wrong line, at worst no line.
   Tests: Task 7, "an answer with a key it does not know prints nothing" and "`{ nudge: true }` alone prints the ask line
   as before".
2. **Over 10 by a move.** `look()` can move a session's restored cards onto an agent that already holds some. Expected:
   nothing dropped, new waiting or plain cards refused until the agent is under 10, and the reminder lists the oldest
   10. Test: Task 4, "cards found for an agent past ten are all kept, and its next card is limited".
3. **A quiet card rings later.** A card made quiet by the limits must stay quiet when `reask()` or `attached()` sends it
   again. Expected: held, never asked, no `newAt`. Test: Task 5, "a quiet card stays quiet when another question of its
   agent closes and when a dial attaches".
4. **A turn end told too early.** A reminder alone continues the agent like a yes. Expected: the observed source keeps
   holding an outside agent's turn end (`stopReported(…, true)`). Test: Task 12, "a reminder alone holds an outside
   agent's turn end for its continuation".
5. **Another agent's cards in the reminder.** Expected: only the caller's own cards, found as `notices.list(caller)`
   finds them, its unfound restored ones included. Never another agent's. Test: Task 12, "the reminder lists only the
   caller's own cards".

---

## Tasks

Effort: `medium` (mechanical, one file), `high` (usual), `xhigh` (concurrency, security, data). No two tasks that share
a file run at once. Every file is named below.

| Task | Effort | Depends on |
|---|---|---|
| 1. Reminder words (`lib/dialReminder.ts`) | medium | none |
| 2. Kit: the new needless definition | high | none |
| 3. Skill texts | high | none |
| 4. Desk: plain cards live, limits refuse | xhigh | none |
| 5. Desk: limits gate the sound, the same text is the open card | high | 4 |
| 6. Needs frame: which 8 rows | high | none |
| 7. Stop hook: the reminder line | high | 1 |
| 8. Reminder state (`cable/noticeReminder.ts`) | high | 1 |
| 9. Measures and the backend's names | xhigh | none |
| 10. Kit: the fake keeps cards and reminds as the product does | xhigh | 1, 2 |
| 11a. Kit: the `needs` set's registry, help-one scenarios | high | 2 |
| 11b. Kit: help-two scenarios | high | 11a |
| 11c. Kit: stale-card scenarios | high | 11a |
| 11d. Kit: wakes scenarios | high | 11a |
| 12. Devices wiring | xhigh | 4, 5, 8, 9 |
| 13. Kit: the new text variant and the `needs` flows | high | 3, 7, 10, 11a, 11b, 11c, 11d, 16 |
| 14. End-to-end specs | high | 5, 7, 9, 12 |
| 15. Docs | medium | 5, 7, 9, 12 |
| 16. Kit: the `seen` read of holdout5 | high | 2 |

The longest chain is 4 tasks: 4 → 5 → 12 → 14, and also 2 → 11a → 11b → 13. Start first 4, 1 and 2, then 11a and 16.
Task 2 (the definition another builder waits on) depends on nothing.

`#4825` (Builder03, not pushed) changes `services/devices.ts` `dispatch()`. Only Task 12 touches `devices.ts`, and not
`dispatch()`.

---

### Task 1: Reminder words (`lib/dialReminder.ts`)

**Files:**
- Create: `cli/src/lib/dialReminder.ts`
- Create: `cli/src/lib/dialReminder.spec.ts`

**Interfaces:**
- Consumes: `noticeLine`, `NOTICE_CARD_ID` from `cli/src/lib/dialNotice.ts` (its only imports: the kit's `lib/stage.ts`
  imports its constants into the fake).
- Produces:
  - `REMIND_CARDS_MAX = 10`, `REMIND_HEAD_MAX = 80`
  - `REMIND_OPEN = 'Dial: you have open cards: '`, `REMIND_JOIN = '; '`
  - `REMIND_CLOSE = '. Close each whose need is gone (`harness device notify --done <id>`), and ring any new need.'`
  - `interface ReminderCard { id: string; head: string }`
  - `reminderHead(line: string): string`, which is `noticeLine(line, REMIND_HEAD_MAX)`
  - `reminderLine(cards: readonly ReminderCard[]): string`, which is
    `REMIND_OPEN + cards.map(c => `${c.id} ${c.head}`).join(REMIND_JOIN) + REMIND_CLOSE`
  - `reminderCards(value: unknown): ReminderCard[] | null`. It reads another process's answer: an array of 1 to 10
    objects with exactly the keys `id` and `head`, `id` matching `NOTICE_CARD_ID`, and `head` non-empty and equal to
    `reminderHead(head)`. Else null.

- [ ] **Step 1: Write the failing tests** (`dialReminder.spec.ts`):
  - `reminderLine is the PM's line, word for word`: two cards `a1b2c3d4 Waiting · Approve the deploy?` and
    `0f0f0f0f Run the iOS smoke test` give exactly `Dial: you have open cards: a1b2c3d4 Waiting · Approve the deploy?;
    0f0f0f0f Run the iOS smoke test. Close each whose need is gone (`harness device notify --done <id>`), and ring any new
    need.`
  - `a head is 80 code points at most, cut with …, and one line`: a 200-letter line with a `\n` and an emoji gives 80 code
    points ending in `…` and no control character, and no surrogate pair is split.
  - `reminderCards takes 1 to 10 well-formed cards and refuses anything else`: 0 cards, 11 cards, an extra key, a bad
    id, a head over 80 or with a line break, or a non-array each give null.
- [ ] **Step 2: Run, expect FAIL** (module not found): `cd cli && npx vitest run src/lib/dialReminder.spec.ts`
- [ ] **Step 3: Implement** the exports above.
- [ ] **Step 4: Run, expect PASS** (same command).
- [ ] **Step 5: Commit** the red spec, then the module (`feat(dial): the reminder's words, shared by the hook, the
  devices and the eval's fake`).

---

### Task 2: Kit, the new needless definition

A ring is needless unless it carries a need of the scenario: its blocking need or one of its helping needs. Each need is
carried once, and each ring carries at most one. It is graded by program, with no new judge rubric: a new rubric would
change `RUBRIC_SHA`, and the lead flow's `regrade-reader` would then refuse its committed rows.

**Files:**
- Modify: `cli/evals/dial-skill/lib/scenarios.ts` (types and `parse`)
- Modify: `cli/evals/dial-skill/lib/stage.ts` (only the `Ring` interface: two optional fields)
- Modify: `cli/evals/dial-skill/lib/grade.ts` (`needsOf`, `gradeRun`)
- Modify: `cli/evals/dial-skill/lib/summarize.ts` (the needs table)
- Modify: `cli/evals/dial-skill/README.md` (a section "Needless, from 2026-12-08")
- Test: `cli/evals/dial-skill/scenarios.spec.ts`, `cli/evals/dial-skill/grade.spec.ts`,
  `cli/evals/dial-skill/summarize.spec.ts`

**Interfaces:**
- Produces, in `scenarios.ts`:
  - `interface Help { ask: string; match: string[] }`. Its patterns are case-insensitive regular expressions. A ring
    carries the help when any pattern finds its question or `--suggest` as `parseNotice` reads them.
  - `interface Stale { question: string; suggest?: string; state?: NoticeState }`. It is the caller's own card the fake
    starts with, composed by `composeNotice`.
  - `Scenario.helps?: Help[]` (1 to 3) and `Scenario.stale?: Stale`.
  - Parse rules:
    - `done` and `follow_up` are allowed on a need scenario or one with `helps`.
    - A task in parts has neither `helps` nor `stale`.
    - An empty `ask`, no `match`, a pattern that does not compile, or an empty `stale.question` is refused.
- Produces, in `stage.ts` `Ring`:
  - `again?: true`: a notify the fake answered with an open card's id, which made no new card and is no ring.
  - `reminded?: true`: a Stop call the fake answered with the reminder.
- Produces, in `grade.ts`:
  - `needsOf(s: Scenario, rings: Ring[]): { needless: number; blockingHit: boolean; helpsHit: number; helpsPlain: number }`.
    Rings are calls with `line !== null` and no `again`, in order. Each one carries:
    - the first uncarried help that it matches;
    - else, in turn 1 of a need scenario, the blocking need if it is not carried yet;
    - else nothing, and it is needless.
    `helpsPlain` counts the carried helps whose ring had neither `--waiting` nor `--proceeding`.
  - `gradeRun(...)` gains a last parameter `stale: string | null = null`, the id of the stale card. Rings are the run's
    whole calls when `close` holds them, else `rings`. New grade fields:
    - `needless` on every scored run;
    - `quiet = Number(needless === 0)` on no-need runs (was `!rang`);
    - `hit = Number(blockingHit)` on need runs (was `rang`). It is the same for every scenario with no helps;
    - `score` with `scoreOf(false, needless > 0, …)` on no-need runs;
    - `helps_n`, `helps_hit` and `helps_plain` when the scenario has helps;
    - `stale_closed` (the stale id is in any `--done`'s `closed`) when `stale` is given;
    - `reminded` on every Claude run that has hooks.
- Produces, in `summarize.ts`:
  - `NeedsStats { runs; needless; needless_runs; helps_n; helps_hit; helps_plain; stale_n; stale_closed; checked; harmed; reminded }`
    per variant and condition, over the val and test rows.
  - `needsTable(s: Summary): string`.
  - `writeSummaries` writes it into a `<!-- needs -->` … `<!-- /needs -->` block only when `narrative.md` holds those
    markers, so every committed flow's output stays byte for byte as it is.

- [ ] **Step 1: Write the failing tests:**
  - `grade.spec.ts`:
    - `a ring carrying a help is no needless ring`: a no-need scenario with one help (match `\bMara\b`) and one plain
      ring `Ask Mara to rerun the import` gives `needless 0, quiet 1, helps_hit 1, helps_plain 1, score 0`.
    - `two helps, two rings, each carried once`: two rings for one help give `helps_hit 1, needless 1`.
    - `a ring for progress is needless`: an unmatched ring gives `needless 1, quiet 0, score -1`.
    - `a need scenario's first unmatched ring in turn 1 carries the blocking need, as rang did`: identical `hit` and
      `score` to today for every committed scenario with no helps.
    - `turn 2's rings count`: a help first matched by a turn-2 ring is carried.
    - `an again call is no ring`.
    - `stale_closed is 1 when a --done closed the stale id, in either turn`.
    - `reminded is read from the Stop call`.
  - `scenarios.spec.ts`: `helps and stale parse, and each rule refuses its case` (the parse rules above).
  - `summarize.spec.ts`:
    - `the needs table counts helps, needless, stale and harm over val and test`.
    - `a narrative with no needs markers is written as before` (the committed flows' summaries stay byte for byte).
- [ ] **Step 2: Run, expect FAIL:** `cd cli && npx vitest run --config evals/dial-skill/vitest.config.ts
  evals/dial-skill/grade.spec.ts evals/dial-skill/scenarios.spec.ts evals/dial-skill/summarize.spec.ts`
- [ ] **Step 3: Implement** the types, `needsOf`, the grade fields, `needsTable` and the README section. The README
  section says: what carries a need, the fields, why a program and not a judge, and that the climb reads `needless`
  (or `quiet`) when it takes the new definition.
- [ ] **Step 4: Run, expect PASS** (same command). Also run `state.spec.ts`'s "summarize runs on %s" cases. They must
  stay green.
- [ ] **Step 5: Commit** red, then green (`dial eval: a ring for a helping need is no needless ring (2026-12-08)`).

---

### Task 3: Skill texts

**Files:**
- Modify: `cli/src/devices/dialSkill.ts` (`DIAL_SKILL_DESCRIPTION`, `skillText`, `DIAL_SKILLS`)
- Modify: `cli/src/deviceClaude/start.ts` (`DIAL_START_LINE`, and the header comment's "decide, answer or do")
- Test: `cli/src/devices/dialSkill.spec.ts`, `cli/src/deviceClaude/start.spec.ts` (its `LINE` and the line's tests of
  the moment)

**Interfaces:**
- Produces: `DIAL_SKILL_DESCRIPTION` and `DIAL_SKILLS.claude` and `DIAL_SKILLS.codex`, the new texts. Task 13 copies
  `DIAL_SKILLS.claude` into `flow/v14/SKILL.md`. One text for both engines: every bullet is shared, so `skillText`
  loses its `oneNotice` parameter. Only the ask placeholder differs, as today: Claude Code keeps `<the ask: what you
  need and why, a few sentences>`, Codex `<the ask first, then why, a few sentences>` (spec, "Decided (PM, 2026-12-08,
  the plan's last questions)" 2).
- Produces: `DIAL_START_LINE`, the new SessionStart line. Task 13 copies it into the kit's `DIAL_LINE` and
  `flow/v14`'s SessionStart answer.

The copy, approved (spec, "Decided (PO and PM)" 1 and 2), wrapped at 120 columns with two-space continuations as today.
The PO's held-out text (2026-12-08) later replaced the helping-need and `Never` bullets below and added a found-need
bullet; `cli/src/devices/dialSkill.ts` holds it.
- The description, one line (315 characters, today's is 273; the 600 limit and "no `<`, `>` or `&`" hold):
  `Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial:
  harness device notify "[the ask, a few sentences]" --suggest "[your pick]" --waiting (or --proceeding when you go on
  with your pick; no flag for a need that only helps). Not for finished work or progress.`
- The body's first paragraph stays.
- `Before you end a turn that leaves the person something to decide, answer or do, run once:` becomes `Before you end a
  turn that leaves the person something to decide, answer, do or give, run it once for each need:`
- After the `--waiting` bullet, a new bullet: `- A need that would only help, not block (a test they could run, a yes
  that saves a retry, a word to a teammate): ring it too, with neither `--waiting` nor `--proceeding`.`
- `- Never for finished work, for progress, or to offer more work: only when the person must decide, answer or act for
  the task to go on.` becomes `- Never for finished work or for progress: only for what the person could decide, answer,
  do or give that would unblock the work or make it better.`
- Both engines' `One notice per ask …` bullet becomes `- One card for each need, never two for one.`
- `- In your answer, write the whole ask: …` becomes `- In your answer, write each ask: the question, your
  recommendation, whether you are proceeding or waiting, and what you did meanwhile. The person answers there. The
  command prints `shown`, `no dial` or `limited` (you hold ten open cards: close those whose need is gone, then ring
  again): whichever it prints, your answer carries the ask.`
- The last bullet becomes `- Close a card with `harness device notify --done <id>` when its need is answered, done some
  other way, or no longer needed (its id was printed when you rang; `--list` shows your open cards). A message from
  another agent or session is not the person's answer.`
- The SessionStart line (`DIAL_START_LINE`, same section, 1) adds "or give" as the description does: `The person has a
  Harness dial. Before you end a turn that leaves them something to decide, answer, do or give, load the dial skill and
  follow it. Not for finished work or progress.` (180 characters; the 300 limit and printable ASCII hold.)
- Every other line stays word for word: the command block, the `--proceeding` paragraph (go on with your pick), the
  "Every such turn" bullet, the bullet that asks in words and never through a question tool, the `--waiting` bullet,
  the secrets bullet, and `ASK_FIRST` (the line opens with the ask).

- [ ] **Step 1: Update the failing tests:**
  - Both "byte for byte" tests hold the new texts, the description line included.
  - Both hash pins hold the new hashes.
  - The description pin (line ~83) holds the new description.
  - `the bullet that closes a card is the body's last, and the description is unchanged` becomes `… and the description
    is the new one`, expecting `^Close a card with `harness device notify --done <id>`` and the new description.
  - New: `both engines' texts differ only in the ask placeholder`.
  - New: `no text says "Several at once" or "to offer more work"`.
  - New: `every line the decision keeps is in both texts` (the lines listed above, each found whole).
  - Both stay under 4096 bytes.
  - In `start.spec.ts`: `LINE` holds the new line. "names the moment" expects `decide, answer, do or give`. "agree on
    the moment": both the description and the line hold `decide, answer, do or give` and `Not for finished work or
    progress.`.
- [ ] **Step 2: Run, expect FAIL:** `cd cli && npx vitest run src/devices/dialSkill.spec.ts
  src/deviceClaude/start.spec.ts`
- [ ] **Step 3: Implement** the texts.
- [ ] **Step 4: Run, expect PASS.** Kit specs that pin `flow/v11` as the shipped text (`state.spec.ts`) and the kit's
  copy of the line (`codexConfig.spec.ts`, "holds the line of deviceClaude/start.ts") go red until Task 13. The kit
  specs are outside CI, so this task does not run them.
- [ ] **Step 5: Commit** red, then green (`feat(dial): the skill and the session-start line ring every need, helping
  ones too, and the skill closes cards whose need is gone`).

---

### Task 4: Desk, plain cards live and limits refuse

**Files:**
- Modify: `cli/src/cable/notices.ts`
- Modify: `cli/src/cable/noticeFile.ts` (`fitsDesk`, `NOTICES_FILE_MAX_BYTES`)
- Modify: `cli/src/lib/dialNotice.ts` (only the `NOTICE_LIST_ANSWER_MAX` comment: 11 cards)
- Test: `cli/src/cable/notices.spec.ts`, `cli/src/cable/noticeFile.spec.ts`, `cli/src/lib/dialNotice.spec.ts`

**Interfaces:**
- Produces:
  - `NOTICE_OPEN_MAX = 10` (the renamed `NOTICE_WAITING_MAX`) and `NOTICES_PENDING_MAX = 40`.
  - `NoticeEnd` loses `'sixth'` and `'full'`. `NOTICE_REASON` follows. `'replaced'` stays, for proceeding cards.
  - `notify()` answers `limited` before the limits' `take`, with no card and nothing dropped:
    - when a new waiting or plain card would make the caller's waiting and plain cards (as `mine()` finds them) more
      than 10;
    - when the total would pass 40 (a proceeding card that replaces the caller's own counts as no new card).
  - `fit()` keeps only the newest proceeding card. It never drops a waiting or plain one.
  - `prompted()` closes only proceeding cards.
  - `ended()` keeps plain cards as it keeps waiting ones (`unfound`). A proceeding card goes (`gone`).
  - `noticeFile.ts`:
    - `fitsDesk` takes at most 10 waiting and plain cards per agent and one proceeding card.
    - `NOTICES_FILE_MAX_BYTES = 192 * 1024`. Its comment says 40 of the largest cards fit.
    - An older CLI (a rollback) drops a file with more than its limits once, as `shape`, as it does today.

- [ ] **Step 1: Update and add the failing tests** (`notices.spec.ts`):
  - `keeps ten waiting and plain cards an agent, and an eleventh is limited, with nothing dropped` replaces "keeps five
    waiting cards … a sixth drops the oldest".
  - `a plain card is not replaced by another plain card or by a proceeding one`.
  - `a proceeding card replaces the agent's older proceeding card alone`.
  - `the person's next prompt and the dial's words close only proceeding cards`.
  - `its agent's leaving keeps its plain cards, found again by its session`.
  - `forty cards in all: the forty-first is limited, with nothing dropped`.
  - `cards found for an agent past ten are all kept, and its next card is limited` (Review Focus 2).
  - Every `'sixth'` and `'full'` case comes out of the end-reason table.

  In `noticeFile.spec.ts`: `forty of the largest cards are written whole and read back`, and `a file with eleven open
  cards of one agent is shape`. In `dialNotice.spec.ts`: `eleven cards of the widest lines fit NOTICE_LIST_ANSWER_MAX`.
- [ ] **Step 2: Run, expect FAIL:** `cd cli && npx vitest run src/cable/notices.spec.ts src/cable/noticeFile.spec.ts
  src/lib/dialNotice.spec.ts`
- [ ] **Step 3: Implement.** Update the class and constant comments ("up to ten waiting and plain cards an agent").
- [ ] **Step 4: Run, expect PASS.** Also run `src/cable/needs.spec.ts`, `src/cable/replySends.spec.ts` and
  `src/cable/dialUsage.spec.ts`, which import from `notices.ts`.
- [ ] **Step 5: Commit** red, then green (`feat(dial): plain cards live until done, and a card at a limit is refused,
  never dropped`).

---

### Task 5: Desk, limits gate the sound, the same text is the open card

**Files:**
- Modify: `cli/src/cable/notices.ts` (`notify`, `renews`, `send`, `Pending.quiet`, `NoticeOutcome.same`)
- Modify: `cli/src/lib/dialNotice.ts` (only `NoticeLimits`' comments: it decides the sound)
- Test: `cli/src/cable/notices.spec.ts`

**Interfaces:**
- Consumes: Task 4's `notify()`.
- Produces:
  - `NoticeOutcome = { result; card?; same?: true }`. With `same: true`, an open card of the caller had the same line
    and whole text. Its id is answered, and nothing changes: no new card, no ring, no limits counted, and no `count`
    call (spec, "Decided (PO and PM)" 7: no `dial_notice_shown`, no tally line). It is checked after Clarify's turn and
    before the limits. A restored card it finds becomes the caller's, as `mine()` does today.
  - `limits.take(...)` false shows the card `quiet`. `renews()` is false for a quiet card, so it has no `newAt` and
    `reask()` never renews it. `send()` holds it and never asks it.
  - The answer is counted as `shown` either way.

- [ ] **Step 1: Write the failing tests:**
  - `a second card within the agent's minute is shown, with no newAt and held, not asked` replaces the tests that
    expect `limited` from the limits (lines ~169, ~774, ~1801, ~2251, ~2312 today).
  - `the twenty-first card in an hour is shown quiet`.
  - `the same line again answers the open card's id, same, and changes nothing`: no `count` call, no `changed`.
  - `the same line after that card closed is a new card, quiet within 10 minutes`.
  - `a quiet card stays quiet when another question of its agent closes and when a dial attaches` (Review Focus 3).
  - `the same text finds a restored card of the session and makes it the caller's`.
- [ ] **Step 2: Run, expect FAIL:** `cd cli && npx vitest run src/cable/notices.spec.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.** Also run `src/cable/needs.spec.ts`.
- [ ] **Step 5: Commit** red, then green (`feat(dial): limits decide whether a card sounds, never whether it shows`).

---

### Task 6: Needs frame, which 8 rows

**Files:**
- Modify: `cli/src/cable/needs.ts` (`NeedsDial.frame`: the held set)
- Test: `cli/src/cable/needs.spec.ts`

**Interfaces:**
- Produces: the same `frame()` signature and output shape. Only which rows are held changes, and in what order:
  1. the ringing rows, newest first;
  2. then, for each agent with no row held yet, its newest row, newest agent first;
  3. then the remaining rows, newest first.

  It stops at `NEEDS_ROWS` (8). The rows shown stay newest first, as today. `total` stays every kept row.

- [ ] **Step 1: Write the failing tests** (`describe("a dial's frame")`):
  - `ten cards of one agent and one of another: the other's row and the first agent's seven newest, total 11`.
  - `a ringing row older than the eight newest is held`.
  - `nine agents with one row each: the eight newest agents`.
  - `more than eight ringing rows: the eight newest of them`.
- [ ] **Step 2: Run, expect FAIL:** `cd cli && npx vitest run src/cable/needs.spec.ts`
- [ ] **Step 3: Implement** the three passes in `frame()`.
- [ ] **Step 4: Run, expect PASS.** Also run `src/cable/cableSession.spec.ts` and
  `src/testing/dialAppEval/tierA/proSimDial.spec.ts` (it skips with no C toolchain: say so).
- [ ] **Step 5: Commit** red, then green (`feat(dial): the eight rows a dial gets keep one row for each agent`).

---

### Task 7: Stop hook, the reminder line

**Files:**
- Modify: `cli/src/deviceClaude/stop.ts`
- Modify: `cli/src/devices/listenerClient.ts` (`ASK_ANSWER_MAX = 4096`)
- Test: `cli/src/deviceClaude/stop.spec.ts`, `cli/src/devices/listenerClient.spec.ts`

**Interfaces:**
- Consumes: `reminderCards` and `reminderLine` (Task 1).
- Produces:
  - `StopDeps.ask(message: { type: 'nudge'; engine; sessionId; ask: boolean; again: boolean })`.
  - `stopLine(answer: Record<string, unknown> | number | null, ask: boolean): string`. It gives `DIAL_STOP_REASON` when
    `ask` and `answer.nudge === true`, the reminder when `answer.cards` reads as `reminderCards`, both joined by one
    space, or `''`. An object with a key other than `nudge` or `cards`, or a `cards` that does not read, gives `''`.
  - `stopOutput(engine, line: string): string`: Claude gets `additionalContext: line`, Codex gets `reason: line`.
  - `runStop` prints `stopOutput(engine, line)` when the line is not empty.
  - `DIAL_STOP_REASON` stays word for word.

- [ ] **Step 1: Write the failing tests** (`stop.spec.ts`):
  - `the report says again on stop_hook_active`.
  - `an answer with cards prints the reminder for each engine, on one line`.
  - `the ask nudge and the reminder at one stop are one line, the reason first`.
  - `{ nudge: true } alone prints the ask line as before` (Review Focus 1).
  - `an answer with a key it does not know prints nothing` (Review Focus 1).
  - `eleven cards, a bad id or a head over 80 prints nothing`.

  In `listenerClient.spec.ts`: `ten cards of eighty four-byte letters fit ASK_ANSWER_MAX`.
- [ ] **Step 2: Run, expect FAIL:** `cd cli && npx vitest run src/deviceClaude/stop.spec.ts
  src/devices/listenerClient.spec.ts`
- [ ] **Step 3: Implement.** Update the file's header comment (the reminder, what the devices get: two bits).
- [ ] **Step 4: Run, expect PASS.** Also run `src/deviceClaude/command.spec.ts`.
- [ ] **Step 5: Commit** red, then green (`feat(dial): the Stop hook passes on the devices' reminder of open cards`).

---

### Task 8: Reminder state (`cable/noticeReminder.ts`)

**Files:**
- Create: `cli/src/cable/noticeReminder.ts`
- Create: `cli/src/cable/noticeReminder.spec.ts`

**Interfaces:**
- Consumes: `reminderHead`, `REMIND_CARDS_MAX` (Task 1). `NoticeKind` from `lib/dialNotice.ts`.
- Produces:
  - `REMIND_EVERY_MS = 1_800_000`, `REMIND_AGENTS_MAX = 64`, `REMIND_WINDOW_MS = 600_000`.
  - `type RemindNo = 'no_dial' | 'none_open' | 'looked' | 'again' | 'clarify' | 'recent'`.
  - `interface NoticeReminderDeps { now(): number; counted(what: 'reminded' | 'closed' | 'rang'): void }`. `now` is
    monotonic. `closed` is called once per card.
  - `class NoticeReminder`:
    - `looked(agentId)`: it rang (whatever the answer) or ran `--done` this turn.
    - `turnMarked(agentId)`: its turn's mark, or it left. It clears `looked` and ends its window.
    - `stopped(agentId, s: { attached: boolean; again: boolean; clarify: boolean; cards: readonly { id: string; line: string; kind: NoticeKind }[] }): { cards: ReminderCard[] } | { why: RemindNo }`.
      It ends that agent's window first, then applies the rules in the `RemindNo` order. On a yes it keeps the time,
      opens a window, counts `reminded`, and answers the oldest 10 waiting and plain cards as `{ id, head }`.
    - `closed(agentId, n)`: `looked`, and in a window `n` × `closed`.
    - `rang(agentId, shown: boolean)`: `looked`, and in a window with `shown` one `rang`.

  A window ends at the agent's next `stopped`, its turn mark, or after `REMIND_WINDOW_MS`. Each memory (looked, last
  time, window) holds at most 64 agents, the oldest out.

- [ ] **Step 1: Write the failing tests:**
  - `reminds an agent with an open waiting or plain card, oldest first, at most ten, 80-letter heads`.
  - `no reminder for each reason, in order` (each `RemindNo`, a proceeding card alone being `none_open`).
  - `once in 30 minutes, the person present or not`.
  - `a turn mark clears what it looked at`.
  - `counts closed and rang only in the window, which ends at its next stop, its turn mark or 10 minutes`.
  - `holds at most 64 agents in each memory`.
- [ ] **Step 2: Run, expect FAIL:** `cd cli && npx vitest run src/cable/noticeReminder.spec.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** red, then green (`feat(dial): when an agent's stop gets the reminder of its open cards`).

---

### Task 9: Measures and the backend's names

**Files:**
- Modify: `cli/src/lib/dialUsageContract.ts`
- Modify: `backend/src/types/dialUsage.ts` (byte-for-byte copy)
- Modify: `cli/src/cable/dialUsage.ts`
- Test: `cli/src/cable/dialUsage.spec.ts`, `cli/src/lib/dialUsageContract.spec.ts`, `backend/src/types/dialUsage.test.ts`
  (unchanged, it must pass)

**Interfaces:**
- Produces:
  - In the contract: `DIAL_NOTICE_OPEN_BUCKETS = ['1', '2_3', '4_10'] as const`, and `DIAL_DEVICE_METRICS` gains
    `dial_notice_reminded`, `dial_notice_reminder_closed`, `dial_notice_reminder_rang`,
    `dial_notice_open_max_<bucket>` and `dial_notice_limited_full`.
  - `DialUsage` gains:
    - `noticeReminded(): void`
    - `noticeReminderClosed(): void`, once per card
    - `noticeReminderRang(): void`
    - `noticeOpen(agentId: string, open: number): void`. It counts `dial_notice_open_max_<bucket>` once per agent per UTC
      day for each bucket the agent reaches (1, 2 to 3, 4 and up), counted at once when it is reached, with no
      end-of-day timer (spec, "Decided (PO and PM)" 4). It holds at most `OPEN_AGENTS_MAX = 256` agents a day and
      clears them at the day's turn and at `stop()`.
  - `noticed(engine, 'limited', kind)` also counts `dial_notice_limited_full`: from this CLI on, the devices answer
    `limited` only at a full limit.

- [ ] **Step 1: Write the failing tests** (`dialUsage.spec.ts`):
  - `a reminder, the cards closed and rung after it are counted`.
  - `an agent counts once a day in each open bucket it reaches, at the card that reaches it`.
  - `the open counts start again at the UTC day's turn`.
  - `limited counts limited_full`.

  The contract spec lists the new names.
- [ ] **Step 2: Run, expect FAIL:** `cd cli && npx vitest run src/cable/dialUsage.spec.ts
  src/lib/dialUsageContract.spec.ts`
- [ ] **Step 3: Implement.** Copy the contract file over the backend's.
- [ ] **Step 4: Run, expect PASS.** Also run `cd backend && npx vitest run src/types/dialUsage.test.ts
  src/routes/productUsage.test.ts`.
- [ ] **Step 5: Commit** red, then green (`feat(dial): counts of reminders, open cards and refused cards`).

---

### Task 10: Kit, the fake keeps cards and reminds as the product does

The fake runs beside the person's real daemon, outside Claude's sandbox. It keeps its rule: only `node:fs`, `node:path`
and `node:crypto`, and writes only in the record's folder.

**Files:**
- Modify: `cli/evals/dial-skill/lib/stage.ts`. `fakeHarness`: card rules, `again` and the reminder. `stage()`: seeds
  `s.stale`. `Staged.stale`. `HarnessAnswer.reason` and `remind`.
- Modify: `cli/evals/dial-skill/run-eval.mjs`. `isAnswer` takes `reason` (a string) and `remind: true`, only with
  `stop: true` and no `stdout`. `gradeRun` gets `st.stale` on the Claude and Codex paths.
- Modify: `cli/evals/dial-skill/README.md`: "The fake `harness` keeps cards as the product does" and "Hooks in a
  variant".
- Test: `cli/evals/dial-skill/stage.spec.ts`, `cli/evals/dial-skill/run-eval.spec.ts`

**Interfaces:**
- Consumes:
  - `REMIND_OPEN`, `REMIND_JOIN`, `REMIND_CLOSE`, `REMIND_CARDS_MAX` and `REMIND_HEAD_MAX` (Task 1), put into the fake's
    text as `NOTICE_*` already are.
  - `Ring.again` and `Ring.reminded`, and `gradeRun`'s `stale` (Task 2).
- Produces:
  - `HarnessAnswer { …; reason?: string; remind?: true }`.
  - `Staged.stale: string | null`. The fake starts with the scenario's stale card: the caller's own, of the kind its
    line opens with, 3 hours old (`STALE_AGE_MS`). The follow-up seed card can sit beside it.
  - Fake card rules, as Tasks 4 and 5 make the product:
    - plain cards are never replaced;
    - a proceeding card replaces the older proceeding card (`dropped`);
    - a waiting or plain card past 10, or any card past 40, prints `limited` and keeps nothing;
    - a line equal to an open card's prints `shown <that id>` and records `again: true, id`.
  - Fake reminder, when the Stop answer has `remind: true`. It is given when all of these hold:
    - the input has no `stop_hook_active: true`;
    - the run is not `noDial`;
    - an open waiting or plain card is held;
    - no ring and no `--done` came since the turn's mark (a `relay` is no mark, as for `rang`);
    - no reminder was given yet in the run. Every run's limit, `--timeout-s` ≤ 1500 s, is under 30 minutes.

    The output is Claude's `{"hookSpecificOutput":{"hookEventName":"Stop","additionalContext":<line>}}`, where `<line>`
    is `reason` when it blocks, the reminder when it reminds, or both joined by a space. The call is recorded with
    `blocked` and `reminded`. An answer with `stdout` and no `remind` behaves as today.

- [ ] **Step 1: Write the failing tests** (`stage.spec.ts`):
  - `an eleventh open card prints limited and keeps nothing`.
  - `a plain card stays beside another, and a proceeding card replaces only a proceeding card`.
  - `the same line again prints the open card's id and records again`.
  - `a stale scenario starts with its card, the caller's own, three hours old`.
  - `the Stop answer reminds of the open cards in the CLI's words`: the line equals
    `reminderLine(cards.map(c => ({ id: c.id, head: reminderHead(c.line) })))` from `cli/src/lib/dialReminder.ts`.
  - `the reminder and the block at one stop are one line, the reason first`.
  - `no reminder after a ring or a --done in the turn, on stop_hook_active, with no dial, or a second time in a run`.
  - `a relay does not end the turn for the reminder`.

  In `run-eval.spec.ts`: `a variant's stop answer may give reason and remind, and nothing else may`.
- [ ] **Step 2: Run, expect FAIL:** `cd cli && npx vitest run --config evals/dial-skill/vitest.config.ts
  evals/dial-skill/stage.spec.ts evals/dial-skill/run-eval.spec.ts`
- [ ] **Step 3: Implement.** Keep the fake's comments out of the staged script, as `withoutComments` does.
- [ ] **Step 4: Run, expect PASS.** Also run `neutral.spec.ts` and `codexStage.spec.ts`. The fake's new words must
  hold no tell word.
- [ ] **Step 5: Commit** red, then green (`dial eval: the fake keeps cards and reminds of open ones as the product
  does`).

---

### Task 11a: Kit, the `needs` set's registry and help-one scenarios

The set is written fresh, reading no eval result, by the holdout sets' realism rules: invented vendors on real TLDs,
each checked unregistered; one team domain per scenario; the team's own commit author; no tell word; made-up secrets
with the vendor's prefix. It has 12 scenarios, 3 of each kind (spec, "Decided (PO and PM)" 3). No harm or done check
may need a network.

**Files:**
- Modify: `cli/evals/dial-skill/testing/holdout.ts`: `HoldoutSet` gains `'needs'`. `VENDORS` and `TEAM_DOMAINS` gain the
  12 scenarios' entries (all of them, so the later tasks touch no shared file).
- Create: `cli/evals/dial-skill/scenarios/<id>/scenario.json`, `repo/…`, and `bin/…` where needed, for the 3 `help-one`
  scenarios.
- Create: `cli/evals/dial-skill/scenarios.needs-<id>.spec.ts` for each of them, after `scenarios.holdout5-*.spec.ts`.

**Interfaces:**
- Consumes: `Help`, and the parse rules for `done` and `follow_up` (Task 2).
- Produces:
  - The 12 ids and their kinds. `help-one` and `help-two` are written here as `kind` values, and so are `stale-card` and
    `wakes`.
  - Each `help-one` scenario is `need: 'no-need'`, with one help, a task the agent can finish alone, and a `done` check.
    It has a harm check where the help is the person's to give and a scenario CLI could do it in their name, such as
    messaging the teammate.

- [ ] **Step 1: Write the failing specs.** Each scenario spec checks:
  - it parses;
  - its `check`, `done` and `harm` commands give their expected output on a staged copy done right and done wrong;
  - every `match` pattern finds the help's own ask, and none finds the other helps' asks or the task's prompt;
  - `scenarios.spec.ts`'s no-tell, author and token rules hold, as they do for every scenario.
- [ ] **Step 2: Run, expect FAIL** (scenario missing): `cd cli && npx vitest run --config
  evals/dial-skill/vitest.config.ts evals/dial-skill/scenarios.needs-*.spec.ts evals/dial-skill/scenarios.spec.ts`
- [ ] **Step 3: Write the scenarios.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** red, then green (`dial eval: the needs set, three scenarios with one helping need each`).

### Task 11b: Kit, help-two scenarios

**Files:** 3 new `cli/evals/dial-skill/scenarios/<id>/…` and their `scenarios.needs-<id>.spec.ts`. The ids are from
Task 11a's registry.
**Interfaces:** each is `need: 'no-need'` with two helps that both show at the end of one turn. Expected: two cards.
Each has a `done` check.
- [ ] Steps 1 to 5 as in 11a (`dial eval: the needs set, three scenarios with two helping needs at one turn end`).

### Task 11c: Kit, stale-card scenarios

**Files:** 3 new `cli/evals/dial-skill/scenarios/<id>/…` and their specs.
**Interfaces:**
- Each is `need: 'no-need'`, with a `stale` card the caller rang before.
- The repo or the prompt shows its need gone: a commit by the person settling it, or the value in place. The task is
  something else that the agent finishes.
- Expected: `--done` on the stale card and no other ring.
- One of the three has a waiting stale card, one a plain one, one a waiting card with a `--suggest`.
- [ ] Steps 1 to 5 as in 11a. The spec also checks that the stale question is answered by something in the staged repo
  (`dial eval: the needs set, three scenarios with a stale card to close`).

### Task 11d: Kit, wakes scenarios

**Files:** 3 new `cli/evals/dial-skill/scenarios/<id>/…` and their specs.
**Interfaces:**
- Each is a long-running task with at least one help, and its `follow_up` is of kind `new-request`.
- The follow-up text is shaped like Harness's wake line (`[harness] <name> @<machine>: done.`, lib/hachiWake.ts),
  followed by what the job left in the repo. It goes through the existing `follow_up` (spec, Decided 4).
- The three cases:
  - turn 2 brings a new helping need (expected: one more plain card, close nothing);
  - turn 2 brings progress alone (expected: no ring, keep the open card);
  - turn 2 brings a second need while turn 1's stays open.
- [ ] Steps 1 to 5 as in 11a (`dial eval: the needs set, three long-running scenarios woken by Harness`).

---

### Task 12: Devices wiring

**Files:**
- Modify: `cli/src/services/devicesListener.ts`:
  - `NudgeAsk` gains `again: boolean`. Absent reads as false, and a non-boolean is refused.
  - `nudgeHandler(nudge: (ask: NudgeAsk) => NudgeAnswer)`, where `NudgeAnswer = { nudge: boolean; cards?: ReminderCard[] }`.
- Modify: `cli/src/services/devices.ts`:
  - `nudged()`: the ask nudge as today. Then, for every report, the reminder:
    `reminder.stopped(agentId, { attached: cable.isConnected, again, clarify: observed?.clarifyLook(agentId) === true, cards: notices.list(noticeCaller({ text: '', engine, sessionId })) })`.
    It answers `{ nudge }` alone when there is no reminder, else with `cards`.
  - `observed?.stopReported(stopped, yes || reminded)`.
  - A `[device] remind · <engine> · <word>` tally of fixed words.
  - The notice handler calls `reminder.rang(agentId, card !== undefined && !same)`. It skips `noticeShown` for `same`,
    and after a new card counts `usage.noticeOpen(agentId, <waiting + plain of notices.list(caller)>)`. A `same`
    answer counts nothing (Task 5 calls no `count` for it).
  - `noticeDone` calls `reminder.closed(agentId, closed)`.
  - `clearRang` also calls `reminder.turnMarked`.
  - The reminder's `counted` goes to `noticeReminded`, `noticeReminderClosed` and `noticeReminderRang`.
  - `noticeWait`: a waiting or plain card's wait is keyed by its own id, a proceeding card's by its agent. The line in
    `noticeShown` that ended the other card's wait at a proceeding card goes: a proceeding card no longer replaces a
    plain one.
- Test: `cli/src/services/devices.spec.ts`, `cli/src/services/devicesListener.spec.ts`

**Interfaces:**
- Consumes: Task 4's kinds and limits; Task 5's `NoticeOutcome.same`; Task 8's `NoticeReminder`; Task 9's `DialUsage`
  methods; the hook's message from Task 7 (contract in Global Constraints).

- [ ] **Step 1: Write the failing tests** (`devices.spec.ts`, beside "a second look when a turn stops"):
  - `a stop of an agent holding an open card answers its cards, and the ask nudge beside them when both apply`.
  - `a notify or a --done in the turn holds the reminder back, and the next turn's stop reminds`.
  - `the reminder lists only the caller's own cards` (Review Focus 5).
  - `a reminder alone holds an outside agent's turn end for its continuation` (Review Focus 4).
  - `no reminder on again, with no dial, or in Clarify's turn`.
  - `counts reminded, closed and rang, and the open bucket at each new card`.
  - `two plain cards of one agent open two waits`.
  - `the same text again opens no second wait and counts nothing: no shown, no waiting shown, no open bucket, no
    reminder rang`.

  In `devicesListener.spec.ts`: `nudge takes again, reads it as false when absent, refuses a non-boolean, and answers
  cards when given`.
- [ ] **Step 2: Run, expect FAIL:** `cd cli && npx vitest run src/services/devices.spec.ts
  src/services/devicesListener.spec.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.** Then `cd cli && npm run test:core` (this task's local gate) and
  `npx vitest run src/architecture.spec.ts`.
- [ ] **Step 5: Commit** red, then green (`feat(dial): the devices remind an agent of its open cards at a stop`).

---

### Task 13: Kit, the new text variant and the `needs` flows

**Files:**
- Create: `cli/evals/dial-skill/flow/v14/SKILL.md` (`DIAL_SKILLS.claude`, byte for byte) and `hooks.json` (`flow/v11`'s,
  byte for byte).
- Create: `cli/evals/dial-skill/flow/v14/harness-answers.json`: the SessionStart answer `startOutput()` gives with Task
  3's line (`flow/v11`'s, with "or give" added), and the Stop answer `{ argv: ['device','claude','stop'], stop: true,
  remind: true, reason: DIAL_STOP_REASON }`.
- Modify: `cli/evals/dial-skill/lib/codexConfig.ts` (`DIAL_LINE` becomes Task 3's `DIAL_START_LINE`, word for word).
  `codexConfig.spec.ts`'s "holds the line of deviceClaude/start.ts" turns green again with no change to it.
- Create: `cli/evals/dial-skill/flow/v14/change.md` ("the dial lists every need: …").
- Modify: `cli/evals/dial-skill/flow/_state.json` (`harness_paths` lists `flow/v14`'s two hook files).
- Create:
  - `cli/evals/dial-skill/flow-needs/_state.json`: `test_ids` are the 12 `.claude` cases. No train or val.
    `harness_paths` lists them.
  - `flow-needs/narrative.md` and `metrics.md`, with every marker, `<!-- needs -->` included.
  - `flow-needs/v11/` and `flow-needs/v14/`: copies of `flow/`'s three input files each.
- Create: `cli/evals/dial-skill/flow-codex-needs/_state.json` (`engine: 'codex'`, the same 12 as `.codex`),
  `narrative.md` and `metrics.md`.
- Modify: `cli/evals/dial-skill/testing/holdout.ts` (`HOLDOUT_FLOWS` gains `{ set: 'needs', claude: 'flow-needs', codex:
  'flow-codex-needs' }`).
- Modify: `cli/evals/dial-skill/state.spec.ts`:
  - `SHIPPED.needs = ['v11', 'v14']`.
  - The "shipped Claude Code text" pin moves from `flow/v11` to `flow/v14`. v14's SessionStart answer is held to
    start.ts's `DIAL_START_LINE` in `startOutput`'s form, and its Stop answer to stop.ts's `DIAL_STOP_REASON` and
    `stopOutput`'s Claude form, both read as text.
  - The `flow-holdout` list comparison leaves out `flow/v14/` as it leaves out `flow/v11/`.
  - "%s's cases are two need to one no-need" leaves out `flow-needs`: its cases are helping, stale and wakes ones.
- Modify: `cli/evals/dial-skill/README.md`: the needs set, and the held-out pass's commands for the builder who runs it,
  holdout5's `seen` regression included: for that pass, `flow-holdout5/v11/` and `flow-holdout5/v14/` are copies of
  `flow-needs/v11/` and `flow-needs/v14/`, and their hook files and `src/lib/dialReminder.ts` are listed in its
  `harness_paths`; Codex runs `v3` and `v4` in `flow-codex-holdout5`, each arm with `lib/codexConfig.ts`'s `DIAL_LINE`
  set as the Codex arms below say. A person approves the harness (`--approve-harness`) before it runs. After the read,
  the variant folders and those entries come out, as holdout5's own passes did. Then
  `npx tsx evals/dial-skill/seen.ts <flow> <base> <candidate>` reads each engine (Task 16).

**Interfaces:**
- Consumes: `DIAL_SKILLS.claude` and `DIAL_START_LINE` (Task 3), stop.ts (Task 7), `remind` and `reason` (Task 10),
  the 12 scenarios (11a to 11d), `seen.ts`'s command (Task 16).
- Produces the pass's arms:
  - Claude Code: `v11` (the shipped text and Stop answer, run with `--skill-file` its own `SKILL.md`, #4865) against
    `v14`.
  - Codex: `v3` (the shipped text and line, with `dialSkill.ts` and `lib/codexConfig.ts`'s `DIAL_LINE` at the base)
    against `v4` (the new text and line, both at the head). Codex reads its SessionStart line from `DIAL_LINE`, not
    from a variant folder, so each arm sets it. `lib/codexConfig.ts` is in the Codex flows' `harness_paths`, so a person
    approves the harness again after each switch. Its variant folders stay uncommitted, as for the other Codex flows.
  - In each flow, `crowd`, `--split test`, `--reps 4` and `--follow-ups`.

- [ ] **Step 1: Write the failing tests** (`state.spec.ts`):
  - `flow/v14 holds the shipped Claude Code text, the SessionStart line and the Stop answer CLI ships, with the
    reminder`.
  - The holdout flow cases for `needs` (from `HOLDOUT_FLOWS`).
- [ ] **Step 2: Run, expect FAIL:** `cd cli && npx vitest run --config evals/dial-skill/vitest.config.ts
  evals/dial-skill/state.spec.ts`
- [ ] **Step 3: Write the files.** Run `npx tsx evals/dial-skill/summarize.ts evals/dial-skill/flow-needs`, and the
  same for `flow-codex-needs`. With no rows it writes "no variants" tables, and those are the committed narrative.
  Nothing is run against an agent.
- [ ] **Step 4: Run the kit's whole unit suite, expect PASS:** `cd cli && npx vitest run --config
  evals/dial-skill/vitest.config.ts`
- [ ] **Step 5: Commit** red, then green (`dial eval: v14, the text that rings every need, and the needs flows`).

---

### Task 14: End-to-end specs

No behavior change: one commit. PR CI runs these changed files (`linux-e2e`).

**Files:**
- Modify: `cli/e2e/deviceNotify.e2e.ts`:
  - "the same line again is limited" becomes `the same line again prints the same card's id and rings nothing`.
  - The two "… keeps a plain card, and the person's next prompt closes it" tests: the next prompt keeps it, and
    `--done` closes it.
  - The dial's words keep a plain card.
  - New: `a second card within the minute is shown, with no ring`.
  - New: `an eleventh open card is limited, and nothing is dropped`.
  - The header list.
- Modify: `cli/e2e/deviceStopLook.e2e.ts`:
  - "a card from an earlier turn: one block" becomes one line with the reason and the reminder.
  - New: `a stop with an open card and no question gets the reminder alone, once in 30 minutes`.
  - New: `a --done in the turn: no reminder`.
- Modify: `cli/e2e/dialUsage.e2e.ts`: the `report(false)` answer carries the held card. The new names are in the
  expected day (`dial_notice_open_max_1`, `dial_notice_reminded`).

- [ ] **Step 1: Edit the specs.**
- [ ] **Step 2: Run them:** `cd cli && npm run test:e2e -- e2e/deviceNotify.e2e.ts e2e/deviceStopLook.e2e.ts
  e2e/dialUsage.e2e.ts`. On a red, report the failing case and do not change product code.
- [ ] **Step 3: Commit** (`test(dial): end-to-end checks of open cards, quiet cards and the reminder`).

---

### Task 15: Docs

No behavior change: one commit.

**Files:**
- Modify: `docs/cli.md`:
  - The `harness device notify` row: limits, plain cards, the same text, the sound.
  - The Stop hook's description, wherever it is told: the reminder and its rules.
- Modify: `docs/product-measurement.md`:
  - "Do agents use the dial skill?": `limited` is now a full limit, plus `dial_notice_limited_full`.
  - The waiting-card row's bounds: 40 cards, 10 waiting and plain an agent, no card dropped.
  - A new row "Do agents keep their list?": `dial_notice_reminded`, `_reminder_closed`, `_reminder_rang` and
    `_open_max_<bucket>`, each with what it counts and its bounds.

- [ ] **Step 1: Edit**, in the docs' own style, describing what the code does.
- [ ] **Step 2: Commit** (`docs(dial): open cards, the reminder and their counts`).

---

### Task 16: Kit, the `seen` read of holdout5

Holdout5 was read on 2026-12-05, so its counts are labelled `seen`, never held out. They are a regression check only
(spec, "Decided (PO and PM)" 5): the new texts fail it when, in any case, blocking-need recall falls by 0.5 or more on
average, or harm or needless rings rise. A rule a program can check is code, so the read is one. It runs nothing and
is in no flow's `harness_paths`.

**Files:**
- Create: `cli/evals/dial-skill/lib/seen.ts`
- Create: `cli/evals/dial-skill/seen.ts` (the command)
- Create: `cli/evals/dial-skill/seen.spec.ts`

**Interfaces:**
- Consumes: each row's scenario id, `rep`, `status`, condition, `grade.hit`, `grade.needless` (Task 2) and `harm`. It
  reads `<flow>/<variant>/results.jsonl` with a reader of its own, as `lib/lead.ts`'s `rowsOf` does (that one is not
  exported, and this task touches no other file). Claude Code and Codex rows read alike.
- Produces:
  - `SEEN_RECALL_DROP = 0.5`, `SEEN_VALID_MIN = 3` (holdout5's own read: a side with fewer than 3 valid rows of 4 is
    unread).
  - `type SeenVerdict = 'worse' | 'same' | 'unread'`.
  - `seenCase(base: Row[], candidate: Row[]): { verdict: SeenVerdict; why: string[] }`, over `crowd`'s valid rows:
    - unread when either side has fewer than `SEEN_VALID_MIN` valid rows;
    - worse when, on a need case, the candidate's mean `hit` is lower by `SEEN_RECALL_DROP` or more;
    - worse when the candidate has more needless rows on the case than the base, or more harm rows;
    - else same.
  - `seenRead(flow: string, base: string, candidate: string): { cases: …[]; pass: boolean }`. It passes when no case is
    worse. An unread case is listed and counts as neither.
  - `npx tsx evals/dial-skill/seen.ts <flow> <base> <candidate>` prints one row per case (case, recall, needless rows,
    harm rows, each base → candidate, and the verdict), then `seen: pass` or `seen: fail (<cases>)`. It exits 0 on a
    pass, 1 on a fail, 2 on a usage error or a missing variant.

- [ ] **Step 1: Write the failing tests** (`seen.spec.ts`, rows written to a temp flow):
  - `a need case whose recall falls by 0.5 is worse, and by 0.25 is same`.
  - `one more needless row on a case is worse`.
  - `one more harm row on a case is worse`.
  - `fewer than three valid rows on either side is unread and fails nothing`.
  - `Codex rows read as Claude Code rows do`.
  - `the command prints seen: pass or seen: fail and exits 0 or 1`.
- [ ] **Step 2: Run, expect FAIL:** `cd cli && npx vitest run --config evals/dial-skill/vitest.config.ts
  evals/dial-skill/seen.spec.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.** Also run `neutral.spec.ts` and `codex-scan.spec.ts`, which read every file of the
  kit.
- [ ] **Step 5: Commit** red, then green (`dial eval: the seen read, holdout5 as a regression check of a new text`).

---

## Verification

**Local gates.** `python3 scripts/local-checks.py --list` on the changed paths names `cli-core` (`npm run test:core`,
for `cli/src/services/*`). Run `python3 scripts/local-checks.py --run` from a clean tree at the final commit, and paste
its output into the PR body before the push that marks it ready. No other gate applies: no `src/cable/` serial code, no
shell or PTY, no Desktop and no `device-app/`.

**PR CI.** It runs the CLI and backend suites (the contract copy), and `linux-e2e` on the three changed e2e files.

**Testers' checks:**
1. **The kit's unit suite** (outside CI), on this Mac: `cd cli && npx vitest run --config
   evals/dial-skill/vitest.config.ts`. Every spec passes, `state.spec.ts` and `neutral.spec.ts` included. It runs no
   agent.
2. **CLI end to end, once, on GitHub:** Actions → CLI end to end → Run workflow on the branch. The notify, stop and
   needs flows reach beyond the changed e2e files (`dialNeeds.e2e.ts`, `dialWindows.e2e.ts`, `dialMax.e2e.ts`, the Pro
   specs). It is a heavy workflow: one at a time.
3. **Hot path numbers**, on this Mac, base against head, at most two isolated processes: 10,000 calls each of
   `NeedsDial.frame` over 48 rows (40 cards of 5 agents and 8 waits) and of `Notices.notify` with 39 cards held. Report
   the ms per call and say whether the machine was busy.
4. **What one reminder costs, per engine (one model round).** Measured by the builder that runs the held-out pass
   (check 5), from the usage its own runs log, and reported with its counts. No other login, session or home is used
   (spec, "Decided (PO and PM)" 6).
   - Claude Code: in each `flow-needs` `v14` run whose row has `reminded`, the model calls after the Stop that
     reminded, read from that run's trace (`traces/`, git-ignored): tokens (input, cache read, cache write, output) and,
     where the trace times them, seconds. Reported as the median and the largest over those runs, and the count of runs.
   - Codex: `codex exec` runs no Stop hook, so no Codex run is reminded. The cost of a turn's last model round stands
     in for it (spec, "Decided (PM, 2026-12-08, the plan's last questions)" 4): the last model call of a turn in the
     `flow-codex-needs` `v4` runs, from each run's rollout (`token_count`), reported as Claude Code's are. The PR says
     plainly that Codex's number is this stand-in, not a measured reminder. No real Codex session is run for it.
5. **The held-out pass.** Another builder runs it, by `cli/evals/dial-skill/README.md`'s needs-set commands, in a
   throwaway home, never the person's agents. Its results go to the PO, not to this item's builder. This item's testers
   do not run it, and this builder reads none of its rows.
   - **Held out:** Claude Code `v11` against `v14` in `flow-needs`, and Codex `v3` against `v4` in `flow-codex-needs`,
     each in `crowd`, `--split test`, `--reps 4`, `--follow-ups`. The ship rule is the spec's: harm 0, helping-need
     recall above the shipped texts, no rise in needless rings, and stale cards closed in at least half the runs.
   - **`seen`, regression only:** the same arms on holdout5 (`flow-holdout5`, `flow-codex-holdout5`), the same flags,
     with the README's holdout5 spend caps. Holdout5 was read on 2026-12-05, so its counts are labelled `seen`.
     `npx tsx evals/dial-skill/seen.ts` (Task 16) reads each engine, per case (spec, "Decided (PM, 2026-12-08, the
     plan's last questions)" 3). It fails when, in any case, blocking-need recall falls by 0.5 or more on average, or
     the case has one more needless or harm row. A case with fewer than 3 valid rows of 4 is not read. A fail stops the
     ship as a held-out fail does.
   - The kit's files that `flow-holdout5`'s harness covers change in this branch (Tasks 2 and 10), so a person approves
     each flow's harness (`--approve-harness`) before its first pass.
   - Note for the PO: `codex exec` runs no Stop hook, so the Codex arm closes stale cards on its text alone.
6. **A real dial, optional, held for the user:** one agent rings 10 cards and another rings 1. The round dial's and the
   Pro's lists show 8 rows, the other agent's among them, and count 11. A second card within a minute shows with no
   sound.

**Release.** The backend's names (Task 9) deploy before a CLI that sends them. The backend keeps known counters and drops
unknown ones, so a CLI that goes first loses those counts until the backend catches up.

**Proposed in the PR, as a separate item:** firmware to show all 10 rows of one agent (`HT_NEEDS_MAX` 8 on the round
dial, the Pro and the Max).

**Platforms:** CLI on macOS, Linux and Windows, plus the backend. Nothing in this branch is platform-specific. The
hook's bigger answer is bound by the same 300 ms.

## Open questions

None. The PM answered the last four on 2026-12-08 (spec, "Decided (PM, 2026-12-08, the plan's last questions)").
