# A Claude Code or Codex version counts as verified only with its waiting screens read (#5625)

## Intent

Each new Claude Code or Codex version can add a screen that waits on the person: a dialog, a prompt, a menu. A wait
Harness cannot read never rings as Needs you on the dial, the phone or the window, and the agent sits there unseen. This
is part of Ken's "the dial rings when an agent waits". Today nothing checks a new version for such screens before
Harness counts it as known. Codex has a version gate (`NEWEST_VERIFIED_CODEX`, checked against Codex's hook hash scheme
only), and Claude Code has none.

This item adds the gate and the check, not the captures. #5622 (Claude Code) and #5623 (Codex) capture and read the
screens already open today.

## Goals

- **Code over prompts:** a program lists each version's candidate waiting screens from the vendor's own sources, and an
  offline check fails while any new one has no outcome. A person or agent decides each outcome; the program checks the
  decision is there and holds.
- **One way:** Claude Code gets `NEWEST_VERIFIED_CLAUDE` beside `MIN_CLAUDE`, under the same rule as
  `NEWEST_VERIFIED_CODEX`.
- **Evidence:** a red-then-green test that a version with an unlisted new screen does not count as verified, and the doc
  for the verify step.

## Non-goals

- No captures or readers for the screens #5622 and #5623 list. Their ledger entries start `open`.
- No `dial_claude_version_*` counter and no `claudeVersionBucket`: the constant only (decision 1). Counting Claude
  versions can be its own item.
- No raise of either verified version.
- Nothing in `scripts/` or `.github/` (the PM's note): everything lives in `cli/`, so the PR needs no hand merge.

## Anti-goals

- A check that only checks a list someone typed. The lister reads the vendor sources, and the check compares the
  ledger with the lister's committed output.
- A check that fails on `main` the day it lands, before #5622 and #5623 have a chance to land (hence the baseline).
- Network in the check. PR CI runs it offline; only the lister reaches the vendor.

## Decisions

- Leader01, 2026-12-17: the plan as read in
  https://github.com/autonomous-ai/openharness/issues/5625#issuecomment-7799701179 is right.
  - **Decision 1:** the Claude Code gate is the constant only.
  - **Decision 2:** the open baseline. Its versions sit in one named constant, and each open entry names its item.
- The PM: in `cli/` if it can be (it can).
- Leader01, 2026-12-17, on the spec: approved with the builder's three calls (`queued` and `quota` kinds, captures
  stay in place, verified means one exact version), `NEWEST_VERIFIED_CLAUDE = '2.1.351'` and the baseline as stated;
  the lister's clone in a temporary folder removed by exact path.
- Leader01, 2026-12-17, on the plan: the `quota` kind's reader is `failedKindOf(text, now) !== 'other'`
  (`cable/ringCounts.ts`), which covers both quota stops and Codex's "Selected model is at capacity"; Codex's
  request_user_input is `open: '#5623'`, since its only capture (`lib/__fixtures__/question-codex.txt`) states no Codex
  version, so #5623 captures it on its pinned version.
- Leader01, 2026-12-17, on PR #5636 (Ken's "each new one gets a capture and a reader"): a source newer than the
  baseline maps to a screen with a capture (or a from-source fixture) at or after the source's version (rule 8).
- Ken, through the PO's map: the three parts of #5622, #5623 and #5625.

## Design

### Words

- **Source:** one thing in a vendor's own sources that can draw a screen waiting on the person, as the lister finds it.
  Each has a stable id.
- **Screen:** one waiting screen, as Harness names it, in an engine's ledger. A screen maps one or more sources.
- **Snapshot:** the lister's output for one engine at one version, committed as a fixture.
- **Baseline:** the versions the check grandfathers, one per engine, in one named constant.

### Sources (the lister)

`cli/scripts/list-waiting-screens.ts <claude|codex> <version>`, run as the other `.ts` scripts in `cli/scripts/` are.
- It fetches the vendor source with `git` into a temporary folder: one shallow, sparse, blob-less clone per run, no REST
  calls per file.
- The clone lives in a temporary folder of its own (`mkdtemp`), removed at the end by that exact path, also on failure.
- It writes `cli/src/engines/<engine>/__fixtures__/screen-sources-<version>.json`:
  `{ engine, version, vendorRef, sources: [{ id, version?, where, text }] }`, sorted by id.
- The parsing is pure functions under `cli/src/engines/waitingScreens/`, each with a spec over small inputs.
- The script only fetches and writes.

