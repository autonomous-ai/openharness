/**
 * Point every test's data AND runtime dirs at throwaway directories BEFORE any module reads `env`.
 *
 * `config/env.ts` resolves `ADAPTER_DATA_DIR` at import time and defaults to the user's real
 * `~/.harness/cli/data`. Specs that import the hook server (and through it the registry) therefore wrote
 * their fixtures into the LIVE registry — a stale `late-session` record turned up there, written by
 * `launcherWs.spec.ts`, which is how this was found. Tests must never touch the user's data.
 *
 * The runtime dir is the same hazard in the other direction. It is only ever READ, but what is read
 * there — `current-grid`, `current-node` — outranks PATH by design (lib/gridExec.ts), so a real pointer
 * under `~/.harness/runtime` would send a spec's calls to this machine's managed binary instead of the
 * fake the spec put on PATH. `src/config/envIsolation.spec.ts` pins both.
 */
import { afterAll, vi } from 'vitest'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeRoot, removeRootSync } from './src/testing/removeRoot.js'

// npm test injects its installation prefix. A child zsh login shell can source nvm,
// which prints a prefix-conflict warning into fixture stdout. This made unchanged
// doctor/materialize tests fail locally while pinned CI passed (release 1.2.50).
// Specs that exercise an installation prefix set their own explicit fixture value.
delete process.env.npm_config_prefix
delete process.env.NPM_CONFIG_PREFIX

// Coding sessions can themselves run under harnessd. Its token, topology and supervision flags belong
// to that host, never to a fixture or the Vitest worker. Tests set their own explicit overrides.
for (const name of Object.keys(process.env)) if (name.startsWith('HARNESSD_')) delete process.env[name]

// The home folder itself is a throwaway one, before any module asks for it. Every engine's home, the Harness
// folder and the machine's identity default to a folder in it (config/env.ts: ~/.claude, ~/.codex, ~/.cursor,
// ~/.harness/computer-id, …), and a spec that did not name its own read the developer's. Traced on one Mac,
// 2026-10-06: specs read ~/.claude/settings.json (attachTranscript, runtimeProfile), walked 27 GB of
// ~/.codex/sessions (homes, sessionRepair), read ~/.codex/config.toml (dsh/runtime), ~/.harness/computer-id
// (serviceProcess) and ~/.harness/runtime/current-node (hooks). CI's runner has an empty home, so nothing
// there showed it. A spec that wants a home of its own still sets one.
// Short on Windows, where the temporary folder goes inside it (below): store/tools' specs keep a temporary root of 60
// bytes at most (store/tools/test-folders.mjs), and C:\Users\<name>\AppData\Local\Temp takes 36 already.
const home = process.env.HOME = mkdtempSync(join(tmpdir(), process.platform === 'win32' ? 'h-' : 'adapter-test-home-'))
// Windows' own name for it too: a run from source follows it there (src/lib/accountHome.ts FOLLOWS_ENV_HOME), and a
// run whose home is not this throwaway one is refused before any spec can write the account's profile (#5070).
process.env.USERPROFILE = home
// And its temporary folder inside it, as a Windows profile holds its own (AppData\Local\Temp): state a spec makes in
// tmpdir() is then inside the profile, the one place Windows state is trusted (lib/secureState.ts windowsStateRoots).
if (process.platform === 'win32') {
  process.env.TEMP = process.env.TMP = join(home, 'T')
  mkdirSync(process.env.TEMP)
}
if ((await import('./src/lib/accountHome.js')).accountHome() !== home) {
  throw new Error('vitest.setup: the home is not the throwaway one, so no spec runs')
}
// Loaded again by each spec that needs it, under that spec's own mocks of node:os.
vi.resetModules()
// And no engine's or desktop's folder handed down from the shell that ran the suite (a Codex or Claude Code
// session sets some of these for its own children), which would outrank that home. Nor an engine's binary: the
// daemon's own lookup (lib/engineBin.ts) takes CLAUDE_PATH and the rest first, so a spec that looks for `claude` there
// would find, and run, the developer's. Nor the account's runtime folder, where Linux puts a socket too long for its
// folder (lib/localSocket.ts): a spec's socket would land in the developer's, or CI's, and not where the spec looks. Nor
// the file config/loadEnv.ts reads as config/env loads: it would set any of these again after they are gone. Every variable
// that can name a path is here, or in src/testing/vitestSetupVariables.spec.ts with why not.
for (const name of [
  'HARNESS_ENV_FILE', 'DOTENV_CONFIG_PATH',
  'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'CLAUDE_PROJECTS_DIR', 'GROK_HOME', 'COPILOT_HOME', 'CURSOR_HOME', 'CURSOR_CONFIG_DIR',
  'CURSOR_DATA_DIR', 'HERMES_HOME', 'PI_HOME', 'PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_SESSION_DIR', 'COMMANDCODE_HOME',
  'AGY_HOME', 'AGY_CONFIG_DIR', 'OPENCODE_DB', 'KILO_DB', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR',
  'CLAUDE_PATH', 'CODEX_PATH', 'CURSOR_PATH', 'OPENCODE_PATH', 'PI_PATH', 'OMP_PATH', 'HERMES_PATH', 'COMMANDCODE_PATH',
  'DEVIN_PATH', 'MUSE_PATH', 'AMP_PATH', 'KILO_PATH', 'GROK_PATH', 'AGY_PATH', 'COPILOT_PATH', 'OPENCLAW_PATH',
  'OPENCLAW_HOME', 'OPENCLAW_STATE_DIR', 'OPENCODE_DATA_DIR', 'OPENCODE_PLUGIN_DIR', 'KILO_DATA_DIR', 'KILO_PLUGIN_DIR',
  'DEVIN_HOME', 'DEVIN_CONFIG_PATH', 'MUSE_HOME', 'MUSE_CONFIG_DIR', 'AMP_PLUGIN_DIR', 'AMP_SESSIONS_DIR', 'AMP_STATE_DIR',
  'ORI_CREDENTIALS_PATH',
  'HARNESS_CODEX_APP_BIN', 'HARNESS_CURSOR_BIN', 'HARNESS_VSCODE_BIN', 'HARNESS_ORCA_APP_BIN', 'HARNESS_OPEN_BIN',
  'HARNESS_GRID_BIN', 'HARNESS_TUI_BIN',
  'ADAPTER_CLI_DIR', 'ADAPTER_COMPUTER_ID_FILE', 'HARNESS_AGENT_MESSAGES_DIR', 'HARNESS_BIN_DIR', 'HARNESS_DEVICES_DIR',
  'HARNESS_LOGS_DIR', 'HARNESS_PTY_DIR',
]) delete process.env[name]

