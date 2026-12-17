# Claude Code 2.1.351 waits that #5622 left unread in a pane ring Needs you (#5640)

## Intent

#5622 (PR #5638) gave Claude Code 2.1.351's waiting screens readers. It also found a set of waits it does not read in a
pane, and its ledger tracks each as `open: '#5640'`. While one of these is unread, a person away from the terminal is
never told the agent waits on them. This is part of Ken's "the dial rings when an agent waits".

None of these waits is named by a CHANGELOG bullet the #5625 lister lists, so the version gate could not have found
them. A wait the vendor adds without a CHANGELOG line is exactly what the gate is for. So this item also gives the
lister a second Claude Code source: the binary's own lines for the waits it raises.

## Goals

- **Every `open: '#5640'` entry closes.** Each of the eight in `cli/src/engines/waitingScreens/claude.ts` (#5638 head
  `02690e7a4a`) gets its outcome, and so does any of the issue's six waits they miss:
  - a reader with a capture;
  - a reader with a from-source fixture;
  - "not a wait", with a reason.
- **A second lister source.** The lister reads the Claude Code binary's wait lines as a source, so a new wait in a
  later version shows as a new source even with no CHANGELOG bullet.
- **`atStartupQuestion` without a kind name.** The engine's screen facet says when a reading shows a screen Claude Code
  asks before any conversation, and the core reads that one flag in place of `messageHold === 'trust_open'`.
- **Evidence:** red-then-green reader tests per screen, the lister's red-then-green tests on the new source, the core
  flag's test, and the `cli-core` receipt.

## Non-goals

- Codex. #5623 covers it.
- Any screen #5638 already reads. #5638's other Found items (the AskUserQuestion-quoting case, OSC 8 links, the
  60×20 wraps, the golden re-record, the fake engine's `!elicit`) stay out.
- Answering a dialog kind from the dial. As in #5479 and #5622, a screen read as a dialog (the billing notice, as
  `credits`) is answered in the terminal.
