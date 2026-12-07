# Codex 0.173+ hook trust, and the Codex version day flags: plan

Spec: [2026-12-07-codex-0174-hook-trust-design.md](2026-12-07-codex-0174-hook-trust-design.md). Executed by devcrew
phase 3: each task test-first (red commit, then code commit), started when its dependencies are in.

## T1. `codex.json` without `onFailure`, and the guard (effort `medium`, depends on none)

Files: `plugins/harness-device/hooks/codex.json`, `cli/src/harnessDevicePlugin.spec.ts`,
`cli/src/devices/codexPluginTrust.ts` (comment only), `cli/src/devices/codexPluginTrust.spec.ts`, and any other test
that reads the real `codex.json` and fails (not `cli/src/cable/dialCodexPluginSetup.spec.ts`, `cli/src/devices/codexPlugin.spec.ts`;
fixture strings in specs that hold their own copy stay as they are).

- Red: in `harnessDevicePlugin.spec.ts`, the `hooks/codex.json` test expects each hook to be exactly
  `{ type: 'command', command, timeout: 5 }`, and a guard test: every hook of every event in `codex.json` has only keys
  from the set `reviewHash` hashes (`type`, `command`, `timeout`, `async`); its message names the Codex source that
  makes a new key change the hash. Fails today on `onFailure`.
- Green: drop `"onFailure": "continue"` from the 4 hooks of `codex.json`. `hooks/hooks.json` (Claude Code's) is
  unchanged.
- Comment beside the Codex trust hash in `codexPluginTrust.ts`: the source-reference table of the spec, short (file,
  function, what changed at 0.173.0), and why the hooks file carries no field `reviewHash` does not hash.

## T2. Codex version day flags (effort `high`, depends on none)

Files: `cli/src/devices/codexPlugin.ts` (`NEWEST_VERIFIED_CODEX = '0.174.0'` beside `MIN_CODEX`, and a pure
`codexVersionBucket(answer)`), `cli/src/devices/codexPlugin.spec.ts`, `cli/src/cable/dialCodexPluginSetup.ts`,
`cli/src/cable/dialCodexPluginSetup.spec.ts`, `cli/src/cable/dialUsage.ts`, `cli/src/cable/dialUsage.spec.ts`,
`cli/src/services/devices.ts`, `cli/src/services/devices.spec.ts`, `cli/src/lib/dialUsageContract.ts`,
`cli/src/lib/dialUsageContract.spec.ts`, `backend/src/types/dialUsage.ts` (byte-equal copy),
`backend/src/analytics/dailyDialReview.ts`, `backend/src/analytics/dailyDialReview.test.ts`,
`backend/src/routes/productUsage.test.ts`, `backend/src/integration/dialUsageReview.test.ts` if it lists names.

- `DIAL_CODEX_VERSIONS = ['below_min', 'known', 'newer', 'unknown']` and the 4 names
  `dial_codex_version_<v>_installation_days` in `DIAL_DEVICE_METRICS`, the same way as `DIAL_CODEX_PLUGIN_STATES`.
- Bucket: `unknown` when no version was read (no Codex found, `--version` failed or hung); `below_min` under
  `MIN_CODEX`; `known` from `MIN_CODEX` up to and including any patch of `NEWEST_VERIFIED_CODEX`'s minor (0.174.x);
  `newer` above. Pre-release versions of a newer minor are `newer`.
- Told per served Codex home at the end of each pass, beside the plugin state, from the version that pass read;
  counted as a day flag like the plugin states (one per home per day).
- Red tests first: one per bucket at the pure function, one at the pass that tells the bucket, one at the day flag,
  the contract lists, the backend allow-list and the review rows (the version rows beside the plugin-state rows, the
  `dial_skill_codex_installation_days` row as their denominator, no computed ratio).

## T3. Recovery test (effort `medium`, depends on T1 and T2)

Files: `cli/src/cable/dialCodexPluginSetup.spec.ts`.

- A home holding the old copy (the carried folder with `"onFailure": "continue"` in `codex.json`) and its trust
  records written the old way, Codex answering 0.174.0, no Codex running: one pass updates the folder to the carried
  copy and rewrites the 4 records to the carried copy's hash, logging `[device] codex plugin · update applied`. With
  T1 in, this is the existing update path, so it passes on arrival: one commit, its message says so.

## T4. Docs (effort `medium`, depends on T1 and T2)

Files: `cli/AGENTS.md` (devices row: the version flags beside the plugin-state flags), `docs/cli.md`,
`docs/product-measurement.md`. One commit.

## Verification

- Local gate: `python3 scripts/local-checks.py --run` (cli-core, `npm run test:core`), receipts in the PR body.
- Podman, real Codex (machine `harness`, Debian arm64, Codex from npm, `--network none`, the stub model on 127.0.0.1,
  an isolated daemon with a fake dial; scratch rig `/private/tmp/claude-502/s/999981018316/scratchpad/podman-codex/`):
  1. fresh install, TUI on Codex 0.174.0: no "hooks need review", no `Hook failed`, Stop reaches the devices;
  2. the same on 0.172.0;
  3. one home used by 0.172.0 and 0.174.0 at once: both sessions' Stops reach the devices;
  4. upgrade: a home with the old copy (built from `main`) trusted, Codex 0.174.0, the new build's pass applies the
     update, a new session's Stop reaches the devices.
  No workflow runs real Codex on GitHub; the proposal for one is in #4776's report.
