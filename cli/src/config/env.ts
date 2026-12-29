import './testIsolation.js'
import './loadEnv.js'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'fs'
import { join } from 'path'
import { harnessPath } from './harnessHome.js'
import { accountHome } from '../lib/accountHome.js'
import { EnvIssue, flag, homePath, homeRelative, matching, maybe, maybeNumber, number, oneOf, parseEnv, text, unlessFalse, url, type EnvField, type EnvOf } from './envFields.js'
import { parseTerminalBackends } from './terminalConfig.js'
import { adoptComputerId } from '../lib/computerIdentity.js'
import { removeQuietly } from '../lib/removePath.js'
import { openclawDefaultStateDir } from '../engines/openclaw/contract.js'

// Packaged files (cli.js/notify.mjs) live in ~/.harness/cli; mutable state in ~/.harness/cli/data.
// `~/.harness` is the PRODUCT data root and does not move — see the naming discipline in CLAUDE.md.
const adapterCliDir = harnessPath('cli')
const adapterDataDir = join(adapterCliDir, 'data')
// The private, checksum-verified Node the installers and Desktop Harness provision. `current-node`
// inside it names the binary in use; both writers rewrite that file whenever they lay down a runtime.
const adapterRuntimeDir = harnessPath('runtime')
// The `harness` launcher the installers write. Not under ~/.harness: it has to sit on PATH.
const adapterBinDir = join(accountHome(), '.local', 'bin')
// The computer id lives at the PRODUCT root, one level ABOVE `cli/`, and deliberately not in the data
// dir: `harness reset` wipes that dir, the ~/.machine adoption below force-replaces entries in it, and
// a custom ADAPTER_DATA_DIR moves it. A computer's identity must outlive all three — the backend binds
// a machine to it, so a regenerated id silently mints a SECOND machine for a box that already had one.
// The SSO session is the only other product-root state (`~/.harness/auth/session.json`); both it and
// this id intentionally survive an adapter-data reset.
const computerIdFile = harnessPath('computer-id')

// ── One-time adoption of adapter state written under an older name ────────────────────────────────
//
// Two accidents from the machine rename, with different resolutions:
//
//  1. A released build resolved the root as `~/.machine/cli` instead of `~/.harness/cli`. Anyone who
//     ran it has been LIVING there since — that tree holds their current token, tmux registry and
//     E2EE pairings, while `~/.harness` is frozen at whatever it was when they upgraded. So the data
//     dir is FORCE-MOVED across: `~/.machine` wins outright. Anything else would silently roll those
//     users back to a stale token and an empty session registry.
//  2. Files INSIDE the data dir were renamed (machine-id → computer-id, harness-name → machine-name,
//     machine.log → harness.log — the log carries the PRODUCT's name, like the tree it sits in, so this
//     one went out and came back). Within one tree there is nothing to arbitrate, so those only fire
//     when the new name is still free — and they run first, so the force-move above still wins.
//
// `renameSync` preserves the inode, so a daemon still holding an fd on the old path keeps writing
// into the same file under its new name.

/** Move `legacy` → `current` only when `current` is free (in-tree rename). */
function adoptPath(current: string, legacy: string): boolean {
  try {
    if (existsSync(current) || !existsSync(legacy)) return false
    renameSync(legacy, current)
    return true
  } catch {
    return false // best-effort: a failed adoption must never stop the CLI from starting
  }
}

/** Move `legacy` → `current`, replacing whatever is there. Used only for the ~/.machine data dir. */
function forceMove(current: string, legacy: string): boolean {
  try {
    rmSync(current, { recursive: true, force: true })
    renameSync(legacy, current)
    return true
  } catch {
    return false
  }
}

