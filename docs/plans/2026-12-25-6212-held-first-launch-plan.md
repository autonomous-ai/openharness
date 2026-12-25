# Recover held first launches · #6212

> **For agentic workers** — Follow [docs/joining/phases.md phase 3](../joining/phases.md) in dependency order. Keep the existing red tests and record each failure and pass.

**Goal** — A first launch held by the native guard starts again in its own pane, with its original task delivered once.

**Architecture** — The owning core reserves a private version 1 receipt at the bare create or fork entry point. The existing guard and restore path use the row's ID. The existing startup and minute scan removes private receipts once recovery is impossible or complete.

**Tech stack** — TypeScript, Node, Vitest, isolated daemons, tmux and Windows PTY.

**Spec** — [Design](2026-12-25-6212-held-first-launch-design.md), [core review](https://github.com/autonomous-ai/openharness/issues/6212#issuecomment-8058843858) and [leader decision](https://github.com/autonomous-ai/openharness/issues/6212#issuecomment-8058848158). Base `45d8695eb4`. Batch after I.

## Global constraints

- One existing receipt and one word of provenance. No new core list, file type, timer, public field, host or firmware change.
- Preserve caller ID replay, guest isolation, terminal and external resume paths, and the handoff limit. Keep the engine's own account and native fork source.
- Use the existing per-ID claim and bounded scan. Keep prompts, paths and private IDs out of new logs and public replies.
- Run commands from `cli/` with `HARNESS_TEST_WORKERS=4` on shared machines. Use the isolated fixtures in [Development](../development.md#isolated-end-to-end-testing).

## Review focus

- A failed outcome write after dispatch leaves exactly one attempt (task 1).
- A crash after reservation but before the pane leaves no startup work (tasks 1 and 3).
- A lost remote reply gives a toast and one child on the owning computer (task 2).
- A held handoff cannot reconstruct a composed prompt (task 2).
- A damaged registry, an unreadable archive or an unfinished publication prevents premature cleanup (task 3).

## Task 1 — Record a private first launch

**Effort** `xhigh` · **Dependencies** none

**Files** `cli/src/lib/agentCreationReceipt.ts`, `cli/src/lib/agentCreationReceipt.spec.ts`.

**Interface** — Add `AgentCreationReceipts.runFirst<T extends { ok: true; session: { agentId: string }; level?: 'native' | 'handoff' } | { ok: false; error: string; detail?: string }>(kind: 'create' | 'fork', prompt: string | null, launch: (creationId?: string) => Promise<T>): Promise<T>`. Keep `firstLaunchTask(id, agentId, kind)` and existing callers of `run`.

- [ ] In the receipt spec, add **a private first launch records one attempt** for both kinds. Inspect the pending record inside the callback, reopen the store and assert `pendingIntents()` yields no work. After completion assert `firstLaunchTask(id, agentId, kind)` returns `{ task: prompt }`, including null. A wrong kind, wrong agent, missing or unreadable receipt returns null. Keep the existing native intent and unmarked fork cases.
- [ ] Add **a private reservation fails open only before dispatch**. Fail storage and exceed 262,144 serialized bytes with multibyte text. Assert one callback with undefined ID, one path-free reason and the original answer. Fail the outcome write after dispatch and assert one callback, the original result and recoverable task. Check an exact refusal and a thrown launch error.
- [ ] Run `npx vitest run src/lib/agentCreationReceipt.spec.ts`. Expect the new cases to fail on the absent private receipt path.
- [ ] Use a fresh ID and the existing `run` claim with `firstTask`. Carry `computer?: 'create' | 'fork'` through reservation, completion and unsaved outcomes. Check encoded size before writing. Preserve the callback's exact result or error. Only a failed reservation permits the bare fallback. Read the marked kind from the same keyed receipt, retaining existing identity checks and older formats.
- [ ] Repeat the receipt spec. Expect all cases green, including caller replay and scrub.

## Task 2 — Recover the owning computer's bare create and fork

**Effort** `high` · **Dependency** task 1

**Files** `cli/src/core/main.ts`, `cli/src/core/agents/create.ts`, `cli/src/core/agents/fork.ts`, `cli/src/core/agents/create.spec.ts`, `cli/src/core/agents/fork.spec.ts`, `cli/src/core/agents/launches.spec.ts`, `cli/e2e/eagerHooks.e2e.ts`, `cli/e2e/fleet.e2e.ts`, `cli/e2e/twodaemons.e2e.ts`.

**Interface** — Inject the shared `Pick<AgentCreationReceipts, 'runFirst'>` into `createAgentCreator` and `createAgentForker`. Keep the existing `onCreateAgent`, `onForkAgent` and `prepare` signatures.

- [ ] Keep **starts a held dial Fork once when the pane changes Codex settings before launch**. Replace the obsolete bare failure expectation in `eagerHooks.e2e.ts` with **a held bare create delivers its prompt once**. Use `postRcHeld` with a quoted prompt containing literal `$HOME`. Assert the original pane becomes ready, one engine receives the exact argument and the reply exposes only the usual agent.
- [ ] Retain the remote Fork case. On A press Fork once against B, change B's settings once and assert a ready child on B with the source session. Drop the reply after B accepts a separate press. Assert one request, one toast, one child and one child engine.
- [ ] In the three agent specs add **the caller chooses the answer** and **a bare launch names its recovery receipt**. Assert exact bare `{ agent }` or `{ agent, level }` and `{ error, detail }` where supplied. With an ID assert `{ creationId, state: 'created', agent }` with fork level where applicable, recorded failure and replay of the same agent. Check one private reservation per eligible call, zero for a supplied ID, terminal, guest and external resume. Check a held handoff still fails with `ENGINE_DID_NOT_START`. Exercise the Windows pre-pane hold and the Unix guard with the row's ID.
- [ ] Run `npx vitest run src/core/agents/{create,fork,launches}.spec.ts` and `E2E_BUNDLE=1 npm run test:e2e -- e2e/{eagerHooks,fleet}.e2e.ts -t 'held|lost reply'` with the new cases selected. Expect missing private IDs and held first launches to fail readiness. Record the existing lost-reply result separately.
- [ ] In the two bare functions call `runFirst` before preparation for eligible engine starts. Pass its ID through create's preparation context or fork's input to `firstDispatch` and the row. Keep the session label distinct. Reuse caller receipts and the existing restore path. Leave `launches.ts` and the dial host untouched.
- [ ] In `twodaemons.e2e.ts` parameterize the **whichever installed the hooks last** case. Give each create a fresh app ID in one variant and keep the bare variant. In both, assert every conversation binds once and only its owning daemon hears its hooks, including `dev-later`.
- [ ] Repeat the focused commands. Expect both reply shapes and all recovery cases green. Run both two-daemon variants with `E2E_BUNDLE=1 npm run test:e2e -- e2e/twodaemons.e2e.ts -t 'whichever installed the hooks last'`.

## Task 3 — Release private receipts safely

**Effort** `xhigh` · **Dependencies** tasks 1 and 2

**Files** `cli/src/lib/agentCreationReceipt.ts`, `cli/src/lib/agentCreationReceipt.spec.ts`, `cli/src/lib/registry.ts`, `cli/src/lib/registry.firstLaunch.spec.ts`, `cli/src/lib/registry.quarantine.spec.ts`, `cli/src/core/main.ts`, `cli/src/core/agents/pendingLaunches.spec.ts`, `cli/src/core/agents/heldLaunches.spec.ts`.

**Interface** — Supply the receipt store with a conservative reference check at the existing scan. The check takes the receipt ID and any known agent ID. Only a proven absence authorizes removal.

- [ ] Add **a sweep keeps every possible recovery**. Pause `runFirst` before the row exists, then exercise starting, held and archived rows. Keep each receipt, including an archived row with only a pending reservation on disk after a crash. Block registry writes, quarantine malformed bytes and reopen the registry. Keep all receipts while evidence is unsafe. An unreadable stopped record must also retain its receipt. Assert an interrupted save cannot erase a still-referenced task.
- [ ] Add **a sweep returns the folder to its original contents**. Use 1 and 1,000 confirmed private launches, one deleted agent and one final failure. Compare exact names and bytes with the original folder. Reopen after a crash between reservation and pane creation, assert zero launches and remove the orphan. Keep caller IDs, scrubbed outcomes and cancellation records. Check an ordinary pending intent still runs once.
- [ ] Extend the existing fake-clock cases in `heldLaunches.spec.ts`. At 9 repeated holds the row can recover. At 10, or after 15 minutes held for native evidence, assert one final failure, no further dispatch and the existing Start failed pane. Check `NATIVE_GUARD_REPEATED` or `NATIVE_EVIDENCE_UNSETTLED` without paths. Assert the final row releases its reference.
- [ ] Run `npx vitest run src/lib/agentCreationReceipt.spec.ts src/lib/registry.{firstLaunch,quarantine}.spec.ts src/core/agents/{heldLaunches,pendingLaunches}.spec.ts`. Expect private records to remain after the sweep and failed rows to retain their IDs.
- [ ] Release the row's ID on final failure. In `pendingIntents()` remove only marked receipts with no in-flight or live reference, no archived reference and trustworthy registry evidence. Check `stoppedAgents.get` by key and retain on read failure. Account for quarantined evidence after restart and uncertain outcomes. Keep the existing cursor and its 64-entry, 20 ms pass budget. Clear any corresponding unsaved outcome on removal.
- [ ] Repeat the focused command. Expect every guard, bound, replay and folder comparison to pass.

## Known limits

- Wi-Fi Store agent creation is out of scope because of a separate create query collision.
- A handoff fork's composed prompt cannot be recovered. Caller receipts retain their current lifetime.

## Open question for the leader

1. A crash can leave only a pending receipt, while the archive is keyed by agent ID. May the core preallocate the agent ID and combine it with a fresh UUID in the private receipt ID? This gives the sweep a keyed archive check after a crash using the existing record. Keep the private ID out of all replies.

## Verification

- **Local macOS and Linux** — Run `npm run typecheck` and the focused commands above. Use `E2E_BUNDLE=1` for a fresh bundle, private tmux, stand-in dial, fake engines, disposable profiles and the loopback relay. Run `npm run test:e2e -- e2e/{eagerHooks,fleet,heldLaunchRecovery,handoff}.e2e.ts` with that environment. Expect one ready pane and one delivery for each recoverable launch, one toast for the lost reply and the existing handoff behavior.
- **Loaded Mac** — Run the isolated two-daemon app-ID variant ten consecutive times under load and the bare variant once. Record each result, including who heard each hook. Compare the base and head for one and 1,000 launches under the same fixture. Report launch and scan time, peak work per pass, retained count and bytes before and after the sweep.
- **Windows** — Run the focused create, fork, restore and hold specs on a Windows machine with temporary profiles. Exercise the changed evidence before pane open and verify the held pane starts the same engine once. Use the existing Windows PTY and dial checks selected by PR CI.
- **GitHub** — Run [CLI end to end](../../.github/workflows/cli-e2e.yml) once on the review head for the wider launch flows. Require the shard summary, macOS checks and dial hosts green. No production credentials or live services.
- **Batch gates** — `scripts/local-checks.py --list` selects `cli-core` and `cli-portability`. Run `HARNESS_TEST_WORKERS=4 python3 scripts/local-checks.py --run` from the clean closed batch head on macOS. Preserve receipts for the batch PR.
- **Handoff** — Report the exact reviewed head to the leader and PM with red and green evidence, measurements, platforms and the handoff limit. Record the leader's pass for the batch after I.