- Answering an install or a lasting setting from the dial (the PO on #5647, the same line as the dial skill's
  irreversible rule). A screen read as a question rings and shows every row on the dial, but only a one-session allow
  or a decline is answered there:
  - **From the dial:** computer use's `Allow for this session` and its Deny, the default offer's `No, keep current
    mode`, the setup review's `Discard and exit` and `Leave them`, the cloud launch's two No rows (`No, don't run hooks
    for cloud sessions`, `Not now`), teammate setup's `Cancel`, and the goal proposal's `Set this goal` (it sets this
    session's goal alone).
  - **On the computer:** `Install it2 now` (a package install), `Use tmux instead` (the teammate mode, not a
    one-session allow), `Looks good — save it`, `Remove them all` and `Pick which to remove` (the person's settings,
    the last through a pick of them), `Yes, set auto mode as my default permission mode` and `Yes, run hooks for cloud
    sessions`.
  - **How.** The reader marks such a row `onComputer` (`QuestionRow`, `engines/facets/screen.ts`). Every client is
    offered it with `(answer on the computer)` after its label, so the apps and the dials show it unchanged. An answer
    to it says "Answer it on the computer." and keys nothing: the core's drive refuses the step, the worker's protocol
    takes no step naming one, the worker's control presses nothing for one, and the core's own path has no key for
    one. A screen of only such rows still rings, and is answered on the computer.

## Anti-goals

- A capture against a real account, machine, network or cloud. "Claude wants to use your computer" and the teammate's
  network approval never run for real (the PM's note). A screen that cannot be reached with fakes is read from
  source, and the README names the binary offsets.
- A list of kind names in the core.
- A download in the offline check. The binary is fetched only when a version is snapshotted.

## Decisions

- **Leader01, 2026-12-17 (item comment):**
  - Follow #5622's shape.
  - "Not a wait" with a reason is an outcome.
  - Close each `open: '#5640'` ledger entry.
  - Fix the lister if it missed a source.
  - Widen `atStartupQuestion` past `trust_open` where a screen needs it.
  - A throwaway home and fakes only.
- **Leader01, 2026-12-17, on the brainstorm:**
  1. The binary's needs-input lines become a second source. The download happens only when snapshotting a version,
     from one fixed platform package, removed by its exact path.
  2. Close #5638's eight `open: '#5640'` entries, plus any of the six they miss.
  3. The facet names which kinds come before any conversation, and the core reads one flag in place of
     `messageHold === 'trust_open'`. This takes a kind name out of the core, so it is allowed. Follow cli/AGENTS.md's
     protect-the-core rules; the leader's `cli-core` receipt gates it.
- **Leader01, 2026-12-17, on the spec:** go. The delete path reads the same flag (a chat stuck at any
  before-conversation screen has no conversation to lose), with its test; the builder's three calls stand (the set in
  `engines/kit/screen.ts` and the protocol field; wait lines at most 80 characters, non-screens under `notAWait`;
  other baseline waits reported, not read).
- **The PM:**
  - Capture everything in a throwaway home with fakes.
  - "Not a wait" is an outcome. A notice that only informs is recorded as not a wait, with a reason.

## Design

### The screens

The eight open entries at #5638's head, with the issue's six mapped onto them:

| Ledger id | The issue's wait | Binary line (2.1.351) |
|---|---|---|
| `teammate-setup` | "Teammate setup needs your input" | the iTerm2-or-tmux choice (`needs_it2_setup`) |
| `session-goal-proposal` | "Claude proposed a session goal" | same |
| `computer-use-approval` | "Claude wants to use your computer" | "choose: allow or deny the computer-use action" |
| `teammate-network-host` | the teammate's network approval | "Waiting for leader to approve network access to" |
| `cloud-launch-question` | the cloud-session setup notice | "Your cloud session needs an answer before it can start" (`cloud_launch_question`) |
| `auto-mode-setup-review` | the auto-mode setup notice | "Auto mode setup is ready for review" and "…flagged some permission rules for review" (`auto_mode_setup_review`) |
| `auto-mode-default-offer` | none | "choose: make auto mode the default permission mode" |
| `auto-mode-billing-notice` | none | "Auto mode has a classifier billing notice to acknowledge" |

Each follows #5622's shape:
- **What it is.** Find out what the screen is in a pane: what Claude Code draws, and whether the turn waits on the
  answer.
- **How to reach it.** Capture it on 2.1.351 in a throwaway `HOME` and `CLAUDE_CONFIG_DIR`, in a private tmux server,
  against the local Messages API stub, fake keys by env only, and a logging stand-in for `open` and `BROWSER`
  (#5638's README). Where fakes cannot reach it (computer use, a cloud session, a teammate host approval are likely),
  build the fixture from the binary's strings and name their offsets.
- **How it ends.** It ends as one of:
  - a reader: a new dialog kind with a fixed line, or the reuse of an existing kind whose line reads true;
  - "not a wait", with the reason in the ledger and the readers' table (the PM's example: a notice that only
    informs).
- **A new kind takes #5638's whole path.** That is `PersonDialog` and its reader in `claude/screen.ts`, `dialogLines`,
  the dial usage contract and the backend's names, the Desktop's line, and `docs/product-measurement.md`. That costs
  three components, so a reuse wins where its line reads true.
- **Every capture** passes `fixtureRedaction.spec.ts`.

### The lister's second source

`cli/scripts/list-waiting-screens.ts claude <version>` reads the CHANGELOG as now. In the same run it also fetches the
binary of one fixed platform package, `@anthropic-ai/claude-code-linux-x64@<version>`:
- the tarball from the npm registry, about 317 MB unpacked;
- into the run's `mkdtemp` folder, which is removed by its exact path, also on failure;
- with every call bounded.

It adds a source per wait line:
- **id:** `need:<first 8 hex of sha256 of the line>`; `text` is the line; `where` is
  `claude-code-linux-x64@<version> binary`.
- **What a wait line is:** a whole short string in the binary (at most 80 characters from its start boundary to its
  end) that ends one of the wait-line shapes Claude Code uses for the waits it raises, the shape's end being the
  string's end. Prose that only contains a shape (tool permission texts, classifier reasons, system-prompt text,
  the builder check counted 70 such matches at 2.1.351) is not a wait line. The 2.1.351 binary shows these shapes:
  - "… needs your input", "… needs your answer", "… needs your approval", "… needs your review";
  - "… needs an answer before it can start";
  - "… is ready for review";
  - "… for review";
  - "Claude wants to …";
  - "Claude proposed …";
  - "… to acknowledge";
  - "Waiting for … to approve …".
- **Where a line starts.** It starts at a string boundary: Bun's string pool joins strings with no separator, so a
  lowercase letter, digit or closing mark directly followed by a capital letter marks one.
- **What the parser does.** It is a pure function in `cli/src/engines/waitingScreens/`, with a spec on real excerpts
  of the 2.1.351 binary. The exact shapes and boundary rule are fixed there.

These are heuristics, as the CHANGELOG's words are:
- **A shape no line has used.** A wait whose line takes one is missed until the shape list grows.
- **A line that moved in the pool.** It keeps its id, since the id hashes only its text.
- **A reworded line.** It shows as a new source to classify, which is the gate working.
- **A matched line that is no screen.** It is mapped by a `notAWait` screen whose reason says what it is. One such
  screen can map many sources of one kind, so no new ledger concept is needed.

