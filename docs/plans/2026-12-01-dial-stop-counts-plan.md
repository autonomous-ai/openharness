# The plugin's Stop report, counted. Implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 implements this plan, one agent, tasks 1 to 5 in order: a red commit
> (the failing tests alone), then the code commit; tasks 4 and 5 are one commit each. Steps use checkbox (`- [ ]`) syntax.

**Goal:** each Stop report the devices take is counted, by engine: that one was heard, how many, how many ask, and how many
of those had run `harness device notify`.

**Architecture:** `nudged` (`cli/src/services/devices.ts`) tells one new usage call, `stopHeard` (`cli/src/cable/dialUsage.ts`),
which keeps no state. The names join the contract's device list, from which the file, the flags, the gateway's report, the
backend's route and the review's read are built. The review shows three rows an engine.

**Tech Stack:** TypeScript (CLI, backend), Vitest with fake timers, Fastify, MongoDB.

**Spec:** [2026-12-01-dial-stop-counts-design.md](2026-12-01-dial-stop-counts-design.md), never edited. Line numbers are on
`593c712f59`. The model is #4697 (`git show 98d2ada445`).

| Task | Depends on | Effort |
| --- | --- | --- |
| 1. The eight names | none | medium |
| 2. The counts and the wiring | 1 | high |
| 3. The review | 1 | medium |
| 4. The docs | none | medium |
| 5. The end-to-end file | 2 | medium |

The longest chain is three (1, 2, 5). No two tasks share a file.

## Global Constraints

- One pull request. The core, the hook, the message, the protocol, the plugin, the skill and the firmware do not change; nor
  does the second look's answer, tally line or timing. `codex exec` is out.
- Eight names, for `<e>` in `claude`, `codex`: `dial_stop_<e>_installation_days`, `dial_stop_<e>`, `dial_stop_<e>_ask`,
  `dial_stop_<e>_ask_rang`.
- `_ask` less `_ask_rang` is never called "needed the person and did not ring", in code, tests or docs.
- Names and numbers only: no id, line, session, folder or path in a name, a log line or an error. No new log line or setting.
- `test:core` holds `services/devices.ts` at 100% lines, branches, functions.
- Never run real `codex` or `claude`, or an end-to-end daemon; never open `~/.codex`, `~/.claude`, `~/.harness`, a keychain or a
  session log; write only in this worktree and the session scratchpad; no kill by name pattern, no CPU-hog loop, no GitHub
  workflow by hand, no mutation campaign.
- Run only the commands below: suites run on the pull request. This worktree has no `node_modules`: `npm ci` once in `cli` and
  once in `backend` (Node 22.15 or later).
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. The ring that follows a yes, and the continuation's own stop: neither is an ask, nor an ask that rang. (task 2)
2. An agent that runs `notify` twice before its stop: one `_ask_rang`. (task 2)
3. One agent rings and another asks: the asker has not rung. (task 2)
4. Every stop of a computer whose dial is unplugged counts as with one. (task 2)
5. Asks that reached the backend in a report whose flag did not (64 names a report): the engine has no row. (task 3)

---

### Task 1: the eight names

**Effort:** medium. **Depends on:** nothing.

