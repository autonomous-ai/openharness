# Agent Messages across the whole account

Status: decisions 1-9 settled with Ken (2026-12-10). The PM approved the item with conditions (2026-12-10), the leader
answered the brainstorm, and the builder's calls are marked "(call)". GitHub issue #5104.

## Intent

Ken, for anh Dee (2026-12-10): Dee wants his agents on Harness to talk to each other and coordinate across his whole
account, no longer only within a tab. Today `harness send` and `harness keys` reach only a harness that shares a tab
with the sender. With this change, every harness of the account works as one team behind the one Agent Messages switch:
- any harness messages or reads any other, on every computer and in every tab;
- a harness that leads a tab can unstick any harness that leads none.

Who does what across tabs is guidance for later (`docs/joining.md`), not this item.

## Goals, non-goals, anti-goals

- **Goal.** `harness send` and `harness show` reach every harness of the account that is in a tab, on every one of the
  account's computers.
- **Goal.** `harness keys` goes from a harness that leads any tab into any harness of the account that leads none.
- **Goal.** One name per harness, `Name-xxxx`, the same in every command, list and error.
- **Goal.** The Agent Messages switch is back in Settings.
- **Non-goal.** Changing sharing with another account: a shared tab works exactly as today.
- **Non-goal.** The guidance on who does what (`docs/joining.md`).
- **Non-goal.** A backend change. The directory is today's `/api/agent-messages` read.
- **Anti-goal.** A leader pressing keys in another leader, the PM included (the PM leads its own tab).
- **Anti-goal.** `show` or `keys` reaching another account's harness or computer.
- **Anti-goal.** Leadership or the sender's computer taken from the request rather than from the account's own data
  and the relay's record.
- **Anti-goal.** A rule, list or request added to the daemon core for this.
- **Anti-goal.** Content or identifiers in logs or measures.

## Decided (Ken, 2026-12-10; the issue's 1-9)

1. **One switch.** With Agent Messages on in Settings, everything below is on. There is no per-harness opt-out.
2. **`send` and `show`, account-wide.** Every harness of the account reaches every other, on every computer and in
   every tab.
3. **`keys`, leaders only.**
   - A harness that leads any tab may press keys in any harness of the account that leads no tab.
   - A leader never presses keys in another leader. A stuck leader goes to the person.
   - Never `C-c`, and only on the account's own computers.
   - The target computer's daemon enforces the rule.
4. **Names.**
   - Every harness is `Name-xxxx`, with the first 4 characters of its agent id, more on a collision.
   - The name is the same in every command, in the teammate list and in errors.
   - A bare name still works when the account has only one harness by it.
   - A harness in several tabs is listed once.
5. **Directory.**
   - Every pane of every tab of the account, from `/api/agent-messages`, deduplicated by agent id.
   - No backend change.
   - A harness in no tab is not listed.
6. **Sharing stays as it is.**
   - A tab shared with another account: `send` both ways, inside that tab only.
   - "Can control" on a single agent is the person's right in the app, not their agents'.
   - `show` and `keys` never leave the account.
7. **The teammate note** lists only the tabs the harness is in, plus one line: "N more in other tabs". `harness send`
   alone lists everyone, by tab.
8. **An older daemon** on another computer refuses with the named line "Update Harness on <computer>".
9. **Settings.** The Agent Messages switch is back in Settings. Its label and line say "agents in your account".

**The PM's conditions (2026-12-10):**
- No harness presses keys in the PM.
- A Design section comes first.
- Leadership is checked from the account's own tab data by the target computer, never from the request, with a red test
  where a non-leader claims to lead.
- Outside the core.
- The directory and the list are bounded per account.
- Every refusal names its reason.
- Measures carry no content and no identifiers.