The 2.1.351 baseline snapshot is run again with the new source and committed, so its new `need:` ids are
grandfathered. The eight screens map their `need:` ids, and every other `need:` source stays grandfathered as the
baseline's. Other waits the new source shows at the baseline are reported, not read here, under the scope rule:
- "choose: turn computer use on, turn it off, or not now";
- "choose: run ultraplan in the cloud";
- "choose: turn on Remote Control and send, or not now";
- "A message from another session needs your approval";
- "A hook run for this remote session requires confirmation".

### Before any conversation

- **Today.** `atStartupQuestion` (`cli/src/core/agents/close.ts`) closes an unused harness stuck at a question its
  engine asks before any conversation. It knows only `trust_open`, so the core names a kind.
- **The flag.** The screen facet gains one boolean on `ScreenReading`: `beforeConversation`. It is true when the
  reading shows a dialog the engine draws before it takes a first prompt. The kit computes it from the dialog kind,
  through a set beside `PERSON_DIALOGS` in `engines/kit/screen.ts`. That file runs in the core's process already and
  holds the kind sets; `core/` keeps no kind name. Because it is set from the kind, Codex's `trust` sets it too, as
  `trust_open` does today.
- **The worker protocol.** The field is added to `engines/worker/screenProtocol.ts`, a core file whose
  `screenReading()` check lists every field, so the reading crosses from the reader worker.
- **The core.** It reads `reading?.beforeConversation === true` in place of `messageHold === 'trust_open'`. It reads
  it in both places that name `trust_open`: `atStartupQuestion` (`core/agents/close.ts`, the close) and `atFolderTrust`
  (`core/main.ts`, the delete of an unused chat, `lib/purgeAgentService.ts`). A fix covers every case of the same
  cause. A chat stuck at any before-conversation screen has no conversation to lose, so the wider delete is right; a
  test shows an unused chat stuck at `bypass` is deleted at once, and one with a turn is not.
- **Which kinds.** `trust` (with the `.mcp.json` and CLAUDE.md-imports screens it covers), plus each kind that a
  capture or the source shows drawn before the first prompt. #5638's `bypass`, `api_key`, `org_settings` and
  `renderer` are candidates, as is `cloud-launch-question` if it reads as a dialog. Each kind added gets a
  closeAgentService test that a stuck harness at it is closed at once, and a test that a kind drawn mid-conversation
  does not set the flag.
- **The core rules.** cli/AGENTS.md's protect-the-core rules hold: no file added to the core's list, no new import from
  a component. `npm run test:core` is the local gate, and its receipt goes in the PR.

## Constraints

- **Where.** CLI, plus the backend's and Desktop's kind names only if a new dialog kind is added (#5638's path).
- **The core.** Three core files change: `core/agents/close.ts` and `core/main.ts` each change one read, and
  `engines/worker/screenProtocol.ts` gains the field. `engines/kit/screen.ts`, which the core loads, gains the set. No
  file is added to the core's list. The rows answered on the computer change four files the core loads:
  `lib/questionController.ts` (the offered label and the refusal), `engines/kit/questionPane.ts` (the step test it
  shares with the engines' control), `engines/worker/screenProtocol.ts` (the row's mark) and
  `engines/worker/questionControlProtocol.ts` (a comment: its closed field list already refuses the mark).
- **Order.** Code starts after #5638 merges. Its ledger, kinds and readers are this item's base.
- **The check stays offline.** Only the lister downloads.
- **Data.** A new dialog kind adds a `dial_needs_dialog_<kind>` count, a code and never words. Older backends drop
  unknown counters, as #5638 notes. Nothing else is stored, synced or exposed. If a new kind is added, the spec's
  Design section for it is #5638's, extended by one name.
- **Platforms.** The readers parse pane text, which is the same on macOS, Linux and Windows. Captures are taken on the
  Mac Studio. The lister's binary is the Linux x64 package on every host.

## Approaches

1. **(Picked) Binary wait lines as a second lister source, and a facet flag for the core.** A wait with no CHANGELOG
   line is caught at the next snapshot. It costs one large download per snapshot, and a heuristic parser over the
   string pool.
2. **Hand-added ledger entries only.** It is cheap, but the gate keeps the blind spot this item found.
3. **The binary's needs-input keys** (`cloud_launch_question`, `needs_it2_setup`, …) as the source. Keys are stable,
   but in the pool they cannot be told from the binary's other snake_case strings (feature flags, permission names)
   without structure the pool does not keep.

## Left to the builder

- The exact wait-line shapes and the boundary rule, fixed on the real 2.1.351 binary in the parser's spec. The six
  issue lines and the two auto-mode lines must all be found.
- Each screen's outcome and kind, from what a capture or the source shows.
- Which kinds set `beforeConversation`, each from evidence.
- Whether the tarball is fetched with `npm pack` or a bounded HTTPS download, and how it is unpacked.
