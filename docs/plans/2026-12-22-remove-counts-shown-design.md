# An account's agents go back to System default when it is removed (#5895)

## The problem

A person closed two agents in the Desktop, then removed the account they had run on. Remove answered "in use by
<agent> and 1 more". Closing an agent keeps a stopped record (`stopped-agents/<id>.json`) so it can be resumed. Remove
counted those records, but the Desktop's Harnesses panel no longer shows a stopped agent without a pane. So the
person had nothing to press. Running agents on the account blocked Remove too, and nothing moved them.

The product owner's rule (2026-12-22): an agent whose account is gone goes back to System default.

## What it does

- **Stopped agents never block Remove.**
  - Before the account goes, each stopped record on it is moved to System default: its home becomes none, and its
    conversation path points into System default's folder.
  - **Claude Code:** the conversation is the same file, because since #5838 an added account's history folders are
    links to System default's.
  - **Codex:** the conversation is copied into System default's home first, with the switch's own copy code.
  - **A conversation that can't be carried** (a copy refused, history on another disk, a folder that doesn't
    answer): its record and files stay where they are, untouched. Remove goes on and says
    `1 conversation stays in Work's folder.`
- **Running agents are moved by the existing switch** to System default, the same path as a tap
  (`accounts_switch` → `pick` → the switcher). Then the account goes.
  - **Background commands never hold it** (the product owner, 2026-12-23). Remove reads each idle agent's background
    commands and lets its switch end those, as Move all does (#5820): the count goes as `mayEnd` to the check and to the
    switch. The switch's own message tells the agent to start them again (#5926); Remove writes none of its own.
  - Remove first checks each one before anything changes. If any can't go now, Remove changes nothing and names each
    one with its reason:
    - its turn is running (`busy`, the switch's own name for it, #6005): `<agent> is still working. Try when it's done.`;
    - unsent text, open in two panes;
    - a background command started after Remove read them: the switch refuses it, and Remove names the agent with
      the switch's count rather than wait;
    - System default signed out or at its limit, with when it resets.
  - Each named agent has a `Switch` that sends the same switch to System default. That one ends no background command.
- **The copy.** Remove's question adds Move all's line, `Background commands stop; each agent is told to start them
  again.`, where the account lists running agents (#5820's `agents`). With none, or a Harness too old to list them,
  the line is left out. A refusal's title is a count, `Work is in use by 2 agents.`, as each agent is named on its own
  line under it.
- **The phone does what the Desktop does** (rule 14): the same question and line, the held rows with `Switch` to
  System default's id, the `AGENT_STAYS` refusal read by name, and the stays line under the engine's rows. Its own
  dialog (`confirmPhoneAction`) and rows, with the Desktop's words.
- **A home that is no longer listed comes back on System default.** At resume, restart and restore, `inItsHome` asks
  `listedHomeOr(engine, home)` (`lib/claudeHomes.ts`). It returns the home if this computer lists it for that engine,
  and the folder still exists; otherwise it returns none. The conversation is looked up under System default. When it
  isn't there (a Codex conversation never copied), the record stays as it is and the log says so: stopped work never
  starts a fresh conversation.
- **One function moves stopped records:** `moveStoppedToDefault` (`accounts/stoppedToDefault.ts`). Remove calls it, and
  #5896's start-time walk calls it before it deletes a removed account's folder. Its answer lists what moved and what
  stays, with the files that must not be deleted.

## Where

- **The accounts service** (its own process) owns Remove, the checks, the switch and the Codex copy.
- **The core** gains one narrow local request, `agent_saved_home`. It moves one stopped record from a named home to
  System default and nothing else. It takes only the agent and the home it must be on, and works out the conversation's
  place under System default itself, as resume does. It refuses, with codes the launch already has:
  - any conversation path from the asker (`INVALID_REQUEST`);
  - a running or resuming agent, also one resumed while its place is looked for (`AGENT_BUSY`);
  - no stopped record (`AGENT_NOT_FOUND`), or one on another home (`INVALID_HOME`);
  - a place outside System default's folder, missing, or behind a folder that doesn't answer (`CONVERSATION_NOT_COPIED`);
  - a store it can't read or write now (`UNAVAILABLE`);
  - any agent while that agent is being deleted.
- The record writer is `StoppedAgentStore.patch` (`lib/stoppedAgents.ts`), widened to the home and conversation path.
- `inItsHome` (`core/agents/restartHome.ts`) calls `listedHomeOr`.

## Answers

- **Removed:** `{ ok: true, stays?: [{ agentId, why }] }`. No file paths go to the window.
- **Refused:** `{ error: 'AGENT_STAYS', agents: [{ agentId, why, resetsAt?, commands? }] }`, at most 16 agents.
- **Counted** with #5944's fixed names: a Remove refused as `AGENT_STAYS` is `account_remove_<engine>_in_use`, like `IN_USE`; one done with conversations that stay is `ok`. No new name.
- `IN_USE` stays for an agent resumed on the account while Remove runs, and for an older Desktop's line.

## Design (docs/feature-design-rules.md)

Reviewed revision: the PR's head. Reviewer: the item's reviewers. Each line: answered / N/A because …

1. **Growth:** nothing new is kept.
   - A moved record is the same record with two fields changed.
   - A Codex copy is one conversation's files in System default's home. They are deleted with that conversation, as
     any other there.
   - A conversation that stays is left in the removed account's folder. #5896's walk keeps it, as it keeps history
     kept apart.
2. **Concurrency:** one Remove per account at a time (the existing `once`).
   - A record is moved only while it is stopped and not resuming; a resume that starts meanwhile wins.
   - Remove then answers `IN_USE` for that agent and keeps the account.
   - A move asked twice writes once.
3. **Read cost:** Remove reads the agent rows once, plus each stopped record on the account.
   - Each run is bounded at 64 records or 2 minutes. Past that, the rest stay as `later` and the next call goes on.
   - No hot path changes.
4. **Scale:** a person has a few accounts and tens of agents. At 10x (hundreds of stopped records on one account),
   Remove takes several calls; the log's counts show it first.
5. **Compatibility:**
   - An older Desktop or phone reads `AGENT_STAYS` as "Couldn't remove", and still reads `IN_USE` as today.
   - Every reader of `claudeHome`/`codexHome`/`transcriptPath` already takes none as System default.
6. **Migration and rollback:**
   - No new field.
   - A previous release resumes a moved record on System default, which is what its fields say.
   - Records of accounts removed earlier fall back through `listedHomeOr` once #5896 unlists their folders.
7. **Audience:** `agent_saved_home` is local-only; a remote or guest asker is refused before the core acts. Remove is
   the owner's, as today.
8. **Identity:**
   - Each move runs as this computer's daemon.
   - No login file is read; the switch's own checks say whether System default is signed in.
9. **Failure:**
   - A running agent that can't go: the person sees its name, its reason and a `Switch`.
   - A conversation that can't be carried: the person sees that it stays, and the log has counts by reason.
   - A home that isn't listed and has no conversation under System default: the log says so, and the record is kept.
10. **Platforms:** macOS, Linux and Windows. Codex copies use the switch's copy code, which already handles Windows.
    Claude needs no copy where #5838's links exist; history on another disk stays and is named.

## Other computers

Accounts are each computer's own. Remove acts on that computer's agents. Every linked computer shows an agent on System
default once its frame says so, as after any switch.
