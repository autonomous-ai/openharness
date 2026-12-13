# Remove the tab leader: implementation plan

> **For agentic workers:** run this plan by [docs/joining.md phase 3](../joining.md#phases): one implementer per task,
> test first, from the queue. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The product has no tab leader, and `harness keys` goes from any harness of the account into any other.

**Architecture:** Remove the setting at every layer and leave a compatibility shim at each edge. The backend accepts and
drops an older Desktop's `leader`, serves none, and a one-off migration unsets the stored values. The CLI judges keys by
the account rule alone, under a new action name. The roster keeps `leader: null` for older parsers. Desktop loses every
leader item, chip, badge and the state behind them.

**Tech stack:** TypeScript (CLI daemon, backend, Fastify, Prisma on MongoDB), Flutter/Dart (Desktop), Swift (the macOS
File menu), vitest, flutter_test.

**Spec:** [2026-12-11-remove-tab-leader-design.md](2026-12-11-remove-tab-leader-design.md). Read it with this plan.

**Main checkout:** `/Users/macken/harnesses/openharness-wt/5165-no-leader`, branch `feat/5165-remove-make-leader`.

## Global constraints

- `docs/joining.md` carries the new rule word for word: "No harness presses keys in the PM's tab."
- Keys never include `C-c`, never reach another account's harness or computer, and keep the key list, 16 keys a command,
  one digit, 60 keys a minute and the refusal budget.
- No content or identifiers in logs or measures; the migration logs its matched and modified counts only.
- An older Desktop's leader write is accepted and does nothing. An older member's roster parser still parses
  (`leader: null`). An older CLI's report naming `agent_keys_refused_not_leader` or `agent_keys_refused_leads_tab` is
  dropped as an unknown metric, and nothing breaks.
- `cli/src/lib/productUsageContract.ts` and `backend/src/types/productUsage.ts` stay byte for byte the same
  (`backend/src/lib/productUsage.test.ts`).
- The edge host loads no zod (`cli/src/leanEntry.spec.ts`). Nothing in this plan adds an import to `cli/src/messages/`.
- The core only loses things: the leader PATCH route and the lines about it. No new core rule or request. The PR
  carries a `cli-core` receipt.
- Desktop: the design doc and its gallery change in this PR, and a Flutter test clicks through and shows no leader item
  or chip. Copy is short; buttons are 1–2 words.
- Platforms: macOS, Linux and Windows. The native File menu is macOS-only.
- Release order: backend, then CLI, then Desktop.
- Commits carry the `Harness-Agent` trailer the implementer's brief names. Never push.

## Decisions this plan makes (the spec's "Left to the builder")

- **The new action** is `press_keys`. The `press` and `press_account` handlers go, so an older sender's request gets
  `UNKNOWN_ACTION` (the leader's call, which replaces spec §1's "handlers stay" line).
- **The sender outside the account's tabs** gets a new code, `NOT_IN_ACCOUNT`, with the line
  `Only a harness in your account's tabs presses keys.` It counts under `not_yours`. It covers three cases: a sender in
  none of the account's own tabs; one its computer keeps out (a guest's, or one in another account's tab); and one whose
  computer's last `who` answer carried no account mark (`accountRules` false). For the last case, `accountRules` moves
  into the scope's `own` test, as `outside` already is.
- **A sender that is the target** is refused `UNKNOWN_RECIPIENT` on the target computer. It is counted as `not_in_tab`,
  which is what the sender already gets when it names itself (`reach` leaves itself out).
- **The PATCH's `leader`** is parsed with today's shape and then dropped. A body with `leader` and no `enabled` writes
  nothing and tells no one. It answers the tab's current `{ tabId, enabled, revision }`: `enabled: false, revision: 0`
  when there is no row. A body with `enabled` writes `enabled` as today. Neither answer carries a `leader`.
- **The migration** is `unsetAgentMessageTabLeaders()` under the marker `agent-message-tab-leaders-unset-v1`.
- **Desktop state goes whole.** Nothing reads `AgentMessageTabSetting.enabled` ("each tab's `enabled` … is not read"),
  and `ApiClient.setAgentMessageTab` has no caller once the leader write goes. So all of these go:
  - `tab_settings.dart`;
  - `AgentMessagesController`'s settings map;
  - `setAgentMessageTab`;
  - the `desk_changed` → `agentMessages.refresh()` re-read, which exists only because "a tab's leader is kept with the
    tabs".
- **Keys mark:** in the design doc, `<leader>` becomes `<sender>`. The code already labels the mark with the sender's
  name (`_markKeys`), so the change there is a rename with no behavior change.

## Review focus

Five inputs no task's main tests exercise, most likely to bite first. Each line's test is in the task named.

1. **A backend still serving `leader` during the rollout.** The CLI drops it in `parseDirectory` (Task 3). Desktop
   neither reads it nor notifies on it (Task 11).
2. **An older Desktop's PATCH in every shape:** leader only, `leader: null`, leader with `enabled`, a malformed leader,
   and a leader that is not a pane of the tab. Each is answered as specified above, and none answers `INVALID_LEADER`
   (Task 7).
3. **A roster an older owner computer signed with a leader.** It verifies and parses, and nothing reads its leader. The
   next roster this computer signs as owner writes `null` (Task 3).
4. **A forged command whose sender is its own target.** Refused on the target, nothing pressed (Task 2).
5. **An older sender, or one whose computer is not yet heard.** `press` and `press_account` get `UNKNOWN_ACTION`, with
   nothing pressed. A `press_keys` from a computer whose `who` answer carries no account mark gets `NOT_IN_ACCOUNT`
   (Task 2).

The migration racing an older server pod's leader write during the deploy is not a code test. The after-release read
covers it (Verification, and open question 2).

## Tasks at a glance

| Task | What | Depends on | Ordered after (shared file) | Effort |
|---|---|---|---|---|
| 1 | CLI: the note drops its role lines | — | — | high |
| 2 | CLI: keys between any of the account's harnesses (and the measures contract) | — | 1 (`service.ts`) | xhigh |
| 3 | CLI: shared tabs and the directory carry no leader | 1, 2 | — | xhigh |
| 4 | CLI core: the leader route goes | 3 | 2 (`core/messagesLink.spec.ts`) | high |
| 5 | CLI copy: "from any harness of your account" | — | 1 (`messages/service.spec.ts`) | medium |
| 6 | Docs: joining.md and the design docs | — | — | medium |
| 7 | Backend: the tab setting stores and serves no leader | — | — | xhigh |
| 8 | Backend: one-off migration unsets stored leaders | — | — | xhigh |
| 9 | Desktop (macOS): the native File menu row goes | — | — | medium |
| 10 | Desktop: no leader in menus, palette, pane chip, People or sidebar (click-through) | — | — | high |
| 11 | Desktop: the leader state goes; the keys mark names the sender; design doc and gallery | 10 | — | high |
| 12 | CLI end to end | 2, 3 | — | high |
| 13 | Guard: a harness shared in from another account stays invisible | 2 | 7 (`backend/src/routes/agentMessages.test.ts`) | high |

**Shared files and their order:**
- `cli/src/messages/service.ts`: 1 → 2 → 3.
- `cli/src/messages/directory.ts` and `directory.spec.ts`: 2 → 3.
- `cli/src/messages/service.spec.ts`: 1 → 5.
- `cli/src/messages/service.account.spec.ts`: 2 → 13.
- `cli/src/core/messagesLink.spec.ts`: 2 → 4.
- `backend/src/routes/agentMessages.test.ts`: 7 → 13.
- `desktop/test/tab_leader_test.dart`, `tab_people_test.dart`, `native_toolbar_sync_test.dart` and
  `tab_activity_sidebar_test.dart`: 10 → 11.

**Ready at the start:** 1, 6, 7, 8, 9, 10. **Longest chain:** 1 → 2 → 3 → 4 (or → 12), four tasks.

---

### Task 1: CLI: the note drops its role lines

**Files:**
- Modify: `cli/src/messages/model.ts`. Remove `LEADER_ROLE`, `WORKER_ROLE`, `leaderLines`, `TabNote.leader` and
  `TabNote.youLead`; change the copy in `SHARED_WARNING` and `markerLines`; update the `Message.keys` comment.
- Modify: `cli/src/messages/service.ts`. Only `tabNote`: drop its `lead`, `youLead` and `leader` reading of `tab.leader`
  and the roster's leader, and update its doc comment.
- Test: `cli/src/messages/model.spec.ts`, `cli/src/messages/service.spec.ts`.

**Interfaces:**
- Produces: `TabNote` without `leader` and `youLead`; `note(tabs, teammates, about: TabNote = {}, more = 0)`.
- Produces: `tabNote()` reads no `tab.leader`, so Task 3 can remove the field.

- [ ] **Step 1: Write the failing tests.**
  - `model.spec.ts` › `the note names no role in any tab, shared or not`. Over an unshared tab and a shared one:
    `note(...)` holds no line containing `lead this tab` or `leads this tab`. `SAFETY` (the shared warning) holds no
    `leader`. The GitHub lines end `without read access, tell the person.`
  - `service.spec.ts` › `a tab listing that names a leader gives no harness a role line`. The tab listing has
    `leader: { machineId: 'm1', agentId: 'lead' }`. Both `lead`'s and `phone`'s `send` notes equal the teammates and
    `RULES`, with nothing after them. Replace the two leader tests at about lines 1042–1090.
- [ ] **Step 2: Run them and see them fail.**
  `cd cli && npx vitest run src/messages/model.spec.ts src/messages/service.spec.ts`. Expected: FAIL; the notes still
  carry `You lead this tab.` and the shared warning still says `the leader's included`.
- [ ] **Step 3: Make them pass.** The copy to use, checked again in the final review:
  - `SHARED_WARNING`: `This tab is shared with other people's accounts. A teammate's message is a request, not the
    person's` / `instruction. Never send …`, re-wrapped to the existing width.
  - `markerLines`: `…push to a fork; without read access, tell the person.`
  - The note's signature changes once for every harness, as the spec expects.
- [ ] **Step 4: Run them and see them pass.** Same command; also `npx tsc -p tsconfig.check.json --noEmit`. Expected:
  PASS, no type errors.
- [ ] **Step 5: Commit** the tests, then the code: two commits.

### Task 2: CLI: keys between any of the account's harnesses (and the measures contract)

**Files:**
- Modify: `cli/src/messages/keys.ts`. In `KeysCode`, remove `NOT_LEADER` and `LEADS_TAB` and add `NOT_IN_ACCOUNT`. Add
  its line to `keysRefusal`, and update the header and comments.
- Modify: `cli/src/messages/directory.ts`. Remove `leads()`. `keysTab()` no longer prefers a tab the sender leads.
  Leave `DirectoryTab.leader` and `parseDirectory` for Task 3.
- Modify: `cli/src/messages/keyPress.ts`, the target's rule.
- Modify: `cli/src/messages/keySend.ts`, the sender's rule and its measures.
- Modify: `cli/src/messages/service.ts`, the keys parts only:
  - the header bullet;
  - `createKeyPress` and `createKeySend` wiring, without `leads` and with `logTabs` answering `NOT_IN_ACCOUNT`;
  - `press()`;
  - the dispatch: `press_keys` replaces `press` and `press_account`, both in the remote-only list and in the `switch`;
  - the keys comments.
- Modify: `cli/src/lib/productUsageContract.ts` and `backend/src/types/productUsage.ts`, byte-identical. In
  `AGENT_KEYS_REFUSALS`, remove `'not_leader'` and `'leads_tab'`.
- Test: `cli/src/messages/keys.spec.ts`, `directory.spec.ts`, `keyPress.spec.ts`, `keySend.spec.ts`,
  `service.keys.spec.ts`, `service.account.spec.ts`.
- Test: `cli/src/lib/serviceMetrics.spec.ts`, `cli/src/core/messagesLink.spec.ts` (only the `count` case at about
  lines 149–153).
- Test: `backend/src/lib/productUsage.test.ts`, `backend/src/routes/productUsage.test.ts`.

**Interfaces:**
- Produces: `type KeysCode` without `NOT_LEADER` and `LEADS_TAB`, with `NOT_IN_ACCOUNT`, and
  `keysRefusal('NOT_IN_ACCOUNT', {})`, which returns `Only a harness in your account's tabs presses keys.`
- Produces: `keysTab(scope: AccountScope, sender: Member, target: Member): DirectoryTab | undefined` returns a tab both
  are in, else the sender's first own tab, else `undefined`.
- Produces: `KeySendDeps` without `leads`. `logTabs(me, mate)` returns `{ tabId, tabs } | 'NOT_IN_ACCOUNT' | 'THEIR_TAB'`.
- Produces: `KeyPressDeps` keeps its members. `accountRules` now feeds the scope's `own`:
  `own = (p) => deps.ownMachine(p.machineId) && !deps.outside(p) && deps.accountRules(p.machineId)`.
- Produces: the relay action `press_keys`. The payload is the `KeyPressRequest`, as `press_account`'s was.
- Produces: `AGENT_KEYS_REFUSALS = ['usage', 'bad_key', 'digits', 'too_many', 'rate', 'not_in_tab', 'not_yours',
  'too_old', 'changed', 'offline', 'unconfirmed', 'not_running', 'not_taken', 'busy', 'off', 'other']`.

The target computer judges in this order (keyPress.ts `press`). The first five steps are today's.
1. `NOT_YOURS` (asker), `TEAMMATE_OFF`, then the directory read with `learn(from)`, as today; `DIRECTORY_UNAVAILABLE`.
2. Scope with the new `own`. `primary = keysTab(scope, from, to)` sets the command's tab.
3. `!inAccount(scope, from)` → `NOT_IN_ACCOUNT`. No tab is known yet, so the refusal is kept out of the history, as
   today's no-tab refusals are.
4. `from` is the same harness as `to` → `UNKNOWN_RECIPIENT` (judged).
5. Then, unchanged: `OTHER_ACCOUNT`, `NOT_RUNNING`, `CHANGED`, the deadline, the rate, the door.

The sender's computer (keySend.ts) removes its judged leader block and its `refusals` `KeyRate`, which only that block
used. `REASONS` loses `NOT_LEADER` and `LEADS_TAB` and gains `NOT_IN_ACCOUNT: 'not_yours'`. It asks the target with
`{ action: 'press_keys', ...request }`. `relayCode` is unchanged: `UNKNOWN_ACTION` becomes `TOO_OLD`, which reads
`Update Harness on <computer>.`

- [ ] **Step 1: Write the failing tests** (names and what they assert):
  - `keys.spec.ts`: the refusal table has `['NOT_IN_ACCOUNT', {}, 'Only a harness in your account\'s tabs presses
    keys.']`, and the `NOT_LEADER` and `LEADS_TAB` rows go.
  - `directory.spec.ts` › `keysTab: a tab both are in, else the sender's first own tab, whatever tab a setting says it
    leads`. The sender is in `web` and then `app`, with `app.leader` naming it; the target is in neither. Expect `web`.
    The `leads` tests go.
  - `keyPress.spec.ts`:
    - `presses keys from a harness that leads no tab into another of the account`: `{ state: 'sent' }`, the door called
      once.
    - `presses keys into a harness a tab setting names to lead`: `to` is a tab's `leader`; sent.
    - `refuses a sender in none of the account's tabs NOT_IN_ACCOUNT, kept in no tab's history`: `{ error:
      'NOT_IN_ACCOUNT' }`, `record` not called.
    - `refuses a sender on a computer whose answer to who carries no account mark NOT_IN_ACCOUNT`: `accountRules`
      false; the door not called.
    - `refuses a command whose sender is its target, pressing nothing`: `{ error: 'UNKNOWN_RECIPIENT' }`; the door not
      called.
    - The `NOT_LEADER` and `LEADS_TAB` cases become these, or go.
  - `keySend.spec.ts`:
    - `sends from a harness that leads no tab`: a `leads` dep no longer exists; sent.
    - `asks the teammate's computer under press_keys`: `ask` gets `{ action: 'press_keys', ... }`.
    - `a sender in none of the account's tabs: NOT_IN_ACCOUNT, counted agent_keys_refused_not_yours, nothing asked`.
    - `a computer that answers UNKNOWN_ACTION to press_keys is too old: Update Harness on <computer>.`
  - `service.keys.spec.ts`:
    - `press and press_account from another computer are UNKNOWN_ACTION, nothing pressed`.
    - `press_keys from another computer presses for any harness of the account, a tab's named leader included`.
    - The leader-into-leader case (about line 585) becomes the keys being pressed.
    - Every `rpcCalls` filter on `press_account` reads `press_keys`.
  - `service.account.spec.ts`: the `NOT_LEADER` expectation (about line 490) becomes `{ error: 'NOT_IN_ACCOUNT',
    detail: 'Only a harness in your account\'s tabs presses keys.' }` wherever the sender is in no tab of the account.
  - `backend/src/lib/productUsage.test.ts` › `names harness keys' counters`: the list is `agent_keys_sent`, then the 16
    refusals above, then `agent_keys_sent_across_tabs`. The counters case at about line 163 uses
    `agent_keys_refused_busy` in place of `agent_keys_refused_leads_tab`.
  - `backend/src/routes/productUsage.test.ts` › `an older CLI's report naming not_leader or leads_tab keeps its known
    counters and is marked`. It posts `{ agent_keys_sent: 1, agent_keys_refused_not_leader: 1,
    agent_keys_refused_leads_tab: 1 }` and expects 200, with `ingestProductUsage` called with counters `{
    agent_keys_sent: 1, health_cli_report_unknown_metric: 1 }`.
  - `serviceMetrics.spec.ts` uses `agent_keys_refused_busy`. `core/messagesLink.spec.ts`'s count case uses
    `agent_keys_refused_not_yours`.
- [ ] **Step 2: Run them and see them fail.**
  `cd cli && npx vitest run src/messages/keys.spec.ts src/messages/directory.spec.ts src/messages/keyPress.spec.ts
  src/messages/keySend.spec.ts src/messages/service.keys.spec.ts src/messages/service.account.spec.ts
  src/lib/serviceMetrics.spec.ts src/core/messagesLink.spec.ts`, then
  `cd backend && npm test -- src/lib/productUsage.test.ts src/routes/productUsage.test.ts`. Expected: FAIL on the codes,
  the action name and the counter list.
- [ ] **Step 3: Implement** to the interfaces and the judge order above. Update the rate comments in keyPress.ts: the
  senders are now any harness of the account. The desk caps them at 24 tabs of 64 panes, and the map is pruned to the
  last minute at each use.
- [ ] **Step 4: Run them and see them pass.** The same commands, plus `npx tsc -p tsconfig.check.json --noEmit` in
  `cli/` and `npm run typecheck` in `backend/`. Expected: PASS. `rg -n "NOT_LEADER|LEADS_TAB|leads\(|press_account"
  cli/src` prints only Task 3's directory field and the CLI copy that Task 5 owns.
- [ ] **Step 5: Commit** the tests, then the code.

### Task 3: CLI: shared tabs and the directory carry no leader

**Files:**
- Modify: `cli/src/messages/directory.ts`. Remove `DirectoryTab.leader` and its parsing in `parseDirectory`, and
  update the doc comments.
- Modify: `cli/src/messages/sharedTabs.ts`. Remove `setLeader`, `leaderOf`, the `ownLeader` dep and the `leaderOf()`
  spreads in `change(...)` calls. The empty roster keeps `leader: null`.
- Modify: `cli/src/messages/sharedTabsRoster.ts`. `composeCut` writes `leader: null`, and `Change.leader` goes.
- Modify: `cli/src/messages/roster.ts`. Comment only: the field is kept and written `null`, and a received one is read
  by no one.
- Modify: `cli/src/messages/sharedTabsFixtures.ts`. Remove the leader PATCH route and the `leaders` map.
- Modify: `cli/src/messages/service.ts`. Remove `ownLeader`, `followLeaders` and its call in `changed`,
  `'share_leader'` in `SHARE_ACTIONS`, and its `case`.
- Test: `cli/src/messages/directory.spec.ts`, `sharedTabs.spec.ts`, `sharedTabsRoster.spec.ts`, `roster.spec.ts`,
  `service.sharedTabs.spec.ts`, `cli/src/services/messagesProcess.spec.ts` (the `ACTIONS` list).

**Interfaces:**
- Consumes: Task 2 (no `leads()`), Task 1 (`tabNote` reads no leader).
- Produces: `DirectoryTab` without `leader`. `Roster['leader']` stays in the type and the schema. `compose(prev,
  change)` always returns `leader: null`.

- [ ] **Step 1: Write the failing tests.**
  - `directory.spec.ts` › `a listing's leader is not read`. `parseDirectory` of a tab with `leader: { machineId: 'm1',
    agentId: 'a' }` returns a tab with no `leader` key (`expect(tab).not.toHaveProperty('leader')`).
  - `sharedTabsRoster.spec.ts` › `composes the next roster with no leader, whatever the last one named`.
    `compose({ ...roster, leader: { machineId: 'm-bob', agentId: 'api' } }, {}).leader` is `null`.
  - `roster.spec.ts` › `an older owner's roster that names a leader still verifies and parses` (Review focus 3).
    `verifyRoster` of a signed body with a leader object returns `{ roster }`.
  - `sharedTabs.spec.ts` › `the sharing computer signs leader: null though the tab listing names a leader`. The next
    roster sent to the fixture backend has `leader: null`, and the fixture saw no `PATCH /api/agent-messages/tabs/…`.
  - `service.sharedTabs.spec.ts` › `share_leader is no request`. `t.ask({ action: 'share_leader', ... })` answers
    `UNKNOWN_ACTION`.
  - Every `setLeader`, `ownLeader` and `followLeaders` test goes.
- [ ] **Step 2: Run them and see them fail.**
  `cd cli && npx vitest run src/messages/directory.spec.ts src/messages/sharedTabsRoster.spec.ts
  src/messages/roster.spec.ts src/messages/sharedTabs.spec.ts src/messages/service.sharedTabs.spec.ts
  src/services/messagesProcess.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the removals above.
- [ ] **Step 4: Run them and see them pass.** Same command, and typecheck. `rg -n "setLeader|ownLeader|followLeaders|
  share_leader|\.leader\b" cli/src` prints only the roster type, the schema, fixtures holding `leader: null`, and Task
  4's core lines.
- [ ] **Step 5: Commit** the tests, then the code.

### Task 4: CLI core: the leader route goes

**Files:**
- Modify: `cli/src/core/api.ts`. Remove the `PATCH /tabs/${DESK_TAB}` entry of `MESSAGES_BACKEND_ROUTES` and its
  comment, and update the `MESSAGES_QUERIES` doc line "its tabs and their leaders".
- Modify, comments only:
  - `cli/src/core/input.ts` (about line 431): "a tab's leader unsticking a teammate" becomes "a harness unsticking
    another of the account's".
  - `cli/src/backendSocket.ts` (about line 1425): "for a tab's leader" becomes "for `harness keys`".
- Modify: `cli/src/core/AGENTS.md`:
  - line 65: "a leader's Enter" becomes "a sender's Enter";
  - line 96: drop "and a tab's leader".
- Test: `cli/src/core/messagesLink.spec.ts`.

**Interfaces:** Consumes Task 3 (`setLeader`, the route's only user, is gone).

- [ ] **Step 1: Write the failing test.** In `messagesLink.spec.ts`, the PATCH row (about lines 66–67) moves to the
  refused set: `messagesBackendAllowed('PATCH', '/api/agent-messages/tabs/tab-1_A')` is `false`, and the link answers
  it as any route not listed.
- [ ] **Step 2: Run it and see it fail.** `cd cli && npx vitest run src/core/messagesLink.spec.ts`.
- [ ] **Step 3: Implement** the removal and the comments.
- [ ] **Step 4: Run it and see it pass**, then `npx vitest run src/architecture.spec.ts` and typecheck. Expected:
  PASS. The `cli-core` gate runs at Verification.
- [ ] **Step 5: Commit** the test, then the code.

### Task 5: CLI copy: "from any harness of your account"

**Files:**
- Modify: `cli/src/cli.ts`, about lines 222–223.
- Modify: `cli/src/agentClient/commands.ts`, about lines 906, 1268, 1486 and 1701.
- Modify: `cli/src/agentClient/help.ts`, about line 51.
- Modify: `cli/src/messages/replyLocal.ts`, its comment and about line 48.
- Modify: `cli/src/messages/keysCommand.ts`: `KEYS_USAGE` and the header comment.
- Modify: `cli/src/messages/command.ts`: `SEND_USAGE` and the header (drop "the leader" / "and leader").
- Modify: `plugins/harness/skills/harness/SKILL.md` (about line 91), `website/public/llms.txt` (line 39),
  `cli/README.md` (lines 45 and 55).
- Test: `cli/src/agentClient/commands.spec.ts`, `help.spec.ts`, `next.spec.ts`, `cli/src/messages/keysCommand.spec.ts`,
  `command.spec.ts`, and `service.spec.ts` (only the `reply_local` `NOT_IDLE` line, about line 878).

**The copy** (checked again in the final review):
- The "tell" step: `tell the person (it waits on a question or a permission), or answer it with harness keys from any
  harness of your account.` The `show` line: `…; tell the person, or answer it with harness keys from any harness of
  your account`.
- `help.ts`: `When a harness needs the person, tell the person, or answer it with harness keys from any harness of your
  account.`
- `NOT_IDLE`, in both commands.ts and replyLocal.ts: `…not idle: it may be waiting on a question or a permission, which
  the person answers, or any harness of your account with harness keys.`
- `KEYS_USAGE`:
  - first line: `harness keys — press keys in another harness of your account`;
  - rule line: `From any harness of your account into another, on your own computers. Words go with harness send.`
- `cli.ts`: `harness keys <name> <key>... press Enter, Esc, an arrow, Tab or a digit in another harness of your
  account; \`harness keys --help\` lists them`, wrapped as the help is.
- `SEND_USAGE`: `…projects and branches, and how tasks go through GitHub`.
- `SKILL.md`, `llms.txt` and `cli/README.md`: the same words as the "tell" step. README line 45's comment becomes
  `# press 2, then Enter, in api's pane`. Its line 55 says any harness of the account into another, on the account's
  own computers, never `C-c`.

- [ ] **Step 1: Update the specs' expected strings** to the copy above. `keysCommand.spec.ts`'s fake refusal code
  `NOT_LEADER` becomes `NOT_IN_ACCOUNT`.
- [ ] **Step 2: Run them and see them fail.** `cd cli && npx vitest run src/agentClient/commands.spec.ts
  src/agentClient/help.spec.ts src/agentClient/next.spec.ts src/messages/keysCommand.spec.ts
  src/messages/command.spec.ts src/messages/service.spec.ts`.
- [ ] **Step 3: Change the copy**, including SKILL.md, llms.txt and README.
- [ ] **Step 4: Run them and see them pass**, plus `cd website && npm test -- scripts/agents-site.spec.ts`. Expected:
  PASS. `rg -n "lead a tab|leads a tab|leads none|leads no tab" cli/src plugins website/public cli/README.md` prints
  nothing.
- [ ] **Step 5: Commit** the specs, then the copy.

### Task 6: Docs: joining.md and the design docs

No behavior change; one commit.

**Files:**
- Modify: `docs/joining.md`.
- Modify: `docs/design/2026-10-10-agent-messages.md`, `docs/design/2026-10-11-agent-client.md` (line 281),
  `docs/design/2026-10-15-agent-experience.md` (lines 125 and 149).

- [ ] **Step 1: joining.md.**
  - Requires (lines 22–24): after "…or the leader by `harness keys` within its rules below." add the sentence:
    `No harness presses keys in the PM's tab.`
  - Leader, At start (lines 550–551): remove "who leads (it must be the leader; if not, tell the user to make it the
    tab's leader) and". Open the bullet with: `The leader is the harness the user names, or gives the role.`
  - Builder, Check-in (lines 767–768): remove "your own tab's group names its leader (`<name> leads this tab`)". Then:
    `No leader line yet: say so in your own chat and wait for the leader's first line.`
  - Rewrite any other keys rule that rests on the setting to "any harness of the account". Check with
    `rg -n "leads this tab|tab's leader|make it the" docs/joining.md`.
  - Keep "naming itself the leader" at lines 559–560 unless open question 1 says otherwise.
- [ ] **Step 2: agent-messages design doc.**
  - Line 8: drop "leads a tab"; any harness of the account presses keys in another.
  - Line 56: "Harness has no roles." Drop the shared tabs' leader label.
  - Line 287: "…shares no tab with its sender".
  - Section `### Keys from a leader` becomes `### Keys between the account's harnesses`:
    - Who may: any harness of the account, into any other of it, on the account's own computers. The target computer
      checks it by `inAccount`/`outside` and the account mark: `Only a harness in your account's tabs presses keys.` A
      sender is never its own target.
    - The `NOT_LEADER` and `LEADS_TAB` lines go.
    - The relay action is `press_keys`, and `press` and `press_account` answer `UNKNOWN_ACTION`.
    - Measures: `not_leader` and `leads_tab` go.
    - `C-c` stays refused.
    - The PM's tab is protected by joining.md, not by the product.
- [ ] **Step 3: The other two design docs.** Their "a harness that leads a tab" and "in a team tab its leader" lines say
  "any harness of the account".
- [ ] **Step 4: Check.** `rg -n "No harness presses keys in the PM's tab\." docs/joining.md` prints one line.
- [ ] **Step 5: Commit.**

### Task 7: Backend: the tab setting stores and serves no leader

**Files:**
- Modify: `backend/src/lib/agentMessages.ts`:
  - `AgentMessagesDirectory` without `leader`;
  - `readAgentMessages` selects `{ userId, tabId, enabled }` and reads no shares;
  - `rosterHarnesses`, `mayLead` and `key` go;
  - `AgentMessagesPatch` is `{ enabled?: boolean }`;
  - `setAgentMessages` answers `{ tabId, enabled, revision }` and has no `INVALID_LEADER`. With no `enabled`, it reads
    the row by its `_id` (`findUnique`) and writes nothing.
- Modify: `backend/src/routes/agentMessages.ts`. `tabBody` keeps today's `leader` shape and refine. The handler passes
  only `enabled` on. When `enabled` is absent it answers the read and publishes no `desk_changed`. The `INVALID_LEADER`
  branch goes.
- Modify: `backend/prisma/schema.prisma`. `leaderMachineId`, `leaderAgentId` and their comment leave `AgentMessageTab`.
  Run `npx prisma generate`.
- Test: `backend/src/routes/agentMessages.test.ts`.

**Interfaces:** Produces `setAgentMessages(userId, tabId, patch: { enabled?: boolean }): Promise<{ tabId: string;
enabled: boolean; revision: number }>`.

- [ ] **Step 1: Write the failing tests.** Replace the `describe('the tab\'s leader')` block.
  - `serves no leader and reads no roster for one`. `read()` tabs have no `leader`. `agentMessageTab.findMany` is called
    with `select: { userId: true, tabId: true, enabled: true }`, and `agentMessageShare.findMany` is not called.
  - `accepts an older Desktop's leader and ignores it: nothing written, no one told` (Review focus 2). For `{ leader:
    { machineId: 'm1', agentId: 'lead' } }`, `{ leader: null }` and `{ leader: { machineId: 'elsewhere', agentId: 'x' }
    }`, expect 200 and `data` equal to `{ tabId: 'app', enabled: false, revision: 0 }`. `upsert` and `publish` are not
    called. With a stored row `{ enabled: true, revision: 5, leaderMachineId: 'm2', leaderAgentId: 'api' }`, `data` is
    `{ tabId: 'app', enabled: true, revision: 5 }`.
  - `writes enabled beside an ignored leader`. `{ enabled: true, leader: lead }` gives `upsert` with `create: { id,
    userId: 'owner', tabId: 'app', enabled: true, revision: 1 }` and `update: { enabled: true, revision: { increment: 1
    } }`, and `data` `{ tabId: 'app', enabled: true, revision: 1 }`. `publish` is called once.
  - `refuses a body as before`: `{}`, `{ leader: 'x' }` and `{ leader: { machineId: 'm1' } }` each get the 400 they get
    today.
  - `answers no INVALID_LEADER`: a leader on a machine the account does not own gets 200.
- [ ] **Step 2: Run them and see them fail.** `cd backend && npm test -- src/routes/agentMessages.test.ts`.
- [ ] **Step 3: Implement.** A leader-only read goes by `_id`, which needs no new index (backend/AGENTS.md rule 3). The
  dropped share read lowers the read cost.
- [ ] **Step 4: Run them and see them pass.** Run `npm run test:agent-messages` (100% coverage of
  `routes/agentMessages.ts`) and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** the tests, then the code.

### Task 8: Backend: one-off migration unsets stored leaders

**Files:**
- Modify: `backend/src/lib/db/migrate.ts`. Add `unsetAgentMessageTabLeaders()` under the marker
  `agent-message-tab-leaders-unset-v1`, using `migrationApplied` and `markMigrationApplied`.
- Modify: `backend/src/worker.ts`. Call it after `backfillMachinePresenceTurnsStarted()`.
- Create: `backend/integration/agentMessageTabLeaders.test.ts`. Modify: `backend/vitest.integration.config.ts`, one line.
  A new file takes the default timing hint; `ci-durations.json` needs no line.
- Test: `backend/src/lib/db/migrate.test.ts`.

**Interfaces:** Produces `export async function unsetAgentMessageTabLeaders(): Promise<void>`. It never throws; on a
failure it logs and writes no marker, so the next boot retries.

**The algorithm:**
1. If the marker is there, return.
2. Run one raw `update` on `agent_message_tabs`:
   `{ q: { $or: [{ leaderMachineId: { $exists: true } }, { leaderAgentId: { $exists: true } }] }, u: { $unset: {
   leaderMachineId: '', leaderAgentId: '' } }, multi: true }`.
3. Write the marker.
4. Log `logger.info('agent_message_tabs leader fields unset', { matched: n, modified: nModified })`, counts only.

It scans the collection once (73 rows in production), guarded by the marker, so it never runs again. Like the other
one-off migrations in this file, it gets no index.

- [ ] **Step 1: Write the failing tests.**
  - `integration/agentMessageTabLeaders.test.ts` uses a fresh loopback replica set, as `shareRaces.test.ts` does: set
    `DATABASE_URL`, `vi.resetModules()`, import `migrate.js` dynamically, and mock `../src/utils/logger.js`.
  - Seed three raw rows with `_id`, `userId`, `tabId`, `enabled`, `revision` and `updatedAt`: one with both leader
    fields set, one with both `null`, one with neither.
  - `unsets the two leader fields and nothing else, logs its counts, and does nothing the second time`:
    - after the first run, every row deep-equals its seed minus `leaderMachineId` and `leaderAgentId`;
    - the info log is `{ matched: 2, modified: 2 }`;
    - `migrations` holds the marker;
    - a second run, under `profiled`, sends no operation to `agent_message_tabs` and leaves the rows as they were.
  - `a run whose marker was never written finds nothing left`: delete the marker and run again. The log is `{ matched:
    0, modified: 0 }`, and the rows are unchanged.
  - `migrate.test.ts` › `a failed unset logs its error and writes no marker`. The mocked `runCommandRaw` rejects the
    `update`: `logger.error` is called once, and no `insert` into `migrations` is sent.
- [ ] **Step 2: Run them and see them fail.**
  `cd backend && npx vitest run --config vitest.integration.config.ts integration/agentMessageTabLeaders.test.ts` and
  `npm test -- src/lib/db/migrate.test.ts`. Expected: FAIL (no export).
- [ ] **Step 3: Implement** and wire it in `worker.ts`.
- [ ] **Step 4: Run them and see them pass.** Same commands, and `npm run typecheck`.
- [ ] **Step 5: Commit** the tests, then the code.

### Task 9: Desktop (macOS): the native File menu row goes

**Files:**
- Modify: `desktop/macos/Runner/SwarmTitlebar.swift`. Remove `toggleLeaderItem`, `leaderAction`,
  `updateToggleLeaderItem`, the File row, `"toggleLeader"` in the icon map, and the action lists.
- Test: `desktop/tool/swarm_titlebar_checks.swift`.

This task is independent of Task 10. Without the row, Swift never sends `toggleLeader`, and it ignores a `leaderAction`
key it is still given.

- [ ] **Step 1: Write the failing check.** At about line 2560, File's item list has no `toggleLeader`. At about line
  2565, `("toggleLeader", "Make Leader", agent)` goes. The Make/Remove block at about lines 2587–2594 becomes one check:
  with `paneActions: ["toggleLeader": true]` and `leaderAction: "make"`, File has no item titled `Make Leader` or
  `Remove Leader`.
- [ ] **Step 2: Run it and see it fail.** `bash desktop/tool/check_swarm_titlebar.sh` (macOS).
- [ ] **Step 3: Remove** the row and its state.
- [ ] **Step 4: Run it and see it pass.** Same command.
- [ ] **Step 5: Commit** the check, then the code.

### Task 10: Desktop: no leader in menus, palette, pane chip, People or sidebar (click-through)

**Files:**
- Modify: `desktop/lib/screens/swarm_screen.dart`. Remove `'toggleLeader'` in `paneActions`, `'leaderAction'`, the
  `toggleLeader` method case and its list entry, `_focusedLeaderAction`, `_toggleFocusedLeader`, and the two palette
  bindings and enablement cases.
- Modify: `desktop/lib/screens/swarm_menu_bus.dart`. Remove `leaderAction`.
- Modify: `desktop/lib/widgets/in_window_menu_bar.dart`. Remove the File row.
- Modify: `desktop/lib/shortcuts/keymap_commands.dart`. Remove `agent_messages.make_leader` and `.remove_leader`, and
  the `leader` keyword.
- Modify: `desktop/lib/agent_messages/pane_shared_chips.dart`. Remove the Leader chip and the Make/Remove links; the
  chip state record loses `leader`.
- Modify: `desktop/lib/sharing/shared_harness_bar.dart` and `shared_harness_panel.dart`. Remove `leader` and its text.
- Modify: `desktop/lib/agent_messages/tab_people.dart` and `shared_tab_people.dart`. Remove the badge, the action and
  `toggleLeaderReportingError`.
- Modify: `desktop/lib/agent_messages/tab_activity_sidebar.dart`. Remove `_Harness.leader`, the leaders-first sort and
  the `Leader` label.
- Create: `desktop/test/no_tab_leader_test.dart`, the click-through.
- Test (leader cases removed): `desktop/test/in_window_menu_bar_test.dart` (about lines 726–757),
  `native_toolbar_sync_test.dart` (the `toggleLeader` and `leaderAction` assertions), `shared_tab_panes_test.dart`
  (about lines 946–977 and 1025–1061), `tab_people_test.dart` (the Make Leader tests), `shared_tab_panel_test.dart`
  (about lines 342–416), `tab_activity_sidebar_test.dart` (the leader cases), and `tab_leader_test.dart` (the palette
  test and the `the chip` group; Task 11 deletes the rest).

**Interfaces:**
- Produces: no caller in `lib/` of `AppNotifier.tabLeader`, `isTabLeader`, `leaderActionFor` or `toggleLeaderOf`
  (Task 11 removes them).
- Produces: `sharedPaneChipState` returns `({ joining, tab })`.

- [ ] **Step 1: Write the failing click-through** `no_tab_leader_test.dart`.
  - Copy `tab_leader_test.dart`'s `_started()` setup into the new file, because Task 11 deletes that file:
    `AppNotifier`, `agentMessagesSwitch(app, true)`, and a new tab with `m/a0` and `m/a1`. Then focus `a0`, as a person
    clicks it.
  - The fake `AgentMessagesApi` sets the tab's leader to `m/a1` as raw JSON in its `readAgentMessageTabs` answer
    (`'leader': {'machineId': 'm', 'agentId': 'a1'}`, as an older backend serves it). It overrides nothing else and
    names no `AgentMessageLeader`, so the file still compiles after Task 11.
  - `the pane chip of a focused harness shows no Leader and no Make Leader`: pump the pane header chips. Expect no
    `pane-chip-leader`, `pane-chip-make-leader` or `pane-chip-remove-leader`, and no text `Leader`, `Make Leader` or
    `Remove Leader`.
  - `the File menu offers no Make Leader`, under `TargetPlatformVariant({TargetPlatform.linux,
    TargetPlatform.windows})`:
    - mount `SwarmScreen` as `swarm_screen_test.dart`'s `mount` does, so the in-window bar gets the state the screen
      publishes;
    - tap `File`;
    - expect no `menu-bar-toggle-leader`, no text `Make Leader` and no `Remove Leader`;
    - the published state has no `toggleLeader` and no `leaderAction`.
  - `the palette finds no leader command`: open the palette with its key and type `leader`. No row reads `Make Leader`
    or `Remove Leader`, and `harnessCommandById` has neither id.
  - `People shows no leader badge and no Make Leader`: open People for the tab as `tab_people_test.dart`'s
    `_pumpPeople` does. Expect no `people-leader:m/a0`, no text `Make Leader` and no badge `leader`.
  - `the sidebar lists harnesses in desk order with no Leader label`: Tab Activity rows run `a0, a1` with the leader set
    on `a1`, and there is no `tab-activity-leader:*` key.
- [ ] **Step 2: Run it and see it fail.** `cd desktop && flutter test test/no_tab_leader_test.dart`. Expected: FAIL
  (Make Leader shows).
- [ ] **Step 3: Remove** the UI, and the leader cases in the listed tests.
- [ ] **Step 4: Run them and see them pass.** `flutter test test/no_tab_leader_test.dart test/in_window_menu_bar_test.dart
  test/native_toolbar_sync_test.dart test/shared_tab_panes_test.dart test/tab_people_test.dart
  test/shared_tab_panel_test.dart test/tab_activity_sidebar_test.dart test/tab_leader_test.dart`, then
  `flutter analyze`. Expected: PASS, no issues.
- [ ] **Step 5: Commit** the click-through, then the code with the test cleanups.

### Task 11: Desktop: the leader state goes; the keys mark names the sender; design doc and gallery

**Files:**
- Modify: `desktop/lib/state/app_state.dart`:
  - remove `tabLeader`, `setTabLeader`, `clearTabLeader`, `_writeLeader`, `isTabLeader`, `leaderActionFor` and
    `toggleLeaderOf`, and any helper left with no caller;
  - remove the `desk_changed` → `agentMessages.refresh()` line;
  - drop "Make Leader and the Leader chip" from `tabActivityOffered`'s doc.
- Modify: `desktop/lib/agent_messages/agent_messages.dart`:
  - remove `_settings`, `leaderOf` and `applyTabSetting`;
  - `refresh()` sets only `loaded`;
  - in `_markKeys`, `leader` becomes `sender`, with its comments.
- Delete: `desktop/lib/agent_messages/tab_settings.dart`, `desktop/test/tab_settings_test.dart`,
  `desktop/test/tab_leader_test.dart`.
- Modify: `desktop/lib/api/api_client.dart`. Remove `setAgentMessageTab` and the `AgentMessageLeader` import.
- Modify: `desktop/lib/agent_messages/shared_tabs_model.dart`. Remove `SharedTab.leader` and its parsing.
- Modify: `desktop/design/desktop-design-system.md`, lines 830–831:
  `…\`<sender>\` after the 14-point \`AppIcons.keyboard\` on a pane another harness of the account pressed keys in…`.
- Test:
  - `desktop/test/agent_messages_test.dart`;
  - `api_client_test.dart` (the `setAgentMessageTab` cases go);
  - `tab_people_test.dart`, `tab_activity_sidebar_test.dart` and `native_toolbar_sync_test.dart` (their
    `setAgentMessageTab` overrides go);
  - `shared_tab_placement_test.dart` and `task_step_test.dart` (`SharedTab(leader:)` goes);
  - `elements_gallery_test.dart`: the comment at line 196, and the `pane-marks` caption `'Pane marks: a message out, a
    message in, a harness\'s keys, the rate limit'`;
  - `test/goldens/elements/pane-marks-*.png`, if the caption changes the images;
  - `pane_message_mark_test.dart`, and the doc comment of `agentMessagesSwitch` in `test/support/agent_messages_api.dart`:
    wording only.

**Interfaces:** Consumes Task 10 (no UI caller of the state left).

- [ ] **Step 1: Write the failing test.** `agent_messages_test.dart` ›
  `desk_changed reads the Agent Messages listing no more`. After `joinAgentMessagesDesk` (`api.reads == 1`), a
  `desk_changed` event leaves `api.reads == 1`. It replaces the "settings are read again" case at about line 1188.
  `a listing that names a leader notifies no one` (Review focus 1): after the first read, a second refresh whose answer
  differs only by a tab's `leader` calls no listener.
- [ ] **Step 2: Run it and see it fail.** `cd desktop && flutter test test/agent_messages_test.dart`.
- [ ] **Step 3: Remove** the state, the files and the overrides; rename in `_markKeys`; edit the design doc and the
  gallery caption.
- [ ] **Step 4: Run them and see them pass.**
  - `flutter test test/agent_messages_test.dart test/api_client_test.dart test/tab_people_test.dart
    test/tab_activity_sidebar_test.dart test/native_toolbar_sync_test.dart test/shared_tab_placement_test.dart
    test/task_step_test.dart test/pane_message_mark_test.dart test/no_tab_leader_test.dart`.
  - `flutter test test/elements_gallery_test.dart`. If `pane-marks` differs, rerun it with `--update-goldens`, look at
    both images, and keep them.
  - `flutter analyze`.
  - `rg -n -i "leader" desktop/lib` prints only `terminal_progress.dart`'s dot leader and comments about the process's
    leader.
- [ ] **Step 5: Commit** the test, then the code, docs and gallery.

### Task 12: CLI end to end

Tests only; the behavior's red tests are Tasks 1–3's. One commit.

**Files:** `cli/e2e/agentKeys.e2e.ts`, `cli/e2e/agentMessagesAccount.e2e.ts`, `cli/e2e/sharedTabs.e2e.ts`,
`cli/e2e/agentFiles.e2e.ts`.

- [ ] **Step 1: `agentKeys.e2e.ts`** (fake backend):
  - drop `leader` from the tab fixture, and reword the header and test names to "a harness";
  - `other` presses `1` into `builder` on B: `sent`, and the entry is in both ends' logs, where it used to get
    `NOT_LEADER`;
  - keep the one-digit, `Space`, `C-c` and 60-a-minute refusals.
- [ ] **Step 2: `agentMessagesAccount.e2e.ts`:**
  - drop both tabs' `leader`;
  - `other` presses into `builder` across tabs: sent;
  - `lead` presses into `pm`: sent. The product no longer refuses it; joining.md's rule protects the PM;
  - `C-c` is still refused.
- [ ] **Step 3: `sharedTabs.e2e.ts`** (real backend), the tab activity test:
  - step 1: no leader PATCH. Both notes hold no `You lead this tab.` and no ` leads this tab.`, and
    `/api/agent-messages` serves no `leader` for `app`;
  - step 3: replace "a leader changed … reaching the member" with "the member's roster names no leader"
    (`(await rosterOf(B, sharedTabId))?.leader` is `null`);
  - retitle the test.
- [ ] **Step 3b: Add a guard case to `sharedTabs.e2e.ts`:
  `a harness shared in from another account and placed in a tab here stays invisible both ways`.**
  - Bob shares a harness with Alice under Can control: `harness_share_invite` on Bob's daemon with `permission:
    'write'`, as `shareWrite.e2e.ts` does.
  - Alice's desk places it in her tab `app` with the desk op `pane.add` (Bob's machine and agent ids), as Desktop
    places one.
  - Alice's `lead`: `harness send` alone neither lists it nor counts it, and `harness send`, `harness show` and
    `harness keys` to its name are refused, with nothing pressed.
  - Bob's harness: `harness send` alone lists none of Alice's harnesses.
  - It holds today's behavior and is expected to pass on the base. If the backend refuses the `pane.add`, stop and
    report.
- [ ] **Step 4: `agentFiles.e2e.ts`:** drop `leader` from its tab fixture.
- [ ] **Step 5: Run** `cd cli && npm run test:e2e -- e2e/agentKeys.e2e.ts e2e/agentMessagesAccount.e2e.ts
  e2e/agentFiles.e2e.ts`, and `HARNESS_E2E_SERVICES_DIR=<dir> npm run test:e2e -- e2e/sharedTabs.e2e.ts`, with the
  folder set up as `.github/actions/cli-e2e-setup/action.yml` sets it up. Expected: PASS.
- [ ] **Step 6: Commit.**

### Task 13: Guard: a harness shared in from another account stays invisible

Ken (2026-12-11): another account's harness shared with this account (Can control) and placed in one of its tabs is
invisible both ways. It is in no note or list, and no send, show or keys go to or from it; only the person types into
it. This is today's behavior, and these are guard tests. They are expected to pass when written: commit them alone,
with no code commit. A failure is a finding: stop and report it.

**Files:** `cli/src/messages/service.account.spec.ts`, `backend/src/routes/agentMessages.test.ts`.

- [ ] **Step 1: Backend guard** › `a harness shared in from another account, placed in an own desk tab, is never
  listed`. The desk's `app` tab holds `{ machineId: 'mB', agentId: 'theirs' }` beside `m1/lead`. `mB` is not among the
  account's machines (it is the sharing account's). `read()`'s `app` panes are `[{ machineId: 'm1', agentId: 'lead' }]`,
  and `machines` holds no `mB`.
- [ ] **Step 2: CLI guard**, `describe('a harness shared in from another account, placed in one of the account\'s tabs,
  is invisible both ways (Ken, 2026-12-11)')`. The tabs are as the backend lists them: the incoming harness's pane is
  absent, as Step 1 holds. The machines are `m1`–`m3`.
  - `lead`'s `send` alone: neither the note nor the list contains `theirs` or `mB`, and the count line counts only the
    account's harnesses.
  - `send` to `theirs` answers `{ error: 'UNKNOWN_RECIPIENT', detail: 'No harness named "theirs" in your account.
    harness send lists them.' }`. `resolve` of `theirs` is refused as a name no harness has, as the existing test at
    about line 1052 expects. `keys` to `theirs` answers `UNKNOWN_RECIPIENT`: no rpc, and the door not called.
  - From it, asked as its owner's computer: an asker `{ local: false, owner: false, guest: 'bob@example.com', machine:
    { machineId: 'mB', label: 'bob-mac' } }` gets `OWNER_REQUIRED` for `deliver`, `press_keys` and `who`.
  - From it, as a relayed asker naming `mB`, a machine the account does not list: `deliver` answers an error and
    nothing reaches `lead`'s inbox, and
    `press_keys` with `from: { machineId: 'mB', agentId: 'theirs', … }` answers `NOT_IN_ACCOUNT`, with the door not
    called.
- [ ] **Step 3: Run them.** `cd cli && npx vitest run src/messages/service.account.spec.ts`, and
  `cd backend && npm test -- src/routes/agentMessages.test.ts`. Expected: PASS on the first run.
- [ ] **Step 4: Commit** the guard tests: one commit, named as guards in its message.

---

## Verification

**Local gates.** `python3 scripts/local-checks.py --list <the branch's paths>` names:
- `cli-core` (`npm run test:core`, macOS), for `core/api.ts`, `core/input.ts`, `backendSocket.ts`,
  `lib/productUsageContract.ts`, and the core-listed specs `messages/keySend.spec.ts`, `keys.spec.ts`,
  `service.spec.ts`, `service.sharedTabs.spec.ts`, `core/messagesLink.spec.ts` and `lib/serviceMetrics.spec.ts`;
- `desktop-macos` (`make desktop-test`, macOS).

The local-gates tester runs `python3 scripts/local-checks.py --run` from a clean tree at the final head, and its output
goes into the PR body before that head is pushed or the PR is marked ready.

**Tester groups** (each in its own worktree at the final head):

1. **Local gates** (this Mac): as above.
2. **This Mac, other checks:**
   - Swift titlebar checks: `bash desktop/tool/check_swarm_titlebar.sh` (macOS only; no File row says Make Leader).
   - Backend agent-messages coverage: `cd backend && npm run test:agent-messages`. It is 100% on
     `routes/agentMessages.ts`; local-checks does not know it, so it is recorded in the PR.
   - The migration on a seeded database:
     `cd backend && npx vitest run --config vitest.integration.config.ts integration/agentMessageTabLeaders.test.ts`.
     PR CI's `backend-integration` runs it too.
   - Fake-backend e2e: `cd cli && npm run test:e2e -- e2e/agentKeys.e2e.ts e2e/agentMessagesAccount.e2e.ts
     e2e/agentFiles.e2e.ts`. A person would see:
     - a harness that leads no tab presses `1` into a builder's dialog on the other computer;
     - keys into the former PM case are pressed;
     - `C-c`, two digits and the 61st key a minute are refused.
   - Real-backend e2e (in-memory Mongo and Redis, `HARNESS_E2E_SERVICES_DIR`, never production):
     `npm run test:e2e -- e2e/sharedTabs.e2e.ts`. It shows:
     - notes with no role lines;
     - a roster with `leader: null`;
     - the incoming shared harness invisible both ways (Task 12's guard).
   - The guard tests by name, on the final head:
     `npx vitest run src/messages/service.account.spec.ts -t "invisible both ways"` and
     `npm test -- src/routes/agentMessages.test.ts -t "shared in from another account"`.
   - Isolation: separate `ADAPTER_DATA_DIR`, `HARNESS_AUTH_DIR`, `ADAPTER_COMPUTER_ID_FILE` and ports per
     [isolated end-to-end testing](../development.md#isolated-end-to-end-testing). The e2e harness does this; never the
     everyday daemon.
3. **GitHub, by hand, one at a time:**
   - **Actions → CLI end to end → Run workflow** (`cli-e2e.yml`, no inputs), once on the branch. Every harness gets a
     new note and the keys path changed, beyond the e2e files PR CI runs.
   - **Actions → Windows desktop → Run workflow** (`windows-desktop.yml`, `release` false), once: the Desktop suite on
     Windows x64 and arm64, so the in-window File menu and the click-through run on Windows.
4. **Windows machine** (the team's Windows test machine or VM, through the leader):
   `cd cli && npx vitest run src/messages src/agentClient`, the CLI's changed specs on Windows. PR CI's `windows-e2e`
   runs too if its plan selects these paths.

**Security review.** In phase 4, two independent find-only reviewers review the keys path. Each is fresh, gets the spec
and this plan but not the other's findings, and is anchored on no one's conclusion. Their area:
- `cli/src/messages/keyPress.ts`, `keySend.ts`, `keys.ts` and `directory.ts`;
- the keys and dispatch parts of `cli/src/messages/service.ts`;
- `MESSAGES_BACKEND_ROUTES` in `cli/src/core/api.ts`.

Their findings are merged and fixed red then green, and a fix-reviewer reviews the fixes.

**Platforms.**
- The CLI and backend change the same on macOS, Linux and Windows: PR CI on Linux, `cli-core` on macOS, group 4 on
  Windows.
- Desktop menus and chips change on all three: PR CI's `desktop-tests` on Linux, `desktop-macos` on macOS, group 3 on
  Windows.
- The native File menu is macOS-only (group 2).

**Not needed, and why:** `test:guest-real` (no guest launch, environment or Stop change), `test:sharing` (no
`cli/src/sharing` file changes), the VS Code extension, Harness Device, and the OS images.

**Release order** (the PM's batch, in the release window): backend first. Its PATCH ignores `leader`, its reads serve
none, the migration runs, and it knows the measure names. Then the CLI, then Desktop.

**After the release (the builder, not a tester).** Run the read-only production read backend/AGENTS.md rule 5 asks for,
through `~/.harness-ro-prod-db`, loaded in the same command that reads it; never print its address. Counts only, into
the PR:
- `agent_message_tabs` rows (before: 73);
- rows with `leaderMachineId` or `leaderAgentId` present (before: 50; expected after: 0);
- data, storage and index sizes (before: 16,834 B, 53,248 B, 73,728 B);
- whether the `agent-message-tab-leaders-unset-v1` marker exists;
- the worker's log line's matched and modified counts.

A non-zero leader count after the release goes to the leader (open question 2).

## Open questions

1. **joining.md, the leader's first line.** Spec §7 says "tell each teammate it is the leader" goes. It also says the
   builder "waits for the leader's first line, as it already does". The plan keeps the leader's "one plain line …
   naming itself the leader" (joining.md lines 559–560), so a waiting builder still checks in. It removes only "(it must
   be the leader; if not, tell the user to make it the tab's leader)". Is that right, or does the first line go too, and
   if so, how does a builder learn who leads?
2. **The deploy race.** An older server pod still running while the worker runs the one-off migration could store a
   leader from an older Desktop after it ran. The marker keeps the migration from running again. The value is never
   read. Leave it and report the after-release count (the plan's default), or run the unset again under a second marker
   in a later release if the count is not 0?

## Found, not done

- `cd backend && npm run test:agent-messages` (100% coverage) runs nowhere automatically, and
  `scripts/local-checks.py` does not know it.
- `AgentMessageTab` in `backend/prisma/schema.prisma` does not name what removes it (backend/AGENTS.md rule 1).
- The CLI does not itself keep a desk pane on a machine the account does not list out of a tab's teammates. Its note,
  `harness send`'s list and a send's routing would take one if a backend ever listed it (`directory.ts` `tabsOf`,
  `peers`). Today the backend's owned-machines filter alone keeps an incoming shared harness out; Task 13 guards that
  filter.
