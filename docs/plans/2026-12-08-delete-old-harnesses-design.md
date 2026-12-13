# Deleting old harnesses (#4901)

## Why

On 2026-12-08, 336 harnesses stopped for more than 7 days were deleted on one Mac with the daemon's `agent_purge`, with
the person's confirmation. 224 went; 112 stay in the app with no way to remove them. A person who wants to clear old
harnesses cannot today.

Causes, from the run's log matched against the stopped records (counts only, no conversation content):

| Count | Refusal | Cause |
|---|---|---|
| all | `harness delete` answers `UNKNOWN_HARNESS` for a harness stopped more than 7 days ago | it looks the harness up through the `ps --all` listing, which drops stopped harnesses past `STOPPED_WITHIN_MS` (`agentClient/model.ts:237`) |
| 102 | `IDENTITY_UNAVAILABLE`: the reviewed missing conversation is no longer confirmed absent | all Claude Code: the transcript is gone and so is its project folder (`~/.claude/projects/<slug>`). The proof of absence (`transcriptEvidence(..., allowMissing = true)`, `engines/transcriptBindings.ts:94`) needs the transcript's parent folder to exist |
| 1 | `IDENTITY_UNAVAILABLE`: the conversation file could not be verified | Pi, with no transcript path on the record: Harness does not know which file is its conversation |
| 7 | `DELETE_REFUSED`: other engine data references this conversation store | OpenCode: a table this release does not know has a foreign key to the session |
| 1 | `DELETE_REFUSED`: the conversation file does not match this harness | Antigravity (`agy`): its transcript is `brain/<id>/.system_generated/logs/transcript_full.jsonl`; the purge's name rule (`lib/purgeAgentService.ts` `inspectNativeHistory`) only takes `<id>` as the parent folder or in the file name, so no agy harness has ever been deletable |
| 1 | `DELETE_REFUSED`: cannot be deleted from this monitor | Harness's own monitor harness: refused by design, and stays so |

## Where the change lives

The purge is in the daemon core: `lib/purgeAgentService.ts` is a line of `src/architecture.coreFiles.txt` and is built in
`core/agents/lifecycle.ts`. Deleting a harness is the core's own session ownership (its records, its conversation), so
the change is in the core and follows its rules: no new file, service or door; nothing an experiment owns; what the
outside shapes (engine stores, paths) is checked as today, failing closed where a check cannot be made.

## Goal

**Delete takes the harness out of Harness** (Ken, 2026-12-08): once deleted, it no longer shows in Desktop, mobile or
`harness ps`. Delete always removes everything Harness keeps of it (its stopped record, checkpoints, creation receipt,
told lines), however long ago it stopped.

The engine's conversation is erased only where Harness proves that is safe. Where it cannot prove it, the engine's
data is kept and not touched at all, the harness is still removed from Harness, and the answer says what stayed and
where to delete it.

Who may delete is unchanged: an agent deletes only a harness it started; the person deletes any (PM, 2026-12-08).

Non-goals: no second way to delete and no new button (AGENTS.md: one way to do a thing, PM 2026-12-08); the monitor's
harness stays refused; project folders and worktrees are never deleted by this path, as today.

## Approaches

- **(b), chosen by the PM: one Delete; engine data it cannot erase safely is kept and named.** This is the path
  OpenClaw already takes (`kept: { what: 'engine-store', reason }`). No new action.
- (a) A separate "Remove from Harness" that keeps the engine's data, beside a Delete that keeps refusing. Rejected: two
  ways to do one thing.

## Design

1. **`harness delete` finds every stopped harness.** Its lookup includes stopped harnesses of any age (by id or name,
   as today), not only those `ps --all` lists. `ps --all` keeps its 7-day window. Agents' rule unchanged.
