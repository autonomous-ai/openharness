# The round dial: a long Needs you notice, scrolled — Implementation Plan

> **For agentic workers:** REQUIRED: run this plan with **devcrew phase 3**, task by task, each task test-first (a red
> commit, then the code commit). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a `harness device notify` notice carries a whole text of up to 480 letters and 956 bytes beside today's line,
and the round dial's notice page shows it in a six-line window the person scrolls with a finger.

**Architecture:** the CLI composes two lines from one question (today's line, and the whole text when the line cut it);
the devices listener checks both, the notice desk keeps `full` beside `line` (in memory and in `dial-notices.json`), and
the cable answers a new `needs.text` ask with a card's whole text, advertised by `needsText` in `welcome.features`. The
round firmware holds two whole texts (the page on the glass and the next), lays each out once, and draws the page with
seven clipped line runs and two fade runs that a vertical drag scrolls pixel by pixel. No core change, no new process.

**Tech Stack:** TypeScript (vitest) in `cli/`; C11 firmware with host tests (`cc` + Python harnesses) in
`devices/harness-device/firmware/`.

**Spec:** `docs/plans/2026-12-02-notice-long-design.md` (approved by the PM, 2026-12-02, with "Decided by the PM for the
plan", Q1..Q7). Read it beside this plan.

**Base:** builds on #4710 (`origin/feat/notice-reply-daemon`, head `3e7ba3ba3d`; the spec was written at its parent
`5d459c213f`, and the one commit between them only quotes `'detached'` in `notices.ts`) and #4711
(`origin/feat/notice-reply-firmware`, head `539a7a5701`). Every path and line number below is of those two heads.
**After T0 merges `origin/main`, recheck every line number before using it**; the names stay.

## Global Constraints

- The whole text (`full`): at most **480 letters and 956 bytes** (`NOTICE_FULL_MAX_CHARS = 480`,
  `NOTICE_FULL_MAX_BYTES = 956`). The line stays **120 letters, 239 bytes**. The suggestion stays 40 letters, whole at
  the end of both. Opening (`Waiting · `, `Proceeding · `) and label (` · Suggest: `, ` · Doing: `) are the same in both.
- `full` is sent only when it differs from the line. One composition, two limits: no second way to compose.
- `NOTICE_MAX_BYTES` 2,048 → **4,096**. `NOTICES_FILE_MAX_BYTES` 32 KiB → **96 KiB**.
- `CABLE_PROTO_VERSION` stays 3, the hello does not change, the `needs` row gains no field (worst frame 7,921 B of
  7,936).
- `welcome.features` gains `needsText` only beside `needs`: **11 names at most to a round dial** (10 today), **13 for any
  welcome**, of the 16 the firmware reads.
- `needs.text` dial → daemon: `{t: "needs.text", id}`, id 1..15 B. Daemon → dial: `{t: "needs.text", id, text}`, text
  1..956 B, the card's `full` else its line, cleaned as the row's `text`. Unknown id: nothing sent, log
  `cable: needs.text · unknown`. **At most 4 asks a second a session, an ask for an unknown id counting toward them**; a
  faster one is dropped, log `cable: needs.text · fast`. **Each log word at most one line a second** (Q5). Logs carry
  fixed words only, never an id or a text. A `needs.text` ask is not use of the dial.
- On the dial: **2 slots** (`id[16]`, `text[960]`), **one ask in flight an id, one retry after 1 s**, then nothing until
  the next page change, `needs` frame or replug; **48 lines** at most; **7 line runs a page**; **38 of `HT_RUNS` 40**.
- The slots are kept while the page's own Reply recording, draft or message covers it (`needs_here()`); both are freed
  when the notice screen closes (✕, set aside); asked again when it opens (Q3).
- Page (mockup `NEW`, `BTN`): ✕ x 203 y 16 60 × 32; mark and name row top **y 54**, 32 tall, centred, fitted to
  `focus_chord` at that row (~288 px); text window **y 94..352**, 340 px, Inter 30 on 43 px lines, `#d6d6d2`
  (`#8a8a99` offline); line runs clipped to **y 90..348**; fades **28 px, linear, at the clip's edges: rows 90..118 and
  320..348** (Q2), the top one once scrolled more than 1 px, the bottom one while more than 1 px is left; pills y 362
  `Reply` (was `Voice`) / `Clarify`, `Again` / `Sending` as today; count y 416; the text target **x 60..406,
  y 94..352**. No machine · age row. A short notice's text starts at y 94 (N7).
- N2: the daemon's one line stands in the name row (Inter 20, `#eaeaf0`, fitted to the chord) until the page is left or
  the next press.
- Scroll: 1:1 from where the contact began, clamped 0..(lines × 43 − 258), no fling, no rubber band, axis locked after
  12 px (`gestures.c:27`), the dial's reversed-scroll setting applies; only a vertical drag that begins on the text
  target scrolls; the bottom-edge swipe (`start_y >= 400`) and ✕ are as today. A scrolled page is **back at 0 after ✕
  or set aside, and keeps its place when it comes back from its own Reply or message screen** (Q4).
- `ht_need_t.age_s` and `received_ms` go; `handle_needs` still checks the incoming row's `ageS` (Q7).
- No counts (no usage name, no log tally). Clarify and typing stay off; no constant that turns them on changes. No core
  change; no new process, component, datastore or service. No flash, `esptool` or serial in this work.
- The dial skill's words are Diego's, final: description `[the ask, a few sentences]`, body
  `<the ask: what you need and why, a few sentences>`.
- The dial skill eval (Q6): only where a `*.spec.ts` file under `cli/evals/dial-skill/` pins the skill's old words or
  the 120-letter quote is that pin updated. No scenario, grader, rubric, baseline, `flow/` or held-out file is touched
  or read; nothing runs with tokens (never `vitest.real.config.ts`, never a `*.real.spec.ts`); anything else stops and
  reports to the PM.
- Platforms: the CLI on macOS, Linux, Windows; the firmware's host tests on macOS and Linux; the round dial.

## Review Focus

1. **A `needs` frame that moves or removes the page's row in the middle of a vertical drag.** The scroll stays with its
   row id; a removed row's contact scrolls no other row. Test in T16.
2. **The whole text landing while the person drags or the pages slide.** The page keeps its stored scroll (clamped only
   when drawn), and the drag goes on from where its contact began, clamped to the new end. Test in T16.
3. **A replug, or a welcome without `needsText`, while an ask waits for its retry.** No ask goes out after it, the slots
   are empty, the page draws the line. Test in T15.
4. **A line whose letters take more than a run's 127 B** (letters with marks, three bytes each). Every run holds whole
   letters, never half of one, on the notice page and in the bell's list. Test in T14.
5. **An older CLI (no `full`), or a desk restored from an older file, against this daemon and dial.** The card has no
   `full`, `needs.text` answers its line, Reply and Clarify quote the line. Tests in T5 and T7.

## Tasks at a glance

| Task | What | Depends on | Effort |
|---|---|---|---|
| T0 | Merge `origin/main` once #4710 and #4711 are merged | — | medium |
| T1 | `dialNotice.ts`: the two limits | T0 | high |
| T2 | `notice.ts`: compose and send `full` | T1 | medium |
| T3 | `devicesListener.ts`: `full` checked, 4,096 B | T1 | xhigh |
| T4 | `noticeReply.ts`: the quote of `full` (and the eval's quote pin) | T1 | medium |
| T5 | `notices.ts`, `noticeFile.ts`: `full` kept, filed, pinned | T1, T4 | xhigh |
| T6 | `needs.ts`: rows carry `full`, the last frame's cards | T5 | high |
| T7 | `cableSession.ts`: `needsText`, `needs.text` answered | T6 | high |
| T8 | `dialSkill.ts`: Diego's words (and the eval's words pin) | T0 | medium |
| T9 | Docs: `docs/cli.md`, `cable.md`, the 2026-11-30 design | T0 | medium |
| T10 | `dialNeeds.e2e.ts`: the long notice end to end | T2, T3, T5, T7 | high |
| T11 | Compositor: `ht_lv_lines`, the vertical clip, the fade run | T0 | high |
| T12 | `needs.c/h`: two slots, a row's scroll | T0 | high |
| T13 | `needsText` and `needs.text` on the dial's cable | T12 | high |
| T14 | The notice page's new layout; the row's age goes | T11, T12, T17 | high |
| T15 | The whole texts on the dial | T13, T14 | xhigh |
| T16 | The vertical drag scrolls | T14, T15 | high |
| T17 | The needs page's draw time, timed in `test_touch_ui.py` (the "before" number) | T0 | medium |

Longest chain: T0 → T1 → T4 → T5 → T6 → T7 → T10 (7 tasks). Firmware: T0 → T17 → T14 → T15 → T16 and
T0 → T11 → T14 → T15 → T16 (5 each).

T14 depends on T17 because the "before" number must be timed on #4711's page, before T14 changes it.

Shared files (devcrew runs these one after another): `test_touch_ui.py` (T14, T15, T16, T17); `ui_habitat.c` (T14, T15,
T16); `needs.c/h`, `test_needs.c` (T12, T14); `cable_client.c`, `test_cable_needs.py` (T13, T14); `ui_screens.h` (T13
declares, T15 defines); the eval's pinning `*.spec.ts` under `cli/evals/dial-skill/` (T4, T8). The round firmware image
links again only once T15 defines `ui_needs_text`; nobody builds the image before Verification, and every host test
passes at every task.

Test commands use `OUT=$(mktemp -d)` for compiled host tests and `IDF_PATH=$HOME/esp/esp-idf-5.5.4` where a test reads
the board's cJSON. Each task runs only its own tests; the full suites are in Verification.

---

### Task T0: merge `origin/main`

**Red test:** none (a merge). **Depends on:** the PM saying #4710 and #4711 are merged. **Effort:** medium.
**Files:** whatever `origin/main` brings; this branch holds only the spec and this plan. **Test command:** none.

Run by the main session's implementer. One merge commit.

- [ ] **Step 1:** `git fetch origin main && git merge origin/main` on `feat/notice-long`; no conflict is expected.
- [ ] **Step 2:** check that `cli/src/cable/needs.ts`, `cli/src/cable/noticeReply.ts`,
  `devices/harness-device/firmware/main/ui/habitat/needs.c` and `test_needs.c` exist on the merged head.
- [ ] **Step 3:** recheck the line numbers this plan names (`git grep -n` each name), and note any that moved in the
  task you start next.

---

### Task T1: the two limits (`cli/src/lib/dialNotice.ts`)

**Red test:** `cli/src/lib/dialNotice.spec.ts` (below). **Depends on:** T0. **Effort:** high.
**Files:** Modify `cli/src/lib/dialNotice.ts:6-53,131`; Test `cli/src/lib/dialNotice.spec.ts`.
**Test command:** `cd cli && npx vitest run src/lib/dialNotice.spec.ts && npm run typecheck`.

**Interfaces — Produces:**

```ts
export const NOTICE_FULL_MAX_CHARS = 480
export const NOTICE_FULL_MAX_BYTES = 956
export interface NoticeSize { chars: number; bytes: number }
export const NOTICE_LINE: NoticeSize   // { chars: NOTICE_MAX_CHARS, bytes: NOTICE_LINE_MAX_BYTES }
export const NOTICE_FULL: NoticeSize   // { chars: 480, bytes: 956 }
export function noticeLine(text: string, max = NOTICE_MAX_CHARS): string
export function composeNotice(question: string, suggest?: string, state?: NoticeState, size: NoticeSize = NOTICE_LINE): string
export interface NoticeAsk { text: string; full?: string; engine?: 'claude' | 'codex'; sessionId?: string; folder?: string }
```

The file keeps "no imports" (its header: the eval parses an agent's words with it).

- [ ] **Step 1: Write the failing tests** in `dialNotice.spec.ts`:
  - `composeNotice` `'composes the whole text at 480 letters, the suggestion whole at its end'`: a 700-letter ASCII
    question, `--suggest 'keep it'`, `waiting`, with `NOTICE_FULL` → `[...full].length === 480`, starts `'Waiting · '`,
    ends `'… · Suggest: keep it'`.
  - `'composes the whole text within 956 bytes'`: a question of 400 × `'€'` → `Buffer.byteLength(full) <= 956`, ends with
    the tail, no space before `…`.
  - `'is today's line with no size given'`: for a table of inputs, `composeNotice(q, s, st)` equals
    `composeNotice(q, s, st, NOTICE_LINE)` and equals the strings the existing cases pin.
  - `'keeps a 40-letter suggestion the same in both'`: a 60-letter suggestion → both end with the same 40-letter tail.
  - `noticeLine` `'cuts past 480 when told'`: 600 letters → 479 letters + `'…'`; 120 is still the default.
- [ ] **Step 2:** `cd cli && npx vitest run src/lib/dialNotice.spec.ts` → FAIL (`NOTICE_FULL` is not exported). Commit
  the red test.
- [ ] **Step 3:** add the constants and `NoticeSize`; `composeNotice` reads `size.chars` and `size.bytes` where it reads
  `NOTICE_MAX_CHARS` and `NOTICE_LINE_MAX_BYTES` (`:50-51`); `noticeLine` reads `max`; `NoticeAsk` gains `full?`.
- [ ] **Step 4:** the test command → PASS.
- [ ] **Step 5:** commit.

---

### Task T2: compose and send `full` (`cli/src/devices/notice.ts`)

**Red test:** `cli/src/devices/notice.spec.ts` (below). **Depends on:** T1. **Effort:** medium.
**Files:** Modify `cli/src/devices/notice.ts:82-88`; Test `cli/src/devices/notice.spec.ts`.
**Test command:** `cd cli && npx vitest run src/devices/notice.spec.ts && npm run typecheck`.

**Interfaces — Consumes:** `composeNotice(…, NOTICE_FULL)` (T1). **Produces:** the `notice` message
`{ type: 'notice', text, full?, engine?, sessionId?, folder? }`, `full` present only when it differs from `text`.

- [ ] **Step 1: Write the failing tests:** `'a notice the line cut by letters sends its whole text as full'` (a 300-letter
  question: the asked message has `full === composeNotice(q, s, st, NOTICE_FULL)` and `text` as today);
  `'one cut by bytes alone sends full'` (100 × `'€'`: 100 letters, over 239 bytes); `'one the line holds sends no full'`
  (the message has no `full` key: `toStrictEqual`).
- [ ] **Step 2:** `cd cli && npx vitest run src/devices/notice.spec.ts` → FAIL. Commit the red test.
- [ ] **Step 3:** compose `full` beside `text`; add `...(full !== text && { full })` to the message.
- [ ] **Step 4:** the test command → PASS.
- [ ] **Step 5:** commit.

---

### Task T3: the listener checks `full` (`cli/src/services/devicesListener.ts`)

**Red test:** `cli/src/services/devicesListener.spec.ts` (below). **Depends on:** T1. **Effort:** xhigh (outside text
reaching the daemon).
**Files:** Modify `cli/src/services/devicesListener.ts:480-483,552-565`; Test `cli/src/services/devicesListener.spec.ts`.
This file is under `npm run test:core` (100 % per file): every new branch needs its test.
**Test command:** `cd cli && npx vitest run src/services/devicesListener.spec.ts src/services/devices.spec.ts && npm run typecheck`
(`npm run test:core` runs once, in Verification step 2).

**Interfaces — Consumes:** `noticeLine(text, NOTICE_FULL_MAX_CHARS)`, `NOTICE_FULL_MAX_BYTES`, `noticeKind`,
`NoticeAsk.full` (T1). **Produces:** `NOTICE_MAX_BYTES = 4096`; `noticeHandler` hands `{ text, full?, ...caller }` on.

The checks on `full`, all or the whole message is `REFUSED`: a string; not `''`; `full === noticeLine(full, 480)`;
`Buffer.byteLength(full) <= 956`; `full.length > text.length` (UTF-16 units: true for every pair the command composes,
including a line cut by bytes whose last dropped letter was an emoji, where the letter counts are equal);
`noticeKind(full) === noticeKind(text)`.

- [ ] **Step 1: Write the failing tests:**
  - `'a notice with its whole text hands both on'`: `asks[0]` is `{ text, full, engine, sessionId }`.
  - `it.each` refusals: `full` `''`, a number, with a newline (not clean), 481 letters, 957 bytes, equal to `text`,
    shorter than `text`, `'Proceeding · …'` beside a `'Waiting · …'` text → `REFUSED`, `notify` not called.
  - `'every pair the command composes passes'`: for generated questions (ASCII, `'€'`, an emoji at the 239-byte edge,
    each state, with and without a suggestion), `text = composeNotice(q,s,st)`, `full = composeNotice(q,s,st,NOTICE_FULL)`,
    sent with `full` only when it differs → never `REFUSED`.
  - `'the longest message fits'`: `text` of 239 B, `full` of 956 B of `"` and `\`, a 128-character session id and a
    64-letter folder → `JSON.stringify` under 3 KiB, and `NOTICE_MAX_BYTES === 4096`.
- [ ] **Step 2:** `cd cli && npx vitest run src/services/devicesListener.spec.ts` → FAIL. Commit the red test.
- [ ] **Step 3:** the checks above in `noticeHandler`; `NOTICE_MAX_BYTES = 4096` with its comment's numbers (the longest
  message is under 3 KiB).
- [ ] **Step 4:** the test command → PASS.
- [ ] **Step 5:** commit.

---

### Task T4: the quote of the whole text (`cli/src/cable/noticeReply.ts`)

**Red test:** `cli/src/cable/noticeReply.spec.ts` (below). **Depends on:** T1. **Effort:** medium.
**Files:** Modify `cli/src/cable/noticeReply.ts:7,19-26`; Test `cli/src/cable/noticeReply.spec.ts`; and only if Step 5
finds one, the `*.spec.ts` file(s) under `cli/evals/dial-skill/` that pin the 120-letter quote.
**Test command:** `cd cli && npx vitest run src/cable/noticeReply.spec.ts && npm run typecheck`, then Step 5's.

**Interfaces — Consumes:** `noticeLine(…, NOTICE_FULL_MAX_CHARS)` (T1). **Produces:**

```ts
export interface ReplyCard { id: string; line: string; full?: string; at: number }
export const replyQuote = (text: string): string   // `> ${JSON.stringify(noticeLine(text, NOTICE_FULL_MAX_CHARS))}`
```

`quoted` quotes `card.full ?? card.line`. The file still imports `lib/dialNotice.ts` alone.

- [ ] **Step 1: Write the failing tests:** `'Reply quotes the whole text, 480 letters whole'` (`replyText('ok', {…, full})`
  ends with `> ${JSON.stringify(full)}`); `'Clarify quotes the whole text'`; `'a card with none quotes its line, as
  today'`; `'a quote is cut at 480 letters, never 120'` (`replyQuote` of 600 letters → 479 + `…`).
- [ ] **Step 2:** `cd cli && npx vitest run src/cable/noticeReply.spec.ts` → FAIL. Commit the red test.
- [ ] **Step 3:** as the interface says.
- [ ] **Step 4:** `cd cli && npx vitest run src/cable/noticeReply.spec.ts && npm run typecheck` → PASS.
- [ ] **Step 5: the eval's quote pin (Q6).** Without opening any eval file but the matches, list the token-free specs
  that use the quote: `cd cli && grep -l -E 'replyQuote|noticeReply' evals/dial-skill/*.spec.ts evals/dial-skill/**/*.spec.ts 2>/dev/null | grep -v '\.real\.spec\.ts$'`.
  For each, run it alone: `npx vitest run --config evals/dial-skill/vitest.config.ts <file>`. A failure that is a pin of
  the 120-letter cut (an expected quote of 119 letters and `…`) is updated to the 480-letter cut, and nothing else in
  the file changes. Any other failure, a match outside a `*.spec.ts`, under `flow/`, `scenarios/`, `crowd/`,
  `test-data/`, `archive/` or a baseline, or a fix that needs a scenario, grader or rubric: stop and report to the PM.
  No list, no failure: nothing to do.
- [ ] **Step 6:** commit (with the pin, if any).

---

### Task T5: the desk keeps, files and pins `full` (`notices.ts`, `noticeFile.ts`)

**Red test:** `notices.spec.ts`, `noticeFile.spec.ts`, `replySends.spec.ts` (below). **Depends on:** T1, T4.
**Effort:** xhigh (stored data, a file format).
**Files:** Modify `cli/src/cable/notices.ts:73-83,144-146,155-201,205,234-246,263-306,366-377,516,543-546`,
`cli/src/cable/noticeFile.ts:15-16,42-53,66-71`; Test `cli/src/cable/notices.spec.ts`, `cli/src/cable/noticeFile.spec.ts`,
`cli/src/cable/replySends.spec.ts`. `cli/src/cable/replySends.ts` needs no change (it hands the pin on whole as a
`ReplyCard`, `:41,65`); touch it only if the type check says so.
**Test command:** `cd cli && npx vitest run src/cable/notices.spec.ts src/cable/noticeFile.spec.ts src/cable/replySends.spec.ts && npm run typecheck`.

**Interfaces — Consumes:** `NoticeAsk.full`, `NOTICE_FULL_MAX_BYTES` (T1); `ReplyCard.full` (T4). **Produces:**
`full?: string` on `Pending`, `StoredNotice`, `NeedCard`, `ReplyPin`; `fitBytes(line, place = '', max = NOTICE_LINE_MAX_BYTES)`;
`NOTICES_FILE_MAX_BYTES = 96 * 1024`.

What reads what (spec, "The desk"): the card's `full` is `fitBytes(roundDrawable(ask.full), '', 956)`, absent when the ask
has none; `limits.take(agentId, ask.full ?? ask.text, rang)`; `needCard`, `pin`, `stored()` and the restore carry it;
`list()` (for `--list`, N5), the drawer, the question frames and the Pro read `line` as today. The file's check: `full`
absent, or a string of 1..956 bytes; `known` keeps it.

- [ ] **Step 1: Write the failing tests:**
  - `notices.spec.ts`: `'a card keeps its whole text beside its line, cleaned as the line is'` (`needCards()[0].full`
    equals the cleaned `full`, `line` as today); `'a card with none has no full'` (no key in `needCards()`, `stored()`,
    the pin); `'two long notices that share their first 120 letters are two notices'` (same agent, 61 s apart, same line,
    other `full` → both `shown`; the same `full` again within 10 min → `limited`); `'the pin carries the whole text'`;
    `'--list prints the line'` (`list()` has no `full`); `'the whole text comes back after a restart'` (`stored()` →
    `new Notices({ restored })` → `needCards()[0].full`).
  - `noticeFile.spec.ts`: `'a card's whole text is written and read back'`; `'an old file with no full reads as today'`;
    `'a full that is empty, not a string or over 956 bytes fails the shape'`; `'twenty worst-case cards are written and
    read back whole'` (each with 4 keys of 160 letters, a line of 239 B of `"`, a `full` of 956 B of `"`, `who` at its
    widest → the file is under 96 KiB and no card is dropped); `'a file at 96 KiB is read, one byte longer is not'`
    (replaces the 32 KiB case); `'the limits are the CLI's'` (`isStoredNotice` reads `NOTICE_FULL_MAX_BYTES`).
  - `replySends.spec.ts` (Review Focus 5 too): `'Reply quotes the card's whole text'` and `'Clarify quotes it'` on the
    real desk (`rig(ON)`, a notice with `full`) → the sent text ends with `replyQuote(full)`; `'a card from an older CLI,
    or restored from an older file, quotes its line'`.
- [ ] **Step 2:** `cd cli && npx vitest run src/cable/notices.spec.ts src/cable/noticeFile.spec.ts src/cable/replySends.spec.ts`
  → FAIL. Commit the red tests.
- [ ] **Step 3:** as the Interfaces say; `NOTICES_FILE_MAX_BYTES` and its comment (20 worst cards under 80 KB).
- [ ] **Step 4:** the test command → PASS.
- [ ] **Step 5:** commit.

---

### Task T6: the rows carry `full`; a dial keeps its last frame's cards (`cli/src/cable/needs.ts`)

**Red test:** `cli/src/cable/needs.spec.ts` (below). **Depends on:** T5. **Effort:** high.
**Files:** Modify `cli/src/cable/needs.ts:11-30,126-140,191-237`; Test `cli/src/cable/needs.spec.ts`.
**Test command:** `cd cli && npx vitest run src/cable/needs.spec.ts && npm run typecheck`.

**Interfaces — Consumes:** `NeedCard.full` (T5), `NOTICE_FULL_MAX_BYTES` (T1). **Produces:**

```ts
interface NeedRow { …; /** A card's whole text, cleaned as `text` (dialText at 956 B); none for a wait or a pane. */ full?: string }
class NeedsDial { /** The answer to `needs.text`: a card of the last frame sent, its `full` else its `text`; else undefined. */ text(id: string): string | undefined }
```

`cardRow` sets `full: dialText(card.full, NOTICE_FULL_MAX_BYTES)` when the card has one. `full` lives only in the
daemon's memory: `frame()` never puts `full` in an item, and nothing of it reaches the cable but the `needs.text`
answer (T7). The `needs` frame stays field for field and byte for byte as today (PM, 2026-12-02). The map of the last frame's cards (8 at most, `kind: 'card'` only) is replaced where `this.last` is set, and
emptied by `greeted()`.

- [ ] **Step 1: Write the failing tests:** `'a card's row carries its whole text, cleaned as its line'`; `'a wait's and a
  pane's rows carry none'`; `"a dial's frame keeps its cards' texts"` (`text(id)` → `full`, else the row's `text`;
  a wait's, a pane's, a ninth row's and an unknown id → `undefined`); `'a frame not sent keeps the last one's'`;
  `'a greeting empties them'`; in `"a frame's bytes"`: the worst case with `full: '"'.repeat(956)` on all eight rows →
  the same frame, byte for byte, as the same rows without `full` (today's worst case, 7,921 B of 7,936), and no item
  has a `full` key.
- [ ] **Step 2:** `cd cli && npx vitest run src/cable/needs.spec.ts` → FAIL. Commit the red test.
- [ ] **Step 3:** as the Interfaces say.
- [ ] **Step 4:** the test command → PASS.
- [ ] **Step 5:** commit.

---

### Task T7: `needsText` and the `needs.text` answer (`cli/src/cable/cableSession.ts`)

**Red test:** `cli/src/cable/cableSession.spec.ts` (below). **Depends on:** T6. **Effort:** high.
**Files:** Modify `cli/src/cable/cableSession.ts:210-226` (constants), `:1625-1646` (welcome), `:2066` (beside
`case 'clarify'`); Test `cli/src/cable/cableSession.spec.ts` (the `the capability` describe at `:7423` and a new
`describe('needs.text')` beside it).
**Test command:** `cd cli && npx vitest run src/cable/cableSession.spec.ts && npm run typecheck`.

**Interfaces — Consumes:** `NeedsDial.text(id)` (T6). **Produces:** `welcome.features` with `'needs', 'needsText'`
together; `case 'needs.text'` → `private async needsText(id: unknown): Promise<void>`;
`const NEEDS_TEXT_PER_SECOND = 4`.

Rules, in this order (Q5):

1. Nothing at all unless `this.needs` (a dial that did not say `needs`): no answer, no count, no log.
2. **The rate.** The session keeps the times (`performance.now()`) of its last 4 asks that were not dropped. An ask
   when 4 of them are under 1,000 ms old is dropped: no frame, and it is not kept. An ask for an unknown id that is not
   dropped is kept, so it counts toward the four.
3. An id that `needsDial.text` does not answer (not a string, or no card of the last frame) → no frame.
4. Else `await this.send({ t: 'needs.text', id, text })`. No host method is called.

The log: `cable: needs.text · fast` for a drop, `cable: needs.text · unknown` for an unknown id, each word **at most one
line a second a session** (its own last-logged time); a word within the second writes nothing. Never the id or a text.

The fullest round-dial welcome becomes 11 names (it is 10 at `:7452`); 13 is every name any welcome can carry
(`voice.draft`, `agents.refresh`, `player.library`, `resync`, `form`, `selection`, `visit`, `question.review`,
`apps.switch`, `question.tier`, `needs`, `needsText`, `settings`): both stay under the firmware's 16.

- [ ] **Step 1: Write the failing tests:**
  - `'needsText is an eleventh name, beside needs alone'`: `[...NINE.slice(0, 8), 'needs', 'needsText', 'settings']`;
    a round dial without `needs`, and a host with no `needRows`, get `NINE`.
  - `'every name a welcome can carry is 13, under the 16 the dial reads'`.
  - `'answers a card of the last frame with its whole text'`; `'answers a short card with its line'` (Review Focus 5:
    a card with no `full`).
  - `'sends nothing for an id no card of the last frame holds'` (`it.each`: a wait's, a pane's, an older frame's, an
    unknown, a number) and the log says `cable: needs.text · unknown`, never the id.
  - `'answers four a second, and drops a fifth with cable: needs.text · fast'` (fake `performance`); after 1,000 ms an
    ask is answered again.
  - `'an ask for an unknown id counts toward the four'`: four unknown asks, then a card's within the same second → no
    frame, `fast`.
  - `'each log word is at most one line a second'`: 100 asks in 1 s, unknown and over the rate → one `fast` line and one
    `unknown` line; at +1,000 ms each may write one more.
  - `'a dial that never asks is sent no needs.text'`; `'a dial that did not say needs is answered nothing'`;
    `'an ask calls nothing of the host'` (no `needRows` call, no other host spy called).
- [ ] **Step 2:** `cd cli && npx vitest run src/cable/cableSession.spec.ts -t "needs"` → FAIL. Commit the red test.
- [ ] **Step 3:** as the Interfaces and rules say.
- [ ] **Step 4:** the test command → PASS.
- [ ] **Step 5:** commit.

---

### Task T8: the dial skill's words (`cli/src/devices/dialSkill.ts`)

**Red test:** none (copy, no behavior): one commit. **Depends on:** T0. **Effort:** medium.
**Files:** Modify `cli/src/devices/dialSkill.ts:18,39`; Test `cli/src/devices/dialSkill.spec.ts:76,80,91,119`; and only
if Step 2 finds one, the `*.spec.ts` file(s) under `cli/evals/dial-skill/` that pin the old words.
**Test command:** `cd cli && npx vitest run src/devices/dialSkill.spec.ts && npm run typecheck`, then Step 2's.

- [ ] **Step 1:** description `"[the ask, one line]"` → `"[the ask, a few sentences]"`; body
  `"<the ask, in one line>"` → `"<the ask: what you need and why, a few sentences>"`. Nothing else in the skill changes.
  The spec's pins of those strings change with them; the description stays one JSON-quoted line ≤ 600 characters.
- [ ] **Step 2: the eval's words pin (Q6).** Without opening any eval file but the matches:
  `cd cli && grep -l -F -e 'the ask, one line' -e 'the ask, in one line' evals/dial-skill/*.spec.ts evals/dial-skill/**/*.spec.ts 2>/dev/null | grep -v '\.real\.spec\.ts$'`.
  In each match, only the pinned old string becomes Diego's new one; then
  `npx vitest run --config evals/dial-skill/vitest.config.ts <file>` → PASS. A match outside a `*.spec.ts`, under
  `flow/`, `scenarios/`, `crowd/`, `test-data/`, `archive/` or a baseline, a `*.real.spec.ts`, or a failure that is not
  that pin: stop and report to the PM. No match: nothing to do.
- [ ] **Step 3:** the test command → PASS. No eval runs with a real Claude Code or Codex.
- [ ] **Step 4:** commit.

---

### Task T9: the docs

**Red test:** none (docs): one commit. **Depends on:** T0. **Effort:** medium. **Test command:** none.
**Files:** Modify `docs/cli.md:33` (the `notify` row), `devices/harness-pro/docs/cable.md` (section 2, `:48-89`;
section 5, `:215-221`), `docs/plans/2026-11-30-notice-reply-design.md` ("The screen" `:178-233`, "The cable" `:624-675`).

- [ ] **Step 1:** `docs/cli.md`: the command sends the line and, when the line cut the question, the whole text of the
  same composition at 480 letters and 956 bytes; a round dial that says `needs` shows the whole text on the notice page,
  scrolled; the list behind the bell, the face, the Pro and `--list` show the line; Voice (now Reply) quotes the whole
  text. Short and in the row's own style.
- [ ] **Step 2:** `cable.md` section 2: `needsText` in `welcome.features` beside `needs` ("beside at most 10 other
  names"), the `needs.text` table both ways as the spec's "The cable" says (4 asks a second, an unknown id counting),
  round-only; section 5: `needs.text` joins the messages the Pro ignores.
- [ ] **Step 3:** the 2026-11-30 design: "The screen" (no machine · age row, the name under ✕, six scrolled lines,
  `Reply`), "The cable" (`needsText`, `needs.text`), each pointing at `2026-12-02-notice-long-design.md`.
- [ ] **Step 4:** commit.

---

### Task T10: the long notice end to end (`cli/e2e/dialNeeds.e2e.ts`)

**Red test:** none (a test of behavior T2–T7 built; no product code changes): one commit. **Depends on:** T2, T3, T5,
T7. **Effort:** high.
**Files:** Modify `cli/e2e/dialNeeds.e2e.ts` (a case in `describe('the Needs you rows of a round dial')`, `:112`). No
file under `cli/e2e/harness/` changes: `FakeDial.send` and `FakeDial.next` (`fakeDial.ts:192,214`) say and hear the
frames.
**Test command:** **PM turn** on macOS, `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/dialNeeds.e2e.ts`; on
Linux, PR CI's `linux-e2e` (it runs a modified e2e file). This is Verification step 1.

- [ ] **Step 1:** `it('a notice of 480 letters: its row is the line, needs.text answers the whole text, Voice quotes it
  whole, --list prints the line, and a dial that never asks gets the line alone')`: the real `harness device notify` with
  a 700-letter question, `--suggest`, `--waiting`, as the file's outside agent runs it; the `ROUND` dial's welcome names
  `needsText`; its `needs` row's `text` is the line (≤ 239 B, ends in `…`); `{t: 'needs.text', id}` → the answer's `text`
  is 480 letters and ends with the suggestion; a Voice on the card reaches the agent's mod with the whole text quoted;
  `--list` prints the line; a second `ROUND` dial that never asks is sent no `needs.text`; no daemon log line holds the
  id or the text.
- [ ] **Step 2:** commit.

---

### Task T11: the compositor — lines, a vertical clip, a fade (`terminal.c`, `terminal.h`)

**Red test:** `test_terminal.c` (below). **Depends on:** T0. **Effort:** high.
**Files:** Modify `devices/harness-device/firmware/main/ui/habitat/terminal.h:125-152,195-206,256`,
`devices/harness-device/firmware/main/ui/habitat/terminal.c:463-505,1010-1037,1744-1772,1856-1870`; Test
`devices/harness-device/firmware/test/test_terminal.c`.
**Test command:** Step 2's, then Step 4's.

**Interfaces — Produces:**

```c
// LVGL 9.5's wrap of `text` at `width`, as ht_lv_label lays it out, with no cut and no dots: its first `max` lines into
// `line` (at, len, x, w). Returns how many lines it needs. ht_lv_label lays out through the same walk.
int ht_lv_lines(const ht_font_t *font, const char *text, int width, ht_lv_line_t *line, int max);
// In ht_run_t: struct { int16_t y0, y1; } clip;   y1 > y0: a proportional run draws no glyph row outside [y0, y1).
void ht_clip(ht_run_t *run, int y0, int y1);
// In ht_run_t: struct { uint8_t h; bool up; } fade;   h > 0: a FADE run.
// A fade darkens what is under it toward the scene's background over its h rows, linearly: all ground at its dark edge
// (the top when `up`), untouched at the other. Blended in the panel's byte order, as prop_raster blends (:1766).
bool ht_fade(ht_scene_t *scene, int x, int y, int w, int h, bool up);
```

`ht_run_bounds` returns a clipped run's box cut to `[y0, y1)` (an empty rect when nothing is left) and a fade's
`{x, y, w, h}`; `ht_raster` dispatches a fade before the proportional case; `prop_raster` clamps its `y1`/`y2`
(`:1747-1749`) to the clip. A scroll moves each line's `y`, which takes the banded damage path (`:1155`); no cache is
keyed by a proportional run's content.

- [ ] **Step 1: Write the failing tests** in `test_terminal.c`: `lv_lines_match_label` (texts that fit 5 lines at 340 px
  in Inter 30: `ht_lv_lines` gives `ht_lv_label`'s lines, `dots` false; a 959-byte text of `"WWWWWWWWWWW W "` needs more
  than 48 lines and 48 are stored); `clip_rows` (an Inter 30 run at y 70 clipped to 90..348: every row above 90 is the
  background, every row from 90 is the unclipped raster's; its bounds start at 90; a run wholly outside has empty bounds
  and draws nothing); `fade_ramp` (over a white box, an `up` fade at y 90, h 28: row 90 is the background, row 117 is
  within one step of white, the rows between never brighten downward; a down fade at y 320 mirrors it, row 347 the
  background); `scroll_damage` (the file's partial-redraw fuzz gains seven clipped line runs moved by 1..43 px under two
  fixed fades at 90 and 320: rastering only `ht_damage`'s rects over the old frame equals a full raster of the new).
- [ ] **Step 2:** run (FAIL: `ht_lv_lines` undeclared). Commit the red test.

```bash
OUT=$(mktemp -d); F=devices/harness-device/firmware
cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize=undefined,bounds -o "$OUT/test_terminal" \
   $F/test/test_terminal.c $F/main/ui/habitat/terminal.c $F/main/ui/habitat/fonts.c && "$OUT/test_terminal"
```

- [ ] **Step 3:** as the Interfaces say. `lv_layout` (`:463`) takes its line array and cap, so `ht_lv_label` and
  `ht_lv_lines` share one walk.
- [ ] **Step 4:** the Step 2 command → PASS; then the compositor's other host tests, as `test/run.sh` builds them:
  `test_damage_bands`, `test_damage_delta`, `test_raster_ascii`, `test_glyph_cache`, `test_ascii_scene`,
  `test_arc_storage`, and `python3 $F/test/test_layout_bench.py` → PASS.
- [ ] **Step 5:** commit.

---

### Task T12: two slots and a row's scroll (`needs.c`, `needs.h`)

**Red test:** `test_needs.c` (below). **Depends on:** T0. **Effort:** high.
**Files:** Modify `devices/harness-device/firmware/main/ui/habitat/needs.h`, `.../needs.c:33-96,120-141`; Test
`devices/harness-device/firmware/test/test_needs.c`.
**Test command:** Step 2's, then `python3 $F/test/test_touch_ui.py` (it compiles `needs.c`).

**Interfaces — Produces** (pure: no LVGL, no FreeRTOS, no heap; `needs.h` includes `terminal.h` for `ht_lv_line_t`):

```c
#define HT_NEEDS_TEXT_BYTES 960        // the daemon's 956 B and the end
#define HT_NEEDS_TEXT_LINES 48         // Inter 30's widest letter is ~30 px: 480 letters can need ~44 lines of 340 px
#define HT_NEEDS_TEXT_RETRY_MS 1000u
#define HT_NEEDS_PITCH 43              // a line of the text window
#define HT_NEEDS_WINDOW 258            // six lines, y 94..352
// In ht_need_t: uint16_t scroll;  the text's offset in px, kept by the row's id (it fits the struct's padding: <= 448 B).
typedef struct {
    char id[16], text[HT_NEEDS_TEXT_BYTES];
    ht_lv_line_t line[HT_NEEDS_TEXT_LINES];
    uint8_t lines;      // laid out by the caller as the text lands
    bool held;          // the text has landed
    uint8_t asks;       // since the last page change, frame or replug: 0, 1 or 2
    uint32_t asked_ms;
} ht_need_text_t;
typedef struct { ht_need_text_t slot[2]; } ht_need_texts_t;

// The ids to hold: the page's row and the next row (none past the last), each only a card, and none unless `shown`
// (the caller's needs_here(): the page is up, or under its own Reply recording, draft or message). Frees a slot holding
// neither; takes a free slot for each with none. `ask` gets the ids to ask now: a slot just taken, or one not held whose
// last ask is 1 s old or more (asks back to 1). Returns how many (0..2).
int ht_need_texts_sync(ht_need_texts_t *, const ht_needs_t *, bool shown, uint32_t now, char ask[2][16]);
// A slot not held, asked once, whose ask is HT_NEEDS_TEXT_RETRY_MS old: asked once more (asks 2). None after that.
int ht_need_texts_tick(ht_need_texts_t *, uint32_t now, char ask[2][16]);
uint32_t ht_need_texts_due(const ht_need_texts_t *, uint32_t now);   // ms to the next retry; UINT32_MAX: none
// The answer: the slot holding `id`, its text copied in and held; NULL (dropped) when no slot holds it or it does not fit.
ht_need_text_t *ht_need_texts_land(ht_need_texts_t *, const char *id, const char *text);
const ht_need_text_t *ht_need_texts_of(const ht_need_texts_t *, const char *id);   // held only
// Both slots freed. Writes nothing when both are free already: the caller runs it on every tick the screen is closed.
void ht_need_texts_forget(ht_need_texts_t *);
int ht_needs_scroll_end(int lines);                                   // max(0, lines * 43 - 258)
// The page's scroll: from + travel, held to 0..ht_needs_scroll_end(lines).
void ht_needs_scroll(ht_needs_t *, int from, int travel, int lines);
void ht_needs_settled(ht_needs_t *);   // the pages came to rest: every row but the page's back to 0
void ht_needs_scroll_reset(ht_needs_t *);   // the screen closed (✕, set aside): every row back to 0 (Q4)
```

`ht_needs_replace` carries `scroll` by id, as it carries `state` and `seen` (it copies the incoming row whole, `:52`, so
the carry goes after that copy). The slots are their own struct, not in `ht_needs_t`, which must stay under 4,096 B
(`test_needs.c:8`).

- [ ] **Step 1: Write the failing tests** in `test_needs.c` (its letter rows: `frame("abcw…")`, `w` a wait):
  `texts_wanted` (page a of "abcw" asks a and b; turned to c it frees a and b and asks c alone, w being a wait; on the
  last page there is no next; `shown` false asks none and frees both); `texts_one_ask` (two syncs within 1 s ask once;
  tick at +999 nothing, at +1000 once more; at +2000 nothing; the next sync asks again); `texts_land` (an answer fills
  its slot and stops its retry; one for an id no slot holds → NULL; 960 bytes → NULL; 959 → whole); `texts_due`;
  `texts_forget` (no slot, and a tick after it asks nothing; forgetting free slots leaves them free); `scroll_by_id`
  (rows reordered by a frame keep their scroll; a row new under another id starts at 0); `scroll_clamp` (6 lines → end 0;
  20 lines → end 602; travel 700 → 602, −50 → 0); `scroll_settled` (a scrolled page turned from and settled is 0; turned
  from and back before settling keeps its place); `scroll_reset` (two scrolled rows → both 0); `_Static_assert`s:
  `sizeof(ht_need_t) <= 448`, `sizeof(ht_needs_t) < 4096`, `sizeof(ht_need_texts_t) <= 2816`.
- [ ] **Step 2:** run (FAIL: unknown type). Commit the red test.

```bash
OUT=$(mktemp -d); F=devices/harness-device/firmware
cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize=undefined,bounds -o "$OUT/test_needs" $F/test/test_needs.c $F/main/ui/habitat/needs.c && "$OUT/test_needs"
cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize=address,undefined -o "$OUT/test_needs_asan" $F/test/test_needs.c $F/main/ui/habitat/needs.c && "$OUT/test_needs_asan"
```

- [ ] **Step 3:** as the Interfaces say.
- [ ] **Step 4:** the Step 2 commands, and `python3 $F/test/test_touch_ui.py` → PASS.
- [ ] **Step 5:** commit.

---

### Task T13: `needsText` and `needs.text` on the dial's cable

**Red test:** `test_cable_features.c`, `test_cable_needs.py`, `test_cable_outbound.py` (below). **Depends on:** T12.
**Effort:** high.
**Files:** Modify `devices/harness-device/firmware/main/cable_features.h:23-25`, `.../main/cable_features.c:9-16`,
`.../main/cable_client.c:360-377` (beside `cable_client_clarify`), `:1159-1230` (beside `handle_needs`), `:1435` (the
dispatch), `.../main/cable_client.h`, `.../main/ui/ui_screens.h:284-288`; Test `.../test/test_cable_features.c`,
`.../test/test_cable_needs.py`, `.../test/test_cable_outbound.py:83-92`, and `.../test/test_cable_identity.py` only if
its extracted handlers then need a stub.
**Test command:** Step 2's, then Step 4's.

**Interfaces — Consumes:** `HT_NEEDS_TEXT_BYTES` (T12). **Produces:**

```c
CABLE_FEATURE_NEEDS_TEXT = 1u << 10,   // "needsText": the daemon answers `needs.text`
bool cable_client_needs_text(const char *id);   // {t:"needs.text", id}; false: no id, one of 16 B or more, or no send
void ui_needs_text(const char *id, const char *text);   // ui_screens.h: a row's whole text; safe from the reader task
```

`handle_needs_text` reads only with both `CABLE_FEATURE_NEEDS` and `CABLE_FEATURE_NEEDS_TEXT`: `id` a string of 1..15 B
and `text` a string of 1..959 B, else the frame is dropped whole; then `ui_needs_text(id, text)`. The dispatch line sits
beside `needs` (`:1435`); `test_touch_ui.py`'s bridge replay copies slices of `handle_message` by marker
(`bridge_flow_replay.py:24-27`), so the new line must fall outside the slices it copies. `ui_needs_text` is defined in
T15.

- [ ] **Step 1: Write the failing tests:** `test_cable_features.c`: `needsText` sets `CABLE_FEATURE_NEEDS_TEXT`;
  `"NeedsText"`, `"needstext"`, `"needs.text"`, `"needsText.2"` set nothing; the fullest round welcome (11 names) sets
  `2047u`; with 11 known names, 5 unknown still read (16) and 6 unknown read none; the 13 names any welcome can carry all
  read. `test_cable_needs.py`: the dispatch regex (`:26-28`) takes `needs.text` (4 cases); a stub `ui_needs_text`
  records its calls; with `{"t":"welcome","features":["form","needs","needsText"]}` a `needs.text` frame reaches it
  once, whole, a 959-byte text ending in a three-byte letter too; without `needsText` none does; an id `""`, of 16 B or
  not a string, a text `""`, of 960 B, absent or not a string → none. `test_cable_outbound.py`:
  `cable_client_needs_text("0123abcd")` sends `{"t":"needs.text","id":"0123abcd"}`; `NULL`, `""` and a 16-byte id send
  nothing and answer false; a failed send answers false.
- [ ] **Step 2:** run (FAIL). Commit the red tests.

```bash
OUT=$(mktemp -d); F=devices/harness-device/firmware; export IDF_PATH=$HOME/esp/esp-idf-5.5.4
cc -std=c11 -Wall -Wextra -Werror -Wno-deprecated-declarations -O1 -g -fsanitize=undefined,bounds -I $F/main \
   -I "$IDF_PATH/components/json/cJSON" -o "$OUT/test_cable_features" $F/test/test_cable_features.c \
   $F/main/cable_features.c "$IDF_PATH/components/json/cJSON/cJSON.c" && "$OUT/test_cable_features"
python3 $F/test/test_cable_needs.py && python3 $F/test/test_cable_outbound.py
```

- [ ] **Step 3:** as the Interfaces say.
- [ ] **Step 4:** the Step 2 commands, and `python3 $F/test/test_cable_identity.py`, `python3 $F/test/test_cable_session.py`,
  `python3 $F/test/test_cable_json_parse.py`, `python3 $F/test/test_touch_ui.py` → PASS.
- [ ] **Step 5:** commit.

---

### Task T14: the notice page's new layout; the row's age goes (`ui_habitat.c`)

**Red test:** `test_touch_ui.py`'s rewritten `needs_page_checks` (below). **Depends on:** T11, T12, T17. **Effort:** high.
**Files:** Modify `devices/harness-device/firmware/main/ui/habitat/ui_habitat.c:75,280-281,1380,2086-2140,2185-2210,
2236-2306`; `.../needs.h:21,79` and `.../needs.c:53,237-243` (`age_s`, `received_ms`, `ht_needs_age` go, Q7);
`.../cable_client.c:1186-1207` (`handle_needs` keeps its check that `ageS` is a number 0..86,400 and drops a row that
fails it, as #4711 does, but no longer stores it); Test `.../test/test_touch_ui.py` (`needs_page_holds` `:1401`,
`needs_page_checks` `:1441-1570`, `needs_card`, the function lists `:284-291`, and T17's timing pass, kept compiling),
`.../test/test_needs.c` (`:75-92`, `:637-649`: the age's cases go, the rest of those cases stay),
`.../test/test_cable_needs.py` (`:145`, `:181`: a row with a good `ageS` is filed, one with a bad `ageS` is dropped,
with no `age_s` read), and `.../test/test_voice_ui.py`, `.../test/test_draft_ui.py` where their extracted functions or the
`Voice` pill change.
**Test command:** Step 4's.

**Interfaces — Consumes:** `ht_lv_lines`, `ht_clip`, `ht_fade` (T11); `ht_need_t.scroll`, `ht_needs_scroll_end`,
`HT_NEEDS_TEXT_LINES` (T12). **Produces:** `needs_page` drawing a page at its row's scroll from a text and its lines
(T15 hands it a slot's; here always the row's line, laid out by `ht_lv_lines` each frame, as today's page lays out its
line each frame); `inbox_arrows(f, c, y, h, action)` (the inbox keeps 110, 270; the needs page 94, 258).

What the page draws, in run order: ✕ (2); three pages (9 each: the mark or dot, the name or N2's line, 7 line runs);
the middle page's two fades (or empty runs); the arrows (2); the pills (4); the count (1) = 38. A page's line *i* is at
`css_line(Inter 30, 30, 94 + i * 43 - scroll, 43)`, centred on its `cx`, clipped to 90..348; the seventh run is empty at
rest. Each line is copied into its run whole letter by letter (the run holds 127 B); `inbox_block` takes the same copy,
which fixes today's cut letter there (`:2132-2134`) with no other change to the bell's list. The name is fitted to
`focus_chord(54, 32)` less the mark and its gap; N2's line to the whole chord. Fades follow the middle page, full glass
width, **at the clip's edges** (Q2): the top one `ht_fade(f, 0, 90, HT_WIDTH, 28, true)` when its scroll > 1, the bottom
one `ht_fade(f, 0, 320, HT_WIDTH, 28, false)` when `end - scroll > 1`. Gone: the machine · age row,
`inbox_block_t.said` and `.lift`, `HT_NEEDS_LINES`, the page's minute timer (`render_needs` `s.timer_at` `:2302-2305`,
the `NEEDS` term at `:1380` and its comment at `:280-281`), `ht_needs_age`, `ht_need_t.age_s` and `.received_ms`. The
pill reads `Reply` (`Again` as today).

- [ ] **Step 1: Write the failing tests** in `test_touch_ui.py` (rewrite `needs_page_checks`; keep its portraits'
  names): `'the page: ✕, the name under it, six lines from 94, Reply'` (the name run at `css_line(Inter 25, 24, 54, 32)`,
  its mark before it; nothing reads `Studio Mac` or `just now`; line *k* at `94 + k*43`'s `css_line`, each run's clip
  90..348; `Reply`/`Clarify` at 97 and 241; the text target `(60, 94, 346, 258)`; `1/5` at 416); `'a short notice starts
  at 94'` (N7); `'the name fits the chord at its row'` (a 39-letter name's run inside `focus_chord(54, 32)`);
  `"N2: the daemon's line stands in the name row"` (Inter 20, `#eaeaf0`, fitted to the chord; gone when the page is left
  or at the next press, as the existing checks say of the machine row); `'no timer on the page'` (`s.timer_at` stays 0);
  `'fades: none for six lines or fewer; the bottom one at 0; both in the middle; the top one at the end'` (set
  `needs.row[i].scroll` directly; the top fade's box is `(0, 90, 466, 28)`, the bottom one's `(0, 320, 466, 28)`);
  `'38 runs at the worst case'` (three pages of 7 lines, N2's line, both fades, two pills, the count, both arrows:
  `scene.count == 38 <= HT_RUNS`; `needs_page_holds` bounds 38, `s.hit_count <= 24`); `'whole letters in every run'`
  (Review Focus 4: a row text of `"ệ"`-like three-byte letters whose line passes 127 B → every run's text decodes as
  whole UTF-8, on the notice page and in the bell's list); `'offline, the text is #8a8a99'`; `'the bell's list draws as
  before'` (its existing checks, unchanged).
- [ ] **Step 2:** `python3 devices/harness-device/firmware/test/test_touch_ui.py` → FAIL. Commit the red test.
- [ ] **Step 3:** as described above; add each new static function the page calls to the harness's function lists. The
  age's removal has no red test of its own (nothing reads the fields once the page draws no age); `test_needs.c` and
  `test_cable_needs.py` lose their reads of `age_s`/`received_ms` in this commit, and `test_cable_needs.py`'s `ageS`
  cases still pass (Q7).
- [ ] **Step 4:** `F=devices/harness-device/firmware; python3 $F/test/test_touch_ui.py && python3 $F/test/test_voice_ui.py && python3 $F/test/test_draft_ui.py && python3 $F/test/test_question_ui.py && IDF_PATH=$HOME/esp/esp-idf-5.5.4 python3 $F/test/test_cable_needs.py`,
  and T12's `test_needs` commands → PASS; the timing pass still prints its line.
- [ ] **Step 5:** commit.

---

### Task T15: the whole texts on the dial (`ui_habitat.c`)

**Red test:** `test_touch_ui.py` (below). **Depends on:** T13, T14. **Effort:** xhigh (state across the reader task and
the display lock, retries).
**Files:** Modify `devices/harness-device/firmware/main/ui/habitat/ui_habitat.c` (the action enum `:139`, `needs_closed`
`:513`, `needs_enter` `:521`, `needs_return` `:828`, `needs_follow` `:904`, `surface_tick` `:1336`, `needs_page`, the
worker `:3273`, `habitat_next_wake_ms` `:3800`, `ui_needs_replace` `:4725`, `ui_needs_forget` `:4773`, a new
`ui_needs_text`); Test `.../test/test_touch_ui.py`, and `.../test/test_voice_ui.py` if its extracted `ui_needs_replace`
then calls a new function.
**Test command:** `F=devices/harness-device/firmware; python3 $F/test/test_touch_ui.py && python3 $F/test/test_voice_ui.py && python3 $F/test/test_draft_ui.py`.

**Interfaces — Consumes:** the slot API (T12), `cable_client_needs_text`, `CABLE_FEATURE_NEEDS_TEXT`,
`ui_needs_text`'s declaration (T13), `needs_page` (T14). **Produces:** `static EXT_RAM_BSS_ATTR ht_need_texts_t
need_texts;` `static void needs_texts_sync(void);` `A_NEED_TEXT` (its `text` the id; the worker calls
`cable_client_needs_text`); `void ui_needs_text(const char *id, const char *text)`.

`needs_texts_sync` runs only with `CABLE_FEATURE_NEEDS_TEXT`, and passes `shown = needs_here()` (Q3: the page is up or
under its own Reply recording, draft or message, so the slots are kept there). It runs on every `needs` frame
(`ui_needs_replace`), every answer (`ui_needs_text`) and every page change: `needs_follow` when the index moved,
`needs_enter` (the screen opens: asked again), `needs_return` (the page back after its own screen; the page may be the
next row's). Each id it returns is queued as `A_NEED_TEXT` (an ask that cannot be queued waits for its retry).
`needs_closed`, past its `needs_here()` return (the screen closed: ✕, set aside, anything that took it off),
calls `ht_need_texts_forget`. `surface_tick` queues `ht_need_texts_tick`'s ids; `habitat_next_wake_ms` wakes at
`ht_need_texts_due`. `ui_needs_text` (display lock): the text cleaned as a row's (`recap_preview`, `:4744`) into
`ht_need_texts_land`; a landed slot's lines are laid out there, once, by
`ht_lv_lines(&ht_lv_inter_30.base, text, 340, slot->line, HT_NEEDS_TEXT_LINES)`; then sync, and `change()` when its id
is a page on the glass. `ui_needs_forget` also forgets the slots. `needs_page` draws a held slot's text and lines, else
the row's line.

- [ ] **Step 1: Write the failing tests** in `test_touch_ui.py`: `"asks the page's and the next card's whole text, only
  on a dial whose daemon says needsText"` (queued `A_NEED_TEXT` ids; none for a wait or a pane; none without the
  feature: the #4710 daemon case, which draws the line); `'draws the whole text once it lands, the line until then'`;
  `'lays a text out as it lands'` (the slot's `lines` before any frame); `'one ask in flight, once more after 1 s, then
  none until the next page change, frame or replug'`; `'a swipe back shows its line until its answer'`; `'an answer for
  an id no slot holds is dropped'`; `'a text that needs more than 48 lines draws 48'`; `'a replug, or a welcome without
  needsText, leaves no ask and no slot'` (Review Focus 3: `ui_needs_forget` mid-retry, then `surface_tick` past 1 s →
  nothing queued); `'a text that lands on a scrolled page keeps its scroll'`; `"the page's own Reply recording, its
  draft and a message over the page keep both texts: back on the page, the whole text is drawn with no new ask"` (Q3);
  `'✕, or setting the page aside, frees both slots; the screen opened again asks again'` (Q3: after ✕ both slots are
  free; `ui_notif_open` queues the asks anew).
- [ ] **Step 2:** `python3 devices/harness-device/firmware/test/test_touch_ui.py` → FAIL. Commit the red test.
- [ ] **Step 3:** as described above.
- [ ] **Step 4:** the test command → PASS.
- [ ] **Step 5:** commit.

---

### Task T16: the vertical drag scrolls (`ui_habitat.c`)

**Red test:** `test_touch_ui.py` (below). **Depends on:** T14, T15. **Effort:** high.
**Files:** Modify `devices/harness-device/firmware/main/ui/habitat/ui_habitat.c` (the touch-down hit `:3478-3497`, the
move `:3529-3530`, `needs_follow` `:904-916`, `needs_closed` `:513`, the session state `:205-220`); Test
`.../test/test_touch_ui.py` (the cases below, and a scroll case in T17's timing pass). `touch_habitat.c` (the touch
driver) does not change: the drag needs nothing of it.
**Test command:** `F=devices/harness-device/firmware; python3 $F/test/test_touch_ui.py && python3 $F/test/test_touch_driver.py`, and T12's `test_needs` commands.

**Interfaces — Consumes:** `ht_needs_scroll`, `ht_needs_settled`, `ht_needs_scroll_end`, `ht_needs_scroll_reset` (T12);
the page's lines (T14, T15). **Produces:** in `s`, `int needs_scroll_from` (the page's drawn scroll as the contact began
on the text target).

On NEEDS with `needs_carousel.touching`: axis 2 moves the carousel as today; axis 1 calls
`ht_needs_scroll(&needs, s.needs_scroll_from, (s.start_y - y) * (scroll_reversed ? -1 : 1), lines)` and `change()`.
The release path stays (a contact that moved is never a tap, `ht_gesture_end`). `needs_follow`'s at-rest branch calls
`ht_needs_settled`. `needs_closed`, past its `needs_here()` return, calls `ht_needs_scroll_reset` (Q4: ✕ or set aside
→ 0; under its own Reply recording, draft or message `needs_here()` holds, so the place is kept). The page marks seen at
the contact's end as today (`:3562`): no new code for C7.

- [ ] **Step 1: Write the failing tests** in `test_touch_ui.py`: `'a vertical drag on the text scrolls it 1:1 from where
  the contact began'` (233,300 → 233,200 on a 20-line text: scroll 100; past the end 602; above the top 0; no agent
  opened); `'the reversed setting turns it round'`; `'a text that fits does not move'`; `'a horizontal drag turns the
  page, the scrolled page slides at its own scroll, and at rest the page left is 0'`; `'a drag that goes and comes back
  keeps the place'`; `'a tap on the text still opens the app'`; `'a drag that begins on a pill, on ✕ or at the bottom
  edge does what it does today'` (the bottom-edge swipe sets the page aside); `'a scroll marks the page seen'` (C7);
  `'a contact in the dead time scrolls nothing'` (P2); `'a frame that moves the row mid-drag keeps its scroll with its
  id, and one that removes it scrolls nothing else'` (Review Focus 1); `'a whole text landing mid-drag: the drag goes on
  from where it began, to the new end'` (Review Focus 2); `'a scrolled page closed with ✕, or set aside, opens again at
  0'` (Q4); `"a scrolled page back from its own Reply recording, or from a message over it, keeps its place"` (Q4).
- [ ] **Step 2:** `python3 devices/harness-device/firmware/test/test_touch_ui.py` → FAIL. Commit the red test.
- [ ] **Step 3:** as described above; T17's timing pass gains its scroll case (below).
- [ ] **Step 4:** the test command → PASS, and the timing pass prints both lines.
- [ ] **Step 5:** commit.

---

### Task T17: the needs page's draw time, timed (`test_touch_ui.py`)

**Red test:** none (test code that prints and asserts nothing; no product code changes): one commit. **Depends on:** T0.
**Effort:** medium.
**Files:** Modify `devices/harness-device/firmware/test/test_touch_ui.py` only (a new C function `needs_timing` in its
`code` and its call in `main` after `needs_page_checks`).
**Test command:** `python3 devices/harness-device/firmware/test/test_touch_ui.py` → PASS, with the timing line printed.

Q1: rule 4's numbers (rendering is a hot path), with no dial. The pass times what the dial does each frame, as
`tab_frame_checks` (`:1902-1925`) does it: `scene_take()`, `ht_damage(&previous, &scene, &damage)`, `ht_raster` of each
damage rect into a 466 × 466 buffer; `clock_gettime(CLOCK_MONOTONIC)` around those three (the file already defines
`_POSIX_C_SOURCE=200809L`). It prints, never fails.

- **slide** (this task): `needs_show` of 5 cards with today's 239-byte line on each (`needs_card()`'s text grown to the
  line's limit), then `needs_carousel.position` from page 0's to page 1's in 17 px steps, 10 times over → one line
  `needs page: slide <median> us a frame, <max> us max, <n> frames`.
- **scroll** (added by T16, same function): the middle page holding a 20-line whole text, its `scroll` from 0 to 602 in
  7 px steps and back, 10 times over → `needs page: scroll <median> us a frame, <max> us max, <n> frames`.

The numbers are relative: the harness builds at `-O1` with UBSan, so before and after are only compared on the same
machine with the same flags.

- [ ] **Step 1:** write `needs_timing` as above and call it from `main`.
- [ ] **Step 2:** the test command on this task's head (T0's merge: #4711's page, unchanged) → PASS; copy the printed
  `slide` line into the task's report as the **before** number for the pull request.
- [ ] **Step 3:** commit.

---

## Verification

Run on the final head, after the devcrew review. Heavy items (each marked **PM turn**) need the PM's machine turn: no
other dial eval, e2e or big suite on the Mac at the same time. Nothing here flashes, uses `esptool` or a serial port,
reaches a production backend, or uses a real person's account or secret.

1. **The CLI end to end** (`cli/e2e/dialNeeds.e2e.ts`, T10's case with the file's others). Isolated by the e2e harness:
   `IsolatedDaemon` (a throwaway home and data folder, a private tmux server, never port 18473), the in-memory
   `FakeBackend`, fake engines and `FakeDial`. On GitHub: PR CI's `linux-e2e` runs this modified file by itself, and
   `windows-e2e` (x64) runs for `cli/src/devices/` and `cli/src/cable/`; nothing to start by hand. On macOS, **PM turn**:
   `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/dialNeeds.e2e.ts e2e/deviceNotify.e2e.ts` (the second
   because `notify` now sends `full` and the listener's cap changed; PR CI does not select it). A person sees nothing:
   the cases pass.
2. **The CLI's local gate**, **PM turn**: `python3 scripts/local-checks.py --run` from a clean tree at the final commit.
   It selects `cli-core` (`npm run test:core`, 100 % per file over `src/services/`, which holds `devicesListener.ts`);
   paste its output into the pull request. `npm run typecheck` and the touched spec files also run on PR CI on Linux,
   macOS and Windows.
3. **The dial skill eval's token-free suites**, **PM turn**, because T1, T4 and T8 change files the eval loads:
   `cd cli && npx vitest run --config evals/dial-skill/vitest.config.ts`. Never `vitest.real.config.ts`; no run with a
   real Claude Code or Codex. A failure T4's or T8's pin step did not cover stops and goes to the PM (Q6); nothing under
   the eval is changed here.
4. **The firmware's local gate**: `IDF_PATH=$HOME/esp/esp-idf-5.5.4 make device-test` on macOS (the C tests,
   `test_needs.c`, `test_terminal.c`, `test_cable_features.c` among them, run only here: PR CI's `firmware-checks` runs
   the `test_*.py` contracts on Linux with the SDK's cJSON, not `run.sh`'s C tests); record it in the pull request. Ask
   the PM first if a dial eval or e2e runs on the Mac.
5. **The numbers** (rule 4: rendering is a hot path; Q1): `python3 devices/harness-device/firmware/test/test_touch_ui.py`
   on the final head prints `needs page: slide …` and `needs page: scroll …`; the pull request records T17's **before**
   (`slide`, #4711's page) beside these **after** lines, from the same machine. No dial needed.
6. **The round firmware image**, **PM turn**: `cd devices/harness-device/firmware && idf.py set-target esp32s3 && idf.py
   build`, then `idf.py size`: it links (`ui_needs_text` is defined), fits its partition, and PSRAM BSS grows by about
   2.7 KB (two slots and their lines). Build only: no flash.
7. **On a dial — held for the PM; it needs the PM himself (his hands, his dial, his eye).** A dev build of this branch's
   round firmware flashed by the PM (per the dev-flash version rule), against this branch's daemon; the notices rung by
   the PM. He should see: a 480-letter notice read to its end (the bottom fade at the start, both in the middle, the top
   one at the end; the name never moves); a short notice (six lines or fewer, no fade, its text right under the name at
   y 94); pages turned both ways (a scrolled page slides at its own scroll; the page left starts at its top again); a
   scrolled page closed with ✕ and opened again starts at its top; a tap on the text opens the agent's app; ✕ closes;
   the swipe up from the bottom edge sets the page aside; `Reply` and `Clarify` where today's pills are. Then a #4711
   dial against this daemon: today's page, four lines and `…`. Reply's recording is left to the e2e case (its words go
   through the backend; the e2e's is the fake one).

No new workflow, not even a temporary one. **Proposal**, for the final report only (not made in this branch): PR CI's
`firmware-checks` also runs `bash devices/harness-device/firmware/test/run.sh`, so the firmware's C host tests
(`test_needs.c`, `test_terminal.c`, `test_cable_features.c` and the rest) stop being local-only.