**The leader (2026-12-10):**
- The PM is the leader of its own tab (the tab's leader setting), so rule 3 covers it with no PM-specific code or role.
  A tab with no leader set protects no one in it. Setting the PM's tab leader is setup, not code.
- A message between two tabs shows in both tabs' logs, marked "from <tab>" or "to <tab>". A harness in several tabs
  shows it once per tab it is in, never twice in one tab. The log stays bounded as today's.

**The leader, on the plan's questions (2026-12-10):**
- A harness alone in its tab gets a note with only the "N more in other tabs" line.
- The note stays today's flat list of the harness's tabmates. Rows are grouped by tab only for a harness in more than
  one tab.
- Desktop keeps the app's own harness names in Show Agent Messages and the pane marks. `Name-xxxx` is for agents: the
  commands, the note and errors.
- `tell` from another computer, `started` and `handed` also take the sender's computer from the relay's record, not the
  request (same cause). Each gets a red test.
- **Measures (the PM, 2026-12-10, option a):**
  - the new names go only into `cli/src/lib/productUsageContract.ts` (with its backend copy) and `SERVICE_METRICS` in
    `cli/src/lib/serviceMetrics.ts`;
  - the PR carries a `cli-core` receipt at its head;
  - the backend contract is released before the CLI that sends the names.

## Approaches

- **A. Widen today's Agent Messages service (chosen).** The service, in its own process, reads the whole account's
  directory, which it already fetches. It names harnesses `Name-xxxx` and checks the new rules where it checks today's:
  on the receiving computer, against its own directory read. `show` asks the service to resolve a name, then reads that
  computer as `--machine` does today. No core change: the service already receives, from the core, the relay's record
  of which computer asked (`Asker.machine`, `cli/src/core/api.ts`), as the machine add-ons process uses it.
- **B. An "account" pseudo-tab.** One synthetic tab holding every pane. It reuses the tab code, but it muddles
  leadership (who leads it?), the per-tab log and the per-tab limits. Not chosen.
- **C. A backend account roster.** A new endpoint listing the account's harnesses with names. This breaks decision 5
  (no backend change) and adds a read path. Not chosen.

## How it works today (what this changes)

- **Directory** (`cli/src/messages/directory.ts`). `GET /api/agent-messages` gives the account's tabs, each with
  `leader` and `panes: [{machineId, agentId}]`. The desk caps it at 24 tabs × 64 panes. It is pushed on
  `desk_changed` / `machines_changed`, with a 5-minute safety-net read. Another account's shared tabs are merged in
  from their rosters.
- **Scope.**
  - `send` matches a name only among the sender's tabmates (`directory.peers`). The receiving computer checks
    `directory.shared` again (`acceptHandedOver`, and the mailbox's `verdict` here).
  - `keys` checks on the receiving computer (`keyPress.ts`) that the sender is the leader of a tab the target is in.
  - `show` (`cli/src/agentClient/commands.ts`, `target`) resolves a local name, a harness the caller started, or any
    harness with `--machine`. It has no tab rule.
- **Sender identity.** A request from another of the account's computers carries `from: {machineId, agentId}`. The
  receiver uses that `machineId` as written. It does not compare it with `Asker.machine`, the relay's record.
- **Names** (`distinct`, `matchMates` in `service.ts`). A clash is printed as `Name (idStart)`, another account's
  harness as `<account>/Name`. Matching tries an exact name, then a prefix, then an id prefix of 6 or more characters.
- **The teammate note** (`rosterOf`, `tabNote`). It lists every peer of the sender's tabs, and is sent again when its
  signature changes.
- **The Settings switch.** It is missing from `visibleInSettings` (`desktop/lib/settings/experimental_features.dart`).
  It was left out by the Super Tab change of 2026-10-19 and kept out when the Swarm was deleted. Today it is turned on
  only with `harness settings agent-messages on`.

## The change

### 1. The directory: the whole account

- The service's directory becomes every pane of every tab of the account, deduplicated by agent id.
- **The account's directory** is the account's own tabs only: the `/api/agent-messages` read (decision 5).
  - Tabs another account shares in are merged in as today, but stay scoped to their tab (section 4).
  - A harness of ours is outside the account's directory when it has a pane in a member desk tab of another account's
    shared tab; when it runs on this computer and a held roster of another account's tab lists it with this computer's
    consent; or when it runs on another computer whose `who` answer marks it as in another account's tab. A roster
    alone never drops a harness on another computer. Outside, it leads no tab, and is reached only inside its tabs, by
    `send`, as today (call).
- A harness in no tab is not in it.
- **Leadership:** a harness **leads** when it is the `leader` of any of the account's own tabs.
  - Another account's roster never makes a harness a leader (call: another account's data never decides leadership).
  - A tab with no leader set has no leader.

### 2. Names: `Name-xxxx`

- Every harness of the account is shown and addressed as `<name>-<id4>`, where `<id4>` is the first 4 characters of its
  agent id. When two harnesses share a name and the first 4 characters, both get more characters, up to the shortest
  length that tells them apart.
- Another account's harness in a shared tab is `<account>/<name>-<id4>` (call).
- Matching, in order:
  1. the full `Name-xxxx` (case-insensitive);
  2. a bare name that only one harness of the account has;
  3. today's prefix, "…" and id-prefix matches.
- More than one match is refused with "could be A or B", naming at most 6.
- The name is used in `send`, `show`, `keys`, the teammate note, `harness send`'s list, the message's sender line, the
  log and every error.
- `harness ps` and the Desktop's pane header keep their own names (call): they are not Agent Messages.

### 3. `send` across tabs

- The sender matches the name against the whole directory.
- **Receiving computer:**
  - a harness of the account: accepted when both ends are in the account's directory;
  - a harness of another account: accepted as today, only through the shared tab both are in.
- The mailbox's re-check at each look uses the same rule.
- Limits as today:
  - 8 recipients per message;
  - each tab's per-tab limit counts the messages written into its log;
  - the per-sender limit is unchanged.
- **The log.** An entry is written under each end's tabs:
  - the sender's computer writes it under each of the sender's tabs;
  - the receiving computer writes it under each of the recipient's tabs;
  - each copy is marked "to <tab>" or "from <tab>" when the other end is not in that tab;
  - never twice in one tab, so a sender and recipient who share a tab write one entry there, as today;
  - each tab keeps at most 2,000 entries, oldest dropped, as today.
- The message's `tabId` stays the tab the entry is written under. A new optional field names the other end's tab for
  the "from/to" mark. Its name and shape are left to the plan.
- The arriving message names its sender as `Name-xxxx`, and the tab it came from when that tab is not the recipient's.
  It is data, never instructions, as today.

### 4. Shared tabs (another account): unchanged

- `send` to and from another account's harness works only inside the shared tab both are in, by today's checks
  (`tabDelivery.ts`, the signed roster and the relay's stamp).
- `show` and `keys` to another account's harness, or to any harness on a computer another account owns, are refused
  with "<name> is another account's".
- An own harness in an own tab that is shared reaches the rest of the account as any own harness does.

### 5. `show` across the account

- `harness show <Name-xxxx>` with Agent Messages on:
  1. asks the service to resolve the name over the account's directory, own harnesses only;
  2. then reads that harness's computer as `harness show --machine` does today (same request, same read, same owner
     check on that computer).
- `harness show` with a local name or `--machine` is unchanged, and works with Agent Messages off as today (call).
- With Agent Messages off, a name that is not local gives today's error.

### 6. `keys` across the account

- **Sender side:** the command is checked whole before the first key, as today.
- **The receiving computer decides, from its own fresh directory read:**
  1. the sending computer is the relay's record (`Asker.machine`). A request whose `from.machineId` differs from it is
     refused as **not yours**;
  2. the sender **leads** a tab, else **not a leader**;
  3. the target **leads no tab**, else **a leader** ("<name> leads a tab: ask the person"). This covers the PM;
  4. the target is a harness of the account, on a computer of the account, else **another account's**;
  5. the target is still the harness the sender named (today's "changed, ask again").
- **Keys:** `Enter`, `Esc`, `Up`, `Down`, `Left`, `Right`, `Tab`, `0`-`9`. `C-c` is removed, for in-tab leaders too.
  Today's limits stay: 16 keys per command, one digit, 60 keys a minute per sender.
- The target pane shows `⌨ <Name-xxxx>` as today. The key entry goes into the logs as in section 3.

### 7. An older computer

- A computer's daemon says which rules it knows in its answer to `who`, the request the service already sends to learn
  names. A new field in that answer marks account scope. Its shape is left to the plan.
- A computer that does not say it knows them is too old for this (calls):
  - **`keys` to it is always refused** with **"Update Harness on <computer>"**, inside a tab too. Only a computer
    with the new rules may judge keys, so "no leader into a leader" and "never `C-c`" hold wherever keys are pressed.
  - **`send` to it** works inside a shared tab as today. Outside a shared tab, it is refused with "Update Harness on
    <computer>".
  - **`show` by `Name-xxxx`** works: it is today's `--machine` read, which an older computer already answers.
  - One that answers no `who` at all is offline, refused as today.
- An older computer receiving a request anyway refuses it by its old tab rule. The sender then prints "Update Harness on
  <computer>" when the target is not in a tab with it.

### 8. The teammate note and `harness send`'s list

- **The note** lists the harness's own tabs as today, by tab, with `Name-xxxx` names. It adds one line: "N more in
  other tabs: `harness send` lists them." That line is left out when N is 0.
- The note's signature leaves out N, so it is not sent again on every change elsewhere in the account (call). N is
  refreshed whenever the note is sent for another reason.
- **`harness send` alone** lists every harness of the directory by tab, with its own tabs first. A harness in several
  tabs is listed under the first and named once.
- **Bound:** at most 200 harnesses, then "N more" (call).

### 9. Settings

- The `agentMessages` switch is in `visibleInSettings` again.
- **Label:** "Agent Messages". **Line:** "Agents in your account message each other."
- Off by default, as today.
- Turning it on or off works as today through the account setting the daemons already mirror.
- The design doc (`desktop/design/desktop-design-system.md`) and its gallery change in the same pull request. A Flutter
  test clicks the switch on and off as a person does.

### 10. Refusals (each one line, with a stable code)

| Reason | Line |
|---|---|
| unknown name | `No harness named "x" in your account. harness send lists them.` |
| ambiguous name | `"x" could be A-1a2b or A-9f3c.` |
| not a leader (keys) | `Only a harness that leads a tab presses keys.` |
| a leader target (keys) | `<name> leads a tab: ask the person.` |
| another account (show, keys) | `<name> is another account's.` |
| not yours (keys) | `That request did not come from the computer it names.` |
| older daemon | `Update Harness on <computer>.` |
| offline | as today |
| Agent Messages off | as today (`MESSAGES_OFF`) |

The final wording is drafted in the plan and checked by the final review, as for keys (#4886).

### 11. Measures and logs

- **Measures** are counts only, with no ids, names or content:
  - messages sent across tabs;
  - `show` by account name;
  - keys commands across tabs;
  - refusals by reason (the codes above).
- **Logs:** one line per refusal with its code, and the count of keys and their kinds for keys, as today.

## Design (docs/feature-design-rules.md)

Reviewed revision: ______  Reviewer: ______

1. **Growth.**
   - Nothing new is stored on the backend.
   - Each computer's log keeps at most 2,000 entries per tab, oldest dropped. A message between two tabs adds one entry
     per end's tab, never two in one tab.
   - The directory and the name cache live in memory only.

   | Record | Created | Updated | Gone |
   |---|---|---|---|
   | directory entry | backend read on push | next read | next read without it (tab or pane removed) |
   | name cache (`who`) | first `who` answer | after 60 s | process exit, or the harness leaving the directory |
   | log entry | send / keys | never | dropped past 2,000 per tab |
   | a computer's account-scope mark | `who` answer | each `who` | process exit |

2. **Concurrency.**
   - One write path per log: the service's store, as today.
   - Keys stay one command at a time per pane, under the core's key door as today.
   - The leadership check reads the directory once per request, fresh as today (`refresh()` in `keyPress`). A
     leadership change during a request decides by that read.

3. **Read cost.**
   - No new backend read. `/api/agent-messages` is read as today: push, plus the 5-minute safety net, plus
     reads younger than 2 s reused. It already returns every tab of the account, at most 24 × 64 panes, about 100 KB.
   - `who` asks go to each computer of the account at most once a minute. That is bounded by the account's computers,
     not its harnesses.
   - A request waits only for the computers it needs: a name that finds one known harness (its whole `Name-xxxx` or
     6+ characters of its agent id) waits for that harness's computer; any other name, bare or a name prefix, waits
     for every computer; `harness send` alone waits for its tabmates' computers.
   - The teammate note's size stays bounded by the harness's own tabs plus one line.
   - A test asserts the note's bound and the 200-harness list bound.
   - Removals reach readers: a tab or pane gone from the read leaves the directory at the next push.

4. **Scale.**
   - 10x: 10 computers, 200 harnesses in 24 tabs.
   - The directory read is bounded by the desk caps. `send`'s list is bounded at 200. `who` is bounded at one per
     computer per minute.
   - **The metric that warns first:** the directory's size in panes against the desk cap of 24 × 64. It is logged as
     a count at each read, and shown as a count in `harness send`'s list when the list is cut at 200.

5. **Compatibility.**
   - **An old computer receiving.**
     - The sender, warned by the missing mark in `who`, refuses `keys` and out-of-tab `send` first with "Update
       Harness on <computer>". In-tab `send` and `show` work as today.
     - Leaders who press keys into a computer that is not yet updated must update it first. This is the one thing
       today's teams lose during the rollout.
   - **An old Desktop** reads the log as today and ignores the new field. It shows the cross-tab entry without the
     from/to mark.
   - **An old CLI** on the same computer uses the service only through the local daemon, which is the new one.
   - **Readers of the new message field:**
     - the service's store;
     - `recentFor`;
     - Desktop's Show Agent Messages (`agent_messages_view.dart`);
     - the pane mark (`pane_message_mark.dart`).

     Each treats it as optional (to be confirmed by a search in the plan).
   - **Readers of the `who` mark:** only the sending service.
   - **`C-c` removed:** an older sender's `C-c` reaches a new receiver and is refused by the key list there.

6. **Migration and rollback.**
   - No migration, no backend deploy.
   - Rolled back, the old service ignores the new message field and returns to tab scope. Cross-tab entries already in
     the log stay readable as plain entries.
   - The Settings switch goes back to hidden; the account setting is unchanged.

7. **Audience.**
   - **Where each copy of data goes:**
     - a message's text reaches only its recipients' panes (their screens and scrollback) and the two ends' tab logs on
       the account's own computers;
     - `show` reads a screen only for the account's own harnesses, through the target computer's owner check;
     - keys go only into the account's own harnesses that lead no tab.
   - **The one predicate**, on every receiving path (deliver, press, the show resolve): "the other end is a harness
     of this account in the account's directory, on a computer of the account".
     - Shared tabs keep their own: the roster plus the relay's stamp.
     - The sending computer is always the relay's record.
   - **Logs and measures** carry codes and counts only.

8. **Identity.** Every action runs as the account's owner, on the owner's own computers, by the daemon there. A
   computer shared with a guest, or another account's computer, is refused, never routed through the owner.

9. **Failure.**

   | Failure | Who notices | What the person sees | Recovery |
   |---|---|---|---|
   | target computer offline | sender | the refusal printed in the sender's pane | resend later |
   | older daemon | sender | "Update Harness on <computer>" | update that computer |
   | directory read fails | service | the last good read is kept | 15 s retry, then push |
   | leader changed mid-request | receiver | decides by its fresh read, refusal named | ask again |
   | limit hit | sender | the limit's line, as today | wait |

   No partial keys: a command is checked whole before its first key.

10. **Platforms.** macOS, Linux and Windows run the same service. The keys come through the core's key door on each,
    ConPTY on Windows, as today. The Desktop Settings switch shows on all three.

## Tests (each red first)

- **`send`:**
  - across tabs on one computer, and across two computers;
  - the log entry in both tabs, marked;
  - one entry when both ends share a tab;
  - a harness in two tabs gets one entry per tab.
- **`show`:** by `Name-xxxx` on another computer; refused for another account's harness.
- **`keys`:**
  - a leader into a non-leader in another tab: pressed;
  - a non-leader: refused;
  - a non-leader that claims to lead (a request naming another computer's leader, from a computer that is not it):
    refused as not yours;
  - a leader into a leader (the PM's case): refused;
  - `C-c`: refused.
- **Names:**
  - `Name-xxxx` in the list, the note and errors;
  - two harnesses with the same name;
  - two with the same name and the same first 4 characters;
  - a bare unique name works.
- **Shared tabs unchanged:**
  - the existing shared-tab suites pass;
  - `show` and `keys` into another account's harness are refused;
  - a harness named leader only by another account's roster is no leader.
- **Older daemon:** a computer without the mark gives "Update Harness on <computer>" for `keys`, in a tab too, and for
  out-of-tab `send`. In-tab `send` and `show` still work.
- **Bounds:** the note's "N more" line, and the list cut at 200.
- **End to end:** two computers, two tabs, with the fake engines, running `send`, `show` and `keys` across them.
- **Desktop:** a Flutter click-through of the switch; the cross-tab entry in Show Agent Messages with its mark.

## Left to the builder

- The message field for the other end's tab, and the `who` mark's shape.
- Where `show` asks the service to resolve a name (a request of the service's own, through what the core offers every
  client).
- The final refusal wording (section 10), checked by the final review.
- The Settings switch's place in the Experimental section, following the design doc.
