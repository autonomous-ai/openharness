# Mask secrets in the rest of the agent text that reaches a device: Implementation Plan

> **For agentic workers:** REQUIRED: run this plan with **devcrew phase 3**, task by task, each task test-first (a red
> commit, then the code commit). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** every agent text the survey lists (tool steps, outside agents' last answers, Harness recaps and the live
reply, long texts, titles and names, error and activity lines, cloud agents, the Wi-Fi device, pane questions and the
selection excerpt) reaches a dial, a Wi-Fi device or a notification with each key masked as `[secret]`, and no cut ever
leaves part of a key showing.

**Architecture:** each producer masks with `maskSecrets` (`cli/src/lib/secretMask.ts`, #4775) before its own cut, in
the process that cuts: the recaps process (`lib/commander.ts`), the devices process (`cable/`, `cable/hosts/`,
`services/devices.ts`, `services/fleetRouter.ts`, `services/wifi.ts`, `lib/autonomous-device/`), the cloud process (`cloud/`), and the
screen readers (the engine workers, and `lib/legacyScreen.ts` loaded lazily in the core's process). Text someone else
already cut goes through one new pure helper, `maskCut` (`lib/secretMaskCut.ts`), which drops the run at the cut and
then masks. Stored recaps read back to a device go through `lib/recapMask.ts`, which knows each stored field's cut
signal. No file under `cli/src/core/` changes.

**Tech Stack:** TypeScript (Node 24), vitest. Run from `cli/`: `npx vitest run <spec>`, `npm run typecheck`,
`npm run test:core`.

**Spec:** `docs/plans/2026-12-07-dial-text-secret-mask-rest-design.md` (approved; Decisions 1-9 and Scope rule of
2026-12-07). Context: `docs/plans/2026-12-07-dial-notify-secret-mask-design.md` (#4775). Read the spec beside this plan.

**Base:** `fix/dial-text-secret-mask-rest` at `15780fab29`, on top of #4775 (unmerged). Line numbers below are of that
head.

**Sibling branch:** `fix/dial-notice-always-rings` lands on `main` soon and changes `cable/notices.ts`, `cable/needs.ts`
and the turn-done, tally and ask/question paths of `services/devices.ts` and `cable/cableSession.ts`. This branch does
not edit around it: once it lands, this branch is rebased onto `main` (devcrew's rebase), and only then does Task 10, the
one task that touches those paths (`CableSession.summary`, the turn-done path, and `storedFullText`), start, against the
rebased code, its line numbers read again. Every other task runs as soon as its dependencies are done. Task 12 edits only
the activity wiring of `services/devices.ts`, none of those paths; the rebase settles its lines.

## Global Constraints

- The mask word is `[secret]`; `maskSecrets(text) → { text, count }` is the only masker and `maskCut` (Task 1) the only
  cut-aware wrapper. Mask before the cut, in the process that cuts; a text someone else cut goes through `maskCut`.
- A path masks a text once. `maskSecrets` twice is harmless; `maskCut` twice is not (each pass drops another run), so a
  text that was already put through `maskCut` is never put through it again.
- Never refuse: masked text still shows, rings and answers.
- No change under `cli/src/core/`; no line added to `cli/src/architecture.coreFiles.txt`. No edit to
  `cli/src/devices/notice.ts`, `cli/src/deviceClaude/asked.ts`, `cli/src/deviceClaude/codexAsked.ts`,
  `cli/src/lib/secretMask.ts` (#4775's) or `cli/hook/notify.mjs` (no second masker in the hook). The Codex asked dedupe
  key stays as it is. A task that finds it needs any of these stops and reports it.
- Not masked, on purpose: the voice transcript and draft, toasts, `clarify.result`, the gateway, the phone's in-app
  preview (`agent_recent`) and its in-app error card, the text a carried passage types into another agent, and every
  stored file (`summaries-fulltext.json`, transcripts, `summaries*.json` written before this ships). Nothing stored is
  rewritten.
- Tests: every fake secret is joined at run time by `const fake = (...parts: string[]) => parts.join('')` (as
  `lib/secretMask.spec.ts` has), never whole on one source line (GitHub push protection). The shared fixtures:
  `KEY = fake('sk-', 'F4keKey0'.repeat(4))`, `BEARER = 'Authorization: Bearer F4keT0kenF4keT0ken'` (masks to
  `Authorization: Bearer [secret]`). A "key at the cut" puts `KEY` so the cut keeps its first 7 characters (`sk-F4ke`,
  too short for any shape): cut first, it would show. "No fragment" is checked inline in each spec with
  `const leaks = (text: string, key: string) => Array.from({ length: key.length - 5 }, (_, i) => key.slice(i, i + 6)).some((part) => text.includes(part))`
  and `expect(leaks(…, KEY)).toBe(false)`.
- Fixture strings never start with a top-level folder of the repository (`cli/…`, `docs/…`, `desktop/…`) in quotes:
  CI's `cross-read-scan` reads that as a file read.
- Comments say why (cli/AGENTS.md rule 7). Commits follow the branch's style: `Dial <area>: test that … (red)`, then
  `Dial <area>: …`, each ending with the attribution line.
- Platforms: macOS, Linux and Windows; every change is platform-free TypeScript.
- Files under `src/services/` keep 100% coverage per file (`npm run test:core`, cli/AGENTS.md rule 4): Tasks 10, 12
  and 19.

## Review Focus

1. **A text masked twice with a cut drop.** The stored full text is masked on read (Task 10's `fleetRouter`), and the
   dial's `summary` must not mask it again before `deriveLongRecap`, or each pass loses a word. Task 10 tests that a
   restored long text equals one `maskFullText` pass, with an input where a second pass would differ.
2. **A cut text that is one run** (a 64-character one-word title, a one-word preview, an excerpt of one long path):
   `maskCut` leaves nothing. A title falls back to the pane's or folder's name (Task 4), a preview leaves no last
   answer (Task 6), an excerpt shows `…` (Task 13).
3. **Orca's own `…`.** An Orca preview ending in `…` was cut by Orca, so `…` never counts as a sentence end. Task 6
   tests it.
4. **Two options, or two questions, that mask to the same words** in one pane dialog: the core matches an answer by
   label (`matchRow`, `view.rows.find`) and takes the first, so the second option would select the first row. The
   reading numbers them (`Use [secret] (1)`, `Use [secret] (2)`); Tasks 15 and 16 test that the second selects its own
   row. Two questions of one multi-question dialog: see the open question at the end.
5. **A Wi-Fi subscription that ends mid-key** (expiry, unsubscribe, an aborted turn): today `end` flushes everything
   held; it must flush only the safe part. Task 18 tests it.

## Files and order

| Task | What | Files (tests included) | Depends on | Effort |
|---|---|---|---|---|
| 1 | `maskCut` helper | `cli/src/lib/secretMaskCut.ts` (new), `cli/src/lib/secretMaskCut.spec.ts` (new) | none | high |
| 2 | Stored recap masks | `cli/src/lib/recapMask.ts` (new), `cli/src/lib/recapMask.spec.ts` (new) | 1 | medium |
| 3 | Tool steps and checklist (A, M) | `cli/src/lib/commander.ts`, `cli/src/lib/commander.spec.ts` | none | high |
| 4 | Observed agents' answers and names (B, F) | `cli/src/cable/hosts/observed.ts`, `cli/src/cable/hosts/observed.spec.ts` | 1, 7 | high |
| 5 | opencode's answer, terminal hosts' names (B, F) | `cli/src/cable/hosts/opencodeSource.ts`, `cli/src/cable/hosts/opencodeSource.spec.ts`, `cli/src/cable/hosts/herdrSource.ts`, `cli/src/cable/hosts/herdrSource.spec.ts` | none | medium |
| 6 | Orca chats' preview (B) | `cli/src/cable/hosts/orcaChatSource.ts`, `cli/src/cable/hosts/orcaChatSource.spec.ts` | 1 | medium |
| 7 | Titles cleaner (F) | `cli/src/cable/hosts/observedTitle.ts`, `cli/src/cable/hosts/observedTitle.spec.ts` | none | medium |
| 8 | Harness recap and body (C) | `cli/src/lib/commander.ts`, `cli/src/lib/commander.spec.ts` | 2 | high |
| 9 | Live reply line (D) | `cli/src/lib/commander.ts`, `cli/src/lib/commander.spec.ts` | 1 | high |
| 10 | Dial long text, restored recaps (E, N) | `cli/src/cable/cableSession.ts`, `cli/src/cable/cableSession.spec.ts`, `cli/src/services/fleetRouter.ts`, `cli/src/services/fleetRouter.spec.ts` | 2; **runs last**: after every other task, and after the rebase onto `main` once `fix/dial-notice-always-rings` landed | high |
| 11 | Engine error text (G) | `cli/src/cable/cableHost.ts`, `cli/src/cable/cableHost.spec.ts` | none | medium |
| 12 | Agent names, activity line (F, H) | `cli/src/services/fleetRouter.ts`, `cli/src/services/fleetRouter.spec.ts`, `cli/src/services/devices.ts`, `cli/src/services/devices.spec.ts` | none | high |
| 13 | Selection excerpt (K) | `cli/src/cable/windowSelection.ts`, `cli/src/cable/windowSelection.spec.ts` | 1 | medium |
| 14 | Cloud agents (I) | `cli/src/cloud/service.ts`, `cli/src/cloud/devin.ts`, `cli/src/cloud/service.spec.ts`, `cli/src/cloud/adapters.spec.ts` | 1 | high |
| 15 | Pane questions: Claude Code, Codex (L) | `cli/src/lib/paneQuestionMask.ts` (new), `cli/src/lib/paneQuestionMask.spec.ts` (new), `cli/src/engines/claude/screen.ts`, `cli/src/engines/codex/screen.ts`, `cli/src/engines/screenQuestionMask.spec.ts` (new), `cli/e2e/questions.e2e.ts`, `docs/phone-notifications.md` | none | xhigh |
| 16 | Pane questions: the other engines (L) | `cli/src/lib/legacyScreen.ts`, `cli/src/lib/legacyScreen.spec.ts` (new) | 15 | xhigh |
| 17 | Wi-Fi final and tool input (J) | `cli/src/lib/autonomous-device/stream.ts`, `cli/src/lib/autonomous-device/stream.spec.ts` | 1 | high |
| 18 | Wi-Fi live text (J) | `cli/src/lib/autonomous-device/stream.ts`, `cli/src/lib/autonomous-device/stream.spec.ts` | 1 | xhigh |
| 19 | Wi-Fi results, errors, cards, permission dialog, agent list, recaps (J) | `cli/src/lib/autonomous-device/service.ts`, `cli/src/lib/autonomous-device/service.spec.ts`, `cli/src/lib/autonomous-device/results.spec.ts`, `cli/src/services/wifi.ts`, `cli/src/services/wifi.spec.ts` | 2 | high |

Start at once: 1, 3, 5, 7, 11, 12, 15 (1 and 3 are already under way). Tasks 3, 8 and 9 share `commander.ts`, 12 and
10 share `fleetRouter.ts`, and 17 and 18 share `stream.ts`: each group runs one after the other in whichever order they
start, with no dependency between them. Task 10 runs last (see **Sibling branch** above). Longest chain: 4 tasks
(1 → 2 → 8 → 10), Task 10 also waiting for the rebase.

---

### Task 1: `maskCut` helper

**Files:** create `cli/src/lib/secretMaskCut.ts`, `cli/src/lib/secretMaskCut.spec.ts`.

**Interfaces — Produces:**
`maskCut(text: string, cut: { head?: boolean; tail?: boolean }): { text: string; count: number }`. Pure; imports only
`maskSecrets` from `./secretMask.js`.

The algorithm, because the tests leave the order open: set aside a trailing `…` when `tail` (a leading `…` when
`head`); mask the rest with `maskSecrets`; then, on the masked text, the run of non-white-space characters touching the
cut end is dropped unless it ends (for `head`: starts) with `[secret]`, and the white space it leaves at that end is
trimmed; the set-aside `…` goes back on. `count` is `maskSecrets`' count. With neither flag it equals `maskSecrets`. A
text that is one run cut mid-key returns `''` (or `…` when one was set aside): the caller picks its fallback.

- [ ] **Step 1: Write the failing tests** (`describe('maskCut')`):
  - `drops the part of a key at a tail cut`: `maskCut(\`use ${KEY.slice(0, 7)}\`, { tail: true })` → `{ text: 'use', count: 0 }`.
  - `keeps the cutter's ellipsis`: `maskCut(\`use ${KEY.slice(0, 7)}…\`, { tail: true }).text` → `'use…'`.
  - `masks a run a shape still matches whole, never drops it`: `maskCut(\`use ${KEY}\`, { tail: true })` →
    `{ text: 'use [secret]', count: 1 }` (the cut left the whole key), and `maskCut('key=' + KEY.slice(0, 25), { tail: true }).text`
    → `'key=[secret]'` (`sk-` and 22 characters still match).
  - `drops the part of a key at a head cut`: `maskCut(\`${KEY.slice(-7)} and more\`, { head: true }).text` → `'and more'`.
  - `masks the rest`: `maskCut(\`${BEARER} then ${KEY.slice(0, 7)}\`, { tail: true }).text` → `'Authorization: Bearer [secret] then'`.
  - `a text ending in white space drops nothing`: `maskCut('done. ', { tail: true }).text` → `'done. '`.
  - `one run cut mid-key leaves nothing`: `maskCut(KEY.slice(0, 7), { tail: true }).text` → `''`; with `…` → `'…'`.
  - `no flag is maskSecrets`: `maskCut(\`a ${KEY}\`, {})` equals `maskSecrets(\`a ${KEY}\`)`.
- [ ] **Step 2: Run** `npx vitest run src/lib/secretMaskCut.spec.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Commit the red test** (`Dial text: test that a cut text drops the part of a key at its cut, then masks (red)`).
- [ ] **Step 4: Implement** `maskCut` as above; the header comment says why (a text someone else cut may end in part of
  a key that no shape matches any more; the spec's Decision 2).
- [ ] **Step 5: Run** the same command. Expected: PASS.
- [ ] **Step 6: Commit** (`Dial text: mask a text someone else cut, dropping the part of a key at its cut`).

### Task 2: Stored recap masks

**Files:** create `cli/src/lib/recapMask.ts`, `cli/src/lib/recapMask.spec.ts`.

**Interfaces — Consumes:** `maskCut` (Task 1). **Produces** (pure; imports `secretMask.js`, `secretMaskCut.js`):
- `FULL_TEXT_MAX_BYTES = 8192`: the stored full text's cap, moved here from `lib/commander.ts:271-281` with its comment
  (Task 8 removes commander's copy and imports this one).
- `maskFullText(text: string): string`: `maskCut(text, { tail })` with `tail` when the text ends in `…` and
  `Buffer.byteLength(text) >= FULL_TEXT_MAX_BYTES - 3` (commander's `clipBytes` leaves `max - 3` to `max` bytes);
  else `maskSecrets`.
- `maskRecapText(text: string): string`: a stored body (`deriveTurnBody`'s 250 cut, marker `…`): `tail` when it ends
  in `…`.
- `maskRecapLine(recap: string): string`: a stored headline (`deriveTurnSummary`'s 180 cut, marker ` +`): a trailing
  ` +` is set aside, `maskCut(…, { tail: true })`, ` +` put back; without the marker, `maskSecrets`.
- `maskStoredTurn<T extends { recap?: string; text?: string; fullText?: string }>(turn: T): T`: the three above on
  their fields, each only when present (`RecentTurn`, `cable/cableHost.ts:64`, has all three optional), every other
  field (`ask`) untouched. Tasks 10 and 19 read stored turns through it, each path once.

- [ ] **Step 1: Write the failing tests**: `maskFullText` of a text of exactly 8192 bytes ending `${KEY.slice(0, 7)}…`
  → no fragment, ends in `…`; of a short text ending `…` with a whole key → `[secret]`, last word kept;
  `maskRecapText('ok ' + KEY.slice(0, 7) + '…')` → `'ok…'`; `maskRecapLine('ok ' + KEY.slice(0, 7) + ' +')` → `'ok +'`;
  `maskStoredTurn({ recap, text, ask: KEY, fullText })` keeps `ask` raw and masks the rest; `maskStoredTurn({ ask: 'x' })`
  returns `{ ask: 'x' }` (no field added).
- [ ] **Step 2: Run** `npx vitest run src/lib/recapMask.spec.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Commit the red test** (`Dial recaps: test that a stored recap read back drops the part of a key at its cut (red)`).
- [ ] **Step 4: Implement** the module.
- [ ] **Step 5: Run** the same command. Expected: PASS.
- [ ] **Step 6: Commit** (`Dial recaps: mask a stored recap by the cut each of its fields had`).

### Task 3: Tool steps and checklist in the recaps (A, M)

**Files:** modify `cli/src/lib/commander.ts` (`primaryArg` `:180-191`, `compactArgs` `:193-202`, TodoWrite `:520-527`),
`cli/src/lib/commander.spec.ts`.

**Interfaces:** none new. `primaryArg` and `compactArgs` run `maskSecrets` on each string value before it is
flattened and truncated (so the 60 and 200 cuts see masked text); each TodoWrite item's `c` is `maskSecrets` of its
`content ?? subject`. The raw command kept in `st.commands` (turn stats) is not shown and stays raw.

- [ ] **Step 1: Write the failing tests** (`describe('tool steps hold no key')`, ingesting `tool_start` events as the
  existing tool-card tests do):
  - `a Bash command with a Bearer token`: input `{ command: \`curl -H "${BEARER}" https://api.example.dev\` }` → the
    `tool` card's `recap` and `detail` hold `[secret]` and no fragment.
  - `a key across the 60-character recap cut and the 200-character detail cut`: `export OPENAI_API_KEY=${KEY}` padded
    so the key starts 7 characters before each cut (two inputs) → no fragment in `recap`, `detail`, nor in
    `cableStepFor(<the emitted frame>)!.step` (import `cableStepFor` from `../cable/cableHost.js`).
  - `a sub-agent's description with a key`: a `Task` tool with `{ description: \`check ${KEY}\` }` → the `agents` card row
    reads `› check [secret]`.
  - `a TodoWrite item with a key`: todos `[{ content: \`rotate ${KEY}\`, status: 'pending' }]` → the `processing`
    card's `todos[0].c` is `rotate [secret]`, and `heartbeat` re-sends it masked.
- [ ] **Step 2: Run** `npx vitest run src/lib/commander.spec.ts -t "tool steps hold no key"`. Expected: FAIL, the key
  or its first characters in each field.
- [ ] **Step 3: Commit the red test** (`Dial steps: test that a key in a tool step or a checklist item is masked before its cuts (red)`).
- [ ] **Step 4: Implement** as above; one comment on why the mask runs per value before the cut (a cut could split a
  key; the spec's producer A).
- [ ] **Step 5: Run** `npx vitest run src/lib/commander.spec.ts src/lib/commanderReplay.spec.ts src/lib/commanderNotifications.spec.ts`.
  Expected: PASS.
- [ ] **Step 6: Commit** (`Dial steps: mask a key in a tool step and a checklist item before their cuts`).

### Task 4: Observed agents' answers and names (B, F)

**Files:** modify `cli/src/cable/hosts/observed.ts` (`readAnswer` `:2195-2211`, `scanOnce`'s answer `:2318-2322`,
the hook's title `:1776-1779`, `nameOf` `:1673-1676`), `cli/src/cable/hosts/observed.spec.ts`.

**Interfaces — Consumes:** `maskCut` (Task 1); `MAX_TITLE` exported from `observedTitle.ts` (Task 7).
- Both answer reads: `cutAnswer(maskSecrets(text).text)`; `cutAnswer` stays a pure cut (Orca's chats use it too).
- A hook's title (cut to 64 by `notify.mjs` before it came): `entry.title = maskCut(e.title, { tail: e.title.length >= MAX_TITLE }).text || undefined`,
  so a one-run title cut mid-key leaves the name to the pane or the folder.
- `nameOf`: the pane's title is `maskSecrets`ed whole where it is taken (both branches).

- [ ] **Step 1: Write the failing tests** (through the existing hook and scan harness of `observed.spec.ts`):
  - `a hooked agent's last answer with a key across character 300 shows no fragment` (a Stop hook, `deps.lastAnswer`
    returns an answer with `KEY` at the cut): `agent.lastAnswer` has no fragment.
  - `an answer the scan finds with a key reads [secret]`.
  - `a hook title of 64 characters ending mid-key names the agent with no fragment`.
  - `a hook title of 64 characters that is one run leaves the name to the pane's or folder's`.
  - `a pane's title with a key names the agent masked` (a terminal host's pane names, as the Rex tests give them).
- [ ] **Step 2: Run** `npx vitest run src/cable/hosts/observed.spec.ts -t "key"`. Expected: FAIL, fragments shown.
- [ ] **Step 3: Commit the red test** (`Dial outside agents: test that a key in a hooked agent's answer or name is masked (red)`).
- [ ] **Step 4: Implement** as above.
- [ ] **Step 5: Run** `npx vitest run src/cable/hosts/observed.spec.ts src/cable/hosts/observedPlaces.spec.ts`. Expected: PASS.
- [ ] **Step 6: Commit** (`Dial outside agents: mask a key in a hooked agent's answer and name before their cuts`).

### Task 5: opencode's answer and terminal hosts' names (B, F)

**Files:** modify `cli/src/cable/hosts/opencodeSource.ts` (`answer` `:440-453`), `cli/src/cable/hosts/herdrSource.ts`
(`shown` `:59-60`), `cli/src/cable/hosts/opencodeSource.spec.ts`, `cli/src/cable/hosts/herdrSource.spec.ts`.

**Interfaces:** `shown(value: unknown): string` masks before its 64-character cut; it names herdr's, hc's, cmux's and
opencode's agents (`nameOf` `:60`), so opencode's titles are masked there, in one place. `answer()` masks the joined
text before its 300 cut.

- [ ] **Step 1: Write the failing tests**: `herdrSource.spec.ts` `shown masks a key before its 64-character cut` (a
  name with `KEY` at the cut, no fragment; a short name with a whole key reads `[secret]`); `opencodeSource.spec.ts`
  `a session titled with a key is named masked` and `a last answer with a key across 300 shows no fragment` (through
  the source's fake client).
- [ ] **Step 2: Run** `npx vitest run src/cable/hosts/herdrSource.spec.ts src/cable/hosts/opencodeSource.spec.ts`.
  Expected: FAIL.
- [ ] **Step 3: Commit the red test** (`Dial outside agents: test that a key in opencode's answer or a host's agent name is masked (red)`).
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** the same specs plus `src/cable/hosts/hcSource.spec.ts src/cable/hosts/cmuxSource.spec.ts`. Expected: PASS.
- [ ] **Step 6: Commit** (`Dial outside agents: mask a key in opencode's answer and a host's agent name before their cuts`).

### Task 6: Orca chats' preview (B)

**Files:** modify `cli/src/cable/hosts/orcaChatSource.ts` (`answerOf` `:119-123`), `cli/src/cable/hosts/orcaChatSource.spec.ts`.

**Interfaces — Consumes:** `maskCut` (Task 1). `answerOf` reads Orca's preview as cut by Orca when the raw string does
not end in white space and its collapsed words do not end in a sentence end (`/[.!?]["')\]”’]*$/`; `…` is no sentence
end, it is Orca's own cut): then `maskCut(words, { tail: true })`, else `maskSecrets`; then `cutAnswer`. An empty
result is no answer (`undefined`).

- [ ] **Step 1: Write the failing tests**: `a preview Orca cut mid-key shows no fragment`; `a preview ending in Orca's
  own … counts as cut`; `a preview ending in a sentence end keeps its last word and masks a whole key`; `a one-run
  preview cut mid-key leaves no last answer`; `a key across the 300 cut shows no fragment`.
- [ ] **Step 2: Run** `npx vitest run src/cable/hosts/orcaChatSource.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Commit the red test** (`Dial outside agents: test that a key in Orca's preview is masked, its cut part dropped (red)`).
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** `npx vitest run src/cable/hosts/orcaChatSource.spec.ts src/cable/hosts/orcaChat.spec.ts`. Expected: PASS.
- [ ] **Step 6: Commit** (`Dial outside agents: mask Orca's preview, dropping the part of a key at its cut`).

### Task 7: Titles cleaner (F)

**Files:** modify `cli/src/cable/hosts/observedTitle.ts`, `cli/src/cable/hosts/observedTitle.spec.ts`.

**Interfaces — Produces:** `export const MAX_TITLE = 64` (Task 4 reads it). `observedTitle(value: unknown)` masks the
collapsed title before its 64 cut (it names the Claude app's sessions, Codex threads, Orca tabs and chats, and the
records). The header comment says why the devices' copy now masks and the hook's does not: the hook ships alone and
gets no second masker (spec, Non-goals); the hook's parity test still holds for titles with no key.

- [ ] **Step 1: Write the failing tests**: an `it.each('masks a key before the 64 cut in %s')` table: a Claude app
  title, a Codex thread name and an Orca tab title, each with `KEY` across character 64 → no fragment; a short title
  with a whole key → `[secret]`. The existing tables stay unchanged.
- [ ] **Step 2: Run** `npx vitest run src/cable/hosts/observedTitle.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Commit the red test** (`Dial titles: test that a key in a session title is masked before its cut (red)`).
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** `npx vitest run src/cable/hosts/observedTitle.spec.ts src/hookNotify.spec.ts src/testing/dialAppEval/checks.spec.ts`.
  Expected: PASS.
- [ ] **Step 6: Commit** (`Dial titles: mask a key in a session title before its cut`).

### Task 8: Harness recap and body (C)

**Files:** modify `cli/src/lib/commander.ts` (`startSummary` `:852-855`, `catchUp` `:942`, `FULL_TEXT_MAX_BYTES`
`:271-281`), `cli/src/lib/commander.spec.ts`.

**Interfaces — Consumes:** `FULL_TEXT_MAX_BYTES` (Task 2), which replaces commander's own constant. `startSummary`
and `catchUp` hand `deriveTurnSummary` and the injected `summarize` `maskSecrets(text).text`; `rememberFullText` keeps
the raw text; the catch-up dedupe (`fullTexts[0] === clipBytes(text, …)`) stays raw on both sides.

- [ ] **Step 1: Write the failing tests** (`describe('recaps hold no key')`): `a turn whose answer holds a key across
  the 180 and 250 cuts` → the `summary` card's `text` and `recap`, the `turn_summary`'s `summary` and `recent()`'s
  stored recap hold `[secret]`, no fragment; `the stored full text stays as written` (`snapshot().fullTexts[0]`
  contains `KEY`); `the injected summarize is handed the masked text`; `catch-up recaps the masked text and still
  skips the turn it holds`.
- [ ] **Step 2: Run** `npx vitest run src/lib/commander.spec.ts -t "recaps hold no key"`. Expected: FAIL.
- [ ] **Step 3: Commit the red test** (`Dial recaps: test that a key in a Harness agent's answer is masked before its recap is cut (red)`).
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** `npx vitest run src/lib/commander.spec.ts src/lib/commanderReplay.spec.ts src/lib/commander.saveCost.spec.ts src/services/recaps.spec.ts`.
  Expected: PASS.
- [ ] **Step 6: Commit** (`Dial recaps: mask a key in a Harness agent's answer before its recap is cut`).

### Task 9: Live reply line (D)

**Files:** modify `cli/src/lib/commander.ts` (`SessionState` `:116-151` and its initial value `:376`, `text_delta`
`:477-490`, `turn_started` reset `:434`, `latestUpdate` `:1009-1013`, `replyTail` `:1020-1028`), `cli/src/lib/commander.spec.ts`.

**Interfaces — Consumes:** `maskCut` (Task 1). `SessionState` gains `playerUpdateCut: boolean`, set when a delta pushed
`playerUpdate` past 4096 before its `slice(-4096)`, cleared wherever `playerUpdate` is cleared. One private reading
feeds both `latestUpdate` and `replyTail` before their 188 B cuts: the last paragraph of the untrimmed `playerUpdate`,
`maskCut(paragraph, { head: playerUpdateCut && <it is the first paragraph kept>, tail: st.turnOpen && !/\s$/.test(playerUpdate) })`,
then collapsed and trimmed as today. So while the turn is open the last run waits until white space follows it.

- [ ] **Step 1: Write the failing tests**: `a reply streaming a key in two deltas shows no fragment in any reply_text
  or processing update` (deltas `\`the key ${KEY.slice(0, 7)}\`` then `\`${KEY.slice(7)} works \``, cards collected
  from `send`); `a playerUpdate whose 4096 head cut splits a key shows no fragment`; `once the turn ends the last word
  shows` (`latestUpdate` after `turn_ended`).
- [ ] **Step 2: Run** `npx vitest run src/lib/commander.spec.ts -t "reply"`. Expected: FAIL.
- [ ] **Step 3: Commit the red test** (`Dial reply: test that a key streaming into the live reply never shows in part (red)`).
- [ ] **Step 4: Implement.** `text_delta` reads the reply line twice per delta (`shown`, then the check after the
  append): keep the line last read in the session's state so each delta masks once.
- [ ] **Step 5: Run** `npx vitest run src/lib/commander.spec.ts`. Expected: PASS.
- [ ] **Step 6: Measure** (rule 4, a hot path): with a throwaway script in the session's scratchpad, never committed,
  time 10 000 `text_delta`s of 20 characters into a 4 KB paragraph through `ingest`, before and after this task, on the
  same machine; record the two numbers for the PR body.
- [ ] **Step 7: Commit** (`Dial reply: hold back the last word of the live reply until it is whole, masked`).

### Task 10: Dial long text and restored recaps (E, N)

**Files:** modify `cli/src/cable/cableSession.ts` (`summary` `:3952-3963`, `storedFullText` `:3994-4001`),
`cli/src/services/fleetRouter.ts` (`recentSummaries` `:589-596`), `cli/src/cable/cableSession.spec.ts`,
`cli/src/services/fleetRouter.spec.ts`.

**Runs last.** `summary` is the turn-done path `fix/dial-notice-always-rings` changes. Start this task only after every
other task is done, that branch has landed on `main` and this branch was rebased onto it; then read `summary` and
`storedFullText` again in the rebased file (the line numbers here are of the old head) and change only what this task
names, keeping whatever the sibling branch added there.

**Interfaces — Consumes:** `maskFullText`, `maskRecapText`, `maskStoredTurn` (Task 2).
- `fleetRouter.recentSummaries`: each stored turn, this computer's (`local.recent`) or another's (`fleet.recentSummaries`,
  `device/deviceFleet.ts` `agent_recent`), goes through `maskStoredTurn` before `extendShortRecap`. It is the one read
  behind the dial's restore (`pushRestores`), `storedFullText`, `replaceNotifications` and the voice router.
- `CableSession.summary`: a card's own `fullText` (the core attaches the stored copy, raw) becomes
  `maskFullText(fullText)` where it enters; the one from `storedFullText` is already masked and is not masked again;
  `fullField` stays unmasked.
- `storedFullText`: `newest.text === maskRecapText(text)`, the same function on both sides.

- [ ] **Step 1: Write the failing tests**: `fleetRouter.spec.ts`: `a stored turn read back is masked` (local, a key in
  recap, text and full text); `another computer's recent turn whose full text ends mid-key at 8192 B shows no
  fragment`; `a restored recap whose 180 cut split a key shows no fragment`. `cableSession.spec.ts`: `a card's full
  text at its 8192 B cap ending mid-key: the long text holds no fragment`; `a summary with a key still gets its long
  text from the stored turn`; `a restored long text is masked once` (equals `deriveLongRecap(maskFullText(raw))` on an
  input where a second pass would differ).
- [ ] **Step 2: Run** `npx vitest run src/services/fleetRouter.spec.ts src/cable/cableSession.spec.ts -t "key|masked"`.
  Expected: FAIL.
- [ ] **Step 3: Commit the red test** (`Dial long text: test that a stored or attached full text holds no part of a key (red)`).
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** `npx vitest run src/services/fleetRouter.spec.ts src/cable/cableSession.spec.ts src/cable/cableHost.spec.ts`,
  then `npm run test:core`. Expected: PASS, `services/fleetRouter.ts` at 100%.
- [ ] **Step 6: Commit** (`Dial long text: mask a stored or attached full text, dropping the part of a key at its cut`).

### Task 11: Engine error text (G)

**Files:** modify `cli/src/cable/cableHost.ts` (`cableEventFor` `:1869-1887`), `cli/src/cable/cableHost.spec.ts`.

**Interfaces:** `cableEventFor` returns `text: maskSecrets(text).text` for `kind === 'error'`; the other kinds pass as
the recaps sent them. The in-app error card stays raw (spec Decision 7).

- [ ] **Step 1: Write the failing test**: `an error card's text with a key reaches the dial masked`.
- [ ] **Step 2: Run** `npx vitest run src/cable/cableHost.spec.ts -t "error card"`. Expected: FAIL.
- [ ] **Step 3: Commit the red test** (`Dial errors: test that a key in an engine's error text is masked (red)`).
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** `npx vitest run src/cable/cableHost.spec.ts`. Expected: PASS.
- [ ] **Step 6: Commit** (`Dial errors: mask a key in an engine's error text`).

### Task 12: Agent names and the activity line (F, H)

**Files:** modify `cli/src/services/fleetRouter.ts` (`localAgents` `:174-203`, the remote list's answer `:464-467`),
`cli/src/services/devices.ts` (`DaemonCableHost` wiring `:1479-1491`), `cli/src/services/fleetRouter.spec.ts`,
`cli/src/services/devices.spec.ts`.

**Interfaces:** a Harness agent's name is masked whole in `FleetRouter.localAgents`
(`name: maskSecrets(this.local.displayName(s)).text`): both routers read it there (the fleet service's,
`services/fleet.ts:181`, and the dial host's own fallback, `cableHost.ts:331`), and every name a dial shows of this
computer's agents (`agents`, `describe` for `summary` and `question`, the Pro's library) comes from it. Another
computer's agents (`fleet.listAgents`, read raw in `device/deviceFleet.ts` `toCableAgent`) are masked where the router
takes them (spec Decision 8): the `.then((agents) => …)` at `:465-467` stores `agents.map((a) => ({ ...a, name:
maskSecrets(a.name).text }))`, so the ring, `describe` and every later read of that list see the masked name.
`activityText` and `activitySnapshot` in `services/devices.ts` return their `text` masked whole (the outside agent's
line and the core's reading alike; `action` comes masked from the recaps, Task 9).

- [ ] **Step 1: Write the failing tests**: `fleetRouter.spec.ts` `a Harness agent named with a key is listed and
  described masked`, and `another computer's agent named with a key is listed and described masked` (the fake fleet's
  `listAgents` answers a name holding `KEY`: the router's list and its `describe` read `[secret]`, no fragment);
  `devices.spec.ts` `the terminal activity line with a key is masked` (both wirings).
- [ ] **Step 2: Run** `npx vitest run src/services/fleetRouter.spec.ts src/services/devices.spec.ts -t "key"`. Expected: FAIL.
- [ ] **Step 3: Commit the red test** (`Dial names: test that a key in an agent's name or activity line is masked (red)`).
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** `npx vitest run src/services/fleetRouter.spec.ts src/services/devices.spec.ts src/cable/cableHost.spec.ts`,
  then `npm run test:core`. Expected: PASS, `services/fleetRouter.ts` and `services/devices.ts` at 100%.
- [ ] **Step 6: Commit** (`Dial names: mask a key in an agent's name and its activity line`).

### Task 13: Selection excerpt (K)

**Files:** modify `cli/src/cable/windowSelection.ts` (the result `:133-136`), `cli/src/cable/windowSelection.spec.ts`.

**Interfaces — Consumes:** `maskCut` (Task 1). The excerpt is checked raw as today, then, when it is cut
(`[...excerpt].length >= WINDOW_EXCERPT_CHARS`: the window takes 120 code points, `runes.take(120)`, so count code
points, not UTF-16 units), `maskCut(excerpt, { tail: true }).text || '…'`; otherwise `maskSecrets(excerpt).text`.
`WINDOW_EXCERPT_CHARS = 120` (the window's cut, `desktop/lib/widgets/terminal_panel.dart` ~1485 and ~1592, named in its
comment). Only the end is dropped: the window cuts the excerpt at its end alone, so its start is where the person's
selection starts (spec Decision 9). An excerpt that drops to nothing shows `…`; an empty excerpt (a search with no
match) stays `''`. `selection.state`, `carry.state` and `voice.search` all read this one result. The pin's `text` (the
passage typed into another agent) stays raw.

- [ ] **Step 1: Write the failing tests**: `an excerpt the window cut at 120 through a key shows no fragment`; `a
  cut excerpt keeps its first word` (a 120-character excerpt of plain words, its first word `ployment`: it still
  starts `ployment`); `a cut excerpt that is one run through a key shows …`; `a shorter excerpt with a whole key
  reads [secret]`; `a search with no match keeps its empty excerpt`; `a pinned passage's text stays as selected`.
- [ ] **Step 2: Run** `npx vitest run src/cable/windowSelection.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Commit the red test** (`Dial selection: test that a key in the window's excerpt is masked, its cut part dropped (red)`).
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** `npx vitest run src/cable/windowSelection.spec.ts src/cable/passageCarry.spec.ts`. Expected: PASS.
- [ ] **Step 6: Commit** (`Dial selection: mask the window's excerpt, dropping the part of a key at its cut`).

### Task 14: Cloud agents (I)

**Files:** modify `cli/src/cloud/service.ts` (`record` `:146-152`, `ask` `:178-185`, `apply` `:199` and `:210-211`,
the look's failure `:239-241`, the restore `:421`), `cli/src/cloud/devin.ts` (`:105`), `cli/src/cloud/service.spec.ts`,
`cli/src/cloud/adapters.spec.ts`.

**Interfaces — Consumes:** `maskCut` (Task 1).
- `record`: `said = maskSecrets(message.text).text.slice(0, SAID_MAX)`; the transcript line stays raw (in-app).
- The question from its last words (`:211`): masked before `.slice(0, 500)`; Devin's (`devin.ts:105`): `lastWords`
  masked before its 500 cut. `ask` stores and compares the masked text; `choices` are untouched (the answer is sent as
  words, never matched to them).
- `update.activity` and the look's failure text: `maskSecrets`.
- Restore: a saved `said` goes through `maskCut(said, { tail: said.length >= SAID_MAX })`; one read from the transcript
  is masked before its slice.

- [ ] **Step 1: Write the failing tests**: `a cloud agent's words with a key across 4000: said, its card and its full
  text hold no fragment`; `its card's 180 and 250 cuts hold [secret]`; `its question from its last words with a key
  across 500 holds no fragment`; `Devin's question with a key across 500 holds no fragment` (adapters.spec); `its
  activity text and a failed look's text with a key are masked`; `a saved said at SAID_MAX ending mid-key reads back
  with no fragment`.
- [ ] **Step 2: Run** `npx vitest run src/cloud/service.spec.ts src/cloud/adapters.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Commit the red test** (`Dial cloud agents: test that a key in a cloud agent's words is masked before its cuts (red)`).
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** the same command. Expected: PASS.
- [ ] **Step 6: Commit** (`Dial cloud agents: mask a key in a cloud agent's words, question and activity before their cuts`).

### Task 15: Pane questions, Claude Code and Codex (L)

**Files:** create `cli/src/lib/paneQuestionMask.ts`, `cli/src/lib/paneQuestionMask.spec.ts`,
`cli/src/engines/screenQuestionMask.spec.ts`; modify `cli/src/engines/claude/screen.ts` (`questionPane` `:8-12`),
`cli/src/engines/codex/screen.ts` (`questionPane` `:9-13`), `cli/e2e/questions.e2e.ts`, `docs/phone-notifications.md`
(line 36, row 2).

**Interfaces — Produces:** `maskPaneView(view: PaneView): PaneView` (types from `../engines/facets/screen.js`, type
import only): a `QuestionView`'s `question`, each `rows[].label` and `typeRow.label` masked with `maskSecrets`;
`number`, `checked`, `walk` and every flag unchanged; a `ReviewView` or `null` as it came. `dialog` stays raw: the
approval's id and the pair's floor rest on it (spec Decision 8); Task 19 masks it where it leaves for the Wi-Fi device.
Rows whose masked labels read the same while their raw labels differ get their row number: each such label gains
` (n)`, `n` its 1-based place in `rows` (`Use [secret] (1)`, `Use [secret] (2)`), so the core's answer by label
(`matchRow`, the reviewed path's `view.rows.find`) finds its own row (Decision 8). "Read the same" is `matchRow`'s
comparison: lowercased, white space collapsed, a trailing `.`/`…` dropped, trimmed (`questionController.ts` `norm`,
kept as a small local function with a comment naming it: importing `questionController.ts` would pull the engines'
contracts into the workers). Rows already the same before masking stay as they are, as today. The free-text row is
not numbered. Each engine's `questionPane` returns `maskPaneView(...)` (Codex after
`withCodexLabels`), so every reading of the pane (the workers', and an inline host's through `services/inline.ts`)
carries masked words and the core shapes the question from them. Answers still key the row by its number
(`numberedQuestionControl`).

- [ ] **Step 1: Write the failing tests:**
  - `paneQuestionMask.spec.ts`: masks question, labels and the free-text row; leaves numbers, checks, walks, `dialog`,
    a review view and `null` as they are; `two options that mask to the same words get their row numbers` (rows
    `Use ${KEY}` and `Use ${fake('sk-', 'Other0Key'.repeat(3))}` → `Use [secret] (1)`, `Use [secret] (2)`; a third row
    `No` unchanged); `options that differ only in case or a trailing dot after masking are numbered too`; `two options
    the same before masking stay as they are`.
  - `screenQuestionMask.spec.ts`, captures from `lib/__fixtures__/question-single.txt` (Claude Code),
    `question-codex.txt` and `permission-claude.txt`, with the question line and the first option's label replaced in
    the capture by words holding `KEY`: `screenFor(engine).inspect(capture).question` holds `[secret]` and no fragment
    in `question` and `rows[0].label`; `answering the masked option selects its row, never typing the label`
    (`AskQuestionController` with `readQuestion` reading that capture and a `questionControlFor` spy: `apply` is called
    with `{ kind: 'select', row: view.rows[0] }`, never with `kind: 'text'`; `sendText` never called); `answering the
    second of two options that mask alike selects the second row` (the capture's first two options each hold a
    different key; answered `Use [secret] (2)`: `apply` gets `view.rows[1]`); `the question a
    watcher announces holds [secret]` (a `QuestionWatcher` as `lib/questionController.spec.ts` builds one: `onQuestion`'s
    shaped `q` and `options` hold no fragment).
  - `questions.e2e.ts`, `it.each(engines)('%s: a permission whose command holds a key reaches the window masked, and Yes runs the command as asked')`:
    `!permit export OPENAI_API_KEY=${KEY} && printf hi`; the `commander_question`'s `questions` hold no fragment (for
    Claude Code, `q` holds `[secret]`); answering `shaped.options[0]` runs it (the pane shows the fake engine's `ran`
    line with the command as asked). The frame's `permission.dialog` is not asserted: it stays raw by design
    (Decision 8; the Wi-Fi device's copy is Task 19's).
- [ ] **Step 2: Run** `npx vitest run src/lib/paneQuestionMask.spec.ts src/engines/screenQuestionMask.spec.ts`
  (FAIL: module not found, then the key in the reading and the label typed as free text), and
  `TMPDIR=/tmp npx vitest run --config vitest.e2e.config.ts e2e/questions.e2e.ts -t "holds a key"` (FAIL: the key in `q`).
- [ ] **Step 3: Commit the red tests** (`Dial questions: test that a pane question is read masked and its masked option still selects its row (red)`).
- [ ] **Step 4: Implement**; and in `docs/phone-notifications.md` row 2's Title cell: "The agent's name, the machine,
  the question, with any key in it masked as `[secret]`."
- [ ] **Step 5: Run** `npx vitest run src/lib/paneQuestionMask.spec.ts src/engines/screenQuestionMask.spec.ts src/lib/questionController.spec.ts src/core/engines/screens.spec.ts src/engines/worker/screenRequests.spec.ts src/lib/messageHold.spec.ts src/services/inline.spec.ts src/architecture.spec.ts`
  and the e2e test above. Expected: PASS. A fixture-based test that changes because a fixture held a token-shaped run
  is reported, never re-recorded silently.
- [ ] **Step 6: Commit** (`Dial questions: a pane question is read masked, and answered by its row`).

### Task 16: Pane questions, the other engines (L)

**Files:** modify `cli/src/lib/legacyScreen.ts` (`:10-17`); create `cli/src/lib/legacyScreen.spec.ts`.

**Interfaces — Consumes:** `maskPaneView` (Task 15). `legacyScreen` passes `maskPaneView(parseEngineQuestionPane(engine, capture))`
to `assembleScreen`. This file loads lazily into the core's process (`engines/inProcess.ts` `screens`); its new
imports (`paneQuestionMask.ts` → `secretMask.ts`) enter no static walk from `core/main.ts`.

- [ ] **Step 1: Write the failing tests**: `opencode: a question and an option with a key read masked`
  (`lib/__fixtures__/question-opencode.txt`, edited in the capture as in Task 15); `answering the masked option keys
  its row, never typing the label` (`AskQuestionController` for an opencode session: `sendKey` receives the row's
  `rowKeys`, `sendText` is never called with a string holding `[secret]`); `two opencode options that mask alike are
  numbered, and the second keys the second row` (the capture's first two options each hold a different key: labels
  `… (1)`, `… (2)`; answering `(2)` sends the second row's keys).
- [ ] **Step 2: Run** `npx vitest run src/lib/legacyScreen.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Commit the red test** (`Dial questions: test that another engine's pane question is read masked and answered by its row (red)`).
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Check the core's boundary:** `npx vitest run src/architecture.spec.ts src/engines/inProcess.spec.ts src/engines/otherScreens.golden.spec.ts`.
  Expected: PASS with no line added anywhere. If `architecture.spec.ts` asks for a line for `secretMask.ts` or
  `paneQuestionMask.ts`, stop: do not add it, report it to the orchestrator (spec Decision 6). If the golden changes,
  report which fixture field changed and why; re-record (`RECORD_OTHER_ENGINES_GOLDEN=1`) only with the orchestrator's
  go.
- [ ] **Step 6: Commit** (`Dial questions: another engine's pane question is read masked, and answered by its row`).

### Task 17: Wi-Fi final and tool input (J)

**Files:** modify `cli/src/lib/autonomous-device/stream.ts` (`toolInput` `:49-52`, `turn_ended` `:105-112`),
`cli/src/lib/autonomous-device/stream.spec.ts`.

**Interfaces — Consumes:** `maskCut` (Task 1).
- `stream.final`: the kept text, once it passed `FINAL_MAX_BYTES` (its head kept at `+ 4`), goes through
  `maskCut(…, { tail: true })`, else `maskSecrets`; then `clip(…, FINAL_MAX_BYTES)`; `truncated` when either cut.
- `stream.tool` input: every string value, nested ones too (a string input itself), `maskSecrets` before
  `JSON.stringify` and the 1024 B clip.

- [ ] **Step 1: Write the failing tests**: `stream.final masks a key`; `a final past 16 KB ending mid-key shows no
  fragment and says truncated`; `a tool input with a key across 1024 B shows no fragment`; `a key in a nested tool
  input value is masked`.
- [ ] **Step 2: Run** `npx vitest run src/lib/autonomous-device/stream.spec.ts -t "key"`. Expected: FAIL.
- [ ] **Step 3: Commit the red test** (`Wi-Fi device: test that a key in a turn's final or a tool's input is masked before its cut (red)`).
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** `npx vitest run src/lib/autonomous-device/stream.spec.ts src/lib/autonomous-device/service.spec.ts`. Expected: PASS.
- [ ] **Step 6: Commit** (`Wi-Fi device: mask a key in a turn's final and a tool's input before their cuts`).

### Task 18: Wi-Fi live text (J)

**Files:** modify `cli/src/lib/autonomous-device/stream.ts` (`ingest` `text_delta` `:91-96`, `queueText`/`flushText`
`:124-136`, `end` `:138-146`), `cli/src/lib/autonomous-device/stream.spec.ts`.

**Interfaces:** `AgentStreams`' public methods and frames are unchanged. The rules (spec, "Wi-Fi stream (J)"):
- The turn's raw text is kept per agent, never per subscription, bounded: past 16 KB a sliding window that starts at a
  white space at least 1 KB behind what was sent. Each subscription keeps what it sent (its tail, bounded).
- At each flush: mask the whole kept text, take the masked text up to its last white space, send only what extends
  what this subscription sent (the sent text stays a prefix). A part that would not extend it waits for the turn's end.
- A line that starts `-----BEGIN` is held until its newline.
- A subscription that joins mid-turn starts from a baseline (the masked text so far, never sent) and sends from the
  next white space after it.
- At the turn's end (aborted or not) the rest is sent, masked whole. A subscription that ends otherwise (expiry,
  unsubscribe, replaced) flushes only what a normal flush would send; the held part is never sent.
- The existing 250 ms / 4096 B coalescing stays.

- [ ] **Step 1: Write the failing tests** (fake timers; frames from `send`): `a key streamed across deltas never shows
  in part, and the frames joined equal the final masked text`; `a subscriber joining mid-key sends no fragment and
  nothing before its baseline`; `a PEM key streamed line by line sends no fragment`; `past 16 KB a key across the
  window's start shows no fragment, and streaming goes on`; `a stream that pauses mid-key past 250 ms and then ends
  sends no fragment, and the frames joined equal the final masked text`; `a subscription that expires mid-key sends no
  fragment`; `an aborted turn mid-key sends no fragment`; `the kept text stays bounded` (a 200 KB turn keeps at most
  the head and the window).
- [ ] **Step 2: Run** `npx vitest run src/lib/autonomous-device/stream.spec.ts -t "fragment|bounded"`. Expected: FAIL.
- [ ] **Step 3: Commit the red test** (`Wi-Fi device: test that the live text never sends part of a key (red)`).
- [ ] **Step 4: Implement**; the class comment states the latency bound (the last unfinished word, or the part a later
  match may still change, until white space follows it or the turn ends; a PEM BEGIN line until its newline; never
  more than the turn).
- [ ] **Step 5: Run** `npx vitest run src/lib/autonomous-device/stream.spec.ts src/lib/autonomous-device/service.spec.ts`. Expected: PASS.
- [ ] **Step 6: Measure** (a hot path): with a scratchpad script, never committed, the time per flush on a 16 KB turn
  at one flush per 250 ms, before and after; the numbers and the latency bound go in the PR body.
- [ ] **Step 7: Commit** (`Wi-Fi device: send the live text masked, holding back what may still be part of a key`).

### Task 19: Wi-Fi results, errors, cards, permission dialog, agent list and recaps (J)

**Files:** modify `cli/src/lib/autonomous-device/service.ts` (`recordResult` `:170-190`, `latestRecap` `:395-400`,
`commander` `:542-569`), `cli/src/services/wifi.ts` (`refresh` `:41-48`, the service's `recent` `:82`),
`cli/src/lib/autonomous-device/service.spec.ts`, `cli/src/lib/autonomous-device/results.spec.ts`,
`cli/src/services/wifi.spec.ts`.

**Interfaces — Consumes:** `maskFullText`, `maskStoredTurn` (Task 2).
- `recordResult`: `maskSecrets(evidence.fullText).text` first; the size checks, the 200-character `text` and the
  payload (and so the journal) use it.
- `commander`: an `error` card's `text` is `maskSecrets`ed (`agent.error`); a `summary` card's `fullText` from the core
  is `maskFullText`ed (`turn.summary`). `turn.tool` comes masked from the recaps (Task 3); `question.open`'s questions
  from the readings (Tasks 15, 16).
- `commander`, `commander_question`: the permission's `dialog` is `maskSecrets`ed whole where it is taken (`:546-547`),
  before it is kept in `this.questions`, so both `question.open` and `status`'s `openQuestion` carry it masked (spec
  Decision 8). The reading's own `dialog` stays raw (Task 15).
- `services/wifi.ts`: the view's agent names are masked whole where the view lands (`refresh`'s `.then`: `view = {
  ...next, agents: next.agents.map((a) => ({ ...a, name: maskSecrets(a.name).text })) }`), so `agents.list` and
  `focus.changed`'s `name` read them masked. The service's `recent` is `core.turns.recent(agentId, n).then((turns) =>
  turns.map(maskStoredTurn))`: the one read behind `agents.list`'s headline (`latestRecap`) and the `recap` request's
  turns (their `recap`, `text` and stored `fullText`), as the dial's restore is (Decision 8). Masked there once:
  `latestRecap` and the `recap` request do not mask again; `latestRecap` collapses and cuts at 200 after it (a cut of
  masked text can split `[secret]`, never a key).

- [ ] **Step 1: Write the failing tests**: `results.spec.ts` `a result's full text with a key is masked in fullText and
  text`; `service.spec.ts` `an agent.error text with a key is masked`, `a turn.summary's full text at its 8192 B cap
  ending mid-key shows no fragment`, `a permission prompt's dialog with a key is masked in question.open and status`;
  `wifi.spec.ts` (through the service's requests, as the existing tests reach them) `agents.list names an agent with a
  key masked, and its latest headline too` (a stored recap whose 180 cut ended mid-key, ` +` kept, no fragment),
  `focus.changed names the agent masked`, `a recap request's turns are masked, a stored full text at 8192 B ending
  mid-key with no fragment, ask kept as asked`, and `a stored turn is masked once` (the `recap` request's `fullText`
  equals `maskFullText(raw)` on an input where a second pass would drop another word).
- [ ] **Step 2: Run** `npx vitest run src/lib/autonomous-device/results.spec.ts src/lib/autonomous-device/service.spec.ts src/services/wifi.spec.ts -t "key|masked"`. Expected: FAIL.
- [ ] **Step 3: Commit the red test** (`Wi-Fi device: test that a key in a result, an error, a card, a permission or a stored turn is masked (red)`).
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** `npx vitest run src/lib/autonomous-device/` and `npx vitest run src/services/wifi.spec.ts`, then
  `npm run test:core`. Expected: PASS, `services/wifi.ts` at 100%.
- [ ] **Step 6: Commit** (`Wi-Fi device: mask a key in a result, an error, a card, a permission and a stored turn`).

---

## Open question (new, from the update)

1. **Two questions of one multi-question dialog that mask to the same words** (Decision 8's "questions" half). The
   screen reading holds one question at a time (`QuestionView.question`; Claude Code's tabbed dialog and Codex's
   `request_user_input` show one question per screen), so it cannot see that another question of the same dialog
   masks alike and has no row number for a question. When two do, the core keys both by the same words
   (`announce` `key: view.question`, the reviewed path's `expectedQuestions.find(q => q.q === view.question)`), so the
   second question is never answered from a device. Options: (a) in a dialog with a tab bar, a question whose words
   hold `[secret]` always gains its tab's place, `(2)` (no clash detection; the tab bar's order read in
   `engines/kit/questionPane.ts`), Codex's single-screen questions left as they are; (b) leave it as a known case,
   named in the PR body; (c) another way. Task 15 takes the answer in place; nothing else waits on it.

## Verification

**Local gates, on the final head** (cli/AGENTS.md "Commands"; record each in the PR):
- `cd cli && npm run typecheck`.
- `cd cli && npm run test:core`: required (the orchestrator's receipt); `services/devices.ts`,
  `services/fleetRouter.ts` and `services/wifi.ts` change and stay at 100% per file. The final head is the rebased one
  (after `fix/dial-notice-always-rings` landed and Task 10 ran on top), so every gate here runs after the rebase. No file under `src/core/` or `src/harnessd/` changes, so
  `npm run test:harnessd` is not needed.
- `cd cli && npx vitest run src/architecture.spec.ts`: green with no new line (Task 16's receipt).
- The unit suite (`npm test`) runs on PR CI.

**End to end.** The harness isolates every run (cli/AGENTS.md rule 6, `e2e/harness/daemon.ts`): each daemon has a
throwaway `HOME`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and data folder, its own `PORT` and socket, a private tmux server,
fake Claude Code and Codex (`e2e/harness/fakeEngine.mjs`), a fake dial and Wi-Fi device (`fakeDial.ts`,
`fakeWifiDevice.ts`) and a fake backend (`fakeBackend.ts`) with test users. Never the real daemon (port 18473),
`~/.harness`, `~/.claude`, `~/.codex`, a real dial or production. Locally: `cd cli && TMPDIR=/tmp npx vitest run --config vitest.e2e.config.ts <files>`
(a short `TMPDIR` for the sockets, `e2e/harness/socketRoom.ts`; an arm64 Node).

1. **New:** `e2e/questions.e2e.ts` "a permission whose command holds a key reaches the window masked, and Yes runs the
   command as asked" (Task 15), Claude Code and Codex. PR CI runs it (`linux-e2e` runs the files a PR changes).
2. **Existing suites over the touched paths**, run once on the final head by hand with **Actions → CI → Run workflow**,
   `scope=linux-e2e`, `e2e_files`: `e2e/questions.e2e.ts e2e/questionsPhone.e2e.ts e2e/questions-edges.e2e.ts e2e/engineQuestionControl.e2e.ts e2e/otherEngines.e2e.ts e2e/lean.e2e.ts e2e/recapsProcess.e2e.ts e2e/recapsCompat.e2e.ts e2e/notifyTier.e2e.ts e2e/wifiDevice.e2e.ts e2e/cloudAgents.e2e.ts e2e/fleet.e2e.ts e2e/deviceOpencode.e2e.ts e2e/deviceOrca.e2e.ts e2e/devicesProcess.e2e.ts e2e/dialNeeds.e2e.ts`.
   What they hold: pane questions answered from the window and the phone (L), the other engines' readers and the lean
   bundle with their lazy chunk removed (Task 16's import of `secretMask.ts` must not tie the devices' code to that
   chunk), the recaps in their own process (C, D), the Wi-Fi device beside the dials (J), cloud agents (I), another
   computer's turns (N), opencode and Orca as outside sources (B, F). The full suite instead is **Actions → CLI end to
   end → Run workflow** (`cli-e2e.yml`, `workflow_dispatch`), also nightly; pick one of the two, once.
3. **Run by PR CI on its own** for these paths: `dial-hosts` (all of `cli/src/cable/hosts/` changes) and
   `windows-e2e` x64 (`cli/src/cable/` changes).

No check needs a person's own login or eye: every one runs on test accounts and fake devices. A look at a real dial is
not part of this plan. No new workflow is proposed.

**For the PR body:** the platforms (macOS, Linux, Windows); the clients that now show masked text besides the dial (the
window's turn recap, the phone's cards, the Wi-Fi device, the phone and desktop question notifications); the Wi-Fi
stream's latency bound (Task 18); the numbers before and after for the live reply (Task 9) and the stream's flush
(Task 18), saying if they ran on a busy machine; the `test:core` and architecture receipts.