function migrateLegacyAdapterState(): void {
  // The computer id is lifted UNCONDITIONALLY, before the custom-dir bail-out below. It is the one
  // piece of state whose location is not the caller's to choose: it is this box's identity, the
  // backend binds a machine to it, and an install that kept it in a custom data dir must have it
  // carried across rather than silently re-minted at the root. Point ADAPTER_COMPUTER_ID_FILE (or
  // ADAPTER_COMPUTER_ID) somewhere else if you genuinely want a separate identity.
  // Runs BEFORE the ~/.machine force-move below so that tree can no longer REPLACE an id we already
  // adopted — see lib/computerIdentity.ts for why replacing one is a data-loss bug, not a refresh.
  // Read before `fields` below: the same home-relative data folder they give (envFields.ts homePath).
  const customDataDir = homePath(process.env.ADAPTER_DATA_DIR ?? '')
  const adopted = adoptComputerId(computerIdFile, [
    join(customDataDir || adapterDataDir, 'computer-id'),
    join(customDataDir || adapterDataDir, 'machine-id'),
    join(adapterDataDir, 'computer-id'),
    join(adapterDataDir, 'machine-id'),
    join(accountHome(), '.machine', 'cli', 'data', 'computer-id'),
    join(accountHome(), '.machine', 'cli', 'data', 'machine-id'),
  ])

  // Everything past here only applies to the default location. An explicit ADAPTER_DATA_DIR (tests,
  // custom installs) is the caller's business and must not be reshaped underneath them.
  if (customDataDir) return

  let moved = adopted

  // In-tree renames first, so a machine that never saw the ~/.machine build still lands on the new
  // names. The force-move below overrides these where both exist.
  for (const [current, legacy] of [
    ['computer-id', 'machine-id'],
    ['machine-name', 'harness-name'],
    ['harness.log', 'machine.log'],
  ]) {
    if (adoptPath(join(adapterDataDir, current), join(adapterDataDir, legacy))) moved++
  }

  const strayDataDir = join(accountHome(), '.machine', 'cli', 'data')
  if (existsSync(strayDataDir)) {
    mkdirSync(adapterDataDir, { recursive: true, mode: 0o700 })
    for (const entry of readdirSync(strayDataDir)) {
      if (forceMove(join(adapterDataDir, entry), join(strayDataDir, entry))) moved++
    }
    // Whole stray tree goes: its cli.js/notify.mjs are only a bundle copy the launcher never runs
    // (it execs ~/.harness/cli/cli.js) and the next self-update rewrites them.
    removeQuietly(join(accountHome(), '.machine'))
    console.warn('[machine] moved adapter state from ~/.machine/cli/data into the data folder')
  } else if (moved) {
    console.warn(`[machine] renamed ${moved} pre-rename file(s) in the data folder`)
  }
}

migrateLegacyAdapterState()

/** The backend a build dials unless BACKEND_WS_URL names another. */
const PRODUCTION_BACKEND_WS_URL = 'wss://harness-api.autonomous.ai'

/**
 * Which backend [url] dials, for a log line, in the same words in every process that dials one (the core, the gateway,
 * the device lane): a URL names a developer's own host, and a dial's this computer's name and ids. A hash would not do:
 * each process hashes in its own way.
 */
export function backendName(url: string): string {
  try {
    return new URL(url).origin === PRODUCTION_BACKEND_WS_URL ? 'the production backend' : 'another backend'
  } catch {
    return 'another backend'
  }
}

