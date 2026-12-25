# Recover held first launches · #6212

**Evidence.** Red on macOS at `45d8695eb4`. The real daemon, private tmux, fake Codex and a dial on a pseudo-terminal ran one `agent.fork` in `cli/e2e/eagerHooks.e2e.ts`. The new pane's bash rc changed the test's Codex config once after preparation. The window received `dial_forked`. The change marker was consumed and the child went from starting to failed with `ENGINE_DID_NOT_START` and “This harness did not start. Close it and open a new one.” Expected ready. One test failed, ten skipped. No product changes.

## Design

**One receipt at the owning computer.** At the bare functions in `core/agents/create.ts` and `fork.ts`, mint a private ID for an owner engine's first launch without one. This covers raw callers, local and remote dial forks and direct core callers. Pass the ID to preparation, dispatch and the row. A fork with an ID uses its existing receipt. A terminal, guest or external resume keeps its own path. No changes to `launches.ts` replies, the dial host or firmware.

**Record the outcome.** Use the existing `receipts.run` and `firstTask` for the prompt. A computer-made receipt is a record of a single attempt, never a pending intent for startup to launch. The existing first-launch reader accepts this receipt for a create as well as a fork, checking the ID and agent. A reservation failure before dispatch logs one path-free reason and leaves the bare launch as it was. Once dispatch could have run, never launch again on an uncertain write.

**One press.** The dial sends one bare fork. Its fleet retries reads only. Losing the reply gives a toast and no second request. Count the child and engine dispatches after a dropped answer. A caller without an ID still gets the original agent or refusal, field for field. A caller with one still gets status and replay protection. Older computers answer in their existing shape.

**Recovery.** The guard rebuilds in the same pane from the original prompt or native fork source. Repeated holds stop at ten dispatches held again or fifteen minutes waiting for native evidence. The pane then says Start failed and the log names the cause without paths. macOS and Linux check in the pane. Windows checks before opening it. All screens see the owning computer's result.

**Lifetime and safety.** Mark only computer-made receipts with one word in the existing record. The existing bounded scan removes only computer-made receipts older than one day when the registry is nonempty and no row names the ID. A held or failed row keeps its receipt for restart. An empty registry protects recovery when evidence is unavailable. A crash before the pane leaves no work to start. Caller IDs keep their existing retention, including scrub on deletion. No new core list, file type or timer.

**Read cost and compatibility.** Use the existing per-ID claim, one keyed lookup, and the existing scan's work budget. Check one and 1,000 launches, including scan cost, retained records and bytes. With a nonempty registry, the last day of launches and the rows still naming receipts bound retention. After a day and a full sweep, 1,000 confirmed launches plus a closed failure and a deletion leave the original files and bytes. Existing owner and guest access checks and the engine's own account apply. Old readers ignore the marker and retain the receipt. No migration.

**Checks.** Exercise the local and remote dial, lost reply, both answer shapes and exact refusals. Check a held bare prompt delivered once, a crash before dispatch, an unwritable receipt, the four cleanup conditions, final failure, deletion and both hold bounds. Run the two-daemon case ten times under load with an app ID and once bare.

**Known limits.** A handoff fork's composed prompt cannot be rebuilt. Caller receipts do not expire. A stopped agent without a conversation can lose its receipt after a day. If the guard holds its later resume, it says Start failed as today. Guest creation, resume and Swarm stay outside this change. The Wi-Fi Store agent is out of scope. Its default service rejects the create query before it reaches the launcher.