**Files:**
- Modify: `cli/src/lib/dialUsageContract.ts` (after line 113's second look), `backend/src/types/dialUsage.ts` (its copy, by `cp`)
- Test: `cli/src/lib/dialUsageContract.spec.ts`, `cli/src/cable/dialUsageFile.spec.ts`, `backend/src/routes/productUsage.test.ts`

**Interfaces, produced:** the eight names in `DIAL_DEVICE_METRICS`, so in `DialFileMetric` and `DialUsageMetric`.

- [ ] **Step 1: the failing tests.**
  - Contract, beside the second look's (line 99): `names the stops heard: eight names, two of them computer flags`. The eight are
    written out, not built from the contract's lists. `DIAL_DEVICE_METRICS` filtered by `/^dial_stop_/`, sorted, equals them;
    `DIAL_FLAG_METRICS` filtered the same equals the two `_installation_days`; each is in `DIAL_USAGE_METRICS`.
  - `dialUsageFile.spec.ts`, after line 127's: `a stop's flag stays 1; its counts stop at DIAL_USAGE_MAX_COUNT`:
    `dial_stop_codex_installation_days` added twice, and `dial_stop_codex`, `_ask`, `_ask_rang` each added
    `DIAL_USAGE_MAX_COUNT - 1` then 5: the file's day is the flag at 1 and the three at `DIAL_USAGE_MAX_COUNT`.
  - `productUsage.test.ts`, beside the second look's (line 486): `takes the stops heard` with the eight at 1: 200, and ingested
    once, whole (`{ ...good, context: cli, counters }`).

- [ ] **Step 2: run, red.** `cd cli && npx vitest run src/lib/dialUsageContract.spec.ts src/cable/dialUsageFile.spec.ts`;
  `cd backend && npm test -- src/routes/productUsage.test.ts`. The three new tests fail, the rest pass. Commit the tests alone:
  `Stops heard: failing tests for the names`.

- [ ] **Step 3: the code.** The spec's block ("Names") as it is, after the second look's; then
  `cp cli/src/lib/dialUsageContract.ts backend/src/types/dialUsage.ts`.

- [ ] **Step 4: run, green.** Step 2's, and `cd backend && npm test -- src/types/dialUsage.test.ts`. Commit: `Stops heard: the names`.

### Task 2: the counts and the wiring

**Effort:** high. **Depends on:** 1.

**Files:**
- Modify: `cli/src/cable/dialUsage.ts`, `cli/src/services/devices.ts` (`nudged`, 2260-2278)
- Test: `cli/src/cable/dialUsage.spec.ts`, `cli/src/services/devices.spec.ts`

**Interfaces, consumed:** task 1's names. **Produced:**

```ts
// DialUsage, before nudgeYes: each adds the engine's flag and stop, an ask its `_ask`, an ask that rang its `_ask_rang`.
// No state, no `attaches` gate.
/** A stop of that engine's agent the devices were told of, whatever they answered. [rang]: its agent ran `harness device
 *  notify` in this turn, read before the answer; it counts for an ask alone. */
stopHeard(engine: DialSkillEngine, ask: boolean, rang: boolean): void
```

- [ ] **Step 1: the failing test, `dialUsage.spec.ts`**, beside line 1587's: `counts each stop heard by engine, its ask and its
  ring, with no dial attached`. `added` in order after `('claude', false, false)`, `('claude', true, false)`,
  `('codex', true, true)`, `('codex', false, true)`:

  ```ts
  ['dial_stop_claude_installation_days', 'dial_stop_claude',
    'dial_stop_claude_installation_days', 'dial_stop_claude', 'dial_stop_claude_ask',
    'dial_stop_codex_installation_days', 'dial_stop_codex', 'dial_stop_codex_ask', 'dial_stop_codex_ask_rang',
    'dial_stop_codex_installation_days', 'dial_stop_codex']
  ```
  A flag is added at each stop; the sink holds it at 1 a day. `vi.getTimerCount()` is 0.

- [ ] **Step 2: the failing tests, `devices.spec.ts`**: a `describe('the stops heard')` at the end of `the second look's counts`
  (18740-18890), inside it, on its rig: its fake timers, `nudge`, `outsideNotice`, `heldYes`, `LINE`, `LATER`. Its own helper
  `stops(port)`: `counted(port)` filtered to `dial_stop_`, the prefix cut; before it returns it expects each engine's `_ask_rang`
  (absent is 0) at most its `_ask`, so every test holds that. Every test expects the whole of it (`toEqual`), and each nudge's
  answer as today. Short names in the tables: `F` the claude flag at 1, `S n` its `claude`, `A n` its `claude_ask`, `R n` its
  `claude_ask_rang`.

  `it.each` of the answer words, `counts one stop: %s`. Each also expects its last word's line in `logs` once:

  | Word | Setup, then the report | Answer | Counts |
  | --- | --- | --- | --- |
  | `no ask` | `sess-9`, `ask: false` | false | F, S 1 |
  | `yes` | `sess-9` | true | F, S 1, A 1 |
  | `no dial` | `seen.cable.connected = false`; `sess-9` | false | F, S 1, A 1 |
  | `notice` | `sess-2` rang `LINE`; `sess-2` | false | F, S 1, A 1, R 1 |
  | `present` | the person with `sess-1` (18773-18776); `sess-1` | false | F, S 1, A 1 |
  | `nudged` | `sess-9` twice | true, false | F, S 2, A 2 |

  `it.each` of the ring, `an ask's ring: %s`. Each notice's own answer is asserted too:

  | Case | Counts |
  | --- | --- |
  | a session no list holds (`sess-9`) rang, asks | F, S 1, A 1, R 1 |
  | it ran `notify` twice (`SHOWN`, then `limited`), asks once | F, S 1, A 1, R 1 |
  | its notice answered `limited` alone in this turn: `LINE` shown, the person's prompt, `LATER` within the minute `limited`, asks | F, S 1, A 1, R 1 |
  | its notice answered `no dial`, asks with no dial | F, S 1, A 1, R 1 |
  | its notice held quiet (the person with `sess-1`), asks | F, S 1, A 1, R 1 |
  | a proceeding notice (`Proceeding · Ship it · Doing: the tests`), asks | F, S 1, A 1, R 1 |
  | `sess-1` rang; its stop and its grace; a relayed `turn-start`; asks | F, S 1, A 1, R 1 |
  | `sess-1` rang; the person's `turn-start`; asks | F, S 1, A 1 |
  | a pane's: first card (`processing`), `s-h1` rang, `done`, first card of the next turn; asks | F, S 1, A 1 |
  | a pane's: first card, `s-h1` rang, asks | F, S 1, A 1, R 1 |
  | it rang; a stop that does not ask | F, S 1 |
  | `sess-2` rang, `sess-9` asks | F, S 1, A 1 |
  | a notice naming no session (`{ text, engine: 'claude', folder: 'api' }`), `sess-9` asks | F, S 1, A 1 |
  | `heldYes` (its earlier turn's report, then the yes), its notice rung after, the continuation's stop reports `ask: false` | F, S 3, A 1 |

  And single tests:
  - `Codex counts under its own names`: `thr-1`, engine `codex`, rang, asks, then a stop that does not ask: `codex` flag 1,
    stop 2, ask 1, rang 1, no claude name.
  - `a refused message counts nothing`: `ask: 'yes'`, engine `opencode`, and an empty session id are each `REFUSED` by the handler,
    then one good `ask: false`: F, S 1 (the good one, so the file is written).
  - `a count that fails changes no answer`: `withNotices({ faults: ['fleet', 'dialUsage'] })`: `ask: false` is no, `sess-9` yes, again no,
    and `sess-2` that rang no.
  - `the file holds names and numbers only`: after a notice and an ask of `sess-1` and of `s-h1`, it has none of `sess-1`, `s-h1`, `ID`,
    `VPN`, `notify`.

- [ ] **Step 3: run, red.** `cd cli && npx vitest run src/cable/dialUsage.spec.ts` and
  `npx vitest run src/services/devices.spec.ts -t "the stops heard"`. All new tests fail but `a count that fails changes no answer`,
  which guards the answer through the change. Commit the specs alone: `Stops heard: failing tests for the counts`.

- [ ] **Step 4: the numbers before** (the red commit's `nudged` has no count). Two temporary tests, never committed, on the specs'
  throwaway data folders. Add them by Edit, save `git diff > "<scratchpad>/stop-measure.patch"`, run, then `git apply -R` that patch
  (`git status --short` then shows nothing):
  - `MEASURE nudged`, at the end of the outer `the dial's usage counts` describe (real timers): `withNotices()`, 500 reports of `sess-9`
    to warm up, then 11 rounds of 1,000, `ask` alternating, each round timed by `process.hrtime.bigint()`; print the median and the
    slowest round in µs a report. Run by `-t "MEASURE nudged"`.
  - `MEASURE writes`, in `dialUsageFile.spec.ts`: 320 stops in 20 s (16 a second, the listener's most), stepping its fake clock, each
    stop adding nothing (today), then the four names (all asks that rang); each beside no other count, and beside one
    `dial_open_ok` a second; on an empty file and on one whose 35 days hold the names a busy computer has (40 names, two digits).
    Print `writesTo(file)`, the file's bytes, and the median and slowest write in ms, timed around the step that writes. Run by
    `-t "MEASURE writes"`.

- [ ] **Step 5: `dialUsage.ts`**: `stopHeard`, by the interface above.

- [ ] **Step 6: `devices.ts`, `nudged` alone.** No-ask branch: after its `nudgeTally` line,
  `count((usage) => usage.stopHeard(engine, false, false))`. Ask branch: `const rang = rangThisTurn.has(agentId)` right after
  `callerOf`, which the answer's `notice` condition reads in place of its own `has`, and after its `nudgeTally` line
  `count((usage) => usage.stopHeard(engine, true, rang))`. No other line moves; one comment says what is counted and that it
  changes no answer.

- [ ] **Step 7: run, green.** Step 3's two, then `npx vitest run src/services/devices.spec.ts -t "second look"` and
  `npm run typecheck`. Commit: `Stops heard: each report is counted`.

- [ ] **Step 8: the numbers after**: `git apply` the patch, run its `MEASURE nudged` and `MEASURE writes`, `git apply -R`, and report both
  runs for the pull request as a before/after table. Beside another count the writes must be equal (they share one, at most once in
  5 s); alone they are at most one in 5 s.

### Task 3: the review

**Effort:** medium. **Depends on:** 1.

**Files:**
- Modify: `backend/src/analytics/dailyDialReview.ts` ("Dial skill", the second look's `flatMap`; `limits`)
- Test: `backend/src/analytics/dailyDialReview.test.ts`, `backend/integration/dialUsageReview.test.ts`

**Interfaces, consumed:** task 1's names, `DIAL_SKILL_ENGINES`, the existing `line`, `computerDays`, `sum`.

The rows, in `DIAL_SKILL_ENGINES` order, each engine's three before its two second look rows, all three against
`computerDays('dial_stop_<e>_installation_days')`; an engine whose flag is 0 in every column has none:

```
<e>: stops heard (computer-days; stops)
<e>: stops that ask (computer-days; stops)
<e>: stops that ask, rang in that turn (computer-days; stops)
```

The limit, one sentence, right before the second look's (which stays last):

> Stops heard: no flag does not tell a Stop hook that is not trusted from a day with no turn, and stops that ask with no ring before them include those with the person at that agent and those with no dial attached.

- [ ] **Step 1: the failing tests, unit**, beside the second look's (301):
  - `shows the stops heard per engine, before its second look`: 6 computers with claude's flag, stop 40, ask 9, rang 4; 7 with codex's,
    stop 12; claude's skill 6 and yes 3; quiet rows as at 302. The names from the roused row on are roused, claude's three, claude's
    two second look rows, codex's three. Claude's are 6 computers with 40, 9, 4; codex's are 7 with 12, 0, 0. A second look with no
    stop keeps its rows (302 does already); a stop with no yes shows no second look row (codex's here).
  - `hides the stops heard under five computers, by the largest day`: 4 computers on each of 28 days, 40 stops a day: every column of
    all three rows is `<5`, computers and stops.
  - `an engine with stops and no flag has no row`: `dial_stop_codex: 9` and `dial_stop_codex_ask: 3` alone: no row starts with `codex: stops`.
  - `keeps the team's stops heard apart`: `staff:` and `testing:` flags and stops are in the team's rows alone.
  - `states the stops heard's limit`: `limits.at(-2)` is the sentence above. `DIAL_REVIEW_METRICS` has the eight, bare, `staff:`, `testing:`.

- [ ] **Step 2: the failing test, integration**: the report's counters gain
  `dial_stop_claude_installation_days: 1, dial_stop_claude: 4, dial_stop_claude_ask: 2, dial_stop_claude_ask_rang: 1` and
  `dial_stop_codex_installation_days: 1, dial_stop_codex: 3, dial_stop_codex_ask: 2, dial_stop_codex_ask_rang: 1`. By `skill(…)`, outside the
  team: claude 5 computers with 20, 10, 5; codex 5 with 15, 10, 5; the team `<5` for both columns. The file's plan assertions (two
  reads, `IXSCAN`, examined equals returned) then cover the longer `$in`. It runs on the pull request only.

- [ ] **Step 3: run, red.** `cd backend && npm test -- src/analytics/dailyDialReview.test.ts`. The new tests fail (the
  `DIAL_REVIEW_METRICS` assertion passes since task 1). Commit the two test files alone: `Stops heard: failing tests for the review`.

- [ ] **Step 4: the code**, then step 3's, green, and `npm run typecheck` in `backend`. Commit: `Stops heard: the review`.

### Task 4: the docs

**Effort:** medium. **Depends on:** nothing. No behavior, so no failing test; one commit.

**Files:**
- Modify: `docs/product-measurement.md`, `cli/AGENTS.md`

- [ ] **Step 1: `docs/product-measurement.md`**, one row right before `Does the second look ring?` (line 157). Question: `Does the
  plugin's Stop hook report?`. Signal: `dial_stop_<claude\|codex>_installation_days`, `dial_stop_<claude\|codex>`,
  `dial_stop_<claude\|codex>_ask`, `dial_stop_<claude\|codex>_ask_rang`. Interpretation: first what each of the four counts (the spec's
  "Names"), then **every bullet of the spec's "What the counts mean", in its order and its own wording, none left out or
  shortened**, as one cell (no line break, every `|` escaped). Check each off against the spec:
  - the flag proves; no flag proves nothing, every reason, "not trusted" or "no turn", and the nearest denominator and why its share
    reads low;
  - a stop is a report, not a turn; an ask is a question mark in the last 400 characters;
  - rang is that the agent ran the command, whatever came of it, and a notice that names no session is no agent's; `_ask_rang` reads
    high, each case; reads low, each case; before the second look, never added to `dial_nudge_*`;
  - a question mark is not a need, and what `_ask` less `_ask_rang` holds: "ended on a question and had not run notify";
  - Codex is not compared with Claude Code; how it is read first, near 0, under about 70 %, the control;
  - who started the turn; headless by each engine's own sign; what is lost.

- [ ] **Step 2: `cli/AGENTS.md`**, the `devices` row's `nudge` sentence: after `answered within 300 ms,` add `each one taken counted by its
  engine, and for an ask whether its agent ran notify in that turn (`cable/dialUsage.ts` `stopHeard`),`. Nothing else in the file.

- [ ] **Step 3:** `git diff --stat` names the two files, 1 line each (+1; +1 −1). Commit: `Stops heard: the docs`.

### Task 5: the end-to-end file

**Effort:** medium. **Depends on:** 2. One commit: it needs the daemon, so its first run is the pull request's. **Never on this Mac.**

**Files:**
- Modify: `cli/e2e/dialUsage.e2e.ts`

The fake engine runs the hooks of `settings.json` and `hooks.json` alone, never the plugin's, in every session of this case (the
Harness agent and the four outside ones). So the stops heard are the three `report(…)` calls of `look`: false, true, false. One refused
as 429 never reaches `nudged`, and is sent again. The one ask comes before `look` rings (its `notify` follows the yes), so nothing
rang before it.

- [ ] **Step 1: the edits.**
  - `skill` gains `dial_stop_claude_installation_days: 1, dial_stop_claude: 3, dial_stop_claude_ask: 1`.
  - After the retired names' assertion:
    `expect(named.filter((metric) => metric.startsWith('dial_stop_') && !(metric in skill))).toEqual([])` (no `_ask_rang`, no codex name,
    in the reports or the file), and its comment says so.
  - The header's fourth-session paragraph gains: each of its three reports is counted, one an ask, none rung before it
    (docs/plans/2026-12-01-dial-stop-counts-design.md).

- [ ] **Step 2:** `git diff` shows those three places alone. Commit: `Stops heard: counted end to end`.

---

## Verification

Final head, after the review. No machine check by hand: nothing here needs a person's login, eye, dial, or production.

1. **The pull request's own CI**, as `scripts/ci-plan.py` `select` plans these paths: `cli` (typecheck, four test shards), `backend`
   (`backend-desk`, and `backend-integration`, four shards), `companions`, `pty`, `firmware`, `cross-read-scan`, `process-checks`,
   `windows-e2e` on x64 (`cli/src/cable/`, about 16 min) and `linux-e2e`. A person should see `ci/required` green. No run by hand.
2. **`cli/e2e/dialUsage.e2e.ts`** runs in that `linux-e2e` because the pull request modifies it (hint 5.9 min in
   `cli/ci-e2e-durations.json`), with the six dial app eval files, as `devices.ts` changes: seven files, 39 hinted minutes, four
   runners. Linux, an in-memory backend, a throwaway home, data folder and ports, a fake engine, a pseudo-terminal dial and a made-up
   account. If it fails, read its log; nothing is re-run by hand.
3. **`cli/e2e/deviceStopLook.e2e.ts` does not run in the pull request's CI**: no path list names it, and the pull request does not
   modify it (it stays unchanged). It runs in the nightly `cli-e2e.yml` on `main` after the merge (fake engines, 8 shards); the CLI release's
   "nightly green on the commit" rule then covers it. Before the merge the unchanged answers are held by `devices.spec.ts`' Part 5 cases and
   task 2's. Decided by harness-pm (2026-12-01): nightly only.
4. **`backend/integration/dialUsageReview.test.ts`** runs in `backend-integration`, which starts its own loopback MongoDB replica set
   (`mongodb-memory-server-core`, `mongod` from the job's cache). Not run here: it would download `mongod`.
5. **What PR CI does not run:** `python3 scripts/local-checks.py --run`, once, from a clean tree at the final commit, its fence pasted in
   the pull request before it is marked ready. These paths select `cli-core` alone (`npm run test:core` in `cli`: `src/core` and
   `src/services`, 100% a file; `local-checks.py --list` on them says so). It runs no real engine and no daemon of this computer and reads
   no real home: `vitest.setup.ts` gives a throwaway `HOME`, data and runtime folder and clears every engine's variable. No other gate
   (`test:harnessd`, `test:resume`, `cli-serial`, …) is selected.

**Workflow:** none proposed: the changed e2e file runs on every pull request that touches it.

**For the pull request:** the spec's "Data that leaves the computer" as its section; the two measurements of task 2, before and after;
platforms macOS, Linux, Windows, the same; rollout backend, then CLI. Bounds (backend rule 5: production is not measured), from the
names: 8 × 3 rows a day, 672 in the review's 28 days, 9,504 in the 396-day TTL; eight names at their caps are under 300 bytes a day in
`dial-usage.json`, under 10.5 KB in its 35 days, of 131,072; no new name is longer than today's longest.