const fields = {
  NODE_ENV: oneOf(['development', 'production', 'test'], 'development'),
  // Preferred localhost control port, also the stable name of this user's private daemon socket.
  // When another OS user holds it, Unix daemons record a separate TCP port in this user's data dir;
  // engine hooks and CLI commands use that actual port while native clients use the private socket.
  PORT: number('18473'),
  // The loopback port `harness login` listens on for the SSO redirect. 0 (the default) takes whatever
  // the OS gives, which is right on a real computer: the browser and the listener are the same
  // loopback, so the port never has to be known in advance.
  //
  // It has to be PINNABLE for a login that happens inside a container. There the browser is on the
  // host and the listener is not, so the only way the redirect ever arrives is a published port — and
  // a port cannot be published before it is known. Set this, publish the same number, and the real
  // SSO flow works from a box with no browser of its own. See cli/docker/remote-machine/.
  ADAPTER_LOGIN_CALLBACK_PORT: number('0'),
  // The backend the CLI dials (`/api/adapter-ws`). Local dev: ws://localhost:8090.
  BACKEND_WS_URL: text(PRODUCTION_BACKEND_WS_URL),
  // SSO account plane used by native-loopback login and the adapter WebSocket.
  AUTONOMOUS_ENV: oneOf(['prod', 'stag'], 'prod'),
  // Web app base URL — used to print the agent's chat link on `adapter start`. Local: http://localhost:3000.
  WEB_URL: text('https://harness.autonomous.ai'),
  // Set to '1' to lift the path fences shared by lib/pathContainment.ts: the New Agent folder browser
  // (fs_list_dir), the project preview, git_project_info, and media previews all stop measuring what
  // they were asked for against the folders they are allowed to read.
  // Off by default so a fat-fingered path or a compromised relay hop can't walk the whole filesystem.
  HARNESS_FS_BROWSE_UNRESTRICTED: maybe,
  // Where Claude Code writes its per-session JSONL transcripts.
  CLAUDE_PROJECTS_DIR: text(join(accountHome(), '.claude', 'projects')),
  // Codex state root. Only hook-registered rollout files beneath <CODEX_HOME>/sessions are exposed.
  // Unset or empty is ~/.codex: Codex takes an empty CODEX_HOME as none (utils/home-dir find_codex_home; codex-cli
  // 0.172.0 signs in with CODEX_HOME= but not with an empty folder), and '' made every reader take a relative folder.
  CODEX_HOME: (raw) => raw || join(accountHome(), '.codex'),
  // Grok state root. Conversation records live below <GROK_HOME>/sessions/<encoded-cwd>/<uuid>/updates.jsonl.
  GROK_HOME: text(join(accountHome(), '.grok')),
  // Antigravity CLI state root. Conversation transcripts live below
  // <AGY_HOME>/brain/<conversationId>/.system_generated/logs/transcript_full.jsonl — the `_full`
  // sibling is the one to read: plain `transcript.jsonl` re-quotes tool arguments and truncates
  // long content. The hook payload names the same path, so this default is only the fallback.
  AGY_HOME: text(join(accountHome(), '.gemini', 'antigravity-cli')),
  // Where the Antigravity CLI reads its shared customization root (hooks.json lives here).
  AGY_CONFIG_DIR: text(join(accountHome(), '.gemini', 'config')),
  // GitHub Copilot CLI state root. Its per-session event stream lives at
  // <COPILOT_HOME>/session-state/<sessionId>/events.jsonl, and hooks are read from
  // <COPILOT_HOME>/hooks/*.json — a directory, so Harness drops in its own file.
  COPILOT_HOME: text(join(accountHome(), '.copilot')),
  // OpenClaw state root, OpenClaw's own variable: agents' sessions live in
  // <OPENCLAW_STATE_DIR>/agents/<agentId>/agent/openclaw-agent.sqlite. Used when the TUI's open files cannot be read.
  // Resolved as OpenClaw resolves it (OPENCLAW_HOME moves the default), so a Gateway started beside Harness and
  // Harness look in the same folder.
  OPENCLAW_STATE_DIR: (raw: string | undefined): string =>
    openclawDefaultStateDir({ OPENCLAW_STATE_DIR: raw, OPENCLAW_HOME: process.env.OPENCLAW_HOME }, accountHome()),
  // Legacy Cursor fallback. cursor/home.ts resolves its distinct config (chats/hooks) and data
  // (projects/transcripts) roots using CURSOR_CONFIG_DIR, XDG_CONFIG_HOME and CURSOR_DATA_DIR.
  CURSOR_HOME: text(join(accountHome(), '.cursor')),
  // OpenCode state root — the SQLite store lives at <OPENCODE_DATA_DIR>/opencode.db (honors
  // XDG_DATA_HOME). Sessions are polled from that DB (no per-session transcript file).
  OPENCODE_DATA_DIR: text(join(process.env.XDG_DATA_HOME || join(accountHome(), '.local', 'share'), 'opencode')),
  // OpenCode plugin dir the adapter drops its discovery plugin into (honors XDG_CONFIG_HOME).
  OPENCODE_PLUGIN_DIR: text(join(process.env.XDG_CONFIG_HOME || join(accountHome(), '.config'), 'opencode', 'plugin')),
  // Kilo state root — the SQLite store lives at <KILO_DATA_DIR>/kilo.db. Kilo is an opencode fork and
  // keeps the same layout, but NOT the same overrides: measured on 7.4.20 via `kilo debug paths`, it
  // honours XDG_DATA_HOME and ignores both `KILO_DATA_DIR` and `OPENCODE_DATA_DIR`. So this variable
  // steers the ADAPTER's reads only; anything that has to move KILO's own writes (the recap one-shot)
  // must set XDG_DATA_HOME on the child instead — see `KiloWorker` in lib/oneshot.ts.
  KILO_DATA_DIR: text(join(process.env.XDG_DATA_HOME || join(accountHome(), '.local', 'share'), 'kilo')),
  // Kilo plugin dir the adapter drops its discovery plugin into (honors XDG_CONFIG_HOME — measured).
  KILO_PLUGIN_DIR: text(join(process.env.XDG_CONFIG_HOME || join(accountHome(), '.config'), 'kilo', 'plugin')),
  // Pi state root. Session transcripts live under <PI_HOME>/agent/sessions/--<mangled-cwd>--/*.jsonl and
  // the adapter's discovery extension is installed into <PI_HOME>/agent/extensions.
  PI_HOME: text(join(accountHome(), '.pi')),
  // Hermes state root — the SQLite store is <HERMES_HOME>/state.db and the shell hooks the adapter
  // installs live in <HERMES_HOME>/config.yaml (+ shell-hooks-allowlist.json).
  // On Windows it is under %LOCALAPPDATA% (Hermes 0.22.7, hermes_constants.py), the one engine there not in the profile.
  HERMES_HOME: text(process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || join(accountHome(), 'AppData', 'Local'), 'hermes')
    : join(accountHome(), '.hermes')),
  // Command Code state root — transcripts live under <COMMANDCODE_HOME>/projects/<cwd-slug>/<id>.jsonl
  // and the adapter installs its shell hooks into <COMMANDCODE_HOME>/settings.json.
  COMMANDCODE_HOME: text(join(accountHome(), '.commandcode')),
  // Devin CLI state root — history is the SQLite store <DEVIN_HOME>/sessions.db (WAL, no transcript file
  // unless the user passes --export) and <DEVIN_HOME>/session_locks/<id>.lock holds the owning PID.
  DEVIN_HOME: text(join(process.env.XDG_DATA_HOME || join(accountHome(), '.local', 'share'), 'devin', 'cli')),
  // Muse Code state root. Transcripts are JSONL but the layout is DATE-SHARDED, not hashed by project
  // path: <MUSE_HOME>/sessions/YYYY/MM/DD/<session-uuid>/session.jsonl, with sub-agents one level deeper
  // under `subagent/<child-uuid>/`. The only link back to a project is `workspace_root`, carried in the
  // FIRST record of each file — which is why this engine is discovered by scanning rather than by a hook.
  MUSE_HOME: text(join(process.env.XDG_DATA_HOME || join(accountHome(), '.local', 'share'), 'muse')),
  MUSE_CONFIG_DIR: text(join(process.env.XDG_CONFIG_HOME || join(accountHome(), '.config'), 'muse')),
  // Amp plugin dir the adapter drops its discovery plugin into (honors XDG_CONFIG_HOME). Amp calls these
  // "system plugins" and loads every `*.ts` there for EVERY thread, which is what makes one install cover
  // all projects — the project-local `.amp/plugins/` alternative would need one copy per repo.
  AMP_PLUGIN_DIR: text(join(process.env.XDG_CONFIG_HOME || join(accountHome(), '.config'), 'amp', 'plugins')),
  // Where the Amp plugin writes the transcripts this adapter tails.
  //
  // Amp is the only supported engine that keeps NO conversation on disk: threads live on the server and
  // the sole local artefacts are a metadata-only debug log (no message text at all — measured) and
  // `session.json`. `amp threads export` can fetch the content, but it costs a ~1.5s network round trip
  // per read and never shows a message before it is complete. So the plugin writes the transcript we tail,
  // and this directory — ours, not Amp's — is the trusted root for it.
  AMP_SESSIONS_DIR: text(join(adapterDataDir, 'amp-sessions')),
  // Amp's own state dir, read-only for us: `session.json` there maps a tmux pane to the thread started in
  // it, which is how a re-attaching daemon re-binds a pane without guessing.
  AMP_STATE_DIR: text(join(process.env.XDG_DATA_HOME || join(accountHome(), '.local', 'share'), 'amp')),
  // Devin's user-level config, where the adapter merges its hooks under a "hooks" key. Devin reads
  // Claude's hook schema verbatim, so the installed block is shaped exactly like ~/.claude/settings.json.
  DEVIN_CONFIG_PATH: text(join(process.env.XDG_CONFIG_HOME || join(accountHome(), '.config'), 'devin', 'config.json')),
  // Where the tmux-session registry and daemon-local state are persisted.
  ADAPTER_DATA_DIR: homeRelative(adapterDataDir),
  // Logs meant to be READ and sent — the dial's `dial-YYYYMMDD.log` — beside the desktop app's own
  // `app-*.log`/`cli-*.log`, so one directory holds everything a bug report needs. Not the data dir:
  // `harness.log` there is the daemon's console, and `harness reset` wipes it.
  HARNESS_LOGS_DIR: homeRelative(harnessPath('logs')),
  // The Harness PTY host's `--home` (the `ptyhost` terminal backend, pty/): it writes `run/` (its discovery
  // file and endpoint) and `logs/pty-host-<instance>.log` under it. Product-root state like the logs: the host outlives
  // a daemon restart, and the next daemon finds it here.
  HARNESS_PTY_DIR: homeRelative(harnessPath('pty')),
  // The dials' own product-root state: `pets/` holds the custom pet packs and which pack stands for what.
  // Not daemon data (`harness reset` must not lose a user's pets), and shared by this user's daemons.
  HARNESS_DEVICES_DIR: homeRelative(harnessPath('devices')),
  // Where each daemon on this computer records its data folder and port under the tag it puts on its
  // panes, so an engine's hook reaches the daemon that made its pane whichever daemon installed the hook
  // (lib/hookRoutes.ts). Product-root state, shared by every daemon of this user: not in a data folder.
  HARNESS_HOOK_ROUTES_DIR: homeRelative(harnessPath('hook-routes')),
  // Agent Messages' pane inboxes (messages/inbox.ts): what an engine's messages hook (hook/messages.mjs)
  // reads at a tool call. Product-root state like the hook routes: the hook is installed once per computer,
  // whichever daemon installed it, and a pane's message is its own whichever daemon wrote it.
  HARNESS_AGENT_MESSAGES_DIR: homeRelative(harnessPath('agent-messages')),
  // Where domain-specific harnesses are installed (`harness dsh install`): one directory per
  // `<owner>/<name>` plus `installed.json`. Product-root state like the SSO session, not daemon data.
  DSH_DIR: homeRelative(harnessPath('dsh')),
  // The ref the built-in shelf (`store/*` of the Harness monorepo) installs from, instead of the one
  // its registry entries name (`main`). For trying a store change end to end BEFORE it merges: push
  // the branch, run the daemon with HARNESS_STORE_REF=<branch>, and Get in the store fetches from it.
  HARNESS_STORE_REF: matching(/^[A-Za-z0-9._\/-]{1,200}$/),
  // Optional catalog mirror. Public HTTPS in production; loopback HTTP supports isolated tests. Anything
  // else is ignored, as if unset (under zod, a value that was not a URL at all threw as env.ts loaded,
  // and every `harness` command with it).
  HARNESS_STORE_CATALOG_URL: url((address) => !address.username && !address.password && (address.protocol === 'https:'
    || (address.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname)))),
  // This computer's stable id, minted once and never regenerated (see computerIdFile above). Pin it
  // explicitly on a box with no durable home — a container or CI job that gets a fresh ~/.harness on
  // every boot would otherwise look like a NEW computer each time and collect a machine per start.
  // Setting this is a pin, not a regeneration: it is never written to disk, so unsetting it returns
  // you to the file's id. Any 16-64 hex (dashes allowed, the backend de-dashes).
  ADAPTER_COMPUTER_ID: maybe,
  ADAPTER_COMPUTER_ID_FILE: homeRelative(computerIdFile),
  // Set to 'true' to skip auto-installing lifecycle hooks for every supported engine.
  DISABLE_HOOK_INSTALL: flag('false'),
  // Install only these engines' hooks (comma-separated, e.g. `claude,codex`); every engine's when unset.
  // For a machine where Harness should leave the other tools' settings alone, and for the end-to-end
  // suite, which installs Claude Code's and Codex's alone, inside its throwaway home.
  HOOK_INSTALL_ENGINES: (raw: string | undefined): Set<string> | null => raw === undefined
    ? null
    : new Set(raw.split(',').map((name) => name.trim()).filter(Boolean)),
  // `harness start` and `harness login` install the `grid` CLI when the machine has none (see
  // lib/gridInstall.ts). Off for tests and for a machine whose grid is managed some other way.
  DISABLE_GRID_INSTALL: flag('false'),
  // Terminal backends to watch. UNSET MEANS AUTO — this platform's default (`defaultTerminalBackends`:
  // ptyhost on Windows, tmux elsewhere). A value pins the set; a retired name still in someone's
  // environment is dropped with a warning.
  TERMINAL_BACKENDS: (raw: string | undefined): ReturnType<typeof parseTerminalBackends> | undefined => {
    if (raw === undefined || raw === '') return undefined
    try { return parseTerminalBackends(raw) } catch (error) {
      throw new EnvIssue(error instanceof Error ? error.message : 'invalid terminal backends')
    }
  },
  // The most a discovery pass waits with no activity (a pass comes within 5 s of activity). The legacy tmux name
  // remains a one-release fallback.
  TERMINAL_RECONCILE_INTERVAL_MS: maybeNumber,
  // The discovery backstop under its legacy name: 30 s, as a pass every 5 s was most of the idle core's CPU (#5674).
  TMUX_REAP_INTERVAL_MS: number('30000'),
  // Path to the `claude` CLI for the device turn-recap one-shot (else resolved from PATH).
  CLAUDE_PATH: maybe,
  // Path to the Cursor Agent CLI for recap one-shots (else a verified `agent`/`cursor-agent` is used).
  CURSOR_PATH: maybe,
  // Path to the `opencode` CLI for OpenCode recap one-shots (else `opencode` is resolved from PATH).
  OPENCODE_PATH: maybe,
  // Path to the `pi` CLI for Pi recap one-shots (else `pi` is resolved from PATH).
  PI_PATH: maybe,
  // Path to the `omp` CLI (else `omp` is resolved from PATH).
  OMP_PATH: maybe,
  // Path to the `hermes` CLI for Hermes recap one-shots (else `hermes` is resolved from PATH).
  HERMES_PATH: maybe,
  // Path to the `commandcode` CLI for Command Code recap one-shots (else resolved from PATH).
  COMMANDCODE_PATH: maybe,
  // Path to the `devin` CLI for Devin recap one-shots (else `devin` is resolved from PATH).
  DEVIN_PATH: maybe,
  MUSE_PATH: maybe,
  // Path to the `amp` CLI for Amp recap one-shots (else `amp` is resolved from PATH).
  AMP_PATH: maybe,
  // Path to the `kilo` CLI for Kilo recap one-shots (else `kilo` is resolved from PATH). `@kilocode/cli`
  // also installs it as `kilocode`; both are the same file.
  KILO_PATH: maybe,
  // Path to the xAI Grok CLI for interactive sessions and voice-router one-shots.
  GROK_PATH: maybe,
  // Path to the GitHub Copilot CLI. Two builds answer to `copilot` on a typical machine — a compiled
  // binary and the npm loader script — so an override is worth having.
  COPILOT_PATH: maybe,
  // Path to the `openclaw` CLI (else `openclaw` is resolved from PATH).
  OPENCLAW_PATH: maybe,
  // Path to the Antigravity CLI. Two binaries answer to `agy` on a typical PATH — the CLI itself and
  // the Antigravity IDE launcher — so an override is worth having.
  AGY_PATH: maybe,
  RECAP_WITHOUT_DEVICE: unlessFalse,
  // Model for the voice router one-shot classifier (Overview voice → pick the agent). Small/fast by default.
  VOICE_ROUTE_MODEL: text('haiku'),
  // Test override: run the recap even with no device connected (mirrors node isRecapForced()).
  RECAP_FORCE: flag('false'),
  // Log one line per backend frame (type + audience + a few opaque ids). OFF by default: it is noisy,
  // and it is the only place frames are visible in the clear — every content-bearing frame is E2EE
  // encrypted on the wire, so a packet capture cannot answer "what did the adapter actually send".
  // Never prints message text, transcripts, tokens or payload bodies.
  LOG_FRAMES: flag('false'),
  // Log a remote client's keystrokes on their way to the pane and back: which wire each came on, how long it
  // waited in line, held for a missing one, and until its echo went out. OFF by default: one line per hop per
  // keystroke. Numbers and timings only (stream, seq, size) — never what was typed. The phone's own half is
  // `--dart-define=HARNESS_TYPING_TRACE=true` (mobile/lib/logging/typing_trace.dart).
  TYPING_TRACE: flag('false'),
  // TEMPORARY / diagnostic. Forces iceTransportPolicy:'relay', so the ONLY candidate either peer can
  // offer is a Cloudflare TURN allocation — the way to exercise the relay path on a pair that would
  // otherwise always connect directly. Costs money per GB while it is on; never ship it enabled.
  TERMINAL_P2P_FORCE_RELAY: flag('false'),

  // ── OpenRouter gateway agents (`ori claude`, `ori codex`, …) ───────────────────────────────────
  // An agent whose CLI is pointed at OpenRouter has no vendor credential to spend, so its voice route
  // is served by ONE direct chat/completions call instead of a vendor one-shot: spawning a whole coding
  // agent for it would bill an account the user may not even have. A cheap, fast model by default; ''
  // disables that call (the VOICE_ROUTE_MODEL convention) and falls back to the engine path.
  ORI_VOICE_ROUTE_MODEL: text('deepseek/deepseek-v4-flash'),
  // Where `ori login` stores the key ({ createdAt, key, userId }). Only read when neither the daemon
  // env nor the agent's own process supplies one.
  ORI_CREDENTIALS_PATH: text(join(accountHome(), '.ori', 'credentials.json')),

  // ── self-update (the daemon polls a GCS manifest and swaps its own bundle) ──────────────────────
  // Manifest URL (same GCS bucket + metadata.json shape as the device OTA; key = ADAPTER_UPDATE_KEY).
  ADAPTER_UPDATE_URL: text('https://storage.googleapis.com/s3-autonomous-upgrade-3/harness/cli/metadata.json'),
  ADAPTER_UPDATE_KEY: text('cli'),
  // How often the daemon checks for a newer build (ms). The poll is a tiny no-cache metadata fetch;
  // the artifact is downloaded only when the manifest version is strictly newer.
  ADAPTER_UPDATE_CHECK_MS: number('60000'),
  // The wall-clock second each check lands on, when the interval divides a minute. The desktop app
  // spawns `harness start` only around :15 (see desktop/lib/ws/local_cli_discovery.dart `inSpawnSlot`);
  // keeping the update handoff 30s away from that is what stops the two from fighting over the spawn
  // lock. Set to a negative number to keep the plain interval.
  ADAPTER_UPDATE_SLOT_SEC: number('45'),
  // How long an update's download may go without a byte, and take in all, before the check gives up and
  // the next one tries again (lib/selfUpdate.ts `TransferLimits`). The manifest gets at most a minute.
  ADAPTER_UPDATE_IDLE_MS: number('60000'),
  ADAPTER_UPDATE_DEADLINE_MS: number('900000'),
  // Set 'true' to disable self-update entirely.
  ADAPTER_UPDATE_DISABLE: flag('false'),
  /** How long a daemon whose start-up failed stays up serving nothing but its updater, before it
   *  gives a clean process a turn. ~15 update slots; `0` keeps it up for ever. */
  ADAPTER_SAFE_MODE_MS: number('900000'),
  // Install dir holding the packaged cli.js + notify.mjs that the self-updater swaps in place.
  ADAPTER_CLI_DIR: homeRelative(adapterCliDir),
  // Where the managed Node runtime lives. Read (never written) by this process: the hook command
  // lines have to name an interpreter by absolute path, because a hook fires in a shell whose PATH
  // we do not control — see managedNodePath() in lib/nodeRuntime.ts.
  ADAPTER_RUNTIME_DIR: homeRelative(adapterRuntimeDir),
  // The runtime manifest — a DIFFERENT document from ADAPTER_UPDATE_URL's: keyed by platform
  // (`darwin-arm64`, `linux-x64`, …) with url/sha256/size/archiveRoot per entry. Deliberately the
  // same URL `install.sh` and Desktop Harness read, so all three land on identical bytes.
  ADAPTER_RUNTIME_METADATA_URL: text('https://storage.googleapis.com/s3-autonomous-upgrade-3/harness/runtime/metadata.json'),
  // The managed grid's manifest — its own document, as tmux's is (harness/runtime/tmux/metadata.json):
  // install.sh slices a manifest by the FIRST platform key it finds, and Node's already has one. The
  // same entry shape (version/url/sha256/size/archiveRoot), and its version is the PIN: the grid this
  // build of the CLI drives, moved on purpose by a release and never by grid's own updater — see
  // ensureManagedGrid() in lib/runtimeInstall.ts, which follows it on every daemon start.
  ADAPTER_GRID_RUNTIME_METADATA_URL: text('https://storage.googleapis.com/s3-autonomous-upgrade-3/harness/runtime/grid/metadata.json'),
  // Where the `harness` launcher lives. Same name (and default) `scripts/install-cli.sh` uses, so a
  // sandboxed install and this process agree on which launcher they are talking about.
  HARNESS_BIN_DIR: homeRelative(adapterBinDir),
  // ── the dial on the USB cable ──────────────────────────────────────────────────────────────────
  // Set 'true' to leave the serial port alone entirely. The port is exclusive, so this is what a
  // developer flips before running esptool or a serial monitor against the dial.
  CABLE_DISABLE: flag('false'),
  // Transcription for voice captured on the dial. The device holds no cloud credential and never talks to
  // one; the daemon has an account, and this call is authenticated by the SSO session `harness login`
  // leaves behind — no shared secret, because this repository is public. Path only: the host comes from
  // BACKEND_WS_URL, so a daemon pointed at a local backend transcribes against that one too.
  CABLE_STT_PATH: text('/api/voice/stt'),
  // Firmware for the dial: the SAME published manifest the device used to poll before it lost WiFi, so
  // `make upload-circle` remains the only way a release happens — this only changes who downloads.
  CABLE_FW_MANIFEST_URL: text('https://storage.googleapis.com/s3-autonomous-upgrade-3/harness/esp32/ota/metadata.json'),
  CABLE_FW_DISABLE: flag('false'),
  // Set 'off' to leave the agents outside a pane alone (Claude Code in Orca, Codex in Ghostty): the dial then lists
  // Harness's agents only. The kill switch of docs/specs/2026-11-13-device-without-the-app.md.
  HARNESS_DEVICE_OBSERVED: (raw): boolean => raw !== 'off',
} satisfies Record<string, EnvField<unknown>>