2. **Absence proven from the nearest folder that exists.** When the transcript is gone, the purge proves it absent from
   its nearest existing ancestor, which must lie inside one of the engine's transcript roots (`transcriptRootEvidence`),
   owned by the user, a directory, with the rest of the path a proven absent chain. The proof is re-checked right
   before the erase, as now (`verify`): a transcript or folder recreated meanwhile is kept untouched (Design 4).
   Either way the delete removes what Harness keeps. This covers every engine that keeps a transcript file,
   Claude Code first.
3. **Antigravity's layout.** The purge's name rule comes from each engine's own layout (its contract's session store
   rule: `agy` is `brain/<id>/.system_generated/logs/transcript_full.jsonl`), not a fixed list, so agy's transcript is
   matched and erased as any other file engine's. One rule, from the contract. What else Antigravity keeps for the
   conversation (the rest of its `brain/<id>` folder) is the engine's: it stays, and the kept line says so.
4. **Kept, not refused, when the engine's data cannot be erased safely**, for example:
   - a store-backed engine (OpenCode, Kilo, Hermes, Devin) whose store has data Harness does not know referring to the
     session (an unknown foreign key, a trigger, a session that other sessions depend on): its rows stay untouched;
   - a file engine whose record names no transcript (the Pi case): nothing is erased of the engine.
   In each, Delete still removes everything Harness keeps, and answers `kept: [{ what: 'engine-store', reason }]` with
   a reason that says what stayed and where to delete it (for example "OpenCode's conversation is kept: other OpenCode
   data refers to it. Delete it in OpenCode."). The words are the builder's, short, per the Naming System.
   The same holds for every proof that cannot be made, or that changes during the delete: a file there that does not
   match, an owner or link that is wrong, a store or file that changed between review and erase, no path, a store
   other data refers to. In each, the engine's part is kept and untouched, Harness's part is still deleted, and
   `kept` says what stayed and where (Ken, 2026-12-08). A kept engine file or store is never touched: no byte or row
   of it is deleted.

   Delete refuses, with nothing deleted, only for: the monitor's harness; a harness still running (its stop did not
   finish) or busy with another operation (restarting, being resumed, another delete); and an agent asking to delete a
   harness it did not start.
5. **The kept line is seen.** `harness delete` already prints it. Desktop and mobile (`purgeAgent` in each
   `app_state.dart`) ignore `kept` today, and their delete dialog says the conversation is deleted for good: after a
   delete with `kept`, they show its reason with the design system's existing notice (no new component; if one must be added, the
   design doc and its gallery change in the same pull request), in short copy, with a Flutter test that clicks through
   it as a person does. The app must say the truth when the conversation stays (PM, 2026-12-08).

## Tests (red first, at the layer where each lives)

- `agentClient` (delete command): a harness stopped 8 days ago is found and deleted; an agent still cannot delete one
  it did not start.
- `purgeAgentService` / `transcriptBindings`:
  - a Claude Code harness whose transcript and project folder are both gone is deleted, and its record, checkpoints and
    receipt are erased;
  - the same, with the transcript recreated between review and delete: the recreated file is untouched, Harness's part
    is deleted, `kept` names the file;
  - an ancestor outside the engine's roots, or not owned by the user; a transcript that does not match: the engine's
    part is kept untouched, Harness's part is deleted;
  - refused with nothing deleted: a harness still running after its stop, one busy with another operation, an agent
    deleting a harness it did not start;
  - an agy harness: its `transcript_full.jsonl` is erased, the rest of `brain/<id>` stays, `kept` names it;
  - an OpenCode store with an unknown table referring to the session: delete succeeds, no row of the store changes,
    `kept` names OpenCode; likewise a trigger and a dependent session;
  - a Pi record with no transcript path: delete succeeds, `kept` names Pi;
  - the monitor's harness: still refused.
- Desktop and mobile: a delete answered with `kept` shows its reason.
- `npm run test:core` as the local gate (the purge is in the core).

## After release

The PM deletes the remaining 112 on the Mac where they were found.

## Platforms

macOS, Linux, Windows: the purge code is shared; the Windows path rules (`windowsShape`) stay in force for every proof.
Desktop on macOS, Windows and Linux; mobile on iOS and Android.
