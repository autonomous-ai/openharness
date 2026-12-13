# Core specs never read the machine's PATH (#4983)

## Goal

About 15 core spec files reach `processPathEntries()` in `cli/src/lib/engineBin.ts` with the machine's real `PATH`.
They get there through the engine-ownership snapshot (`engineBinaryOwnershipSnapshot`,
`agentCommandOwnershipSnapshotAsync`) or `processTable`'s default arguments.

That has two effects:
- The `test:core` coverage of `engineBin.ts` and `processTable.ts` depends on what the machine has installed.
- Five of them can fail on a slow or very long PATH.

After this change each of them runs with a `PATH` the spec chooses. Coverage and results are then the same on any Mac
and on CI's Linux.

Test-only: no product file changes. Survey:
https://github.com/autonomous-ai/openharness/issues/4980#issuecomment-7544765884

## What the code does today

- **The read.** `processPathEntries()` reads `process.env.PATH` at each call. `interactivePathEntries()` returns `[]`
  under `NODE_ENV=test`.
- **Caching.** The sync snapshot has no cache. The async snapshot's in-flight key includes `PATH`, and its folder cache
  is keyed per folder. So changing `PATH` per test takes effect at once.
- **What `vitest.setup.ts` isolates.** It gives every spec a throwaway HOME but keeps the worker's PATH.
- **Existing pattern.** `terminalAgentDiscovery.idle.spec.ts` already does `vi.stubEnv('PATH', '')` in `beforeEach`
  and `vi.unstubAllEnvs()` in `afterEach`. The comment there says the machine's folders "decide what engineBin.ts
  covers".
- **Existing helper.** `cli/src/testing/testPath.ts` exports `SYSTEM_FOLDERS` (`/usr/bin`, `/bin`, `/usr/sbin`,
  `/sbin`). These hold `ps`, `lsof`, `sh` and `sleep`, and no engine, on macOS and on CI's Linux. `testPath(root)`
  links node, tmux and git into a folder ahead of them.
- **Coverage baseline.** `cli/coverage-baseline.core.json` holds uncovered counts per file. `coreGateReporter.ts`
  fails the run when a count rises, and when a file reaches 0 but keeps its entry. A file with no entry is held at
  100%.

## Design

**One way for every spec: `vi.stubEnv('PATH', <value>)` in `beforeEach`, with `vi.unstubAllEnvs()` in `afterEach`,**
the same as `terminalAgentDiscovery.idle.spec.ts`. No new helper: two lines a file, and the comment says why.
The value is the narrowest that still runs the spec:

| PATH | Specs | Why |
|---|---|---|
| `''` (nothing) | `terminalAgentDiscovery.hermesHome`, `nativeConversation` (whole file; the case is at :210), `terminalAgentDiscovery` (and `.cycle`, `.engines`), `processEvidence`, `openclawStore`, `windows/engineProcessMatch`, `processTable.hermesGateway`, the sessionSearch externals (`cursor`, `devin`, `hermes`, `opencode`, `index`, `copilot`, `grok`, `ownershipEvidence`), `cable/hosts/observed` (the two describes that reach `codexServed`), `tmux.paneLookup`, `tmux.paneState` | They start no program by name, or the ones they start are mocked. |
| `SYSTEM_FOLDERS.join(delimiter)` | `terminalAgentDiscovery.wrapperExec`, `.gateway`, `.grid` | Real `enrichProcessRows` and `heldHome` run `lsof` (`/usr/sbin`) and `ps`. An empty PATH would turn those into ENOENT, which takes another code path. |
| the fake `tmux` folder, then `SYSTEM_FOLDERS` | `tmux.spec.ts` (lines 546–671 put a fake `tmux` ahead of the real PATH today) | Its fake script needs `cat` and `sleep`. |
| `testPath(root)` (already used through `isolatedTmux`) | `tmuxAgentDiscovery.real.spec.ts` | Real tmux. Its module-level `agentCommandOwnershipSnapshot()` (line 26) moves to run after the stub, so it is not taken at import on the real PATH. |

**Order.** The five flake-risk specs come first (wrapperExec, gateway, grid, hermesHome, nativeConversation), then the
coverage-only ones.

**Coverage.** Run `test:core` on this Mac before any change and after the last one, and read the uncovered counts of
`engineBin.ts`, `processTable.ts`, `terminalAgentDiscovery.ts`, `paneEngineProcess.ts`, `nativeConversation.ts`,
`processEvidence.ts` and `openclawStore.ts`. Each run is pinged to the leader first, because Builder05 shares the Mac.
- **A count rises.** A branch was covered only because this machine had an engine on its PATH. Cover it again with a
  fixture: an executable file in a temp folder on the stubbed PATH, in the engineBin or processTable spec that owns
  that branch. Never raise the baseline.
- **A count falls.** Lower the entry only to the larger of this Mac's count and CI's Linux count. CI's count comes from
  the PR's `cli` job coverage output; there is no other Linux run (leader). If that job does not report per-file
  counts, the PR body says so and the entry is not lowered.
- **The gate.** `coreSpecs.txt` and `coreFiles.txt` stay unchanged unless a new spec file is needed for a fixture; any
  such file is added there.

**Done when:** none of the listed specs reads the real PATH (checked by a grep: each file stubs PATH), `test:core`
passes on this Mac (the `cli-core` receipt in the PR body) and on CI, and the PR is merged.

## Out of scope (#4985)

`.gateway` and `.grid` run real `lsof` against made-up pids (10–80), which are real system processes on a Mac. So do
`.wrapperExec`'s Hermes case (pid 12, through `heldHome`) and `enrichProcessRows`' image probe. That is another way
these specs depend on the machine.

Mocking `enrichProcessRows` and `heldHome` there, as `.hermesHome` does, would stop real pids being read. It would also
drop the coverage those calls give `processTable.ts` and `processHeldFiles.ts`, and the gate does not let those counts
rise.

## Leader's decisions (2026-12-09)

1. Real `lsof` on made-up pids: out of scope; separate proposal #4985.
2. Specs outside `coreSpecs.txt` that read PATH the same way: included.
3. Base: `main` now; rebase once when #4984 merges, before the final `test:core` measure.
4. Linux counts: only from the PR's CI `cli` job coverage output; if it reports no per-file counts, say so.