// The allowlist a start gives the daemon (lib/startEnvironment.ts) keeps every variable this file reads, so a new
// setting here reaches the daemon without a second list to update.
export const ENV_FIELD_NAMES: readonly string[] = Object.keys(fields)

export type Env = EnvOf<typeof fields>

function validateEnv(): Env {
  const parsed = parseEnv(fields, process.env)

  if (!parsed.ok) {
    console.error('Invalid environment variables:', parsed.issues)
    process.exit(1)
  }

  const data = parsed.data
  // Pair WEB_URL to the backend's environment. The `join` link is served by the WEB app that talks to
  // the SAME backend the adapter dials — so a code created on a LOCAL backend must be confirmed on the
  // LOCAL web. If WEB_URL wasn't set explicitly and BACKEND_WS_URL is loopback, default WEB_URL to the
  // local web (:3000) instead of prod — otherwise the printed link points at prod, which can't see it.
  if (!process.env.WEB_URL && /^wss?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(data.BACKEND_WS_URL)) {
    data.WEB_URL = 'http://localhost:3000'
  }
  const reconcileMs = data.TERMINAL_RECONCILE_INTERVAL_MS ?? data.TMUX_REAP_INTERVAL_MS
  if (!Number.isFinite(reconcileMs) || reconcileMs < 5_000) {
    console.error('Invalid environment variables: TERMINAL_RECONCILE_INTERVAL_MS must be at least 5000')
    process.exit(1)
  }
  return data
}

export const env = validateEnv()