const data = process.env.ADAPTER_DATA_DIR = mkdtempSync(join(tmpdir(), 'adapter-test-data-'))
const runtime = process.env.ADAPTER_RUNTIME_DIR = mkdtempSync(join(tmpdir(), 'adapter-test-runtime-'))
// This runs again for the next file, with folders of its own, so these go when this file ends, passed or failed: the
// end-to-end suite has no run folder to take them (vitest.tmpdir.ts), and every file left three in $TMPDIR. Registered
// before any of the file's own, this runs after them all, once its afterAll has closed the daemons that used them. With
// the test roots' own removal: specs install runtimes into this runtime folder, and the managed grid's leaves a read-only
// bin/; a zsh in a test's tmux pane writes its history into ZDOTDIR, the data folder, as it exits.
// A file whose tests are all skipped (e2e/socketChurn.e2e.ts without HARNESS_E2E_SERVICES_DIR) runs no afterAll, this one
// neither, and left its three. So they also go as its worker ends, when the file is over and nothing of it uses them: the
// forks pool stops a worker with SIGTERM, whose default ends it with no `exit`, and a worker that ends by itself first
// emits only `exit`. The SIGTERM is passed on to its default when no other listener has taken it, so the worker still ends.
const folders = [home, data, runtime]
const removeLeft = () => { for (const folder of folders) removeRootSync(folder) }
const onTerm = () => {
  removeLeft()
  if (process.listenerCount('SIGTERM') === 0) process.kill(process.pid, 'SIGTERM')
}
process.on('exit', removeLeft)
process.once('SIGTERM', onTerm)
afterAll(async () => {
  process.off('exit', removeLeft)
  process.off('SIGTERM', onTerm)
  for (const folder of folders) await removeRoot(folder)
})
// Real zsh subprocesses must not load a developer's prompts, plugins, updates,
// or nvm configuration. Shell-startup tests supply their own ZDOTDIR fixture.
process.env.ZDOTDIR = process.env.ADAPTER_DATA_DIR
// Auth is stored outside ADAPTER_DATA_DIR in production. Never let a spec
// discover, refresh, or replace the developer's real Harness account session.
process.env.HARNESS_AUTH_DIR = join(process.env.ADAPTER_DATA_DIR, 'auth')
process.env.DSH_DIR = join(process.env.ADAPTER_DATA_DIR, 'dsh')
// Every daemon of this user records where it listens here (lib/hookRoutes.ts), and the hook reads it: a
// spec must neither write a record beside the person's daemons nor route a test hook by one of theirs.
process.env.HARNESS_HOOK_ROUTES_DIR = join(process.env.ADAPTER_DATA_DIR, 'hook-routes')
// The Store catalog is fetched from GitHub by dsh_list; a test must never depend on what that branch
// holds today (a published catalog turned a fixture registry of two into the live shelf of 23).
// Loopback port 9 refuses at once, so the live catalog falls back to the registry each test stubs.
process.env.HARNESS_STORE_CATALOG_URL ??= 'http://127.0.0.1:9/catalog.json'
// Every spec that greets a dial asks for firmware: from the release server it fetched the manifest and a 2.7 MB image,
// and an offer that landed after its spec wrote into a folder being removed (devices.spec.ts, CI, 2026-12-05). Never
// taken from outside: no unit spec may reach the release server. Specs of the offer stub the host's firmwareFor.
process.env.CABLE_FW_MANIFEST_URL = 'http://127.0.0.1:9/firmware.json'
// Last: everything above is in place, so `config/testIsolation.ts` may let `env.ts` load.
process.env.HARNESS_TEST_ISOLATED = '1'

