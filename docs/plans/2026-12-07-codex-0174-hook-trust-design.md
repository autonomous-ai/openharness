# Codex 0.173+ hook trust, and the Codex version day flags

## Why

On Codex 0.174.0 (the newest stable today) every hook of Harness Device's Codex plugin fails from a session's first
turn: Codex lists the 4 hooks as "need review" and each run says `Hook failed: plugin contents changed; hook approval
required`. No Stop reaches the devices, so the dial is never nudged. Harness writes all 4 trust records, but with the
0.172.0 hash. Seen in Podman on 2026-12-07 (PR #4776's real-Codex check), on `main` as well as on #4776.

## Cause (read from Codex's source, tags rust-v0.172.0, rust-v0.173.0, rust-v0.174.0)

- `PluginHookTrust::matches_hash` (`codex-rs/hooks/src/engine/plugin_trust.rs`, the same in both) fails when the
  record's `trusted_hash` differs from the hook's declaration hash, before it looks at the folder fingerprint. The
  error then says "plugin contents changed" whichever of the two differed.
- The folder fingerprint (`plugin_fingerprint.rs`) is byte-identical in 0.172.0 and 0.174.0. It is not the cause.
- The declaration hash (`hook_hash` in `discovery.rs`, unchanged) is the TOML of `{event_name, matcher, hooks:
  [normalized handler]}`. From 0.173.0, `HookHandlerConfig::Command` has `on_failure: Option<HookFailurePolicy>`,
  serialized as `onFailure` when set (`codex-rs/protocol/src/hooks.rs`); 0.172.0 has no such field and drops it when
  reading.
- `plugins/harness-device/hooks/codex.json` sets `"onFailure": "continue"` on its hooks (since #4660, 2026-11-27,
  for Claude Code's sake). So from 0.173.0 Codex hashes `onFailure = "continue"` into each hook's identity, and
  Harness's `reviewHash` (`cli/src/engines/kit/hookReview.ts`), which hashes `{type, command, timeout, async}`, no
  longer matches.
- `rust-v0.176.0-alpha.33` (the newest tag) has the same field; there is no 0.173.x or 0.174.x patch release.
- Timeline: `onFailure` came into `codex.json` in #4660 (2026-11-27, first in CLI 0.6.95). Codex 0.173.0 was released
  2026-12-02 (0.174.0 on 2026-12-04). So from 2026-12-02 every Codex hook of the plugin failed on any computer whose
  Codex was 0.173.0 or later.

### Source references (openai/codex)

| What | File, function | 0.172.0 | 0.173.0 / 0.174.0 |
|---|---|---|---|
| Trust check | `codex-rs/hooks/src/engine/plugin_trust.rs`, `PluginHookTrust::matches_hash` | declaration hash first, then folder | same |
| Folder fingerprint | `codex-rs/hooks/src/engine/plugin_fingerprint.rs`, `plugin_content_hash` | `codex-plugin-bundle-v1` | byte-identical |
| Declaration hash | `codex-rs/hooks/src/engine/discovery.rs`, `hook_hash` (TOML via `version_for_toml`) | handler without `onFailure` | same function; handler now carries it |
| Handler shape | `codex-rs/protocol/src/hooks.rs`, `HookHandlerConfig::Command` | no `on_failure` | `on_failure: Option<HookFailurePolicy>`, `rename = "onFailure"`, `skip_serializing_if = "Option::is_none"`, values `continue`/`block` |
| Handler kept as written | `codex-rs/hooks/src/engine/discovery.rs`, the `HookHandlerConfig::Command` rebuild in plugin discovery | n/a | `on_failure` passed through; `block` on some events drops the hook |

The same table goes in a comment beside the hash code, so the next Codex change is quick to check.

## Approaches

- **B (chosen): drop `onFailure` from `codex.json`.** With no `onFailure`, Codex 0.173+ leaves it out of the hash
  (`skip_serializing_if = "Option::is_none"`), so its hash equals 0.172's, and Harness's `reviewHash` is right for
  every version: one hash, no scheme branch. Codex's default is non-blocking (`HookFailurePolicy` `#[default]
  Continue`; only `Block` stops a turn, `failure_block_reason` in `codex-rs/hooks/src/engine/mod.rs`; 0.172 has no
  policy and never blocks), so the hooks behave as today. Claude Code does not read `codex.json`: its manifest
  (`.claude-plugin/plugin.json`) names no hooks file, so it reads `hooks/hooks.json`; only `.codex-plugin/plugin.json`
  names `./hooks/codex.json`. One home used by two Codex versions at once (the ChatGPT app's own `codex` and one on
  PATH, say) gets one hash both accept.
- A: hash by the version `codex --version` gives. Rejected: that is the `codex` on the login shell's PATH, while the
  Codex running the hooks may be another (the ChatGPT app's, another npm prefix, brew) on the same `CODEX_HOME`; with
  two versions on one home one of them always fails.
- C: ask Codex for the hash (`hooks/list` over an app server). Rejected: an app server per home for every pass.

## Design

1. `plugins/harness-device/hooks/codex.json`: its 4 hooks lose `"onFailure": "continue"`. Every test and fixture that
   holds the Codex hooks file's shape follows.
2. A guard test: each hook in `codex.json` carries only fields `reviewHash` hashes (`type`, `command`, `timeout`,
   `async`) and the matcher. A field Codex would hash that Harness does not fails it. The source-reference table above
   goes in a comment beside `reviewHash`'s Codex use (`devices/codexPluginTrust.ts`).
3. **Recovery** needs no new path. The carried copy changes, so a home that holds the old copy (trust written the
   0.172 way, failing on 0.173+) differs from the carried one: the pass updates it as any plugin update (with no
   wait on 0.173+, below), then writes the 4 records, whose hash every Codex accepts. `[device] codex plugin · update
   applied` is the line that shows it in the field. A test holds it: a home with the old copy and its trust, Codex at
   0.174.0, one pass, the records rewritten to the new hash and the folder the new copy.
   **Recovery speed:** the copy's hooks already fail on 0.173+, so the sessions the wait protects have nothing to lose,
   and the heaviest users, with Codex open all day, would recover last. A copy whose installed `hooks/codex.json` gives
   a hook a field outside `HASHED_HOOK_KEYS`, with the pass's Codex at `HASHES_ON_FAILURE_CODEX` (0.173.0) or later by
   its kept `--version` (a pre-release of 0.173.0 may predate the field, and does not count; a failed one is kept its
   hour), waits for neither hold (a live Codex, a working turn) and is swapped at once, logged `[device] codex plugin ·
   update applied · hooks already failing` once. That file is read as a regular file of at most 1 MiB, never through a
   link; one unreadable or not parsed keeps the hold. The cost: a session of a Codex before 0.173.0 on that home loses
   its hooks until it restarts.
4. Codex's version day flags, in both contracts: `dial_codex_version_{below_min|known|newer|unknown}_installation_days`,
   one per served Codex home per day, from the `--version` the setup already reads:
   - `below_min`: under `MIN_CODEX`;
   - `known`: from `MIN_CODEX` to the newest version whose hooks scheme was checked (`NEWEST_VERIFIED_CODEX`,
     0.174.0 today);
   - `newer`: above it, where the next change in Codex's scheme will show;
   - `unknown`: no version read (no Codex, a failed or hung `--version`).
   The buckets are relative to the code's constants, so no name changes when they move. `dailyDialReview` shows them
   beside the plugin-state rows, read against `dial_skill_codex_installation_days`, with no computed ratio.

## Design section (docs/feature-design-rules.md)

- **Stored:** nothing new on disk; the plugin folder and its trust records change as at any plugin update. In
  memory, the version bucket per served home, as the plugin states.
- **Synced / exposed:** 4 new fixed day-flag names on the dial usage pipe (#4561), allow-listed in
  `backend/src/types/dialUsage.ts`; no version string, no path, no identifier. Old backends strip unknown names.
- **Limits:** at most 64 homes (the existing bound); one `--version` per binary as today, nothing more run. The
  recovery rule reads one installed `hooks/codex.json` of at most 1 MiB per held swap, once a pass.
- **Release:** backend first, then CLI, in 0.7.23 with #4776.

## Tests

- Red first: the guard test on `codex.json` (fails today on `onFailure`).
- Red first: the recovery test (a home with the old copy and its 0.172-style trust, Codex 0.174.0, one pass).
- Red first, one per bucket: below_min, known, newer, unknown.
- Podman (as in #4776): a fresh install, then a TUI session on Codex 0.174.0 and on 0.172.0: no "hooks need review",
  no `Hook failed`, Stop reaches the devices on both. One home used by 0.172.0 and 0.174.0 at once: both sessions'
  Stops reach the devices. The upgrade case: the old copy trusted, Codex 0.174.0, the new CLI's pass, a new session's
  Stop reaches the devices.

## Components

Plugin (`plugins/harness-device/hooks/codex.json`), CLI (devices service: `devices/codexPluginTrust.ts`, `devices/codexPlugin.ts`,
`cable/dialCodexPluginSetup.ts`, `cable/dialUsage.ts`, `lib/dialUsageContract.ts`), backend (`types/dialUsage.ts`,
`analytics/dailyDialReview.ts`), docs. No core file. Platforms: macOS, Linux, Windows (the same code path).
