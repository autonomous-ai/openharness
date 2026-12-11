# Remove the tab leader: keys between any of the account's harnesses

Status: proposed by Ken (2026-12-11), approved by the PM on Diego's word (2026-12-11). The leader accepted the
builder's calls (2026-12-11). GitHub issue #5165.

## Intent

Ken: remove the "Make leader" feature, a tab's leader setting. No one uses it. Roles (who leads, who builds) are guided
by the process in `docs/joining.md`, not set in the product.

## Goals, non-goals, anti-goals

- **Goal.** The product has no tab leader:
  - no Make Leader in any menu or palette;
  - no Leader chip, badge or label;
  - no role lines in the teammate note;
  - no leader stored by the backend.
- **Goal.** `harness keys` goes from any harness of the account into any other harness of the account.
- **Goal.** `docs/joining.md` protects the PM by rule: no harness presses keys in the PM's tab.
- **Non-goal.** Changing what `harness send` or `harness show` reach (#5104 stays as it is).
- **Non-goal.** The leader as a process role in `docs/joining.md`. Only the product setting goes.
- **Anti-goal.** Keys into another account's harness or computer, or `C-c`, on any path.
- **Anti-goal.** An older Desktop or member computer breaking. Its leader write is accepted and does nothing, and its
  roster still parses.
- **Anti-goal.** Content or identifiers in logs or measures.

## Decided

**Ken (the issue, 2026-12-11):**
1. **Desktop:** the "Make leader" items in the tab and pane menus go, and so does the leader chip. The design doc and
   its gallery change in the same PR.
2. **CLI:**
   - The note drops its role lines ("You lead this tab…" / "<X> leads this tab…"). The teammate list and the marker
     line stay.
   - `harness keys`: any harness of the account may press keys in any other harness of the same account.
   - These stay: never `C-c`; never into another account's harness or computer; the target computer checks that the
     sender and the target are the same account.
3. **Shared tabs:** the roster carries no leader. An older roster's leader field is ignored.
4. **Backend:** it stops storing and serving the tab leader. An older Desktop's write is accepted and does nothing, so
   it never errors. Stored values are cleaned up.
5. **`docs/joining.md`:**
   - The start check "it must be the tab's leader" goes. The leader is the harness the user names, or gives the role.
   - New rule, word for word (PM): "No harness presses keys in the PM's tab."

**The PM (2026-12-11):** held to the item's Done when:
- red tests first;
- a backend test that an older client's leader write is accepted and ignored;
- a Flutter test that shows no leader item or chip;
- the design doc and gallery in the same PR;
- a `cli-core` receipt for core files;
- macOS, Linux and Windows.

**The leader (2026-12-11):**
- The builder's calls below stand.
- The migration logs its matched and modified counts (no ids), and a seeded-database test proves that only those two
  fields change and that the migration is idempotent.
- **The builder's calls on the builder check:**
  - A sender whose computer predates the account rules is refused. The older actions `press` and `press_account` go,
    so such a sender gets "unknown action", which it shows as `Update Harness on <computer>.`
  - A sender in none of the account's own tabs gets "Only a harness in your account's tabs presses keys.", counted
    under the existing `not_yours` measure.
- **A harness we share out stays fully ours** (Ken, 2026-12-11). Under "Can control" it sends, shows and presses
  keys like any of our harnesses. An earlier call to refuse its keys was dropped.
- **An incoming shared harness stays invisible both ways** (Ken, 2026-12-11). Another account's harness shared to us
  under "Can control" and placed in one of our tabs is in no note or list, and no send, show or keys go to or from it.
  Only the person types into it. That is today's behavior. Keep it, with a test that holds it.
- Later the same day (Ken): take backend/AGENTS.md rule 5's read-only production numbers, before now and after at
  release. Only the counts go in the PR.

## Approaches

- **A. Remove the setting everywhere, keeping compatibility shims at the edges (chosen).**
  - The roster keeps a `leader: null` field for older parsers.
  - The PATCH route still accepts `leader` and ignores it.
  - Keys go under a new action name, so an older receiver says "update" instead of refusing every key.
- **B. Keep the setting stored and hidden.** No Make Leader in the UI, but the rules still read a leader. Rejected:
  the keys rule would then depend on data no one can set, and it leaves dead code.
- **C. Drop the fields outright with no shims.** Rejected: an older member's roster parser and an older Desktop's PATCH
  would break.

## The change

### 1. Keys between any of the account's harnesses (CLI)

- **The rule.**
  - A harness of the account may press keys in any other harness of the account.
  - Sender side and target side both check:
    - the target and the sender are the account's own, by today's `inAccount` and `outside` rules: no guest's
      harness, no harness in another account's tab, no computer the account doesn't list;
    - the sender is not the target.
  - `C-c` and the key list, 16 keys per command, one digit, the 60-a-minute rate and the refusal budget stay.
- **Refusals that go.**
  - `NOT_LEADER` and `LEADS_TAB` go, with their lines.
  - `directory.ts` `leads()` goes, and `keysTab()` no longer prefers a tab the sender leads.
  - The command's log tab is a tab both share, else the sender's first own tab (call 4 of #5104 minus "the first tab
    the leader leads").
- **A new action name (call 2).**
  - Keys go under a new action, for example `press_keys`.
  - A 0.7.38 receiver (#5104) judges `press_account` by the leader rule and would refuse every command once no leader
    is served. Under the new name it answers `UNKNOWN_ACTION`, which the sender shows as `Update Harness on <computer>.`
  - The `press_account` and `press` handlers go (the builder's call below): an older sender gets "unknown action".
  - A 0.7.38 sender refuses locally (its own leader check) until it is updated.
- **Copy.**
  - `KEYS_USAGE`, `cli.ts` and the help lines say "any harness of your account".
  - The "if you lead a tab and it leads none" lines in `commands.ts`, `help.ts`, `SKILL.md` and
    `website/public/llms.txt` become "or answer it with harness keys"; `replyLocal.ts`'s, "or any harness of your
    account with harness keys".

### 2. The teammate note (CLI)

- `LEADER_ROLE` and `WORKER_ROLE` go, with `TabNote.leader`, `youLead` and `leaderLines`. So do the note's leader logic
  in `service.ts` and `followLeaders`.
- The shared-tab rules text no longer mentions a leader.
- The note's signature changes once for every harness, so every agent gets the new note once after the update.

### 3. Shared tabs (CLI)

- **The roster (call 1).** `roster.ts` keeps the `leader` field in the signed format, always written as `null`, so an
  older member's parser still accepts it. A leader in a received roster is ignored.
- **What goes:** `setLeader`, `leaderOf`, `ownLeader`, the `share_leader` action, and the roster's leader in `compose`.
  The fixtures' leader PATCH goes too.

### 4. Backend

- **The PATCH route (call 3).** `PATCH /api/agent-messages/tabs/:tabId` still accepts a body with `leader`. It ignores
  it and answers as today. `enabled` keeps working. `INVALID_LEADER` and `mayLead` go.
- **Reads.** `readAgentMessages` returns no `leader` and no longer reads rosters for it.
- **Schema.** `leaderMachineId` and `leaderAgentId` leave `AgentMessageTab`.
- **Cleanup (call 5).**
  - A one-off migration in `backend/src/lib/db/migrate.ts`, guarded by a marker in `migrations`, `$unset`s both fields
    on `agent_message_tabs`.
  - It logs its matched and modified counts, with no ids.
  - A test on a seeded database proves that only those two fields change and that a second run changes nothing.
- **Measures (call 4).** `not_leader` and `leads_tab` leave the contract and its backend copy. An older CLI's report
  naming them is dropped as an unknown metric (`health_cli_report_unknown_metric`), and nothing breaks.

### 5. The core (CLI)

- The core's allowed backend route for the leader PATCH (`cli/src/core/api.ts`, `MESSAGES_BACKEND_ROUTES`) goes. The
  core's AGENTS.md lines about it change.
- No new rule or request. A removal only. The PR carries a `cli-core` receipt.

### 6. Desktop

- **Menus.** These go:
  - "Make Leader / Remove Leader" from the native File menu (`SwarmTitlebar.swift`) and its checks;
  - the same item from the in-window menu bar and the swarm menu bus;
  - the palette commands `agent_messages.make_leader` and `.remove_leader`;
  - the screen's handlers.
- **Chips and rows.** These go:
  - the Leader chip and the Make/Remove Leader links in `pane_shared_chips.dart`;
  - the Leader badge and action in the People rows (`tab_people.dart`, `shared_tab_people.dart`);
  - "Leader" in the shared harness bar and panel;
  - the sidebar's leaders-first sort.
- **State.** `tabLeader`, `setTabLeader`, `clearTabLeader`, `_writeLeader`, `isTabLeader`, `leaderActionFor` and
  `toggleLeaderOf` go, along with `AgentMessageLeader`, `AgentMessageTabSetting.leader`, the `api_client` leader
  arguments and the shared-tabs model's `leader`.
- **The keys mark (call 6).** `⌨ <leader>` becomes `⌨ <sender>`. The design doc and its gallery (`pane-marks`) change
  in the same PR.
- **Tests.** A Flutter test clicks through the tab and pane menus and the pane chip and shows no leader item or chip.
  The leader-specific tests (`tab_leader_test.dart` and the leader cases elsewhere) go.

### 7. Docs

- **`docs/joining.md` (call 7).**
  - The start check "who leads (it must be the leader…)" and "tell each teammate it is the leader" go.
  - The builder check-in no longer reads "`<name>` leads this tab" from the note: with no leader line it waits for the
    leader's first line, as it already does.
  - New rule, word for word: "No harness presses keys in the PM's tab."
  - The keys rules that rested on the setting are rewritten to "any harness of the account".
- **`docs/design/2026-10-10-agent-messages.md`.** The leader label and the "Keys from a leader" section become "Keys
  between the account's harnesses".

## Design (docs/feature-design-rules.md)

Reviewed revision: ______  Reviewer: ______

1. **Growth.** Nothing new is stored. Two fields leave `agent_message_tabs`. The one-off migration `$unset`s them and
   writes one marker row in `migrations`, which is never deleted, as the existing markers are.
2. **Concurrency.**
   - The migration runs once, at schema time, under its marker, as the existing ones do.
   - A PATCH on the new backend writes no leader. During a rolling deploy, older API pods may still store leader fields
     after the job pod's migration ran. They are never read.
   - Keys are pressed one command at a time per pane, as today.
3. **Read cost.** `readAgentMessages` reads less: no leader fields, and no roster read for a leader. No new read.
4. **Scale.** No new list or cache.
   - Keys from any harness are bounded by today's 60-a-minute rate and the refusal budget, on both computers.
   - The metric that warns first is unchanged: the keys rate refusals.
5. **Compatibility.**
   - **An older Desktop:**
     - its leader write is accepted and does nothing;
     - its read of a tab setting gets no `leader`, which it already treats as none;
     - its menus offer Make Leader, which does nothing.
   - **An older member computer:** its roster parser gets `leader: null`.
   - **A 0.7.38 computer:**
     - receiving: the new action name is unknown to it, so the sender says "Update Harness";
     - sending: it refuses locally until it is updated.
   - **Older CLI reports** naming `not_leader` or `leads_tab` are dropped as unknown metrics.
   - **Readers of `tab.leader`** (searched; plan to confirm): `directory.ts`, `service.ts` (note, `followLeaders`),
     `keyPress.ts`, `keySend.ts`, `sharedTabs*.ts`, `roster.ts`, and Desktop's `tab_settings.dart`, `app_state.dart`,
     `agent_messages.dart` and `shared_tabs_model.dart`. All go or ignore it.
6. **Migration and rollback.**
   - Order: backend first (the PATCH ignores `leader`, reads serve none, the migration runs), then the CLI, then
     Desktop.
   - **Read-only production numbers** (backend/AGENTS.md rule 5; Ken, 2026-12-11), before the change (2026-12-11):
     `agent_message_tabs` has 73 rows, 50 of them with a leader set. Data is 16,834 B (storage 53,248 B), and its 2
     indexes take 73,728 B. The numbers after are taken at release, read-only.
   - The after-release count also counts rows where either leader field exists. If it is not 0, the next backend
     release reruns the unset under a `-v2` marker.
   - The migration also logs its matched and modified counts, with no ids. A seeded-database test proves that only the
     two fields change and that a second run changes nothing.
   - Rolled back: the previous backend reads no leader on any tab (all unset), which it treats as none. Desktop offers
     Make Leader again, and setting one works again.
7. **Audience.**
   - Keys reach only the account's own harnesses, on the account's own computers. The target computer checks, as
     today.
   - No data is newly exposed: a field is removed.
   - Accepted risk (the leader, 2026-12-11, on Ken's decision): any harness of the account may answer another
     harness's permission dialog with keys, with no person in between; before this change a tab's leader already
     could. Agents are guided by rules: never C-c, no keys into the PM's tab (docs/joining.md), and no keys across
     accounts (code).
   - Logs and measures carry codes and counts only.
8. **Identity.** Keys are pressed as the account's owner, on the owner's own computers, as today. A guest's harness and
   another account's are refused.
9. **Failure.**
   - Every keys refusal is named, as today, minus the two that go.
   - An older receiver gives `Update Harness on <computer>.`
   - The migration's failure is logged and it retries at the next start, since its marker is not written.
10. **Platforms.** macOS, Linux and Windows run the same CLI and backend change. Desktop menus change on all three. The
    native File menu row is macOS-only (`SwarmTitlebar.swift`).

## Tests (each red first)

- **Keys:**
  - from a harness that leads no tab into another harness of the account: pressed (local and across computers);
  - into another account's harness: refused;
  - `C-c`: refused;
  - an incoming shared harness (another account's, in our tab): in no note or list, and no send, show or keys go to
    or from it (a guard test: today's behavior);
  - the target computer refuses a sender outside the account;
  - an older receiver (0.7.38 shape) gives `Update Harness on <computer>.`
- **Note:** no role lines.
- **Shared tabs:** the roster is written with `leader: null`; a received roster's leader is ignored.
- **Backend:**
  - a PATCH with `leader` is accepted and ignored, and `enabled` still works;
  - a read serves no `leader`;
  - the migration on a seeded database changes only the two fields and is idempotent.
- **Desktop:** a click-through shows no Make Leader in any menu and no Leader chip or badge; the keys mark names the
  sender.
- **E2E:** `agentKeys`, `agentMessagesAccount` and `sharedTabs` updated (keys from a non-leader work, no leader PATCH).

## Left to the builder

- The new action's name.
- How the PATCH body's `leader` is ignored (parsed and dropped).
- The exact copy, checked by the final review.