// The Mac running these may have a real Harness Team account, whose root-owned config says the owner's agents get a private
// temporary folder (lib/agentTmp.ts): on such a Mac every launch's environment would differ from a spec's. A spec that passes
// its own deps tests the real thing, and one that wires it in sets what this answers.
vi.mock('./src/lib/agentTmp.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./src/lib/agentTmp.js')>()
  return {
    ...real,
    agentTmpRoot: vi.fn((deps?: Parameters<typeof real.agentTmpRoot>[0]) => deps ? real.agentTmpRoot(deps) : null),
  }
})

// The computer running these may have a Claude Code of its own, and no spec may run it: Claude's model list is asked of
// `claude` itself (engines/claude/lists.ts), and so are its commands. Asked with no options, this answers as a Claude Code
// that could not be asked, so every runtime spec keeps the aliases it pins; a spec that passes its own options tests the
// real thing.
vi.mock('./src/engines/claude/lists.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./src/engines/claude/lists.js')>()
  return {
    ...real,
    listClaudeModels: vi.fn((session: Parameters<typeof real.listClaudeModels>[0], options?: Parameters<typeof real.listClaudeModels>[1]) =>
      options ? real.listClaudeModels(session, options) : Promise.resolve(null)),
    listClaudeCommands: vi.fn((session: Parameters<typeof real.listClaudeCommands>[0], options?: Parameters<typeof real.listClaudeCommands>[1]) =>
      options ? real.listClaudeCommands(session, options) : Promise.resolve(null)),
  }
})

// The computer running these may have a Hermes of its own, and no spec may run it: whether a Hermes keeps a terminal
// record is its `hermes --version`. Asked with no deps, this answers as an older Hermes would, so every hook spec and
// golden stays as it was; a spec that passes its own deps tests the real thing.
vi.mock('./src/engines/hermesRecord.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./src/engines/hermesRecord.js')>()
  return {
    ...real,
    hermesKeepsRecord: vi.fn((executable?: Parameters<typeof real.hermesKeepsRecord>[0], environment?: Parameters<typeof real.hermesKeepsRecord>[1],
      deps?: Parameters<typeof real.hermesKeepsRecord>[2]) => deps ? real.hermesKeepsRecord(executable, environment, deps) : Promise.resolve(false)),
  }
})

// OpenCode's `/` commands are asked of `opencode` itself (engines/opencode/commandList.ts), which no spec may run. Asked
// with no options, this answers as an OpenCode that could not be asked; a spec that passes its own `run` tests the real
// thing.
vi.mock('./src/engines/opencode/commandList.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./src/engines/opencode/commandList.js')>()
  return {
    ...real,
    listOpencodeCommands: vi.fn((session: Parameters<typeof real.listOpencodeCommands>[0], options?: Parameters<typeof real.listOpencodeCommands>[1]) =>
      options ? real.listOpencodeCommands(session, options) : Promise.resolve(null)),
  }
})