**Claude Code**
- Input: `CHANGELOG.md` of `anthropics/claude-code`, all versions up to `<version>`.
- Every bullet that starts `Added` or `Changed` and names a waiting surface (`dialog`, `prompt`, `approval`, `approve`,
  `confirm`, `consent`, `warning`, `menu`, `picker`, `asks`, `sign-in`; the exact list is the planner's, its spec fixed
  on real CHANGELOG lines) is a source.
- Its id is `<version>:<first 8 hex of sha256 of the bullet text>`; `where` is `CHANGELOG.md ## <version>`.

**Codex**
- Input: `codex-rs/tui/src` at the tag `rust-v<version>` of `openai/codex`.
- Sources, each its own id kind:
  - `view:<TypeName>`: every `impl BottomPaneView for <TypeName>` (`bottom_pane/bottom_pane_view.rs`'s trait).
  - `loop:<path>`: every non-test file that runs its own event loop (`event_stream(`), as `update_prompt.rs`,
    `model_migration.rs` and `cwd_prompt.rs` do; the onboarding steps likewise.
  - `select:<path>`: every non-test file that builds a `SelectionViewParams`, the generic list the rate-limit nudge and
    other popups use.
- A file whose content changes keeps its id. A source of a new kind, a renamed view or a new file shows as new.

The patterns are heuristics. A wait they miss is what #5622 and #5623 find by hand. A later version that shows a new
shape is the moment to widen the patterns, and the lister's spec holds that change.

### Ledger (the screens)

One TypeScript module per engine, `cli/src/engines/waitingScreens/{claude,codex}.ts`. Only the check's spec imports it,
so it is not in the shipped bundle (the planner confirms). Each screen:

```ts
{ id: 'mcp-sign-in', since: '2.1.349', sources: ['2.1.349:1a2b3c4d'], outcome: … }
```

with exactly one outcome:
- `{ read: Kind, captures: Capture[] }`: Harness's reader reads each capture as `Kind`.
- `{ read: Kind, fromSource: string, captures: Capture[] }`: a screen that cannot be reached without a real account or an
  org. Its capture is built from the vendor path named in `fromSource`, or transcribed from a screenshot.
- `{ notAWait: string }`: the reason it never waits on the person (person-started, it times out by itself, and the
  like).
- `{ open: '#<item>' }`: allowed only for a screen whose `since` is at or before the engine's baseline.

`Kind` and the reader the check runs for it:
- read by the engine's `screen.inspect`:
  - `question`: `reading.question` is a question and not an approval dialog;
  - `permission`: it is an approval dialog;
  - a `PersonDialog` (`trust`, `sign_in`, `account`, `update`, `model`, and any kind #5622 or #5623 add):
    `reading.dialog` is that kind;
  - `queued`: `reading.queued` shows the queued line or its opened view (Codex's queued question, #5520, which reads
    as no question by design).
  - Each capture reads as one kind in the question watcher's order (a whole question first, then a dialog, then a
    queued question), so a pane reads as what the watcher rings for, never a cut dialog or answers already sent.
- `quota`: `cable/ringCounts.ts`'s `failedKindOf(text, now) !== 'other'` (`quotaStop` first, then Codex's capacity
  sentence). These are the usage-limit and capacity texts a turn ends with, which ring as Needs you.

A `Capture` is `{ file, version }` or `{ file, export, key, version }`:
- `file` is a repo path under `cli/src`, in whatever fixtures folder holds it today (`lib/__fixtures__/permission-claude.txt`,
  `engines/codex/__fixtures__/…`, `cable/__fixtures__/quotaStops.ts`).
- `export` and `key` name one entry of a fixture module (a row of `quotaStops.ts`, the account dialog's strings in
  `lib/__fixtures__/takeoverScreens.ts`).
- `version` is the vendor version it was taken on, stated in the ledger from the file's name or its README, never
  guessed.

No capture is moved, renamed or taken again for this item.

The seed is today's knowledge:
- The screens already read and captured: tool permission, AskUserQuestion, trust, sign-in, account, the usage-limit
  menu and the auto-mode block for Claude Code; exec approval, the queued question, trust, the hooks review, capacity
  and the usage limit for Codex. Each maps to the captures that exist.
- #5622's and #5623's lists as `open`, and Codex's request_user_input as `open: '#5623'` (its capture states no
  version).
- Sources at or before the baseline need no mapping, so the seed covers the screens, not every baseline source.

### Gate and baseline

- `NEWEST_VERIFIED_CODEX` stays `0.174.0`. Its comment says it is checked against the hook hash scheme and the waiting
  screens check (this doc).
- `NEWEST_VERIFIED_CLAUDE = '2.1.351'` beside `MIN_CLAUDE` in `cli/src/devices/claudePlugin.ts`: the version the PO's
  map reviewed the CHANGELOG to. Nothing but the check reads it today. That is Codex's way too: its bucket feeds a
  counter and nothing else.
- **A verified version is one exact version** for this check: the snapshot is that version's, and a patch above it
  is not checked. `codexVersionBucket` keeps counting every patch of `NEWEST_VERIFIED_CODEX`'s minor as `known`, as
  its counter's contract says (that is about the hook hash scheme, and changing it is out of scope). Claude Code is
  all 2.1.x, so a minor-wide rule would cover every Claude Code version; exact is the one rule that holds for both.
- `WAITING_SCREENS_BASELINE = { claude: '2.1.351', codex: '0.174.0' }`: one named constant beside the ledger, today's
  verified versions. Its comment says it never moves up. A raise of a verified version above the baseline is what the
  rule bites on.

### The check

The pure function `verifyProblems(engine, version, ledger, snapshots, baseline, reader)` returns a list of problems, each
naming the screen or source and what is missing:
1. A snapshot exists for `version`, and one for the baseline.
2. Every source in `version`'s snapshot whose id is not in the baseline snapshot maps to a screen in the ledger.
3. Every screen with `since` above the baseline has an outcome other than `open`.
4. Every `open` names an item (`#<digits>`).
5. Every capture exists, its `version` is at or above the screen's `since`, and the reader for the screen's `Kind`
   (Ledger) reads it as that kind.
6. Every `notAWait` has a reason.
7. Every ledger `sources` id exists in some committed snapshot of that engine.
8. Every source new since the baseline that a `read` screen maps (with or without `fromSource`) has, in that screen, a
   capture at or above the source's version: each new one gets a capture and a reader, never only an older capture
   of the screen it joins. A source's version is its own `version` (Claude Code's CHANGELOG section), else the lowest
   version among the engine's committed snapshots at or above the baseline that list it (Codex). A `notAWait` screen
   needs no capture.

`cli/src/engines/waitingScreens/check.spec.ts` asserts `verifyProblems` is empty for each engine at its
`NEWEST_VERIFIED_*`. It runs in PR CI with the CLI's vitest suite.

**Red then green:** the spec first gives `verifyProblems` a snapshot one version above the baseline holding one source
not in the baseline snapshot and in no screen, and expects that problem. It fails before the check exists, and passes
after. Each other rule gets one case of its own.

### The verify step (doc)

A section in `docs/engines.md`, "Verifying a new Claude Code or Codex version":
1. Run the lister at the new version and commit its snapshot.
2. Run the check at that version (`NEWEST_VERIFIED_*` raised in the working tree): its problems are the new sources.
3. For each new source, add or extend a screen:
   - capture it in a throwaway home with fakes, never a real account (#5622's capture rules), and give it a reader;
   - or take it from source, when no fake reaches it;
   - or name it not a wait, with the reason.
4. For Codex, the hook hash scheme check as before (docs/plans/2026-12-07-codex-0174-hook-trust-design.md).
5. Raise `NEWEST_VERIFIED_*` in the same pull request, the check green.

## Constraints

- `cli/` only.
- The check is offline and fast: it reads committed files and runs the readers on a few dozen captures.
- The lister is bounded: one clone per run, the CHANGELOG or one `tui/src` tree.
- Data: nothing stored, synced or exposed at run time. The snapshots hold only public vendor text and paths. No Design
  section under docs/feature-design-rules.md.
- Platforms: the check runs wherever the CLI's suite runs (Linux in PR CI, macOS locally). The lister needs `git` and
  runs on macOS or Linux, a developer's step. The doc says so.

## Approaches

1. **(Picked) Lister snapshot + ledger + offline check.** The program finds candidates from the vendor sources, people
   decide each, and the check holds every decision. It costs one committed snapshot per verified version.
2. **A hand-written ledger only.** It checks that each listed screen has a capture and a reader, but nothing checks that
   the list is whole. That breaks "code over prompts" for the listing step.
3. **The check fetches the vendor sources itself.** It would always be up to date, but it puts network in PR CI and
   makes a vendor's push redden unrelated pull requests.

## Left to the builder

- The exact keyword list and patterns, fixed by specs on real vendor text.
- File names inside `cli/src/engines/waitingScreens/`, and how the script runs.
- The seed entries' ids and which captures each maps.
- Whether a covered seed screen whose capture predates `since` (a screen first read from source) needs `fromSource`.
