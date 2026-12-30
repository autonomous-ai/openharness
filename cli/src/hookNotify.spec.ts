import { execFileSync, spawn, spawnSync } from 'child_process'
import { createHash, randomBytes } from 'crypto'
import { createServer, type IncomingHttpHeaders } from 'http'
import { connect as netConnect, createServer as createNetServer } from 'net'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { dirname, join, win32 } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { runInNewContext } from 'vm'
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type RunnerTestCase } from 'vitest'
import { getCurrentTest } from 'vitest/suite'
import { APP_BUNDLES } from './cable/hosts/hostDetect.js'
import { observedTitle } from './cable/hosts/observedTitle.js'
import { MAX_HINTS, MAX_TITLE, parseObservedHook } from './core/observedHook.js'
import { createHomeAdopter } from './engines/kit/homeAdoption.js'
import { ENGINES } from './engines/types.js'
import { CLAUDE_STOP_FAILURE_KINDS } from './hookServer.js'
import { SUBAGENT_ID, SUBAGENTS_MAX } from './engines/kit/runningSubagents.js'
import { ENGINE_EXIT_PANE_OPTION } from './lib/engineExitOption.js'
import { HARNESS_OWNER_OPTION, HARNESS_SESSION_PREFIX, harnessPaneOwner, ownerCommand, paneOwnerFormat } from './lib/harnessSessionLabel.js'
import { engineName } from './lib/agentNames.js'
import { hookRouteFile, publishHookRoute } from './lib/hookRoutes.js'
import { hookTokenPath } from './lib/hookAuth.js'
import { isTrustedLocal, listenLocalSocket, localSocketName, socketPathIn } from './lib/localSocket.js'
import { STUCK_EXIT } from './lib/windows/__fixtures__/stuckExit.js'
import { writeExecutable } from './testing/executableFixture.js'
import { LARGE_INO, NEAR_INO } from './testing/largeFileId.js'
import { notAFile } from './testing/notAFile.js'

// Every case here spawns the real hook as a child process, and several spawn shell shims for tmux, ps
// and sqlite3 on top of that: its hooks get the room the suite gives each case (vitest.config.ts).
vi.setConfig({ hookTimeout: 30_000 })

const HOOK = fileURLToPath(new URL('../hook/notify.mjs', import.meta.url))
/** A preload that moves `Date` by the milliseconds in a file (e2e/harness/clockShift.mjs). */
const CLOCK_SHIFT = fileURLToPath(new URL('../e2e/harness/clockShift.mjs', import.meta.url))
const servers: ReturnType<typeof createServer>[] = []
const netServers: ReturnType<typeof createNetServer>[] = []
const tmpDirs: string[] = []
/** The daemon's pipe servers of the Windows cases, each closed with its own close. */
const pipeServers: Array<() => Promise<void>> = []

/** A pid that ran and has exited: a daemon that is gone. */
function exitedPid(): number {
  return spawnSync(process.execPath, ['-e', '']).pid!
}

function writeLegacyStateFile(path: string, value: string): void {
  writeFileSync(path, value, { mode: 0o644 })
  chmodSync(path, 0o644)
}

afterEach(async () => {
  // A stand-in that never answers (collect(null)) keeps its connection: close waits on none.
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })))
  await Promise.all(netServers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
  await Promise.all(pipeServers.splice(0).map((close) => close()))
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/**
 * The daemon's socket, as the hook now reaches it (audit H1), in front of a test's fake daemon on [port]. A connection
 * to a port nobody holds is cut, as a daemon that is down. A folder that does not exist yet stays without one.
 */
/** A home short enough to hold the hook's socket folder (lib/localSocket.ts shortSocketFolder) on any machine, even under
 *  an agent's long TMPDIR, so a case about the socket route takes it. */
function shortHome(): string {
  const home = mkdtempSync('/tmp/hh-')
  tmpDirs.push(home)
  return home
}

/** The daemon's way in, where the hook looks for it (lib/localSocket.ts socketPathIn, mirrored in hook/notify.mjs): its
 *  socket beside the data, or in a short folder under `home` when that path is too long for a socket. With no path short
 *  enough the hook posts to the port with the hook-only token, which the daemon keeps beside its data. */
async function daemonSocketFor(port: number, dataDir: string | undefined, home?: string): Promise<void> {
  if (!dataDir || !existsSync(dataDir)) return
  const path = socketPathIn(dataDir, localSocketName(port), home)
  if (!path) {
    try { writeFileSync(hookTokenPath(dataDir), `${'b'.repeat(43)}\n`, { mode: 0o600, flag: 'wx' }) } catch { /* already exists */ }
    return
  }
  await proxySocket(path, port)
}

/** A socket at [path] in front of a test's fake daemon on [port], unless one is there. */
async function proxySocket(path: string, port: number): Promise<void> {
  if (existsSync(path)) return
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const proxy = createNetServer((client) => {
    const upstream = netConnect(port, '127.0.0.1')
    client.on('error', () => upstream.destroy())
    upstream.on('error', () => client.destroy())
    client.pipe(upstream).pipe(client)
  })
  netServers.push(proxy)
  await new Promise<void>((resolve) => { proxy.listen(path, resolve) })
  chmodSync(path, 0o600)
}

interface RunHookOpts {
  port: number
  tmuxPane?: string
  /** Legacy environment noise: process-owned hooks must behave the same with or without it. */
  launcherId?: string | null
  /** Install deterministic tmux/ps fixtures so an offline fallback can prove process ownership. */
  processEngine?: 'claude' | 'codex' | 'cursor' | 'hermes' | 'devin' | 'commandcode' | 'grok'
  /** The tmux session the pane is in, and the daemon tag on it (`@harness_daemon`). */
  paneSession?: string
  paneOwner?: string
  /** The exit status an engine's launch script left on the pane (`@harness_engine_exit`). */
  paneEngineExit?: string
  /** How long the fake tmux takes to answer each call, in seconds: a hook that spent its budget early. */
  tmuxDelaySeconds?: number
  /** Override the fixture's ps `comm` and full argv to exercise install-root-independent matching. */
  processExecutable?: string
  processArgs?: string
  /** Beside Grok, a separate cursor-agent whose file id rounds to the same Number as Grok's, as NTFS ids above 2^53
   *  do in a Number stat (#5007). */
  idsRoundAlike?: boolean
  /** The hook's parent is Hermes' shared gateway (a child of the pane's Hermes), as every hook is from Hermes 0.22. */
  viaHermesGateway?: boolean
  /** Kernel birth evidence for the synthetic process; never read an unrelated host pid. */
  nativeProcess?: 'linux' | 'missing' | 'changed' | 'lock-replaced' | 'boot-replaced' | 'registry-replaced'
    | 'zombie' | 'registry-zombie' | 'registry-command' | 'registry-reparented' | 'short' | 'wrong-pid'
  engine?: 'claude' | 'codex' | 'cursor' | 'hermes' | 'devin' | 'commandcode' | 'grok' | 'copilot' | 'agy' | 'muse'
  /** More of the installed command line: Copilot's and agy's event flags, agy's home. */
  args?: string[]
  /** Run as on Windows: the process table comes from `harness-pty ps --json` (a fake), and `ps` fails. */
  windowsProcessTable?: boolean
  env?: Record<string, string>
  /** The folder the hook runs in: an agent's project. */
  cwd?: string
  dataDir?: string
  claudeProjectsDir?: string
  codexHome?: string
  cursorHome?: string
  hermesHome?: string
  /** Fake Hermes SQLite source; null means the session row has not appeared. */
  hermesSource?: 'cli' | 'tui' | 'subagent' | null | { source: string; created_source: string | null }
  /** How long Hermes' store takes to answer, in the shipped hook's seconds: a loaded machine. Stretched
   *  as the hook stretches its own step limits under HARNESS_HOOK_DEADLINE_MS (notify.mjs STEP_SCALE),
   *  so the delay keeps the same share of the sqlite3 limit whatever the budget. */
  hermesDelaySeconds?: number
  grokHome?: string
  devinHome?: string
  input?: Record<string, unknown>
  /** The hook's stdin as it is, in place of [input]'s JSON. */
  stdin?: string
  /** The command lines the hook is run through, outermost first: each hands the rest of the line on as `"$0" "$@"`. */
  via?: string[][]
  /** Linux's /proc as the hook's climb reads it, faked on any platform (`process.platform` reads 'linux'): the hook's
   *  ancestors, nearest first. The first is the hook's real parent; the row at index n > 0 has pid 9000 + n; each one's
   *  parent is the next, and the last one's is pid 1. null is a process /proc cannot show (ENOENT). Only
   *  /proc/<pid>/stat and /proc/<pid>/cmdline of these pids are answered; cmdline is argv joined and ended by NUL. */
  procAncestors?: Array<{ comm: string; argv: string[] } | null>
  /** Every path under /proc the hook reads is appended here, one a line. The file is not made when it reads none. */
  procReadLog?: string
  /** The hook's ancestors on Windows, nearest first, as `procAncestors` is for Linux, listed by a fake `harness-pty`; the
   *  case sets the platform (the pipe's preload, `windowsData`). The first is the hook's real parent; the row at index
   *  n > 0 has pid 9000 + n; each one's parent is the next, and the last one's parent is no row at all, a process gone.
   *  Each started before its child, unless it names its own start marker, and has the image path it names, or none.
   *  null is a process the host lists but could not open: its name alone, with no start marker (pty/src/ps.rs). */
  windowsAncestors?: Array<{ executable: string; argv: string[]; startMarker?: string; imagePath?: string } | null>
  /** Each run of the fake `harness-pty` (windowsProcessTable's or windowsAncestors') appends a line here. The file is not
   *  made when it never runs. */
  psRunLog?: string
  /** Each chunk the hook writes to stderr is pushed here; without it they go to the test's own stderr. */
  stderr?: string[]
  /** Under the STUCK_EXIT preload, where process.exit never returns: a hook that calls it is killed by its pid 20 s after
   *  its start, and the run rejects with what it wrote to stderr. */
  stuckExit?: boolean
  /** Written to the hook's stdin in place of [input]'s JSON, and stdin never ended: an engine that never closes it. */
  stdinLeftOpen?: string
  /** The reader closes its end of the hook's stdout at once: an engine that closed it before the hook writes. */
  stdoutClosed?: boolean
}

/**
 * The tools the hook runs, as fakes with fixed content, each in a folder of its own; a run says what they answer through
 * the environment they inherit (HOOK_TEST_*). macOS checks each new executable on its first run (executableFixture.ts):
 * written anew for each run, "holds sixteen" and "registers offline only a pane" ran past 30 s under 12 parallel copies
 * of this file (#4910). So each is written once for the file.
 */
const SHIMS = {
  // Logs each call to HOOK_TEST_TMUX_LOG when set; without HOOK_TEST_TMUX_REPLY it fails, as a tmux with no server.
  tmux: ['tmux', `#!/bin/sh
[ -z "$HOOK_TEST_TMUX_LOG" ] || echo "$*" >> "$HOOK_TEST_TMUX_LOG"
[ -n "$HOOK_TEST_TMUX_REPLY" ] || exit 1
[ -z "$HOOK_TEST_TMUX_DELAY" ] || sleep "$HOOK_TEST_TMUX_DELAY"
printf '%s\\n' "$HOOK_TEST_TMUX_REPLY"
`],
  // In macOS's legacy mode `ps -e` lists every process's environment; this one answers nothing in it instead.
  ps: ['ps', '#!/bin/sh\n[ -n "$HOOK_TEST_PS_ROWS" ] || exit 1\n[ "$COMMAND_MODE" = legacy ] && exit 1\nprintf \'%s\\n\' "$HOOK_TEST_PS_ROWS"\n'],
  sqlite3: ['sqlite3', '#!/bin/sh\n[ -z "$HOOK_TEST_SQLITE_DELAY" ] || sleep "$HOOK_TEST_SQLITE_DELAY"\nprintf \'%s\\n\' "$HOOK_TEST_SQLITE_ROWS"\n'],
  /** The pty host's `ps --json` and `ps --json --ancestors <pid>`, from ptyAnswers' folder. */
  pty: ['harness-pty', `#!/bin/sh
[ -z "$HOOK_TEST_PTY_LOG" ] || echo "$*" >> "$HOOK_TEST_PTY_LOG"
if [ "$*" = "ps --json" ]; then cat "$HOOK_TEST_PTY_DIR/table.json"; exit 0; fi
[ "$1 $2 $3" = "ps --json --ancestors" ] && [ $# = 4 ] || exit 2
cat "$HOOK_TEST_PTY_DIR/chain-$4.json" 2>/dev/null || echo '{"rows":[]}'
`],
  ptyFails: ['harness-pty', '#!/bin/sh\nexit 1\n'],
  /** A host that takes no --ancestors (0.6.22): the whole table for any `ps --json`. */
  ptyWholeTable: ['harness-pty', '#!/bin/sh\n[ "$1 $2" = "ps --json" ] || exit 2\ncat "$HOOK_TEST_PTY_DIR/table.json"\n'],
  ptyRefusesAncestors: ['harness-pty', '#!/bin/sh\n[ "$*" = "ps --json" ] || exit 2\ncat "$HOOK_TEST_PTY_DIR/table.json"\n'],
} as const
let shimsDir: string | undefined

/** The path of the shim [kind], written on its first use. */
function shim(kind: keyof typeof SHIMS): string {
  shimsDir ??= mkdtempSync(join(tmpdir(), 'adapter-hook-shims-'))
  const [name, content] = SHIMS[kind]
  const path = join(shimsDir, kind, name)
  if (!existsSync(path)) {
    mkdirSync(dirname(path))
    writeExecutable(path, content)
  }
  return path
}

afterAll(() => { if (shimsDir) rmSync(shimsDir, { recursive: true, force: true }) })

/** A folder of what the pty host shims answer (HOOK_TEST_PTY_DIR): `ps --json` lists [table], and
 *  `ps --json --ancestors <pid>` lists that pid's row and its parents', nearest first, at most 9 (pty/src/ps.rs). */
function ptyAnswers(table: { rows: Array<{ pid: number; parentPid: number }> }): string {
  const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-pty-'))
  tmpDirs.push(dir)
  writeFileSync(join(dir, 'table.json'), `${JSON.stringify(table)}\n`)
  const byPid = new Map(table.rows.map((row) => [row.pid, row]))
  for (const { pid } of table.rows) {
    const rows: typeof table.rows = []
    for (let row = byPid.get(pid); row && rows.length < 9 && !rows.includes(row); row = byPid.get(row.parentPid)) rows.push(row)
    writeFileSync(join(dir, `chain-${pid}.json`), `${JSON.stringify({ rows })}\n`)
  }
  return dir
}

/** The hook's deadline in these specs (runHook), and the bound of one a case runs itself: what one hook may take under
 *  load. */
const HOOK_DEADLINE_MS = 30_000
/** The timeout of a case that runs [hooks] hooks one after another, each with room for its deadline (countHook). */
function hookCase(hooks: number): number {
  return hooks * HOOK_DEADLINE_MS
}
/** Each case's hooks in its attempt: how many run now, and the deadlines of those it ran one after another. */
const caseHooks = new WeakMap<RunnerTestCase, { running: number; inSeries: number; budget: number }>()

/**
 * Counts a hook against its case's timeout, and throws, naming the case, when the hooks it runs one after another
 * could take longer than that timeout: at load ~124 a hook took ~12 s, and the offline Hermes cases ran 3 and 5 of
 * them in series inside vitest's 30 s (#4961). A hook started while another of the case's runs counts once, with it.
 * Returns what to call once the hook has ended.
 */
function countHook(deadlineMs: number): () => void {
  const test = getCurrentTest()!
  let hooks = caseHooks.get(test)
  if (!hooks) {
    hooks = { running: 0, inSeries: 0, budget: 0 }
    caseHooks.set(test, hooks)
    // A retry or repeat runs the same test again, with the whole timeout: its count starts again.
    onTestFinished(() => { caseHooks.delete(test) })
  }
  if (hooks.running === 0) {
    if (hooks.budget + deadlineMs > test.timeout) {
      throw new Error(`"${test.name}" runs ${hooks.inSeries + 1} hooks in series, ${hooks.budget + deadlineMs} ms at`
        + ` their deadlines, past its ${test.timeout} ms timeout`)
    }
    hooks.inSeries++
    hooks.budget += deadlineMs
  }
  hooks.running++
  return () => { hooks.running-- }
}

function runHook(opts: RunHookOpts): Promise<string> {
  const ended = countHook(Number(opts.env?.HARNESS_HOOK_DEADLINE_MS ?? HOOK_DEADLINE_MS))
  return new Promise<string>((resolve, reject) => {
    const env = { ...process.env }
    delete env.HARNESS_PANE
    // The hook abandons its optional work (including the offline registry fallback) when its 4.5s
    // wall-clock budget runs out. Under a full parallel run that budget is spent on host load, not on
    // the hook, and the assertion below then reads a registry nobody wrote — measured as roughly one
    // failure in five full-suite runs. Give the child room so these specs test behaviour, not the load
    // on the machine running them.
    env.HARNESS_HOOK_DEADLINE_MS = String(HOOK_DEADLINE_MS)
    // Run inside a named herdr or Herdr Core session, the hook would leave out the HERDR_PANE_ID or HC_TERMINAL_ID a
    // spec sets.
    delete env.HERDR_SESSION
    delete env.HC_SESSION
    // Run inside a Rex block, the hook would send that block's ids, and leave out the REX_SESSION a spec sets when the
    // developer's server is not this home's default.
    delete env.REX_BLOCK
    delete env.REX_SESSION
    delete env.REX_SERVER
    // Run inside VS Code, Cursor, Alacritty or Windows Terminal, a hook run as on Windows would name that app from these.
    delete env.VSCODE_GIT_ASKPASS_NODE
    delete env.VSCODE_PID
    delete env.VSCODE_IPC_HOOK
    delete env.ALACRITTY_LOG
    delete env.WT_SESSION
    if (opts.env) Object.assign(env, opts.env)
    delete env.TMUX_PANE
    if (opts.tmuxPane) env.TMUX_PANE = opts.tmuxPane
    // Every hook asks tmux whose pane it is (notify.mjs routeToPaneOwner). Without a shim below, that
    // question must reach no server at all, least of all the developer's: TMUX outranks TMUX_TMPDIR, and
    // TMUX_TMPDIR has to exist or tmux falls back to the default socket.
    delete env.TMUX
    env.TMUX_TMPDIR = mkdtempSync(join(tmpdir(), 'adapter-hook-tmux-'))
    tmpDirs.push(env.TMUX_TMPDIR)
    delete env.MACHINE_ID
    if (opts.launcherId !== null) env.MACHINE_ID = opts.launcherId ?? '11111111-2222-4333-8444-555555555555'
    /** The shared `harness-pty` (SHIMS) answering for [table], as the hook's helper on Windows. */
    const fakePtyHost = (table: { rows: Array<{ pid: number; parentPid: number }> }) => {
      env.HARNESS_PTY_BIN = shim('pty')
      env.HOOK_TEST_PTY_DIR = ptyAnswers(table)
      if (opts.psRunLog) env.HOOK_TEST_PTY_LOG = opts.psRunLog
    }
    if (opts.processEngine || opts.paneOwner !== undefined || opts.paneSession !== undefined) {
      // The pane as tmux describes it: its root process, and the session and tag that say whose agent it
      // is (a Harness session, untagged, unless the test says otherwise).
      env.HOOK_TEST_TMUX_REPLY = `7000:${opts.paneEngineExit ?? ''}|${opts.paneSession ?? 'harness-claude-1790000000000'}|${opts.paneOwner ?? ''}`
      if (opts.tmuxDelaySeconds) env.HOOK_TEST_TMUX_DELAY = String(opts.tmuxDelaySeconds)
      env.PATH = `${dirname(shim('tmux'))}:${env.PATH ?? ''}`
    }
    if (opts.processEngine) {
      const binDir = mkdtempSync(join(tmpdir(), 'adapter-hook-bin-'))
      tmpDirs.push(binDir)
      const executable = opts.processExecutable ?? (opts.processEngine === 'cursor' ? 'agent' : opts.processEngine)
      const processArgs = opts.processArgs ?? executable
      // Without HOOK_TEST_PS_ROWS the shared `ps` fails, as `ps` does on Windows.
      const tools = [dirname(shim('ps'))]
      if (opts.windowsProcessTable) {
        // The same three processes as the `ps` below, as the host lists them, with one it could not open.
        const table = { rows: [
          { pid: 4, parentPid: 0, executable: 'System', startMarker: '', args: 'System' },
          { pid: 7000, parentPid: 1, executable: 'pwsh.exe', startMarker: 'w:133000000000000000', args: 'pwsh.exe', nativeArgv: ['pwsh.exe'] },
          { pid: 7001, parentPid: 7000, executable, startMarker: 'w:133000000000000001', args: processArgs, nativeArgv: processArgs.split(' ') },
          { pid: process.pid, parentPid: 7001, executable: 'node.exe', startMarker: 'w:133000000000000002', args: 'hook-parent', nativeArgv: ['hook-parent'] },
        ] }
        fakePtyHost(table)
      } else {
        env.HOOK_TEST_PS_ROWS = [
          '7000 1 zsh Mon Aug 10 10:00:00 2026 -zsh',
          `7001 7000 ${executable} Mon Aug 10 10:00:01 2026 ${processArgs}`,
          // Hermes 0.22+: the hook comes from the shared gateway the pane's Hermes started, not from that Hermes.
          ...opts.viaHermesGateway ? ['7002 7001 python3 Mon Aug 10 10:00:02 2026 python3 -m hermes_cli.main gateway run --quiet --idle-exit'] : [],
          `${process.pid} ${opts.viaHermesGateway ? 7002 : 7001} node Mon Aug 10 10:00:02 2026 hook-parent`,
        ].join('\n')
      }
      const nativeFixture = join(binDir, 'native-process.mjs')
      writeFileSync(nativeFixture, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
${opts.nativeProcess ? "Object.defineProperty(process, 'platform', { value: 'linux' });" : ''}
${opts.windowsProcessTable ? "Object.defineProperty(process, 'platform', { value: 'win32' });" : ''}
const original = fs.readFileSync, open = fs.openSync, close = fs.closeSync, sync = fs.fsyncSync;
const opened = new Map(), fault = ${JSON.stringify(opts.nativeProcess ?? '')}; let reads = 0, replaced = false;
fs.openSync = (path, ...args) => { const fd = open(path, ...args); opened.set(fd, String(path)); return fd; };
fs.closeSync = (fd, ...args) => { opened.delete(fd); return close(fd, ...args); };
fs.fsyncSync = (fd, ...args) => {
  const result = sync(fd, ...args), path = opened.get(fd) || '';
  if (fault === 'lock-replaced' && path.endsWith('/registry.json.lock/owner.json')
    || fault === 'boot-replaced' && path.includes('/registry-boot.') && path.endsWith('.tmp')
    || fault.startsWith('registry-') && path.includes('/registry.json.') && path.endsWith('.tmp')) replaced = true;
  return result;
};
fs.readFileSync = (path, ...args) => {
  if (String(path) !== '/proc/7001/stat') return original(path, ...args);
  if (fault === 'missing') throw Object.assign(Error('fixture process unavailable'), { code: 'ENOENT' });
  if (fault === 'short') return '7001 (claude) S 7000\\n';
  const ticks = fault === 'changed' && reads++ > 0 || replaced && fault.endsWith('-replaced') ? 12346 : 12345;
  const state = fault === 'zombie' || fault === 'registry-zombie' && replaced ? 'Z' : 'S';
  const command = fault === 'registry-command' && replaced ? 'replacement' : ${JSON.stringify(executable)};
  const parent = fault === 'registry-reparented' && replaced ? 1 : 7000;
  return (fault === 'wrong-pid' ? '7002' : '7001') + ' (' + command + ') ' + state
    + ' ' + parent + ' ' + Array(17).fill(0).join(' ') + ' ' + ticks + ' ' + Array(30).fill(0).join(' ') + '\\n';
}; syncBuiltinESMExports();\n`)
      env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --import ${nativeFixture}`.trim()
      if (opts.processEngine === 'cursor') {
        const target = join(binDir, 'cursor-agent-target')
        writeFileSync(target, '#!/bin/sh\n', { mode: 0o755 })
        symlinkSync(target, join(binDir, 'agent'))
        symlinkSync(target, join(binDir, 'cursor-agent'))
      } else if (opts.processEngine === 'grok') {
        const target = join(binDir, 'grok-target')
        writeFileSync(target, '#!/bin/sh\n', { mode: 0o755 })
        symlinkSync(target, join(binDir, 'agent'))
        symlinkSync(target, join(binDir, 'grok'))
        if (opts.idsRoundAlike) {
          const cursorTarget = join(binDir, 'cursor-agent-target')
          writeFileSync(cursorTarget, '#!/bin/sh\n', { mode: 0o755 })
          symlinkSync(cursorTarget, join(binDir, 'cursor-agent'))
          const ids = { [realpathSync(target)]: String(LARGE_INO), [realpathSync(cursorTarget)]: String(NEAR_INO) }
          const idsFixture = join(binDir, 'file-ids.mjs')
          // As testing/largeFileId.ts withIno: exact in a bigint stat, rounded as Node rounds it in a Number one.
          writeFileSync(idsFixture, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const original = fs.statSync, ids = ${JSON.stringify(ids)};
fs.statSync = (path, ...args) => {
  const s = original(path, ...args), id = ids[String(path)];
  if (!s || id === undefined) return s;
  return Object.setPrototypeOf({ ...s, ino: typeof s.ino === 'bigint' ? BigInt(id) : Number(BigInt(id)) }, Object.getPrototypeOf(s));
}; syncBuiltinESMExports();\n`)
          env.NODE_OPTIONS = `${env.NODE_OPTIONS} --import ${idsFixture}`
        }
      }
      if (opts.hermesSource !== undefined) {
        const rows = opts.hermesSource === null ? '[]'
          : JSON.stringify([typeof opts.hermesSource === 'object' ? opts.hermesSource : { source: opts.hermesSource }])
        const stepScale = Number(env.HARNESS_HOOK_DEADLINE_MS) / 4500
        env.HOOK_TEST_SQLITE_ROWS = rows
        if (opts.hermesDelaySeconds) env.HOOK_TEST_SQLITE_DELAY = String(opts.hermesDelaySeconds * stepScale)
        tools.push(dirname(shim('sqlite3')))
      }
      env.PATH = `${binDir}:${tools.join(':')}:${env.PATH ?? ''}`
    }
    if (opts.procAncestors) {
      const fixtureDir = mkdtempSync(join(tmpdir(), 'adapter-hook-proc-'))
      tmpDirs.push(fixtureDir)
      const fixture = join(fixtureDir, 'proc-ancestors.mjs')
      writeFileSync(fixture, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
Object.defineProperty(process, 'platform', { value: 'linux' });
const ancestors = ${JSON.stringify(opts.procAncestors)}, original = fs.readFileSync;
const pidAt = (index) => index === 0 ? process.ppid : 9000 + index;
const rows = new Map(ancestors.map((row, index) => [pidAt(index), { row, parent: index + 1 < ancestors.length ? pidAt(index + 1) : 1 }]));
fs.readFileSync = (path, ...args) => {
  const asked = /^\\/proc\\/(\\d+)\\/(stat|cmdline)$/.exec(String(path)), known = asked && rows.get(Number(asked[1]));
  if (!known) return original(path, ...args);
  if (!known.row) throw Object.assign(Error('fixture process unavailable'), { code: 'ENOENT' });
  if (asked[2] === 'cmdline') return known.row.argv.join('\\0') + '\\0';
  return asked[1] + ' (' + known.row.comm + ') S ' + known.parent + ' ' + Array(17).fill(0).join(' ') + ' 12345 '
    + Array(30).fill(0).join(' ') + '\\n';
}; syncBuiltinESMExports();\n`)
      env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --import ${fixture}`.trim()
    }
    if (opts.windowsAncestors) {
      // The hook is this process's child; past the last row, the next pid is in no row.
      const pidAt = (index: number) => index === 0 ? process.pid : 9000 + index
      fakePtyHost({ rows: opts.windowsAncestors.map((row, index) => row
        ? { pid: pidAt(index), parentPid: pidAt(index + 1), executable: row.executable,
            startMarker: row.startMarker ?? `w:${133000000000000100n - BigInt(index)}`, args: row.argv.join(' '), nativeArgv: row.argv,
            ...(row.imagePath ? { imagePath: row.imagePath } : {}) }
        : { pid: pidAt(index), parentPid: pidAt(index + 1), executable: 'elevated.exe', startMarker: '', args: 'elevated.exe' }) })
    }
    if (opts.procReadLog) {
      const fixtureDir = mkdtempSync(join(tmpdir(), 'adapter-hook-proc-'))
      tmpDirs.push(fixtureDir)
      const fixture = join(fixtureDir, 'proc-reads.mjs')
      // Imported after proc-ancestors.mjs, so it sees every read the hook makes, faked or not.
      writeFileSync(fixture, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const original = fs.readFileSync, log = ${JSON.stringify(opts.procReadLog)};
fs.readFileSync = (path, ...args) => {
  if (String(path).startsWith('/proc/')) fs.appendFileSync(log, String(path) + '\\n');
  return original(path, ...args);
}; syncBuiltinESMExports();\n`)
      env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --import ${fixture}`.trim()
    }
    if (opts.stuckExit) env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --import ${STUCK_EXIT}`.trim()
    const args = [HOOK, '--port', String(opts.port)]
    if (opts.engine && opts.engine !== 'claude') args.push('--engine', opts.engine)
    if (opts.dataDir) args.push('--data-dir', opts.dataDir)
    if (opts.claudeProjectsDir) args.push('--claude-projects-dir', opts.claudeProjectsDir)
    if (opts.codexHome) args.push('--codex-home', opts.codexHome)
    if (opts.cursorHome) args.push('--cursor-home', opts.cursorHome)
    if (opts.hermesHome) args.push('--hermes-home', opts.hermesHome)
    if (opts.grokHome) args.push('--grok-home', opts.grokHome)
    if (opts.devinHome) args.push('--devin-home', opts.devinHome)
    if (opts.args) args.push(...opts.args)
    const hookDataDir = opts.dataDir || process.env.ADAPTER_DATA_DIR
    if (hookDataDir) {
      mkdirSync(hookDataDir, { recursive: true, mode: 0o700 })
      try { writeFileSync(join(hookDataDir, 'hook-credential'), `${'a'.repeat(43)}\n`, { mode: 0o600, flag: 'wx' }) } catch { /* already exists */ }
    }
    daemonSocketFor(opts.port, hookDataDir, env.HOME).then(() => {
    const [command, ...argv] = [...(opts.via ?? []).flat(), process.execPath, ...args]
    const child = spawn(command, argv, {
      env,
      cwd: opts.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    // Past what a hook took on a loaded machine (about 12 s at load 124, #4961): only one stuck in process.exit reaches it.
    let stuck = false
    const bound = opts.stuckExit ? setTimeout(() => { stuck = true; child.kill('SIGKILL') }, 20_000) : undefined
    let said = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      said += chunk
      if (opts.stderr) opts.stderr.push(chunk); else process.stderr.write(chunk)
    })
    let stdout = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    if (opts.stdoutClosed) child.stdout.destroy()
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(bound)
      if (stuck) reject(new Error(`notify.mjs did not end: ${said}`))
      else if (code === 0) resolve(stdout)
      else reject(new Error(`notify.mjs exited ${code}`))
    })
    if (opts.stdinLeftOpen !== undefined) child.stdin.write(opts.stdinLeftOpen)
    else child.stdin.end(opts.stdin ?? JSON.stringify(opts.input ?? {
      hook_event_name: 'SessionEnd',
      session_id: 'session-test',
      reason: 'logout',
    }))
    }, reject)
  }).finally(ended)
}

/** A throwaway localhost adapter that records every hook POST, and answers it with [response]; with null it never answers. */
async function collect(response: Record<string, unknown> | null = {}, credential?: string): Promise<{ port: number; requests: Array<{ url: string; body: Record<string, unknown> }>; firedAts: Array<string | undefined>; headers: IncomingHttpHeaders[] }> {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = []
  const firedAts: Array<string | undefined> = []
  const headers: IncomingHttpHeaders[] = []
  const server = createServer((req, res) => {
    // Local service discovery may probe a test port. Only hook POSTs belong to this fixture.
    if (req.method !== 'POST') { res.writeHead(405).end(); return }
    if (credential && req.headers['x-harness-hook-token'] !== credential) { req.resume(); res.writeHead(401).end(); return }
    let raw = ''
    // Decoded as a stream: a body of a few chunks (AskUserQuestion's) splits a character between two.
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => { raw += chunk })
    req.on('end', () => {
      requests.push({ url: req.url ?? '', body: JSON.parse(raw) as Record<string, unknown> })
      firedAts.push(req.headers['x-harness-hook-fired-at'] as string | undefined)
      headers.push(req.headers)
      if (response) res.end(JSON.stringify(response))
    })
  })
  servers.push(server)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('test server did not bind a TCP port')
  return { port: address.port, requests, firedAts, headers }
}

/**
 * Until the fake daemon has read [count] requests. A post to /api/hook/observed is written, never waited on: the hook
 * exits once it is in the socket (notify.mjs postObserved), so the daemon can read it after the hook is gone. On a loaded
 * machine it did, and a case that read `requests` as the hook exited found none.
 */
function received(requests: unknown[], count = 1): Promise<void> {
  return vi.waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(count), { timeout: 10_000 })
}

/** NODE_OPTIONS for a hook the machine stalls for [ms] right after it sends, as a loaded machine does: a preload holds
 *  the hook in a busy wait as each request is handed to Node, before Node has written it. */
function stalledAfterSend(ms: number): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-stall-'))
  tmpDirs.push(dir)
  const preload = join(dir, 'stall.mjs')
  writeFileSync(preload, `import http from 'node:http';
const end = http.ClientRequest.prototype.end;
http.ClientRequest.prototype.end = function (...args) {
  const result = end.apply(this, args);
  const until = performance.now() + ${ms};
  while (performance.now() < until);
  return result;
};\n`)
  return { NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` }
}

describe('runHook', () => {
  // macOS checks each new executable on its first run, queued machine-wide (SHIMS, #4910).
  it('writes no executable once the shims are written: the same runs again add none', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'adapter-hook-shared-shims-'))
    tmpDirs.push(dataDir)
    const runs: Array<Partial<RunHookOpts>> = [
      { processEngine: 'claude', tmuxDelaySeconds: 0.01 },
      { processEngine: 'hermes', hermesSource: 'cli' },
      { processEngine: 'codex', windowsProcessTable: true },
      { windowsAncestors: [{ executable: 'claude.exe', argv: ['claude.exe'] }] },
    ]
    const round = async () => { for (const opts of runs) await runHook({ port: 9, tmuxPane: '%7', dataDir, ...opts }) }
    await round()
    // What the second round adds to this worker's temporary folder, wherever in it a run wrote.
    const before = new Set(readdirSync(tmpdir()))
    await round()
    const added = readdirSync(tmpdir()).filter((entry) => !before.has(entry)).map((entry) => join(tmpdir(), entry))
      .flatMap((path) => lstatSync(path).isDirectory() ? (readdirSync(path, { recursive: true }) as string[]).map((name) => join(path, name)) : [path])
    const executables = added.filter((path) => { const stat = lstatSync(path); return stat.isFile() && (stat.mode & 0o111) !== 0 })
    expect(executables.map((path) => path.split('/').pop())).toEqual([])
  }, hookCase(8))
  // A retried case is the same test, with the same timeout for each attempt: an attempt's hooks are not the next one's.
  let attempts = 0
  it('counts a retried case\'s hooks attempt by attempt', { retry: 1, timeout: hookCase(1) }, async () => {
    await runHook({ port: 9 })
    if (++attempts === 1) throw new Error('the first attempt fails, so that the case runs again')
  })
})

/**
 * Node can lock up inside process.exit (nodejs/node#54918): #5775 saw 24 of 120 starts hang with it under two V8
 * switches, 0 of 120 that ended by themselves. The engine waits on its hook, so the hook ends by itself, letting go of
 * what still holds it. Under STUCK_EXIT every call of process.exit hangs, so a hook that still calls it is killed.
 */
describe('ends by itself, with process.exit stuck (#5784)', () => {
  it('a claude Stop outside a pane, answered', async () => {
    const { port, requests } = await collect()
    const stderr: string[] = []
    expect(await runHook({ port, stuckExit: true, stderr, input: { hook_event_name: 'Stop', session_id: 'sess-1', cwd: '/work/app' } })).toBe('')
    expect(stderr).toEqual([])
    await received(requests)
    expect(requests.map((request) => request.url)).toEqual(['/api/hook/observed'])
  })

  it('a claude SessionStart in a Harness pane, answered', async () => {
    const { port, requests } = await collect()
    const stderr: string[] = []
    expect(await runHook({ port, tmuxPane: '%42', stuckExit: true, stderr,
      input: { hook_event_name: 'SessionStart', session_id: 'session-ends', cwd: '/tmp/demo' } })).toBe('')
    expect(stderr).toEqual([])
    expect(requests.map((request) => request.url)).toEqual(['/api/hook/session-start'])
  })

  it('a claude Stop outside a pane, which the daemon takes and never answers', async () => {
    const { port, requests } = await collect(null)
    const stderr: string[] = []
    expect(await runHook({ port, stuckExit: true, stderr, input: { hook_event_name: 'Stop', session_id: 'sess-1', cwd: '/work/app' } })).toBe('')
    expect(stderr).toEqual([])
    await received(requests)
    expect(requests.map((request) => request.url)).toEqual(['/api/hook/observed'])
  })

  it('a cursor stop outside a pane, answered, with its {} whole', async () => {
    const { port, requests } = await collect()
    const stderr: string[] = []
    expect(await runHook({ port, engine: 'cursor', stuckExit: true, stderr,
      input: { hook_event_name: 'stop', session_id: 'cursor-session', status: 'completed' } })).toBe('{}\n')
    expect(stderr).toEqual([])
    await received(requests)
  })

  it('stdin that is never closed, after its wait', async () => {
    const stderr: string[] = []
    expect(await runHook({ port: 9, stuckExit: true, stderr, stdinLeftOpen: '{"hook_event_name":"Stop"' })).toBe('')
    expect(stderr).toEqual([])
  })

  // The exit in the write's callback came before the closed stdout's `error` event. A hook that ends by itself hears it,
  // and unheard it crashes the hook with a stack and code 1, which the engine shows as a failed hook.
  it('a cursor stop whose engine closed stdout before the hook writes, with code 0 and nothing on stderr', async () => {
    const { port } = await collect()
    const stderr: string[] = []
    await runHook({ port, engine: 'cursor', stuckExit: true, stderr, stdoutClosed: true,
      input: { hook_event_name: 'stop', session_id: 'cursor-session', status: 'completed' } })
    expect(stderr).toEqual([])
  })
})

describe('hook notify terminal scope', () => {
  it.each(['claude', 'codex'] as const)('ignores a stale %s memory response and only reports ordinary session registration', async engine => {
    const additionalContext = 'Historical coding memory: keep review changes small.'
    const memoryReceiptId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    const { port, requests } = await collect({ ok: true, additionalContext, memoryReceiptId })
    const recordings = JSON.parse(readFileSync(new URL('./lib/__fixtures__/prompt-hooks.json', import.meta.url), 'utf8'))
    const input = recordings[engine].input
    const stdout = await runHook({ port, engine, tmuxPane: '%42', input })
    expect(stdout).toBe('')
    expect(requests.map(request => request.url)).toEqual(['/api/hook/session-start'])
  })

  it('never acknowledges a receipt without emitted user-turn context', async () => {
    const { port, requests } = await collect({ ok: true, memoryReceiptId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' })
    const recordings = JSON.parse(readFileSync(new URL('./lib/__fixtures__/prompt-hooks.json', import.meta.url), 'utf8'))
    expect(await runHook({ port, engine: 'claude', tmuxPane: '%42', input: recordings.claude.input })).toBe('')
    expect(requests.map(request => request.url)).toEqual(['/api/hook/session-start'])
  })

  it.each(['claude', 'codex'] as const)('does not inject companion context returned by an older adapter into a %s user turn', async engine => {
    const additionalContext = 'Companions collection context: selected GNU; retain this conversation.'
    const { port, requests } = await collect({ ok: true, additionalContext })
    const recordings = JSON.parse(readFileSync(new URL('./lib/__fixtures__/prompt-hooks.json', import.meta.url), 'utf8'))
    const input = recordings[engine].input
    const stdout = await runHook({ port, engine, tmuxPane: '%42', input })
    expect(stdout).toBe('')
    expect(requests[0]?.body).not.toHaveProperty('prompt')
    expect(await runHook({ port, engine, tmuxPane: '%42', input: { ...input, hook_event_name: 'SessionStart' } })).toBe('')
  }, hookCase(2))
  // What tells a late Stop from the turn the next prompt opened (src/hookServer.ts hookFiredAt).
  it('says when its engine ran it: its own start, no later than it sends', async () => {
    const { port, firedAts } = await collect()
    const recordings = JSON.parse(readFileSync(new URL('./lib/__fixtures__/prompt-hooks.json', import.meta.url), 'utf8'))
    const before = Date.now()
    await runHook({ port, engine: 'claude', tmuxPane: '%42', input: recordings.claude.input })
    const firedAt = Number(firedAts[0])
    expect(Number.isSafeInteger(firedAt)).toBe(true)
    expect(firedAt).toBeGreaterThanOrEqual(before - 1_000)
    expect(firedAt).toBeLessThanOrEqual(Date.now())
  })

  // CI 44381432197 (Linux): the hook paused while it read the time, its fired time came out before its turn's opening
  // record, and the daemon held that turn's end for 2 minutes. A pause between two clock reads moves nothing: 10 s, longer
  // than any start of the hook here, so a fired time taken from two reads always lands before the hook was started.
  it('says when its engine ran it however long the hook pauses while it reads the time', async () => {
    const { port, firedAts } = await collect()
    const recordings = JSON.parse(readFileSync(new URL('./lib/__fixtures__/prompt-hooks.json', import.meta.url), 'utf8'))
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-paused-'))
    tmpDirs.push(dir)
    const preload = join(dir, 'paused.mjs')
    writeFileSync(preload, 'const uptime = process.uptime\nprocess.uptime = () => uptime() + 10\n')
    const before = Date.now()
    await runHook({ port, engine: 'claude', tmuxPane: '%42', input: recordings.claude.input,
      env: { NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` } })
    expect(Number(firedAts[0])).toBeGreaterThanOrEqual(before)
  })

  // A loaded machine can hold the hook right after it sends for longer than the hook waits for the daemon's answer. That
  // wait starts once the request is written: a stall before then must not cut a request the daemon would have taken.
  it('a hook in a pane the machine stalls past the answer\'s bound right after it sends still delivers its request', async () => {
    const { port, requests } = await collect()
    await runHook({ port, tmuxPane: '%42', env: stalledAfterSend(700),
      input: { hook_event_name: 'SessionStart', session_id: 'session-stalled', cwd: '/tmp/demo' } })
    expect(requests.map((request) => request.url)).toEqual(['/api/hook/session-start'])
  })

  it.each(['claude', 'codex', 'grok'] as const)('announces a %s prompt without its text', async engine => {
    const { port, requests } = await collect()
    const recordings = JSON.parse(readFileSync(new URL('./lib/__fixtures__/prompt-hooks.json', import.meta.url), 'utf8'))
    const input = recordings[engine].input
    const stdout = await runHook({ port, engine, tmuxPane: '%42', input })
    expect(requests).toContainEqual({ url: '/api/hook/session-start', body: expect.objectContaining({
      hookEvent: 'UserPromptSubmit', engine,
    }) })
    for (const request of requests) expect(request.body).not.toHaveProperty('prompt')
    expect(stdout).toBe('')
  })
  it.each(['claude', 'codex', 'grok'] as const)('still announces an oversized %s prompt so earlier scope is cleared', async engine => {
    const { port, requests } = await collect()
    const recordings = JSON.parse(readFileSync(new URL('./lib/__fixtures__/prompt-hooks.json', import.meta.url), 'utf8'))
    for (const prompt of ['x'.repeat(140_000), '\u0000'.repeat(30_000)]) {
      const stdout = await runHook({ port, engine, tmuxPane: '%42', input: { ...recordings[engine].input, prompt } })
      expect(stdout).toBe('')
    }
    expect(requests).toHaveLength(2)
    for (const request of requests) {
      expect(request).toMatchObject({ url: '/api/hook/session-start', body: { hookEvent: 'UserPromptSubmit', engine } })
      expect(request.body).not.toHaveProperty('prompt')
    }
  }, hookCase(2))
  it('refuses a symlinked hook credential instead of authenticating with its target', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-credential-link-'))
    tmpDirs.push(dir)
    const dataDir = join(dir, 'data')
    const target = join(dir, 'credential-target')
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(target, `${'a'.repeat(43)}\n`, { mode: 0o600 })
    symlinkSync(target, join(dataDir, 'hook-credential'))
    const { port, requests } = await collect()

    // The credential goes only over the socket: a home that holds one, whatever this machine's TMPDIR.
    await runHook({ port, tmuxPane: '%42', dataDir, env: { HOME: shortHome() } })

    expect(requests).toEqual([])
  })

  it('rejects a hook credential FIFO without blocking', () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-credential-fifo-'))
    tmpDirs.push(dir)
    const dataDir = join(dir, 'data')
    mkdirSync(dataDir, { mode: 0o700 })
    const credential = join(dataDir, 'hook-credential')
    execFileSync('mkfifo', [credential])

    // The hook starts 2 s late, as one on a loaded Mac took ~12 s: only a FIFO it opened and waited on blocks it.
    const result = spawnSync('/bin/sh', ['-c', 'sleep 2; exec "$@"', 'hook', process.execPath, HOOK, '--port', '9', '--data-dir', dataDir], {
      encoding: 'utf8',
      env: { ...process.env, TMUX_PANE: '%42' },
      input: JSON.stringify({ hook_event_name: 'SessionEnd', session_id: 'fifo', reason: 'logout' }),
      timeout: HOOK_DEADLINE_MS,
    })

    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(statSync(credential).isFIFO()).toBe(true)
  })

  it.each(['applied', 'pending', 'duplicate'])('forwards Cursor Task/stop hooks and retains tasks unless completion was applied: %s', async acknowledgement => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-cursor-'))
    tmpDirs.push(dir)
    const dataDir = join(dir, 'data')
    const cursorHome = join(dir, 'cursor')
    const requests: Array<{ url: string; body: Record<string, unknown> }> = []
    const deliveries: unknown[] = []
    const server = createServer((req, res) => {
      if (req.method !== 'POST') { res.writeHead(405).end(); return }
      let raw = ''
      req.on('data', (chunk) => { raw += chunk.toString() })
      req.on('end', () => {
        requests.push({ url: req.url ?? '', body: JSON.parse(raw) as Record<string, unknown> })
        deliveries.push([req.headers['x-harness-hook-delivery-id'], req.headers['x-harness-hook-fired-at']])
        res.end(req.url === '/api/hook/turn-stop' && acknowledgement !== 'applied'
          ? JSON.stringify({ [acknowledgement]: true }) : '{}')
      })
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server did not bind a TCP port')

    const stdout = await runHook({
      port: address.port,
      tmuxPane: '%21',
      engine: 'cursor',
      dataDir,
      cursorHome,
      input: {
        hook_event_name: 'preToolUse',
        session_id: 'cursor-session',
        tool_name: 'Task',
        tool_use_id: 'call-1',
        tool_input: { description: 'Inspect', prompt: 'Read code', model: 'inherit' },
        user_email: 'must-not-leak@example.com',
      },
    })
    expect(stdout).toBe('{}\n')
    expect(requests).toEqual([{
      url: '/api/hook/tool-start',
      body: {
        sessionId: 'cursor-session',
        toolUseId: 'call-1',
        toolName: 'Task',
        input: { description: 'Inspect', prompt: 'Read code', model: 'inherit' },
        engine: 'cursor',
        tmuxPane: '%21',
        runtimeHints: [{ backend: 'tmux', paneId: '%21' }],
        callerPid: expect.any(Number),
      },
    }])
    expect(JSON.parse(readFileSync(join(dataDir, 'cursor-pending-tasks.json'), 'utf8'))).toMatchObject([{
      sessionId: 'cursor-session',
      toolUseId: 'call-1',
    }])

    requests.splice(0)
    deliveries.splice(0)
    await runHook({
      port: address.port,
      tmuxPane: '%21',
      engine: 'cursor',
      dataDir,
      cursorHome,
      input: {
        hook_event_name: 'stop',
        status: 'error',
        session_id: 'cursor-session',
        workspace_roots: ['/tmp/cursor-workspace'],
        cursor_version: '2026.07.20-8cc9c0b',
      },
    })
    expect(requests.map((request) => request.url)).toEqual([
      '/api/hook/session-start',
      '/api/hook/turn-stop',
    ])
    expect(requests.map(request => request.body.status)).toEqual(['error', 'error'])
    expect(deliveries[0]).toEqual(deliveries[1])
    if (acknowledgement !== 'applied') {
      expect(() => readFileSync(join(dataDir, 'cursor-pending-tasks.json'), 'utf8')).not.toThrow()
      expect(JSON.parse(readFileSync(join(dataDir, 'cursor-pending-tasks.json'), 'utf8'))).toHaveLength(1)
    }
    else expect(() => readFileSync(join(dataDir, 'cursor-pending-tasks.json'), 'utf8')).toThrow()
  }, hookCase(2))

  it('keeps a Cursor session\'s tasks when its end was not answered in time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-cursor-late-'))
    tmpDirs.push(dir)
    const dataDir = join(dir, 'data')
    const cursorHome = join(dir, 'cursor')
    let slow = false
    const server = createServer((req, res) => {
      if (slow) { setTimeout(() => { try { res.end('{}') } catch { /* the hook has gone */ } }, 2_000).unref(); return }
      req.resume()
      req.on('end', () => res.end('{}'))
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server did not bind a TCP port')
    const hook = (input: Record<string, unknown>) => runHook({ port: address.port, tmuxPane: '%21', engine: 'cursor', dataDir, cursorHome, input })
    await hook({ hook_event_name: 'preToolUse', session_id: 'cursor-session', tool_name: 'Task', tool_use_id: 'call-1', tool_input: { description: 'Inspect', prompt: 'Read code' } })
    const tasks = () => JSON.parse(readFileSync(join(dataDir, 'cursor-pending-tasks.json'), 'utf8')) as unknown[]
    expect(tasks()).toHaveLength(1)
    slow = true
    await hook({ hook_event_name: 'sessionEnd', session_id: 'cursor-session', reason: 'logout' })
    expect(tasks()).toHaveLength(1)
  }, hookCase(2))

  // A session's end that waits behind its admission is not taken yet: it may still be refused once it runs.
  it('keeps a Cursor session\'s tasks when its end is kept pending', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-cursor-pending-'))
    tmpDirs.push(dir)
    const dataDir = join(dir, 'data')
    const cursorHome = join(dir, 'cursor')
    const server = createServer((req, res) => {
      req.resume()
      req.on('end', () => res.end(req.url === '/api/hook/session-end' ? JSON.stringify({ pending: true }) : '{}'))
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server did not bind a TCP port')
    const hook = (input: Record<string, unknown>) => runHook({ port: address.port, tmuxPane: '%21', engine: 'cursor', dataDir, cursorHome, input })
    await hook({ hook_event_name: 'preToolUse', session_id: 'cursor-session', tool_name: 'Task', tool_use_id: 'call-1', tool_input: { description: 'Inspect', prompt: 'Read code' } })
    const tasks = () => JSON.parse(readFileSync(join(dataDir, 'cursor-pending-tasks.json'), 'utf8')) as unknown[]
    expect(tasks()).toHaveLength(1)
    await hook({ hook_event_name: 'sessionEnd', session_id: 'cursor-session', reason: 'logout' })
    expect(tasks()).toHaveLength(1)
  }, hookCase(2))

  it('ignores Cursor background agents without leaking them into the registry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-cursor-background-'))
    tmpDirs.push(dir)
    const dataDir = join(dir, 'data')
    const output = await runHook({
      port: 9,
      tmuxPane: '%22',
      engine: 'cursor',
      dataDir,
      cursorHome: join(dir, 'cursor'),
      input: {
        hook_event_name: 'sessionStart',
        session_id: 'background',
        is_background_agent: true,
      },
    })
    expect(output).toBe('{}\n')
    expect(() => readFileSync(join(dataDir, 'registry.json'), 'utf8')).toThrow()
  })

  it('ignores Codex subagent rollouts instead of replacing the parent transcript', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-codex-subagent-'))
    tmpDirs.push(dir)
    const dataDir = join(dir, 'data')
    const codexHome = join(dir, 'codex')
    const childId = '019f8dae-e5f4-7c11-90d1-600854063b2c'
    const parentId = '019f7f1b-195d-70f2-861b-de5d54a3e141'
    const transcriptPath = join(codexHome, 'sessions', '2026', '07', `rollout-${childId}.jsonl`)
    mkdirSync(join(transcriptPath, '..'), { recursive: true })
    writeFileSync(transcriptPath, JSON.stringify({
      type: 'session_meta',
      payload: {
        id: childId,
        source: { subagent: { thread_spawn: { parent_thread_id: parentId, depth: 1 } } },
      },
    }) + '\n')
    const requests: string[] = []
    const server = createServer((req, res) => {
      requests.push(req.url ?? '')
      req.resume()
      res.end('{}')
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server did not bind a TCP port')

    await runHook({
      port: address.port,
      tmuxPane: '%8',
      engine: 'codex',
      dataDir,
      codexHome,
      input: {
        hook_event_name: 'SessionStart',
        session_id: parentId,
        transcript_path: transcriptPath,
        cwd: '/tmp/codex',
      },
    })

    expect(requests).toEqual([])
    expect(() => readFileSync(join(dataDir, 'registry.json'), 'utf8')).toThrow()
  })

  it.skipIf(process.platform === 'win32')('a transcript that is not a regular file is no delegated session', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'adapter-hook-codex-file-')))
    tmpDirs.push(dir)
    const dataDir = join(dir, 'data')
    const codexHome = join(dir, 'codex')
    const sessionId = '019f8dae-e5f4-7c11-90d1-600854063b2c'
    const transcriptPath = join(codexHome, 'sessions', '2026', '07', `rollout-${sessionId}.jsonl`)
    const other = join(dir, 'other')
    mkdirSync(dataDir, { mode: 0o700 })
    mkdirSync(dirname(transcriptPath), { recursive: true })
    writeFileSync(transcriptPath, JSON.stringify({ type: 'session_meta', payload: { id: sessionId } }) + '\n')
    notAFile(other)
    // Reading what is not a regular file exits 3: what the hook opens is checked, whatever it found there.
    const preload = join(dir, 'replaced.mjs')
    writeFileSync(preload, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const { statSync, readSync } = fs, path = ${JSON.stringify(transcriptPath)}, other = ${JSON.stringify(other)};
fs.statSync = (asked, ...args) => {
  const stat = statSync(asked, ...args);
  if (asked === path && fs.existsSync(other)) fs.renameSync(other, path);
  return stat;
};
fs.readSync = (fd, ...args) => {
  if (!fs.fstatSync(fd).isFile()) process.exit(3);
  return readSync(fd, ...args);
}; syncBuiltinESMExports();\n`)

    const result = spawnSync(process.execPath, [HOOK, '--port', '9', '--engine', 'codex', '--data-dir', dataDir, '--codex-home', codexHome], {
      input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: sessionId, transcript_path: transcriptPath, cwd: dir }),
      env: {
        PATH: process.env.PATH, HOME: dir, CODEX_HOME: codexHome, TMUX_PANE: '%8', TMUX_TMPDIR: dir,
        NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
      },
      encoding: 'utf8', timeout: HOOK_DEADLINE_MS, killSignal: 'SIGKILL',
    })

    expect(result.error).toBeUndefined()
    expect({ status: result.status, signal: result.signal, stderr: result.stderr }).toEqual({ status: 0, signal: null, stderr: '' })
    expect(statSync(transcriptPath).isFile()).toBe(false)
  })

  it('forwards tmux events regardless of legacy MACHINE_ID', async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = []
    const server = createServer((req, res) => {
      if (req.method !== 'POST') { res.writeHead(405).end(); return }
      let raw = ''
      req.on('data', (chunk) => { raw += chunk.toString() })
      req.on('end', () => {
        requests.push({ url: req.url ?? '', body: JSON.parse(raw) as Record<string, unknown> })
        res.end('{}')
      })
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server did not bind a TCP port')

    await runHook({ port: address.port, tmuxPane: '%42', launcherId: null })
    expect(requests).toHaveLength(1)

    await runHook({ port: address.port, tmuxPane: '%42' })
    expect(requests).toHaveLength(2)
    expect(requests.map((request) => request.url)).toEqual(['/api/hook/session-end', '/api/hook/session-end'])
  }, hookCase(2))

  // An agent's temporary folder on a Mac (~/.harness/cli/data/agent-tmp/…) leaves no room for a socket beside a test's
  // data folder. The hook then looks where the daemon would have put it (#4381): in a short folder under home, or, with
  // home too long as well, nowhere, and it posts to the port with the hook-only token.
  it.each([['a short folder under home', 'short'], ['the port with the hook token', 'tcp']] as const)(
    'reaches the daemon through %s when its data folder is too long for a socket', async (_route, route) => {
      const { port, requests } = await collect()
      const dir = mkdtempSync(join(tmpdir(), 'hl-'))
      tmpDirs.push(dir)
      const dataDir = join(dir, 'd'.repeat(100))
      const home = route === 'short' ? shortHome() : join(dir, 'h'.repeat(100))
      mkdirSync(home, { recursive: true })

      await runHook({ port, tmuxPane: '%42', dataDir, env: { HOME: home } })

      expect(requests.map((request) => request.url)).toEqual(['/api/hook/session-end'])
    })

  it('tells a standalone SessionEnd only to the devices, and forwards a tmux SessionEnd', async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = []
    const server = createServer((req, res) => {
      if (req.method !== 'POST') { res.writeHead(405).end(); return }
      let raw = ''
      req.on('data', (chunk) => { raw += chunk.toString() })
      req.on('end', () => {
        requests.push({ url: req.url ?? '', body: JSON.parse(raw) as Record<string, unknown> })
        res.end('{}')
      })
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server did not bind a TCP port')

    await runHook({ port: address.port })
    await received(requests)
    expect(requests).toEqual([{
      url: '/api/hook/observed',
      body: { engine: 'claude', sessionId: 'session-test', event: 'session-end', callerPid: process.pid, hostHints: expect.any(Object) },
    }])
    requests.length = 0

    await runHook({ port: address.port, tmuxPane: '%42' })
    expect(requests).toEqual([{
      url: '/api/hook/session-end',
      body: {
        sessionId: 'session-test',
        reason: 'logout',
        engine: 'claude',
        tmuxPane: '%42',
        runtimeHints: [{ backend: 'tmux', paneId: '%42' }],
        callerPid: expect.any(Number),
      },
    }])
  }, hookCase(2))

  it.each(['linux', 'missing', 'changed', 'lock-replaced', 'boot-replaced', 'registry-replaced',
    'zombie', 'registry-zombie', 'registry-command', 'registry-reparented', 'short', 'wrong-pid'] as const)('retains exact offline process birth evidence: %s', async nativeProcess => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-native-birth-')); tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects'), dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-birth.jsonl')
    mkdirSync(dirname(transcriptPath), { recursive: true }); mkdirSync(dataDir)
    writeLegacyStateFile(join(dataDir, 'registry.json'), '[]'); writeFileSync(transcriptPath, '{}\n')
    await runHook({ port: 9, tmuxPane: '%7', processEngine: 'claude', nativeProcess, dataDir, claudeProjectsDir,
      input: { hook_event_name: 'SessionStart', session_id: 'session-birth', transcript_path: transcriptPath, cwd: '/tmp/demo' } })
    const rows = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))
    // Boot confirmation follows the registry's durable commit; a later native change cannot
    // retroactively invalidate the already-published snapshot of that process.
    if (nativeProcess === 'linux' || nativeProcess === 'boot-replaced') expect(rows).toMatchObject([{ sessionId: 'session-birth', processIdentity: { pid: 7001, startTicks: 12345 } }])
    else expect(readFileSync(join(dataDir, 'registry.json'), 'utf8')).toBe('[]')
  })

  it('keeps old boot authority unchanged when native ownership expires during registry staging', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-native-boot-')); tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects'), dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-current.jsonl')
    mkdirSync(dirname(transcriptPath), { recursive: true }); mkdirSync(dataDir)
    const registryFile = join(dataDir, 'registry.json'), bootFile = join(dataDir, 'registry-boot')
    const oldBoot = 'linux:00000000-0000-0000-0000-000000000000'
    const oldRows = JSON.stringify([{ agentId: 'old-boot-agent', sessionId: 'old-boot-session', engine: 'claude', tmuxPane: '%7',
      processIdentity: { pid: 7001, executable: 'claude', startMarker: 'Mon Aug 10 10:00:01 2026', startTicks: 12345 } }])
    writeLegacyStateFile(registryFile, oldRows); writeLegacyStateFile(bootFile, oldBoot); writeFileSync(transcriptPath, '{}\n')
    const input = { hook_event_name: 'SessionStart', session_id: 'session-current', transcript_path: transcriptPath, cwd: '/tmp/demo' }
    await runHook({ port: 9, tmuxPane: '%7', processEngine: 'claude', nativeProcess: 'registry-replaced', dataDir, claudeProjectsDir, input })
    expect(readFileSync(registryFile, 'utf8')).toBe(oldRows)
    expect(readFileSync(bootFile, 'utf8')).toBe(oldBoot)
    await runHook({ port: 9, tmuxPane: '%7', processEngine: 'claude', nativeProcess: 'linux', dataDir, claudeProjectsDir, input })
    const rows = JSON.parse(readFileSync(registryFile, 'utf8'))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ sessionId: 'session-current', processIdentity: { startTicks: 12345 } })
    expect(rows[0].agentId).not.toBe('old-boot-agent')
    expect(readFileSync(bootFile, 'utf8')).not.toBe(oldBoot)
  }, hookCase(2))

  it('retains the offline agent and launch choices when precise birth ticks survive a clock adjustment', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-native-clock-')); tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects'), dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-clock.jsonl')
    mkdirSync(dirname(transcriptPath), { recursive: true }); mkdirSync(dataDir)
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([{
      agentId: 'kept-agent', engine: 'claude', sessionId: 'session-before', tmuxPane: '%7',
      processIdentity: { pid: 7001, executable: 'claude', startMarker: 'Mon Aug 10 09:00:01 2026', startTicks: 12345 },
      dsh: 'fixture-harness', defaultName: 'Kept name', permissionMode: 'plan',
    }]))
    writeFileSync(transcriptPath, '{}\n')
    await runHook({ port: 9, tmuxPane: '%7', processEngine: 'claude', nativeProcess: 'linux', dataDir, claudeProjectsDir,
      input: { hook_event_name: 'SessionStart', session_id: 'session-clock', transcript_path: transcriptPath, cwd: '/tmp/demo' } })
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))).toMatchObject([{
      agentId: 'kept-agent', sessionId: 'session-clock', dsh: 'fixture-harness', defaultName: 'Kept name', permissionMode: 'plan',
      processIdentity: { pid: 7001, startTicks: 12345, startMarker: 'Mon Aug 10 10:00:01 2026' },
    }])
    // Invalid saved birth evidence is recovery data, not permission to replace the existing row.
    const rows = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))
    rows[0].processIdentity.startTicks = 'unreadable'
    const invalid = JSON.stringify(rows)
    writeFileSync(join(dataDir, 'registry.json'), invalid)
    await runHook({ port: 9, tmuxPane: '%7', processEngine: 'claude', nativeProcess: 'linux', dataDir, claudeProjectsDir,
      input: { hook_event_name: 'SessionStart', session_id: 'session-clock', transcript_path: transcriptPath, cwd: '/tmp/demo' } })
    expect(readFileSync(join(dataDir, 'registry.json'), 'utf8')).toBe(invalid)
  }, hookCase(2))

  it('falls back to registry.json when SessionStart cannot reach the adapter', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-offline-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-1.jsonl')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    chmodSync(dataDir, 0o755)
    writeLegacyStateFile(join(dataDir, 'registry.json'), '[]')
    writeFileSync(transcriptPath, '{}\n')

    await runHook({
      port: 9,
      tmuxPane: '%7',
      processEngine: 'claude',
      dataDir,
      claudeProjectsDir,
      input: {
        hook_event_name: 'SessionStart',
        session_id: 'session-1',
        transcript_path: transcriptPath,
        cwd: '/tmp/demo',
        session_title: 'Demo',
        model: 'sonnet',
        cli_version: '1.0.0',
      },
    })

    const registry = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))
    expect(registry).toMatchObject([{
      sessionId: 'session-1',
      engine: 'claude',
      transcriptPath,
      projectDir: 'demo',
      cwd: '/tmp/demo',
      tmuxPane: '%7',
      title: 'Demo',
      model: 'sonnet',
      cliVersion: '1.0.0',
    }])
    expect(statSync(dataDir).mode & 0o777).toBe(0o700)
    expect(statSync(join(dataDir, 'registry.json')).mode & 0o777).toBe(0o600)
    expect(statSync(join(dataDir, 'registry-boot')).mode & 0o777).toBe(0o600)
  })

  it('runs ps in unix2003 mode whatever mode the person set, so it can never list an environment', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-command-mode-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-mode.jsonl')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dataDir, 'registry.json'), '[]', { mode: 0o600 })
    writeFileSync(transcriptPath, '{}\n')

    await runHook({
      port: 9, tmuxPane: '%7', processEngine: 'claude', dataDir, claudeProjectsDir, env: { COMMAND_MODE: 'legacy' },
      input: { hook_event_name: 'SessionStart', session_id: 'session-mode', transcript_path: transcriptPath, cwd: '/tmp/demo' },
    })

    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))).toMatchObject([{ sessionId: 'session-mode', engine: 'claude', tmuxPane: '%7' }])
  })

  it('reads the process table from harness-pty on Windows, and registers offline with its identity', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-offline-windows-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-w.jsonl')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dataDir, 'registry.json'), '[]', { mode: 0o600 })
    writeFileSync(transcriptPath, '{}\n')

    await runHook({
      port: 9, tmuxPane: '%7', processEngine: 'claude', windowsProcessTable: true, dataDir, claudeProjectsDir,
      input: { hook_event_name: 'SessionStart', session_id: 'session-w', transcript_path: transcriptPath, cwd: '/tmp/demo' },
    })

    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))).toMatchObject([{
      sessionId: 'session-w',
      engine: 'claude',
      processIdentity: { pid: 7001, executable: 'claude', startMarker: 'w:133000000000000001' },
    }])
  })

  it('knows Claude Code\'s native exe on Windows by its name without the extension', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-offline-windows-exe-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-x.jsonl')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dataDir, 'registry.json'), '[]', { mode: 0o600 })
    writeFileSync(transcriptPath, '{}\n')

    // The row harness-pty lists for Claude Code's native install (Windows 11, 2026-10-15).
    await runHook({
      port: 9, tmuxPane: '%7', processEngine: 'claude', windowsProcessTable: true, dataDir, claudeProjectsDir,
      processExecutable: 'claude.exe', processArgs: 'C:\\Users\\admin\\.local\\bin\\claude.exe',
      input: { hook_event_name: 'SessionStart', session_id: 'session-x', transcript_path: transcriptPath, cwd: '/tmp/demo' },
    })

    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))).toMatchObject([{
      sessionId: 'session-x',
      engine: 'claude',
      processIdentity: { pid: 7001, executable: 'claude.exe', startMarker: 'w:133000000000000001' },
    }])
  })

  describe('on Windows, where every file looks writable by everyone', () => {
    /** A data folder, a transcript, and the NODE_OPTIONS of a preload that reports modes as NTFS does to Node: a
     *  folder 0o777 and a file 0o666, whatever was asked (fchmod changes nothing there). */
    function ntfs() {
      const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-offline-ntfs-'))
      tmpDirs.push(dir)
      const claudeProjectsDir = join(dir, 'claude-projects'), dataDir = join(dir, 'data')
      mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
      const transcript = (session: string) => {
        const path = join(claudeProjectsDir, 'demo', `${session}.jsonl`)
        writeFileSync(path, '{}\n')
        return path
      }
      const preload = join(dir, 'ntfs-modes.mjs')
      writeFileSync(preload, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const ntfs = (stat) => {
  if (!stat || !(stat.isFile() || stat.isDirectory())) return stat;
  const bits = stat.isDirectory() ? 0o777 : 0o666;
  stat.mode = typeof stat.mode === 'bigint' ? stat.mode | BigInt(bits) : stat.mode | bits;
  return stat;
};
for (const name of ['statSync', 'lstatSync', 'fstatSync']) { const original = fs[name]; fs[name] = (...args) => ntfs(original(...args)); }
syncBuiltinESMExports();\n`)
      return { dataDir, claudeProjectsDir, transcript, env: { NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` } }
    }

    it('a hook with no daemon records its session, and a later hook reads it', async () => {
      const { dataDir, claudeProjectsDir, transcript, env } = ntfs()
      const start = (session: string) => runHook({
        port: 9, tmuxPane: '%7', processEngine: 'claude', windowsProcessTable: true, dataDir, claudeProjectsDir, env,
        input: { hook_event_name: 'SessionStart', session_id: session, transcript_path: transcript(session), cwd: '/tmp/demo' },
      })
      const rows = () => JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8')) as Array<Record<string, unknown>>

      await start('session-a')
      expect(rows()).toMatchObject([{ sessionId: 'session-a', engine: 'claude', processIdentity: { pid: 7001 } }])
      const first = rows()[0]

      // The same agent resumed into another session: only a hook that read the row keeps its id.
      await start('session-b')
      expect(rows()).toMatchObject([{ sessionId: 'session-b', agentId: first.agentId, registeredAt: first.registeredAt }])
    }, hookCase(2))

    it('takes over the lock a dead hook left', async () => {
      const { dataDir, claudeProjectsDir, transcript, env } = ntfs()
      const lock = join(dataDir, 'registry.json.lock')
      mkdirSync(lock, { recursive: true, mode: 0o700 })
      writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: 2_147_483_646, startMarker: '', token: 'gone' }), { mode: 0o600 })

      await runHook({
        port: 9, tmuxPane: '%7', processEngine: 'claude', windowsProcessTable: true, dataDir, claudeProjectsDir, env,
        input: { hook_event_name: 'SessionStart', session_id: 'session-a', transcript_path: transcript('session-a'), cwd: '/tmp/demo' },
      })

      expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))).toMatchObject([{ sessionId: 'session-a' }])
      expect(existsSync(lock)).toBe(false)
    })
  })

  it('leaves a corrupt offline registry byte-identical instead of replacing it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-offline-corrupt-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-corrupt.jsonl')
    const registryFile = join(dataDir, 'registry.json')
    const corrupt = '[{"schemaVersion":2'
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(transcriptPath, '{}\n')
    writeFileSync(registryFile, corrupt, { mode: 0o600 })

    await runHook({
      port: 9,
      tmuxPane: '%70',
      processEngine: 'claude',
      dataDir,
      claudeProjectsDir,
      input: {
        hook_event_name: 'SessionStart',
        session_id: 'session-corrupt',
        transcript_path: transcriptPath,
        cwd: '/tmp/demo',
      },
    })

    expect(readFileSync(registryFile, 'utf8')).toBe(corrupt)
  })

  it('leaves malformed current, future, and legacy rows byte-identical while offline', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-offline-invalid-v2-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-invalid-v2.jsonl')
    const registryFile = join(dataDir, 'registry.json')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(transcriptPath, '{}\n')

    for (const bytes of [
      JSON.stringify([{ schemaVersion: 2, agentId: 'damaged' }]),
      JSON.stringify([{ schemaVersion: '3', agentId: 'future' }]),
      JSON.stringify([{}]),
      JSON.stringify([7]),
      JSON.stringify([{ agentId: 'legacy-agent' }]),
    ]) {
      writeFileSync(registryFile, bytes, { mode: 0o600 })
      await runHook({
        port: 9,
        tmuxPane: '%71',
        processEngine: 'claude',
        dataDir,
        claudeProjectsDir,
        input: {
          hook_event_name: 'SessionStart',
          session_id: 'session-invalid-v2',
          transcript_path: transcriptPath,
          cwd: '/tmp/demo',
        },
      })
      expect(readFileSync(registryFile, 'utf8')).toBe(bytes)
    }
  }, hookCase(5))

  // A step's limit is cut to what is left of the hook's budget, and what is left is a fraction of a
  // millisecond off the whole: `execFile` refuses a fractional timeout (ERR_OUT_OF_RANGE), so once the
  // budget left was under a step's own limit, that step threw, and the offline registration with it.
  // On the shipped 4.5 s budget that is any hook whose earlier steps took a second, as a loaded machine's
  // do. Here tmux answers each of its two calls in 1.5 s of a 9 s budget, which leaves the process scan
  // under its 6 s limit.
  it('still registers offline when its earlier steps took a third of its budget', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-late-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-late.jsonl')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    writeFileSync(transcriptPath, '{}\n')
    await runHook({
      port: 9,
      tmuxPane: '%7',
      processEngine: 'claude',
      tmuxDelaySeconds: 1.5,
      env: { HARNESS_HOOK_DEADLINE_MS: '9000' },
      dataDir,
      claudeProjectsDir,
      input: { hook_event_name: 'SessionStart', session_id: 'session-late', transcript_path: transcriptPath, cwd: '/tmp/demo' },
    })
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))).toMatchObject([{ sessionId: 'session-late', tmuxPane: '%7' }])
  })

  it('falls back with Codex engine under CODEX_HOME/sessions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-codex-'))
    tmpDirs.push(dir)
    const codexHome = join(dir, 'codex')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(codexHome, 'sessions', '2026', 'rollout.jsonl')
    mkdirSync(join(codexHome, 'sessions', '2026'), { recursive: true })
    writeFileSync(transcriptPath, '{}\n')

    await runHook({
      port: 9,
      tmuxPane: '%8',
      engine: 'codex',
      processEngine: 'codex',
      processExecutable: 'node',
      processArgs: 'node /nix/store/codex-cli/lib/node_modules/@openai/codex/bin/codex.js',
      dataDir,
      codexHome,
      input: {
        hook_event_name: 'SessionStart',
        session_id: 'codex-session',
        transcript_path: transcriptPath,
        cwd: '/tmp/codex',
      },
    })

    const registry = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))
    expect(registry).toMatchObject([{ sessionId: 'codex-session', engine: 'codex', tmuxPane: '%8' }])
  })

  it('does not treat engine names in unrelated process arguments as an offline agent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-process-false-positive-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-false.jsonl')
    mkdirSync(join(transcriptPath, '..'), { recursive: true })
    writeFileSync(transcriptPath, '{}\n')

    await runHook({
      port: 9,
      tmuxPane: '%81',
      processEngine: 'claude',
      processExecutable: 'python3',
      processArgs: 'python3 /work/runner.py compare claude codex agent hermes',
      dataDir,
      claudeProjectsDir,
      input: {
        hook_event_name: 'SessionStart',
        session_id: 'session-false',
        transcript_path: transcriptPath,
      },
    })

    expect(() => readFileSync(join(dataDir, 'registry.json'), 'utf8')).toThrow()
  })

  // One hook a case, each with a data folder of its own: three and five hooks in series outran the case's timeout at
  // load ~124 (#4961).
  const hermesPane = (dir: string) => ({
    port: 9, tmuxPane: '%82', engine: 'hermes' as const, processEngine: 'hermes' as const, processExecutable: 'python3',
    processArgs: 'python3 /opt/venvs/hermes/lib/python3.12/site-packages/hermes-agent/hermes', hermesHome: join(dir, 'hermes'),
    dataDir: join(dir, 'data'),
  })

  it.each([
    ['binds source=cli', 'cli', '20260810_120000_a1b2c3', true],
    ['binds source=tui', 'tui', '20260810_120000_a1b2c3', true],
    ['rejects a delegation child', 'subagent', '20260810_120001_a1b2c3', false],
    ['rejects an unknown row', null, '20260810_120002_a1b2c3', false],
  ] as const)('offline Hermes fallback %s', async (_what, source, sessionId, binds) => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-hermes-source-'))
    tmpDirs.push(dir)
    const pane = hermesPane(dir)
    await runHook({ ...pane, hermesSource: source, input: { hook_event_name: 'on_session_start', session_id: sessionId } })
    if (binds) {
      expect(JSON.parse(readFileSync(join(pane.dataDir, 'registry.json'), 'utf8'))).toMatchObject([{
        sessionId, engine: 'hermes', tmuxPane: '%82',
      }])
    } else expect(() => readFileSync(join(pane.dataDir, 'registry.json'), 'utf8')).toThrow()
  })

  it.each([
    ['cli', { source: 'local', created_source: 'cli' }, true], ['tui', { source: 'local', created_source: 'tui' }, true],
    ['acp', { source: 'local', created_source: 'acp' }, false], ['unknown', { source: 'local', created_source: 'unknown' }, false],
    ['child', { source: 'subagent', created_source: null }, false],
  ] as const)('offline Hermes fallback binds a Hermes 0.23 local session only when its CLI or TUI created it: %s', async (_name, row, binds) => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-hermes-local-'))
    tmpDirs.push(dir)
    const pane = hermesPane(dir)
    const sessionId = `local-${'01'.repeat(32)}`
    await runHook({ ...pane, hermesSource: row, input: { hook_event_name: 'on_session_start', session_id: sessionId } })
    if (binds) {
      expect(JSON.parse(readFileSync(join(pane.dataDir, 'registry.json'), 'utf8'))).toMatchObject([{ sessionId, engine: 'hermes' }])
    } else expect(() => readFileSync(join(pane.dataDir, 'registry.json'), 'utf8')).toThrow()
  })

  it.each(['recovers', 'full', 'resolving', 'disconnects'] as const)('Hermes live admission %s retries within a bound and never writes an offline registry', async outcome => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-hermes-held-'))
    tmpDirs.push(dir)
    const dataDir = join(dir, 'data')
    mkdirSync(dataDir)
    writeLegacyStateFile(join(dataDir, 'registry.json'), '[]')
    let attempts = 0
    const firedAt: unknown[] = []
    const deliveryIds: unknown[] = []
    const server = createServer((req, res) => {
      if (req.method !== 'POST') { req.resume(); res.writeHead(405).end(); return }
      req.resume()
      req.on('end', () => {
        attempts++
        firedAt.push(req.headers['x-harness-hook-fired-at'])
        deliveryIds.push(req.headers['x-harness-hook-delivery-id'])
        if (outcome === 'disconnects' && attempts > 1) { res.destroy(); return }
        if (outcome === 'recovers' && attempts === 3) { res.end(JSON.stringify({ pending: true })); return }
        res.writeHead(outcome === 'resolving' ? 202 : 429)
        res.end(JSON.stringify({ pending: false, retry: true, error: 'HOOK_ADMISSION_BUSY' }))
      })
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('private fixture did not bind')
    const stderr: string[] = []
    expect(await runHook({ port: address.port, tmuxPane: '%82', engine: 'hermes', processEngine: 'hermes',
      processExecutable: 'python3', processArgs: 'python3 /opt/venvs/hermes/lib/python3.12/site-packages/hermes-agent/hermes',
      dataDir, hermesHome: join(dir, 'hermes'), hermesSource: 'cli', stderr,
      input: { hook_event_name: 'on_session_start', session_id: '20260810_120000_a1b2c3' },
    })).toBe('{}\n')
    if (outcome === 'recovers') expect(stderr.join('')).not.toContain('admission is held')
    else expect(stderr.join('')).toContain('[harness] Hermes admission is held;')
    expect(attempts).toBe(outcome === 'recovers' ? 3 : outcome === 'disconnects' ? 2 : 4)
    expect(new Set(firedAt).size).toBe(1)
    expect(new Set(deliveryIds).size).toBe(1)
    expect(deliveryIds[0]).toMatch(/^[a-f0-9-]{36}$/)
    expect(readFileSync(join(dataDir, 'registry.json'), 'utf8')).toBe('[]')
    expect(() => statSync(join(dataDir, 'registry-boot'))).toThrow()
  })

  it.each([['codex', 'Codex'], ['claude', 'Claude Code']] as const)('a held %s registration names %s, not Hermes', async (engine, name) => {
    const dir = mkdtempSync(join(tmpdir(), `adapter-hook-${engine}-held-`))
    tmpDirs.push(dir)
    const transcriptPath = join(dir, 'transcript.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const server = createServer((req, res) => {
      req.resume()
      req.on('end', () => res.writeHead(429).end(JSON.stringify({ pending: false, retry: true, error: 'HOOK_ADMISSION_BUSY' })))
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('private fixture did not bind')
    const stderr: string[] = []
    await runHook({ port: address.port, tmuxPane: '%83', engine, processEngine: engine, dataDir: join(dir, 'data'), stderr,
      input: { hook_event_name: 'SessionStart', session_id: `${engine}-held`, transcript_path: transcriptPath, cwd: dir },
    })
    expect(stderr.join('')).toContain(`[harness] ${name} admission is held; this delivery could not be confirmed.`)
    expect(stderr.join('')).not.toContain('Hermes')
  })

  it.each([
    "import sys, runpy; sys.path.insert(0, '/opt/custom'); runpy.run_module('hermes_cli.main', run_name='__main__')",
    "import os, re, sys; sys.path.insert(0, '/opt/custom'); import hermes_bootstrap; from hermes_cli.main import main; sys.exit(main())",
    "import os, sys, runpy; os.environ.pop('PYTHONHOME', None); sys.path.insert(0, '/opt/custom'); os.environ['HERMES_HOME'] = os.environ.get('HERMES_HOME') or '/home/demo/.hermes'; import hermes_bootstrap; runpy.run_module('hermes_cli.main', run_name='__main__', alter_sys=True)",
    // 0.21.5's multi-line launcher as macOS `ps` prints it: every newline as the four characters `\012`.
    ["import os, re, sys", "os.environ.pop('PYTHONHOME', None)", "sys.path.insert(0, '/opt/custom')",
      'import hermes_bootstrap', 'from hermes_cli.main import main', 'sys.exit(main())'].join('\\012') + '\\012',
  ])('offline Hermes discovery follows a managed Python bootstrap: %s', async (source) => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-hermes-launcher-'))
    tmpDirs.push(dir)
    const common = {
      port: 9, tmuxPane: '%82', engine: 'hermes' as const, processEngine: 'hermes' as const,
      processExecutable: '/home/demo/.her', hermesHome: join(dir, 'hermes'), hermesSource: 'cli' as const,
      input: { hook_event_name: 'on_session_start', session_id: '20260810_120000_a1b2c3' },
    }
    await runHook({ ...common, dataDir: join(dir, 'data'), processArgs: `/opt/python3 -I -I -c ${source}` })
    expect(JSON.parse(readFileSync(join(dir, 'data', 'registry.json'), 'utf8'))).toMatchObject([
      { engine: 'hermes', tmuxPane: '%82', processIdentity: { pid: 7001 } },
    ])
    await runHook({ ...common, dataDir: join(dir, 'unrelated'), processArgs: `python3 worker.py -c ${source}` })
    expect(() => readFileSync(join(dir, 'unrelated', 'registry.json'), 'utf8')).toThrow()
  }, hookCase(2))

  // From Hermes 0.22 every session's hook runs in one gateway, which the first Hermes client started and which sits under
  // that client's pane: the pane in the hook's environment and its parents are that one, whichever pane the session is in.
  // Offline, the hook cannot tell which pane, so it writes nothing (the daemon reads the session's own pane instead).
  it('writes no offline registration for a Hermes hook from its shared gateway, which belongs to no pane', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-hermes-gateway-'))
    tmpDirs.push(dir)
    const common = {
      port: 9, tmuxPane: '%84', engine: 'hermes' as const, processEngine: 'hermes' as const,
      processExecutable: 'python3', processArgs: 'python3 /opt/venvs/hermes/lib/python3.12/site-packages/hermes-agent/hermes',
      hermesHome: join(dir, 'hermes'), hermesSource: 'cli' as const,
      input: { hook_event_name: 'on_session_start', session_id: '20260810_120004_a1b2c3' },
    }
    await runHook({ ...common, dataDir: join(dir, 'direct') })
    expect(JSON.parse(readFileSync(join(dir, 'direct', 'registry.json'), 'utf8'))).toMatchObject([{ engine: 'hermes', tmuxPane: '%84' }])
    await runHook({ ...common, dataDir: join(dir, 'gateway'), viaHermesGateway: true })
    expect(() => readFileSync(join(dir, 'gateway', 'registry.json'), 'utf8')).toThrow()
  }, hookCase(2))

  it('still binds a CLI Hermes session when its store is slow to answer, as on a loaded machine', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-hermes-slow-'))
    tmpDirs.push(dir)
    const dataDir = join(dir, 'data')
    await runHook({
      port: 9,
      tmuxPane: '%83',
      engine: 'hermes',
      processEngine: 'hermes',
      processExecutable: 'python3',
      processArgs: 'python3 /opt/venvs/hermes/lib/python3.12/site-packages/hermes-agent/hermes',
      hermesHome: join(dir, 'hermes'),
      dataDir,
      hermesSource: 'cli',
      // 1.2 s against the shipped 3 s limit: a store slower than the old 1 s limit still binds. Four times
      // the shipped budget stretches all three (4.8 s against 12 s; the old limit would be 4 s, so this
      // still tells them apart) and leaves a loaded machine over 7 s for what is not the store: starting
      // the hook's fake tmux, ps and sqlite3. At twice the budget (3 s against 6 s, 9 s in all) the earlier
      // steps under a full run at load 110 left sqlite3 less than its 3 s, and nothing was registered.
      hermesDelaySeconds: 1.2,
      env: { HARNESS_HOOK_DEADLINE_MS: '18000' },
      input: { hook_event_name: 'on_session_start', session_id: '20260810_120003_a1b2c3' },
    })
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))).toMatchObject([{
      sessionId: '20260810_120003_a1b2c3', engine: 'hermes', tmuxPane: '%83',
    }])
  })

  it('does not fallback when the adapter accepts the hook event', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-online-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-online.jsonl')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    writeFileSync(transcriptPath, '{}\n')

    const server = createServer((_req, res) => res.end('{}'))
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server did not bind a TCP port')

    await runHook({
      port: address.port,
      tmuxPane: '%9',
      dataDir,
      claudeProjectsDir,
      input: {
        hook_event_name: 'SessionStart',
        session_id: 'session-online',
        transcript_path: transcriptPath,
      },
    })

    expect(() => readFileSync(join(dataDir, 'registry.json'), 'utf-8')).toThrow()
  })

  it('does not fall back when the daemon took the event but answers late, as a held daemon does', async () => {
    // A daemon whose event loop is held, or one slow to answer a session-start: the request is in its
    // socket and it handles it once it gets to it. A registry row written behind its back meanwhile was
    // merged over the row the daemon kept, without its name, launch or close plan (e2e/stall.e2e.ts).
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-late-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-late.jsonl')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    chmodSync(dataDir, 0o755)
    writeLegacyStateFile(join(dataDir, 'registry.json'), '[]')
    writeFileSync(transcriptPath, '{}\n')
    const received: string[] = []
    // Takes every request and answers none of them in time.
    const server = createServer((req, res) => {
      received.push(req.url ?? '')
      setTimeout(() => { try { res.end('{}') } catch { /* the hook has gone */ } }, 2_000).unref()
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server did not bind a TCP port')

    await runHook({
      port: address.port,
      tmuxPane: '%7',
      processEngine: 'claude',
      dataDir,
      claudeProjectsDir,
      input: { hook_event_name: 'SessionStart', session_id: 'session-late', transcript_path: transcriptPath, cwd: '/tmp/demo' },
    })

    expect(received).toContain('/api/hook/session-start')
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))).toEqual([])
  })

  it.each([['SessionStart', 500], ['SessionStart', 503], ['UserPromptSubmit', 500]] as const)(
    'does not fall back when the daemon answers %s with %i: a daemon that answers is running', async (event, status) => {
      // A 500 taken for an outage wrote a row of the hook's own in place of the agent's, and the running daemon's next
      // save took it in: the agent the daemon had created was gone (e2e/scale.e2e.ts, 2026-11-18).
      const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-refused-'))
      tmpDirs.push(dir)
      const claudeProjectsDir = join(dir, 'claude-projects')
      const dataDir = join(dir, 'data')
      const transcriptPath = join(claudeProjectsDir, 'demo', 'session-refused.jsonl')
      mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
      mkdirSync(dataDir, { recursive: true })
      writeLegacyStateFile(join(dataDir, 'registry.json'), '[]')
      writeFileSync(transcriptPath, '{}\n')
      const received: string[] = []
      const server = createServer((req, res) => {
        received.push(req.url ?? '')
        req.resume()
        res.writeHead(status).end(JSON.stringify({ error: 'INTERNAL' }))
      })
      servers.push(server)
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('test server did not bind a TCP port')

      await runHook({
        port: address.port,
        tmuxPane: '%7',
        processEngine: 'claude',
        dataDir,
        claudeProjectsDir,
        input: { hook_event_name: event, session_id: 'session-refused', transcript_path: transcriptPath, cwd: '/tmp/demo' },
      })

      expect(received).toContain('/api/hook/session-start')
      expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))).toEqual([])
    })

  it('does not write fallback registry entries outside tmux or outside the transcript root', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-invalid-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const outside = join(dir, 'outside.jsonl')
    mkdirSync(claudeProjectsDir, { recursive: true })
    writeFileSync(outside, '{}\n')

    await runHook({
      port: 9,
      dataDir,
      claudeProjectsDir,
      input: {
        hook_event_name: 'SessionStart',
        session_id: 'no-tmux',
        transcript_path: outside,
      },
    })
    await runHook({
      port: 9,
      tmuxPane: '%10',
      dataDir,
      claudeProjectsDir,
      input: {
        hook_event_name: 'SessionStart',
        session_id: 'outside',
        transcript_path: outside,
      },
    })

    expect(() => readFileSync(join(dataDir, 'registry.json'), 'utf-8')).toThrow()
  }, hookCase(2))

  it('leaves offline registry ownership unchanged on SessionEnd', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-end-'))
    tmpDirs.push(dir)
    const dataDir = join(dir, 'data')
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(join(dataDir, 'registry.json'), JSON.stringify([{ sessionId: 'keep' }, { sessionId: 'ended' }]))

    await runHook({
      port: 9,
      tmuxPane: '%11',
      dataDir,
      input: { hook_event_name: 'SessionEnd', session_id: 'ended', reason: 'logout' },
    })
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))).toEqual([{ sessionId: 'keep' }, { sessionId: 'ended' }])

    await runHook({
      port: 9,
      tmuxPane: '%11',
      dataDir,
      input: { hook_event_name: 'SessionEnd', session_id: 'keep', reason: 'clear' },
    })
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))).toEqual([{ sessionId: 'keep' }, { sessionId: 'ended' }])
  }, hookCase(2))

  it('keeps fallback registry entries when SessionEnd cannot prove the tmux app exited', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-end-unknown-'))
    tmpDirs.push(dir)
    const dataDir = join(dir, 'data')
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(join(dataDir, 'registry.json'), JSON.stringify([{ sessionId: 'maybe-alive' }]))

    await runHook({
      port: 9,
      tmuxPane: '%13',
      dataDir,
      // The shared tmux, given no answer: it fails.
      env: { PATH: `${dirname(shim('tmux'))}:${process.env.PATH ?? ''}` },
      input: { hook_event_name: 'SessionEnd', session_id: 'maybe-alive', reason: 'logout' },
    })

    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))).toEqual([{ sessionId: 'maybe-alive' }])
  })

  /** What the daemon chose for an agent and keeps on its row, beyond what the process shows (registry.ts
   *  `register()` carries every one): a hook while the daemon is down must not be the write that drops it. */
  const CHOSEN = {
    dsh: 'cad-designer', dshRuntime: '/tmp/dsh/cad-designer/1.2.0', agent: 'reviewer', permissionMode: 'plan',
    subscriptionModel: 'opus', defaultName: 'Claude Code 3', gridWebSearch: true,
    closePlan: { id: 'plan-1', requestedAt: 1_790_000_000_001, identity: 'claude\u0000agent-created', state: 'waiting' },
  }

  it('carries what the daemon chose at launch through an offline re-register', async () => {
    // A hook arriving while the daemon is down rebuilds the row. The grid launch (key included), the
    // Codex profile, the bypass flag and the observed grid are not on the process or in the hook body
    // — they must come from the row being replaced, or this becomes the one write that strips them
    // and the next restart relaunches the agent on the wrong login.
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-carry-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-1.jsonl')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    chmodSync(dataDir, 0o755)
    writeFileSync(transcriptPath, '{}\n')
    const gridLaunch = { networkId: 'grid-abc', networkName: 'Team grid', baseUrl: 'https://grid.example/grid-abc/relay/v1', apiKey: 'gridkey-abc123' }
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([{
      schemaVersion: 2,
      active: true,
      launch: { state: 'starting' },
      agentId: 'agent-created',
      sessionId: '',
      boundAt: null,
      engine: 'claude',
      gateway: null,
      grid: { baseUrl: gridLaunch.baseUrl, model: null },
      gridLaunch,
      codexHome: null,
      bypassPermission: true,
      transcriptPath: null,
      projectDir: 'demo',
      cwd: '/tmp/demo',
      runtimes: [{ backend: 'tmux', paneId: '%7' }],
      primaryRuntimeKey: 'tmux\u0000%7',
      tmuxPane: '%7',
      source: null,
      title: null,
      model: null,
      cliVersion: null,
      processIdentity: { pid: 7001, executable: 'claude', startMarker: 'Mon Aug 10 10:00:01 2026' },
      registeredAt: 1,
      updatedAt: 1,
      lastHookAt: 1,
      lastTranscriptAt: 1,
      // When an app last opened it — every app's "last used" order reads this, so a hook that lands
      // while the daemon is down must not be the write that forgets it.
      lastOpenedAt: 1_790_000_000_000,
      ...CHOSEN,
    }]))

    await runHook({
      port: 9,
      tmuxPane: '%7',
      processEngine: 'claude',
      dataDir,
      claudeProjectsDir,
      input: { hook_event_name: 'SessionStart', session_id: 'session-1', transcript_path: transcriptPath, cwd: '/tmp/demo' },
    })

    const registry = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))
    expect(registry).toHaveLength(1)
    expect(registry[0]).toMatchObject({
      agentId: 'agent-created',
      sessionId: 'session-1',
      grid: { baseUrl: gridLaunch.baseUrl, model: null },
      gridLaunch,
      bypassPermission: true,
      lastOpenedAt: 1_790_000_000_000,
      ...CHOSEN,
    })
    expect(registry[0]).not.toHaveProperty('launch')

    // A row whose launch was a resume only: as the daemon has it, a hook ends that launch.
    const rows = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))
    rows[0] = { ...rows[0], resumeOnly: true, launch: { state: 'starting' } }
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify(rows))
    await runHook({
      port: 9, tmuxPane: '%7', processEngine: 'claude', dataDir, claudeProjectsDir,
      input: { hook_event_name: 'UserPromptSubmit', session_id: 'session-1', transcript_path: transcriptPath, cwd: '/tmp/demo', prompt: 'next' },
    })
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))[0]).toMatchObject({ resumeOnly: true, launch: { state: 'ready' }, ...CHOSEN })
  }, hookCase(2))

  it('reads every engine the daemon can write a row for: its list is the daemon\'s', () => {
    // The hook cannot import the daemon's list (it runs without the adapter's modules), so it keeps a copy,
    // and a copy drifts: `terminal` was missing from it, and one terminal tile made the hook read the whole
    // registry as damaged and register nothing while the daemon was down.
    const source = readFileSync(HOOK, 'utf8')
    const literal = /const REGISTRY_ENGINES = new Set\(\[([^\]]*)\]\)/.exec(source)?.[1]
    expect(literal, 'REGISTRY_ENGINES in hook/notify.mjs').toBeDefined()
    const listed = [...literal!.matchAll(/'([^']+)'/g)].map((match) => match[1])
    expect([...listed].sort()).toEqual([...ENGINES].sort())
    expect(new Set(listed).size).toBe(listed.length)
  })

  it('names every engine in a sentence as the daemon does', () => {
    // The hook keeps its own copy of engineName (it runs without the adapter's modules), as with REGISTRY_ENGINES.
    const literal = /const ENGINE_NAMES = (\{[^}]*\})/.exec(readFileSync(HOOK, 'utf8'))?.[1]
    expect(literal, 'ENGINE_NAMES in hook/notify.mjs').toBeDefined()
    expect(runInNewContext(`(${literal})`)).toEqual(Object.fromEntries(ENGINES.map((engine) => [engine, engineName(engine)])))
  })

  it('answers only engines the daemon names, so a held line never says "undefined"', () => {
    // The held line reads ENGINE_NAMES[engine] with no fallback: an engine argEngine() answered outside ENGINES would
    // print "undefined admission is held" to a 429 from whatever holds the port.
    const body = /function argEngine\(\) \{([^}]*)\}/.exec(readFileSync(HOOK, 'utf8'))?.[1]
    expect(body, 'argEngine in hook/notify.mjs').toBeDefined()
    const answered = [...body!.matchAll(/'([a-z]+)'/g)].map((match) => match[1])
    expect(answered).toContain('claude')
    expect(answered.filter((engine) => !(ENGINES as readonly string[]).includes(engine!))).toEqual([])
  })

  it('registers an agent offline beside a terminal tile, and leaves the tile as it was', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-terminal-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-new.jsonl')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    chmodSync(dataDir, 0o755)
    writeFileSync(transcriptPath, '{}\n')
    // A terminal tile as the daemon saves one: no conversation and, until a scan sees its shell, no process.
    const tile = {
      schemaVersion: 2, active: true, defaultName: 'Terminal', agentId: 'agent-terminal', sessionId: '', boundAt: null,
      engine: 'terminal', terminalHost: true, gateway: null, grid: null, codexHome: null, transcriptPath: null,
      projectDir: 'demo', cwd: '/tmp/demo', runtimes: [{ backend: 'tmux', paneId: '%3' }], primaryRuntimeKey: 'tmux\u0000%3',
      tmuxPane: '%3', source: null, title: null, model: null, cliVersion: null, processIdentity: null,
      registeredAt: 1, touchedAt: 1, lastHookAt: 0, lastTranscriptAt: 1,
    }
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([tile]))

    await runHook({
      port: 9, tmuxPane: '%7', processEngine: 'claude', dataDir, claudeProjectsDir,
      input: { hook_event_name: 'SessionStart', session_id: 'session-new', transcript_path: transcriptPath, cwd: '/tmp/demo', source: 'startup' },
    })

    const rows = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))
    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual(tile)
    expect(rows[1]).toMatchObject({ engine: 'claude', sessionId: 'session-new', tmuxPane: '%7', processIdentity: { pid: 7001 } })
  })

  it('names a daemon\'s panes as the daemon does', () => {
    const source = readFileSync(HOOK, 'utf8')
    expect(/const HARNESS_OWNER_OPTION = '([^']+)'/.exec(source)?.[1]).toBe(HARNESS_OWNER_OPTION)
    expect(source).toContain(`#{pane_pid}:#{${ENGINE_EXIT_PANE_OPTION}}|#{session_name}|`)
    expect(/const HARNESS_SESSION_PREFIX = '([^']+)'/.exec(source)?.[1]).toBe(HARNESS_SESSION_PREFIX)
    // The tag in a pane's start command, before tmux 3.0, read with the format the daemon reads it with.
    const prefix = /const OWNER_COMMAND_PREFIX = '([^']+)'/.exec(source)?.[1]
    expect(`${ownerCommand('0123456789abcdef', ['zsh']).slice(0, 2).join(' ')} zsh`.startsWith(`${prefix}0123456789abcdef`)).toBe(true)
    const format = `#{?#{m:${prefix}*,#{pane_start_command}},#{=${prefix!.length + 16}:pane_start_command},`
      + `#{?#{m:${HARNESS_SESSION_PREFIX}*,#{session_name}},#{${HARNESS_OWNER_OPTION}},}}`
    expect(format).toBe(paneOwnerFormat(false))
    // And the hook's own, read out of its source, are the daemon's: the old tmux one with the session check,
    // and from 3.0 the pane's own option.
    expect(source).toContain('#{?#{m:${HARNESS_SESSION_PREFIX}*,#{session_name}},#{${HARNESS_OWNER_OPTION}},}}')
    expect(source).toContain('const PANE_OWNER_FORMAT = `#{${HARNESS_OWNER_OPTION}}`')
    expect(paneOwnerFormat(true)).toBe(`#{${HARNESS_OWNER_OPTION}}`)
  })

  it('registers offline only a pane its daemon takes for an agent: never a session opened by hand or another daemon\'s', async () => {
    // With the daemon up, the hook of an engine in such a pane is turned away (discovery reads only the
    // daemon's own panes). Offline, the hook wrote a row for it anyway, and the daemon came back with an
    // agent it would never have made, offline for good.
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-owned-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    const register = async (name: string, pane: { paneSession: string; paneOwner?: string }, rows?: unknown[]) => {
      const dataDir = join(dir, name)
      mkdirSync(dataDir, { recursive: true, mode: 0o700 })
      if (rows) writeFileSync(join(dataDir, 'registry.json'), JSON.stringify(rows), { mode: 0o600 })
      const transcriptPath = join(claudeProjectsDir, 'demo', `${name}.jsonl`)
      writeFileSync(transcriptPath, '{}\n')
      await runHook({
        port: 9, tmuxPane: '%7', processEngine: 'claude', dataDir, claudeProjectsDir, ...pane,
        input: { hook_event_name: 'SessionStart', session_id: name, transcript_path: transcriptPath, cwd: '/tmp/demo', source: 'startup' },
      })
      try { return (JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8')) as Array<{ sessionId: string }>).map((row) => row.sessionId) } catch { return null }
    }
    expect(await register('by-hand', { paneSession: 'mine' })).toBeNull()
    expect(await register('another-daemon', { paneSession: 'harness-claude-1790000000000', paneOwner: 'abcdef0123456789' })).toBeNull()
    // Its own pane, wherever the person moved it, and an untagged one in a session Harness named.
    expect(await register('moved', { paneSession: 'mine', paneOwner: harnessPaneOwner(join(dir, 'moved')) })).toEqual(['moved'])
    expect(await register('untagged', { paneSession: 'harness-claude-1790000000000' })).toEqual(['untagged'])
    // Before tmux 3.0 the tag rides in the pane's start command, cut to its prefix and the tag.
    const startCommand = (dataDir: string) => ownerCommand(harnessPaneOwner(dataDir), []).join(' ')
    expect(await register('old-tmux', { paneSession: 'mine', paneOwner: startCommand(join(dir, 'old-tmux')) })).toEqual(['old-tmux'])
    expect(await register('old-tmux-other', { paneSession: 'harness-claude-1790000000000', paneOwner: startCommand(join(dir, 'elsewhere')) })).toBeNull()
    // A session an older build named, only while the registry holds an agent on that pane.
    expect(await register('legacy-new', { paneSession: 'claude-1790000000000' })).toBeNull()
    const held = {
      schemaVersion: 2, active: true, agentId: 'agent-legacy', sessionId: 'before', boundAt: 1, engine: 'claude',
      gateway: null, grid: null, codexHome: null, transcriptPath: null, projectDir: 'demo', cwd: '/tmp/demo',
      runtimes: [{ backend: 'tmux', paneId: '%7' }], primaryRuntimeKey: 'tmux\u0000%7', tmuxPane: '%7',
      source: null, title: null, model: null, cliVersion: null,
      processIdentity: { pid: 7001, executable: 'claude', startMarker: 'Mon Aug 10 10:00:01 2026' },
      registeredAt: 1, touchedAt: 1, lastHookAt: 1, lastTranscriptAt: 1,
    }
    expect(await register('legacy-held', { paneSession: 'claude-1790000000000' }, [held])).toEqual(['legacy-held'])
  }, hookCase(8))

  it('takes an engine typed into a terminal tile for that tile, as the daemon does', async () => {
    // The daemon adopts the tile (registry.adoptEngine): the same agent and name, now the engine's, and a
    // terminal again when the engine exits. The hook dropped the tile's row for a new agent instead.
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-terminal-adopt-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-typed.jsonl')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    chmodSync(dataDir, 0o755)
    writeFileSync(transcriptPath, '{}\n')
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([{
      schemaVersion: 2, active: true, defaultName: 'Terminal 10-5 9:41', agentId: 'agent-terminal', sessionId: '', boundAt: null,
      engine: 'terminal', gateway: null, grid: null, codexHome: null, transcriptPath: null,
      projectDir: 'demo', cwd: '/tmp/demo', runtimes: [{ backend: 'tmux', paneId: '%7' }], primaryRuntimeKey: 'tmux\u0000%7',
      tmuxPane: '%7', source: null, title: null, model: null, cliVersion: null,
      processIdentity: { pid: 7000, executable: 'zsh', startMarker: 'Mon Aug 10 10:00:00 2026' },
      registeredAt: 1, touchedAt: 1, lastHookAt: 0, lastTranscriptAt: 1,
    }]))

    await runHook({
      port: 9, tmuxPane: '%7', processEngine: 'claude', dataDir, claudeProjectsDir,
      input: { hook_event_name: 'SessionStart', session_id: 'session-typed', transcript_path: transcriptPath, cwd: '/tmp/demo', source: 'startup' },
    })

    const rows = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      agentId: 'agent-terminal', defaultName: 'Terminal 10-5 9:41', engine: 'claude', terminalHost: true,
      sessionId: 'session-typed', tmuxPane: '%7', processIdentity: { pid: 7001 },
    })
  })

  it('keeps everything else the daemon kept on the row through an offline re-register, a new conversation included', async () => {
    // The hook rebuilt the row from the fields it named, and the daemon, back, loaded that as its own:
    // the agent came back under another name and relaunched out of the mode it was made in, its harness,
    // named agent and close plan gone (e2e/hookclient.e2e.ts, the daemon down while a conversation began).
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-kept-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    chmodSync(dataDir, 0o755)
    const transcript = (sessionId: string) => {
      const path = join(claudeProjectsDir, 'demo', `${sessionId}.jsonl`)
      writeFileSync(path, '{}\n')
      return path
    }
    const kept = {
      defaultName: 'release notes',
      permissionMode: 'plan',
      dsh: 'acme/reviewer',
      dshRuntime: 'harness-runtime-1',
      agent: 'reviewer',
      terminalHost: true,
      resumeOnly: true,
      subscriptionModel: 'claude-opus-5-5',
      gridWebSearch: 'on',
      closePlan: { id: 'close-1', requestedAt: 1_790_000_000_000, identity: 'session-1', state: 'waiting' },
      forkedFrom: { agentId: 'agent-source', name: 'source', sessionId: 'session-0' },
    }
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([{
      schemaVersion: 2, active: true, launch: { state: 'starting' }, agentId: 'agent-kept', sessionId: 'session-1', boundAt: 1,
      engine: 'claude', gateway: null, grid: null, codexHome: null, transcriptPath: transcript('session-1'), projectDir: 'demo',
      cwd: '/tmp/demo', runtimes: [{ backend: 'tmux', paneId: '%7' }], primaryRuntimeKey: 'tmux\u0000%7', tmuxPane: '%7',
      source: null, title: null, model: null, cliVersion: null,
      processIdentity: { pid: 7001, executable: 'claude', startMarker: 'Mon Aug 10 10:00:01 2026' },
      registeredAt: 1, touchedAt: 1, lastHookAt: 1, lastTranscriptAt: 1,
      ...kept,
    }]))

    for (const [event, sessionId, source] of [['UserPromptSubmit', 'session-1', undefined], ['SessionStart', 'session-2', 'clear']] as const) {
      await runHook({
        port: 9, tmuxPane: '%7', processEngine: 'claude', dataDir, claudeProjectsDir,
        input: { hook_event_name: event, session_id: sessionId, transcript_path: transcript(sessionId), cwd: '/tmp/demo', ...(source ? { source } : {}) },
      })
      const rows = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ agentId: 'agent-kept', sessionId, ...kept })
      // A hook means the engine is up, whatever the launch was: over, as `register()` has it, which on a
      // row that may only be resumed reads `ready`.
      expect(rows[0].launch).toEqual({ state: 'ready' })
      expect(rows[0].touchedAt).toBeGreaterThan(1)
    }
  }, hookCase(2))

  /** The agents the daemon has once it loads the file a hook wrote, each with its conversation: a file it refuses leaves none. */
  const loaded = async (dataDir: string) => {
    vi.stubEnv('ADAPTER_DATA_DIR', dataDir)
    vi.stubEnv('CLAUDE_PROJECTS_DIR', join(dirname(dataDir), 'claude-projects'))
    vi.resetModules()
    onTestFinished(() => { vi.unstubAllEnvs(); vi.resetModules() })
    const { registry } = await import('./lib/registry.js')
    registry.load()
    return registry.list().map((one) => [one.agentId, one.sessionId]).sort()
  }

  // A conversation an agent took over from outside Harness (`externalResume`), resumed in another pane with the daemon down.
  it.each([
    ['runs', { active: true, launch: { state: 'ready' } }, true],
    ['stopped', { active: false, launch: { state: 'ready' } }, false],
    ['is held', { active: false, launch: { state: 'held', service: 'native', detail: 'Starting again.' } }, false],
  ] as const)('the conversation of an agent that took it over and %s, resumed offline in another pane, is the other\'s alone', async (_what, fields, stays) => {
    const { dataDir, registry, hook, had } = await taken({ sessionId: 'session-1', resumeOnly: true, ...fields }, { sessionId: 'session-1' })
    await hook()
    const rows = JSON.parse(readFileSync(registry, 'utf8')) as Array<Record<string, unknown>>
    const here = rows.find((one) => one.tmuxPane === '%7')!
    expect(here).toMatchObject({ sessionId: 'session-1', processIdentity: { pid: 7001 } })
    expect(await loaded(dataDir)).toEqual([[here.agentId, 'session-1'], ...(stays ? [[had, '']] : [])].sort())
    expect(rows.filter((one) => one !== here)).toEqual(stays ? [expect.objectContaining({ agentId: had, sessionId: '', transcriptPath: null })] : [])
    for (const field of ['externalResume', 'resumeOnly']) for (const row of rows) expect(row).not.toHaveProperty(field)
  }, hookCase(1))

  it('a conversation an agent took over under another of its ids, resumed offline in another pane, writes nothing', async () => {
    const { registry, hook } = await taken({ sessionId: 'session-0' }, { sessionId: 'session-0', aliases: ['session-1'] })
    const text = readFileSync(registry, 'utf8')
    await hook()
    expect(readFileSync(registry, 'utf8')).toBe(text)
  }, hookCase(1))

  /** An agent in %8 that took a conversation over ([session]), and an engine that comes up offline in %7 on `session-1`. */
  async function taken(fields: Record<string, unknown>, session: { sessionId: string; aliases?: string[] }) {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-taken-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects'), dataDir = join(dir, 'data'), registry = join(dataDir, 'registry.json')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-1.jsonl'), had = 'agent-had'
    mkdirSync(dirname(transcriptPath), { recursive: true })
    mkdirSync(dataDir, { mode: 0o700 })
    writeFileSync(transcriptPath, '{}\n')
    const row = {
      schemaVersion: 2, active: true, agentId: had, boundAt: 1, engine: 'claude', gateway: null, grid: null, codexHome: null, transcriptPath,
      projectDir: 'demo', cwd: '/tmp/demo', runtimes: [{ backend: 'tmux', paneId: '%8' }], primaryRuntimeKey: 'tmux\u0000%8', tmuxPane: '%8',
      source: null, title: null, model: null, cliVersion: null, processIdentity: null, registeredAt: 1, touchedAt: 1, lastHookAt: 1, lastTranscriptAt: 1,
      externalResume: { token: '11111111-2222-4333-8444-555555555555', request: { engine: 'claude', sessionId: session.sessionId }, takeOver: null, phase: 'admitted',
        session: { engine: 'claude', cwd: '/tmp/demo', origin: 'terminal', title: '', mtime: 1, transcriptPath, ...session } },
      ...fields,
    }
    writeLegacyStateFile(registry, JSON.stringify([row]))
    expect((await loaded(dataDir)).map(([agentId]) => agentId)).toEqual([had])
    writeLegacyStateFile(registry, JSON.stringify([row]))
    return { dataDir, registry, had, hook: () => runHook({
      port: 9, tmuxPane: '%7', processEngine: 'claude', dataDir, claudeProjectsDir,
      input: { hook_event_name: 'SessionStart', source: 'resume', session_id: 'session-1', transcript_path: transcriptPath, cwd: '/tmp/demo' },
    }) }
  }

  // The daemon stopped as the pane's engine was still coming up: its row names no process, and it is that agent's engine all the same.
  it.each<[string, Record<string, unknown>, boolean, string?]>([
    ['an agent still starting is that agent\'s', { creationId: 'creation-1', launch: { state: 'starting', nativeToken: '11111111-2222-4333-8444-555555555555' } }, true],
    ['an agent restarting in its home is that agent\'s', { launch: { state: 'ready' }, awaitsEngine: '4242:1766000000' }, true],
    ['one of another engine still starting is a new agent\'s', { engine: 'codex', launch: { state: 'starting' } }, false],
    // The engine it waited for has ended: this one is the person's, in the shell that is left, and the conversation isn't.
    ['one restarting whose engine came up and ended is a new agent\'s', { sessionId: 'session-0', launch: { state: 'ready' }, awaitsEngine: true }, false, '0'],
    ['one opened again whose engine came up and ended is a new agent\'s', { sessionId: 'session-0', launch: { state: 'starting' } }, false, '1'],
    ['one restarting on its own conversation, an exit on its pane, is that agent\'s', { sessionId: 'session-1', launch: { state: 'ready' }, awaitsEngine: true }, true, '0'],
    ['a first start whose engine came up and ended is that agent\'s', { launch: { state: 'starting' } }, true, '1'],
    ['one whose start was given up on is that agent\'s', { active: false, launch: { state: 'failed', error: 'START_TIMEOUT' } }, true],
    ['one whose start is held is that agent\'s', { active: false, launch: { state: 'held', service: 'search', detail: 'not here yet' } }, true],
    ['one that stopped is a new agent\'s', { active: false, sessionId: 'session-0', launch: { state: 'ready' }, processIdentity: { pid: 6001, executable: 'claude', startMarker: 'Mon Aug 10 09:00:01 2026' } }, false],
    ['one that waits for no engine is a new agent\'s', { launch: { state: 'ready' } }, false],
    ['one still starting whose own process is gone is a new agent\'s', { launch: { state: 'starting' }, processIdentity: { pid: 6001, executable: 'claude', startMarker: 'Mon Aug 10 09:00:01 2026' } }, false],
  ])('an engine that comes up offline in the pane of %s', async (_what, fields, kept, paneEngineExit) => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-starting-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects'), dataDir = join(dir, 'data'), registry = join(dataDir, 'registry.json')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-1.jsonl')
    mkdirSync(dirname(transcriptPath), { recursive: true })
    mkdirSync(dataDir, { mode: 0o700 })
    writeFileSync(transcriptPath, '{}\n')
    const chosen = { defaultName: 'release notes', permissionMode: 'plan', dsh: 'acme/reviewer', dshRuntime: 'harness-runtime-1', firstTask: 'the first task' }
    const row = (agentId: string, paneId: string, over: Record<string, unknown>) => ({
      schemaVersion: 2, active: true, agentId, sessionId: '', boundAt: null, engine: 'claude', gateway: null, grid: null, codexHome: null,
      transcriptPath: null, projectDir: 'demo', cwd: '/tmp/demo', runtimes: [{ backend: 'tmux', paneId }], primaryRuntimeKey: `tmux\u0000${paneId}`,
      tmuxPane: paneId, source: null, title: null, model: null, cliVersion: null, processIdentity: null,
      registeredAt: 1, touchedAt: 1, lastHookAt: 1, lastTranscriptAt: 1, ...chosen, ...over,
    })
    // Beside one in the next pane whose start failed, as the daemon leaves such a row: no longer active, its pane still named.
    const other = row('agent-other', '%8', { active: false, launch: { state: 'failed', error: 'START_TIMEOUT' } })
    const here = row('agent-here', '%7', fields)
    const { strictPersistedRow } = await import('./lib/registry.js')
    expect([other, here].map((one) => strictPersistedRow(one)?.agentId)).toEqual(['agent-other', 'agent-here'])
    writeLegacyStateFile(registry, JSON.stringify([other, here]))
    await runHook({
      port: 9, tmuxPane: '%7', processEngine: 'claude', paneEngineExit, dataDir, claudeProjectsDir,
      input: { hook_event_name: 'SessionStart', source: 'startup', session_id: 'session-1', transcript_path: transcriptPath, cwd: '/tmp/demo' },
    })
    const rows = JSON.parse(readFileSync(registry, 'utf8')) as Array<Record<string, unknown>>
    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual(other)
    expect(rows[1]).toMatchObject({ engine: 'claude', sessionId: 'session-1', tmuxPane: '%7', processIdentity: { pid: 7001 }, ...(kept ? { agentId: 'agent-here', ...chosen } : {}) })
    if (!kept) {
      expect(rows[1].agentId).not.toBe('agent-here')
      for (const field of Object.keys(chosen)) expect(rows[1]).not.toHaveProperty(field)
    }
    expect(rows[1]).not.toHaveProperty('launch')
    expect(rows[1]).not.toHaveProperty('creationId')
    expect(await loaded(dataDir)).toEqual([[rows[1].agentId, 'session-1'], ['agent-other', '']].sort())
  }, hookCase(1))

  // Another's conversation is on its way into the pane, and nothing binds it until the daemon lets it in (`externalResumePending`).
  it('an engine that comes up offline in the pane of an agent still to take over a conversation writes nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-taking-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects'), dataDir = join(dir, 'data'), registry = join(dataDir, 'registry.json')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-1.jsonl')
    mkdirSync(dirname(transcriptPath), { recursive: true })
    mkdirSync(dataDir, { mode: 0o700 })
    writeFileSync(transcriptPath, '{}\n')
    const row = {
      schemaVersion: 2, active: false, agentId: 'agent-taking', sessionId: '', boundAt: null, engine: 'claude', gateway: null, grid: null, codexHome: null,
      transcriptPath: null, projectDir: 'demo', cwd: '/tmp/demo', runtimes: [{ backend: 'tmux', paneId: '%7' }], primaryRuntimeKey: 'tmux\u0000%7',
      tmuxPane: '%7', source: null, title: null, model: null, cliVersion: null, processIdentity: null, launch: { state: 'held', service: 'search', detail: 'not here yet' },
      externalResume: { token: '11111111-2222-4333-8444-555555555555', request: { engine: 'claude', sessionId: '019f8dae-e5f4-7c11-90d1-600854063b2c' }, takeOver: null, phase: 'waiting' },
      registeredAt: 1, touchedAt: 1, lastHookAt: 1, lastTranscriptAt: 1,
    }
    const { strictPersistedRow } = await import('./lib/registry.js')
    expect(strictPersistedRow(row)?.agentId).toBe('agent-taking')
    const text = JSON.stringify([row])
    writeLegacyStateFile(registry, text)
    await runHook({
      port: 9, tmuxPane: '%7', processEngine: 'claude', dataDir, claudeProjectsDir,
      input: { hook_event_name: 'SessionStart', source: 'startup', session_id: 'session-1', transcript_path: transcriptPath, cwd: '/tmp/demo' },
    })
    expect(readFileSync(registry, 'utf8')).toBe(text)
  }, hookCase(1))

  it('an offline re-register of the session a row already holds keeps the row\'s folder', async () => {
    // Claude's UserPromptSubmit carries the tracked shell directory — wherever the agent last
    // `cd`'d — and a daemon-down rebuild must not move the row there any more than the daemon does.
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-cwd-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-1.jsonl')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    chmodSync(dataDir, 0o755)
    writeFileSync(transcriptPath, '{}\n')
    const row = {
      schemaVersion: 2, active: true, agentId: 'agent-bound', sessionId: 'session-1', boundAt: 1, engine: 'claude',
      gateway: null, grid: null, codexHome: null, transcriptPath, projectDir: 'demo', cwd: '/tmp/demo',
      runtimes: [{ backend: 'tmux', paneId: '%7' }], primaryRuntimeKey: 'tmux\u0000%7', tmuxPane: '%7',
      source: null, title: null, model: null, cliVersion: null,
      processIdentity: { pid: 7001, executable: 'claude', startMarker: 'Mon Aug 10 10:00:01 2026' },
      registeredAt: 1, updatedAt: 1, lastHookAt: 1, lastTranscriptAt: 1,
    }
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([row]))

    await runHook({
      port: 9, tmuxPane: '%7', processEngine: 'claude', dataDir, claudeProjectsDir,
      input: { hook_event_name: 'UserPromptSubmit', session_id: 'session-1', transcript_path: transcriptPath, cwd: '/tmp/demo/cli' },
    })
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))[0]).toMatchObject({ agentId: 'agent-bound', sessionId: 'session-1', cwd: '/tmp/demo' })

    // A rotation is a new session and takes the folder it reports.
    const rotated = join(claudeProjectsDir, 'demo', 'session-2.jsonl')
    writeFileSync(rotated, '{}\n')
    await runHook({
      port: 9, tmuxPane: '%7', processEngine: 'claude', dataDir, claudeProjectsDir,
      input: { hook_event_name: 'SessionStart', session_id: 'session-2', transcript_path: rotated, cwd: '/tmp/demo/cli' },
    })
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))[0]).toMatchObject({ agentId: 'agent-bound', sessionId: 'session-2', cwd: '/tmp/demo/cli' })
  }, hookCase(2))

  it('drops stale registry entries when boot marker predates this boot', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-reboot-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'fresh.jsonl')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    chmodSync(dataDir, 0o755)
    writeFileSync(transcriptPath, '{}\n')
    writeLegacyStateFile(join(dataDir, 'registry-boot'), '1')
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([{ sessionId: 'stale', tmuxPane: '%1' }]))

    await runHook({
      port: 9,
      tmuxPane: '%12',
      processEngine: 'claude',
      dataDir,
      claudeProjectsDir,
      input: {
        hook_event_name: 'SessionStart',
        session_id: 'fresh',
        transcript_path: transcriptPath,
      },
    })

    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))).toMatchObject([
      { sessionId: 'fresh', tmuxPane: '%12' },
    ])
  })

  it('does not take a step of the wall clock for a reboot, and keeps every other agent', async () => {
    // A boot named by the moment it began moved with the clock, and a hook that fell back to the
    // registry hours after a laptop slept, or after an NTP step, took it for a reboot and wrote a
    // registry of its one agent (round 29).
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-clock-'))
    tmpDirs.push(dir)
    const claudeProjectsDir = join(dir, 'claude-projects')
    const dataDir = join(dir, 'data')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    mkdirSync(dataDir, { recursive: true })
    chmodSync(dataDir, 0o755)
    const otherTranscript = join(claudeProjectsDir, 'demo', 'other.jsonl')
    writeFileSync(otherTranscript, '{}\n')
    writeLegacyStateFile(join(dataDir, 'registry.json'), JSON.stringify([{
      schemaVersion: 2, active: true, agentId: 'agent-other', sessionId: 'other', boundAt: 1, engine: 'claude',
      gateway: null, grid: null, codexHome: null, transcriptPath: otherTranscript, projectDir: 'demo', cwd: '/tmp/demo',
      runtimes: [{ backend: 'tmux', paneId: '%1' }], primaryRuntimeKey: 'tmux\u0000%1', tmuxPane: '%1',
      source: null, title: null, model: null, cliVersion: null,
      processIdentity: { pid: 5001, executable: 'claude', startMarker: 'Mon Aug 10 09:00:00 2026' },
      registeredAt: 1, updatedAt: 1, lastHookAt: 1, lastTranscriptAt: 1,
    }]))
    const register = (sessionId: string, env?: Record<string, string>) => {
      const transcriptPath = join(claudeProjectsDir, 'demo', `${sessionId}.jsonl`)
      writeFileSync(transcriptPath, '{}\n')
      return runHook({
        port: 9, tmuxPane: '%12', processEngine: 'claude', dataDir, claudeProjectsDir, env,
        input: { hook_event_name: 'SessionStart', session_id: sessionId, transcript_path: transcriptPath },
      })
    }
    // This boot's mark is written by the first offline write; then the clock moves three hours on, in
    // the hook as in the engine that runs it.
    await register('before')
    expect(statSync(join(dataDir, 'registry-boot')).isFile()).toBe(true)
    const shift = join(dir, 'shift')
    writeFileSync(shift, String(3 * 3_600_000))
    await register('after', { NODE_OPTIONS: `--import ${CLOCK_SHIFT}`, E2E_CLOCK_SHIFT_FILE: shift })
    const rows = JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8')) as Array<{ sessionId: string }>
    expect(rows.map((row) => row.sessionId).sort()).toEqual(['after', 'other'])
  }, hookCase(2))
})

// A core that stopped in the middle of a restart into another home left the row with no process and that home pending on
// its launch (registry.beginHomeRestart). With the daemon down the engine's hook settles it, by the registry's own rule.
describe('hook notify, a row with a home pending', () => {
  type Engine = 'claude' | 'codex'
  const ID = '019f8dae-e5f4-7c11-90d1-600854063b2c'
  const homeOf = { claude: 'claudeHome', codex: 'codexHome' } as const

  function world(engine: Engine) {
    // Short enough for the daemon's socket beside its data.
    const dir = realpathSync(shortHome())
    const dataDir = join(dir, 'data'), registry = join(dataDir, 'registry.json')
    mkdirSync(dataDir, { mode: 0o700 })
    const home = (name: string) => join(dir, name)
    /** The conversation's transcript in [from], written there. */
    const transcript = (from: string, id = ID): string => {
      const path = engine === 'claude' ? join(from, 'projects', 'demo', `${id}.jsonl`)
        : join(from, 'sessions', '2026', '12', '18', `rollout-2026-12-18T10-00-00-${id}.jsonl`)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, engine === 'claude' ? '{}\n' : `${JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/tmp/demo', source: 'cli' } })}\n`)
      return path
    }
    /** A link in [from] to [to]'s sessions, or to the part of them at [below]. */
    const share = (from: string, to: string, ...below: string[]) => {
      const folder = join(engine === 'claude' ? 'projects' : 'sessions', ...below)
      mkdirSync(dirname(join(from, folder)), { recursive: true }); mkdirSync(join(to, folder), { recursive: true })
      symlinkSync(join(to, folder), join(from, folder))
    }
    const row = (fields: Record<string, unknown>) => ({
      schemaVersion: 2, active: true, agentId: 'agent-moved', sessionId: ID, boundAt: 1, engine, gateway: null, grid: null,
      codexHome: null, claudeHome: null, projectDir: 'demo', cwd: '/tmp/demo', runtimes: [{ backend: 'tmux', paneId: '%7' }],
      primaryRuntimeKey: 'tmux\u0000%7', tmuxPane: '%7', source: null, title: null, model: null, cliVersion: null,
      processIdentity: null, registeredAt: 1, updatedAt: 1, touchedAt: 1, lastHookAt: 1, lastTranscriptAt: 1, resumeOnly: true, ...fields,
    })
    const save = (fields: Record<string, unknown>): string => {
      const text = JSON.stringify([row(fields)])
      writeLegacyStateFile(registry, text)
      return text
    }
    /** A hook of the engine running in [from] (null: the machine's default, `default`), saying [path]. Claude Code's
     *  command names the default's projects in every home the daemon refreshed; Codex's names the home it is in. */
    const hook = (from: string | null, path: string, input: Record<string, unknown> = {}, opts: Partial<RunHookOpts> = {}) => runHook({
      port: 9, tmuxPane: '%7', processEngine: engine, engine, dataDir,
      claudeProjectsDir: join(home('default'), 'projects'), codexHome: from ?? home('default'),
      env: { CODEX_HOME: engine === 'codex' ? from ?? '' : '' },
      input: { hook_event_name: 'SessionStart', source: 'resume', session_id: ID, transcript_path: path, cwd: '/tmp/demo', ...input },
      ...opts,
    })
    const text = () => readFileSync(registry, 'utf8')
    return { dataDir, home, transcript, share, save, hook, text, rows: () => JSON.parse(text()) as Array<Record<string, unknown>> }
  }
  const launch = (home: string | null, transcriptPath: string) => ({
    state: 'starting', nativeToken: '11111111-2222-4333-8444-555555555555', home: { home, transcriptPath },
  })

  it.each(['claude', 'codex'] as const)('%s from the new home: the same agent, its home and path together', async (engine) => {
    const w = world(engine), next = w.home('b')
    const was = w.transcript(w.home('default')), now = w.transcript(next)
    // Adopted too, as a launch's Claude Code home is: still the home it names, not the machine's default.
    createHomeAdopter(join(w.dataDir, 'engine-homes.json')).adopt({ claude: [next], codex: [next] })
    w.save({ transcriptPath: was, launch: launch(next, now) })
    await w.hook(next, now)
    expect(w.rows()).toHaveLength(1)
    expect(w.rows()[0]).toMatchObject({ agentId: 'agent-moved', sessionId: ID, [homeOf[engine]]: next, transcriptPath: now,
      processIdentity: { pid: 7001 }, resumeOnly: true })
    expect(w.rows()[0].launch).toEqual({ state: 'ready' })
  }, hookCase(1))

  it.each(['claude', 'codex'] as const)('%s from the home it had: the pending one goes, and the row is as it was', async (engine) => {
    const w = world(engine), own = w.home('a'), next = w.home('b')
    const was = w.transcript(own), now = w.transcript(next)
    w.save({ [homeOf[engine]]: own, transcriptPath: was, launch: launch(next, now) })
    await w.hook(own, was)
    expect(w.rows()).toHaveLength(1)
    expect(w.rows()[0]).toMatchObject({ agentId: 'agent-moved', [homeOf[engine]]: own, transcriptPath: was, processIdentity: { pid: 7001 } })
    expect(w.rows()[0].launch).toEqual({ state: 'ready' })
  }, hookCase(1))

  it.each(['claude', 'codex'] as const)('%s back in the machine\'s default: no home', async (engine) => {
    const w = world(engine), own = w.home('b')
    const was = w.transcript(own), now = w.transcript(w.home('default'))
    w.save({ [homeOf[engine]]: own, transcriptPath: was, launch: launch(null, now) })
    await w.hook(null, now)
    expect(w.rows()).toHaveLength(1)
    expect(w.rows()[0]).toMatchObject({ agentId: 'agent-moved', [homeOf[engine]]: null, transcriptPath: now })
  }, hookCase(1))

  it.each(['claude', 'codex'] as const)('%s in a home that is neither: nothing changes', async (engine) => {
    const w = world(engine), other = w.home('c')
    const was = w.transcript(w.home('a')), now = w.transcript(w.home('b')), elsewhere = w.transcript(other)
    const named = w.save({ [homeOf[engine]]: w.home('a'), transcriptPath: was, launch: launch(w.home('b'), now) })
    await w.hook(other, elsewhere, {}, { claudeProjectsDir: join(other, 'projects') })
    expect(w.text()).toBe(named)
    // Nor is it the machine's default, which the daemon's own home and the adopted ones are.
    const own = w.save({ transcriptPath: w.transcript(w.home('default')), launch: launch(w.home('b'), now) })
    await w.hook(other, elsewhere)
    expect(w.text()).toBe(own)
  }, hookCase(2))

  it.each([['claude', 'journal'], ['codex', 'journal'], ['claude', 'first file'], ['codex', 'first file']] as const)(
    '%s in a home the person moved it to is in the machine\'s default, as the daemon\'s %s of adopted homes has it', async (engine, kept) => {
      const w = world(engine), moved = w.home('moved'), file = join(w.dataDir, 'engine-homes.json')
      const homes = { claude: [], codex: [], [engine]: [moved] }
      if (kept === 'journal') createHomeAdopter(file).adopt(homes)
      else writeFileSync(file, JSON.stringify(homes), { mode: 0o600 })
      const was = w.transcript(moved)
      w.save({ transcriptPath: was, launch: launch(w.home('b'), w.transcript(w.home('b'))) })
      await w.hook(moved, was)
      expect(w.rows()).toHaveLength(1)
      expect(w.rows()[0]).toMatchObject({ agentId: 'agent-moved', [homeOf[engine]]: null, transcriptPath: was })
      expect(w.rows()[0].launch).toEqual({ state: 'ready' })
    }, hookCase(1))

  it('a Codex hook whose own home is not the one its rollout is in changes nothing', async () => {
    const w = world('codex'), own = w.home('a'), next = w.home('b'), now = w.transcript(next)
    const before = w.save({ codexHome: own, transcriptPath: w.transcript(own), launch: launch(next, now) })
    await w.hook(next, now, {}, { env: { CODEX_HOME: own } })
    expect(w.text()).toBe(before)
  }, hookCase(1))

  // Codex names a rollout by its home's real path, while a row keeps the home as the person spelled it.
  it('a home spelled through a link is the folder it leads to, the new one and the one the row has', async () => {
    const w = world('codex'), own = w.home('a'), next = w.home('b')
    const was = w.transcript(own), now = w.transcript(next)
    const ownLink = w.home('link-a'), nextLink = w.home('link-b')
    symlinkSync(own, ownLink); symlinkSync(next, nextLink)
    const pending = { codexHome: ownLink, transcriptPath: was, launch: launch(nextLink, join(nextLink, now.slice(next.length + 1))) }
    w.save(pending)
    await w.hook(nextLink, now)
    expect(w.rows()).toHaveLength(1)
    expect(w.rows()[0]).toMatchObject({ agentId: 'agent-moved', codexHome: nextLink, transcriptPath: now })
    w.save(pending)
    await w.hook(ownLink, was)
    expect(w.rows()).toHaveLength(1)
    expect(w.rows()[0]).toMatchObject({ agentId: 'agent-moved', codexHome: ownLink, transcriptPath: was })
    expect(w.rows()[0].launch).toEqual({ state: 'ready' })
  }, hookCase(2))

  // Codex 0.175 names a resumed rollout by its real path: in an added account, whose `sessions` is a link to System
  // default's, that is System default's folder (a real run, 2026-12-22). The hook reads it under its own home (#5900).
  it('a Codex resumed in a home whose sessions are System default\'s, saying its rollout there: the row has it in its own home', async () => {
    const w = world('codex'), own = w.home('a'), next = w.home('b'), shared = w.home('default')
    w.share(own, shared); w.share(next, shared)
    const real = w.transcript(shared), below = real.slice(join(shared, 'sessions').length + 1)
    const was = join(own, 'sessions', below), now = join(next, 'sessions', below)
    w.save({ codexHome: own, transcriptPath: was, launch: launch(next, now) })
    await w.hook(next, real)
    expect(w.rows()).toHaveLength(1)
    expect(w.rows()[0]).toMatchObject({ agentId: 'agent-moved', codexHome: next, transcriptPath: now })
    expect(w.rows()[0].launch).toEqual({ state: 'ready' })
    // And back: the home it came from, its own spelling again.
    w.save({ codexHome: next, transcriptPath: now, launch: launch(own, was) })
    await w.hook(own, real)
    expect(w.rows()[0]).toMatchObject({ agentId: 'agent-moved', codexHome: own, transcriptPath: was })
    expect(w.rows()[0].launch).toEqual({ state: 'ready' })
  }, hookCase(2))

  it('a row whose process the daemon had found before it stopped is settled the same way', async () => {
    const w = world('claude'), next = w.home('b'), now = w.transcript(next)
    w.save({ transcriptPath: w.transcript(w.home('default')), launch: { ...launch(next, now), state: 'ready' },
      processIdentity: { pid: 7001, executable: 'claude', startMarker: 'Mon Aug 10 10:00:01 2026' } })
    await w.hook(next, now)
    expect(w.rows()[0]).toMatchObject({ agentId: 'agent-moved', claudeHome: next, transcriptPath: now })
    expect(w.rows()[0].launch).toEqual({ state: 'ready' })
  }, hookCase(1))

  // An engine typed into the shell another left runs with that one's exit still on the pane.
  it.each([['claude', 'its own'], ['claude', 'a new'], ['codex', 'its own'], ['codex', 'a new']] as const)('%s on %s conversation, an exit on its pane: the same agent', async (engine, on) => {
    const w = world(engine), next = w.home('b'), id = on === 'its own' ? ID : '019f8dae-e5f4-7c11-90d1-600854063b2e'
    const was = w.transcript(w.home('default')), now = w.transcript(next), said = w.transcript(w.home('default'), id)
    w.save({ transcriptPath: was, launch: launch(next, now) })
    await w.hook(null, said, { session_id: id, source: 'clear' }, { paneEngineExit: '0' })
    expect(w.rows()).toHaveLength(1)
    expect(w.rows()[0]).toMatchObject({ agentId: 'agent-moved', sessionId: id, transcriptPath: said, processIdentity: { pid: 7001 } })
  }, hookCase(1))

  it('a pending home no core wrote is a new agent as before', async () => {
    const w = world('claude'), was = w.transcript(w.home('default'))
    w.save({ transcriptPath: was, launch: launch('b', was) })
    await w.hook(null, was)
    expect(w.rows()).toHaveLength(1)
    expect(w.rows()[0].agentId).not.toBe('agent-moved')
  }, hookCase(1))

  // One table of facts for both who settle a pending home: the hook on its own with the daemon down, and the registry, by
  // the same hook, with it up.
  describe('is settled the same with the daemon down and with it up', () => {
    const OTHER = '019f8dae-e5f4-7c11-90d1-600854063b2e'
    type World = ReturnType<typeof world>
    /** The row's own home, the one pending, the one the engine runs in (null: the default, which Codex does not name),
     *  the conversation and the path its hook says; and where that leaves the row, `'pending'` when nothing changes, with
     *  the file it knows there when the path said is none. */
    interface Facts { own: string | null; to: string | null; from: string | null; id?: string; path: string; leaves: string | null; known?: string }
    /** [path] under a project, or a year, where nothing is. */
    const elsewhere = (path: string) => path.replace(/\/(demo|2026)\//, '/elsewhere/')
    const engines = ['claude', 'codex'] as const
    const both = (what: string, facts: (w: World) => Facts) => engines.map((engine) => [what, engine, facts] as const)

    /** What a hook settles of each row. */
    const settled = (engine: Engine, rows: Array<Record<string, unknown>>) => rows.map((row) => ({ agentId: row.agentId, sessionId: row.sessionId,
      home: row[homeOf[engine]] ?? null, transcriptPath: row.transcriptPath, pending: (row.launch as { home?: unknown } | undefined)?.home ?? null }))

    /** The same hook to a daemon that is up: it finds the engine by its pane first, as discovery does. */
    async function up(w: World, engine: Engine, { from, path, id = ID }: Facts) {
      vi.stubEnv('ADAPTER_DATA_DIR', w.dataDir)
      vi.stubEnv('CLAUDE_PROJECTS_DIR', join(w.home('default'), 'projects')); vi.stubEnv('CODEX_HOME', w.home('default'))
      vi.resetModules()
      onTestFinished(() => { vi.unstubAllEnvs(); vi.resetModules() })
      const { registry } = await import('./lib/registry.js'), { startHookServer } = await import('./hookServer.js')
      registry.load()
      await registry.openProcessAgent({ engine, tmuxPane: '%7', cwd: '/tmp/demo',
        processIdentity: { pid: 7001, executable: engine, startMarker: 'Mon Aug 10 10:00:01 2026' } })
      const bound = vi.fn(), held = vi.fn(), log = vi.spyOn(console, 'log')
      onTestFinished(() => { log.mockRestore() })
      const port = 10, started = await startHookServer(0, { onRegistered: bound, onSessionEnd: () => {}, onAdmissionHeld: held },
        { socketPath: socketPathIn(w.dataDir, localSocketName(port)) })
      servers.push(started.server); pipeServers.push(() => started.localSocket!.close())
      await w.hook(from, path, { session_id: id }, { port })
      // The hook leaves before a slow daemon is done with it: bound, held or ignored, each is said.
      await vi.waitFor(() => expect(bound.mock.calls.length + held.mock.calls.length
        + log.mock.calls.filter(([line]) => /^\[hooks\] .* ignored/.test(String(line))).length).toBeGreaterThan(0), { timeout: 10_000 })
      await registry.flush()
      return settled(engine, w.rows())
    }

    it.each<readonly [string, Engine, (w: World) => Facts]>([
      ...both('from the new home', (w) => ({ own: w.home('a'), to: w.home('b'), from: w.home('b'), path: w.transcript(w.home('b')), leaves: w.home('b') })),
      ...both('from the home it had', (w) => ({ own: w.home('a'), to: w.home('b'), from: w.home('a'), path: w.transcript(w.home('a')), leaves: w.home('a') })),
      ...both('from a home that is neither', (w) => ({ own: w.home('a'), to: w.home('b'), from: w.home('c'), path: w.transcript(w.home('c')), leaves: 'pending' })),
      ...both('another conversation, from the new home', (w) => (
        { own: w.home('a'), to: w.home('b'), from: w.home('b'), id: OTHER, path: w.transcript(w.home('b'), OTHER), leaves: w.home('b') })),
      ...both('another conversation, from the home it had', (w) => (
        { own: null, to: w.home('b'), from: null, id: OTHER, path: w.transcript(w.home('default'), OTHER), leaves: null })),
      ...both('another conversation, from a home that is neither', (w) => (
        { own: w.home('a'), to: w.home('b'), from: w.home('c'), id: OTHER, path: w.transcript(w.home('c'), OTHER), leaves: 'pending' })),
      ...both('from the home it had, whose sessions the new home shares', (w) => {
        w.share(w.home('b'), w.home('a'))
        return { own: w.home('a'), to: w.home('b'), from: w.home('a'), path: w.transcript(w.home('a')), leaves: w.home('a') }
      }),
      ...both('from the default it had, whose sessions the new home shares', (w) => {
        w.share(w.home('b'), w.home('default'))
        return { own: null, to: w.home('b'), from: null, path: w.transcript(w.home('default')), leaves: null }
      }),
      ...both('from the new home, which shares the sessions of the home it had', (w) => {
        w.share(w.home('b'), w.home('a'))
        return { own: w.home('a'), to: w.home('b'), from: w.home('b'), path: w.transcript(w.home('b')), leaves: w.home('b') }
      }),
      // As Codex names it, by the home's real path.
      ...both('from the home it had, named through a link, whose sessions the new home shares', (w) => {
        w.share(w.home('b'), w.home('a')); symlinkSync(w.home('a'), w.home('link-a'))
        return { own: w.home('link-a'), to: w.home('b'), from: w.home('link-a'), path: w.transcript(w.home('a')), leaves: w.home('link-a') }
      }),
      ['from the home it had, where one project is the new home\'s', 'claude', (w) => {
        w.share(w.home('a'), w.home('b'), 'demo')
        return { own: w.home('a'), to: w.home('b'), from: w.home('a'), path: w.transcript(w.home('a')), leaves: w.home('a') }
      }],
      // A Codex home's sessions are its own: one whose year is another home's proves neither.
      ['from the new home, where one year is the home\'s it had', 'codex', (w) => {
        w.share(w.home('b'), w.home('a'), '2026')
        return { own: w.home('a'), to: w.home('b'), from: w.home('b'), path: w.transcript(w.home('b')), leaves: 'pending' }
      }],
      // Claude Code resumed from another folder says a path it never writes, under the project it stands in: it goes on in
      // the file its row knows in that home.
      ['from the new home, with a transcript that is not there', 'claude', (w) => {
        const known = w.transcript(w.home('b'))
        return { own: w.home('a'), to: w.home('b'), from: w.home('b'), path: elsewhere(known), leaves: w.home('b'), known }
      }],
      ['from the home it had, with a transcript that is not there', 'claude', (w) => {
        const known = w.transcript(w.home('a'))
        return { own: w.home('a'), to: w.home('b'), from: w.home('a'), path: elsewhere(known), leaves: w.home('a'), known }
      }],
      ['from the default it had, with a transcript that is not there', 'claude', (w) => {
        const known = w.transcript(w.home('default'))
        return { own: null, to: w.home('b'), from: null, path: elsewhere(known), leaves: null, known }
      }],
      ['another conversation, with a transcript that is not there', 'claude', (w) => (
        { own: w.home('a'), to: w.home('b'), from: w.home('b'), id: OTHER, path: elsewhere(w.transcript(w.home('b'), OTHER)), leaves: 'pending' })],
      ['from a home that is neither, with a transcript that is not there', 'claude', (w) => (
        { own: w.home('a'), to: w.home('b'), from: w.home('c'), path: elsewhere(w.transcript(w.home('c'))), leaves: 'pending' })],
      // A Codex names the file it writes, so one that is not there yet is waited for.
      ['from the new home, with a transcript that is not there', 'codex', (w) => (
        { own: w.home('a'), to: w.home('b'), from: w.home('b'), path: elsewhere(w.transcript(w.home('b'))), leaves: 'pending' })],
      ['from the home it had, with a transcript that is not there', 'codex', (w) => (
        { own: w.home('a'), to: w.home('b'), from: w.home('a'), path: elsewhere(w.transcript(w.home('a'))), leaves: 'pending' })],
      // The daemon's own CODEX_HOME, moved by its environment alone: Codex names it as it does any home.
      ['from the default it had, which it names', 'codex', (w) => (
        { own: null, to: w.home('b'), from: w.home('default'), path: w.transcript(w.home('default')), leaves: null })],
      ['another conversation, from the default it had, which it names', 'codex', (w) => (
        { own: null, to: w.home('b'), from: w.home('default'), id: OTHER, path: w.transcript(w.home('default'), OTHER), leaves: null })],
      ['back in the default, which it names', 'codex', (w) => (
        { own: w.home('a'), to: null, from: w.home('default'), path: w.transcript(w.home('default')), leaves: null })],
      ['from the default it had, which it names and the new home is a link to', 'codex', (w) => {
        mkdirSync(w.home('default')); symlinkSync(w.home('default'), w.home('b'))
        return { own: null, to: w.home('b'), from: w.home('default'), path: w.transcript(w.home('default')), leaves: null }
      }],
      ['from a home that is neither, nor the default', 'codex', (w) => (
        { own: null, to: w.home('b'), from: w.home('c'), path: w.transcript(w.home('c')), leaves: 'pending' })],
    ])('%s: %s', async (_what, engine, facts) => {
      const w = world(engine), { own, to, ...said } = facts(w), id = said.id ?? ID
      const was = w.transcript(own ?? w.home('default')), pending = launch(to, w.transcript(to ?? w.home('default')))
      const save = () => w.save({ [homeOf[engine]]: own, transcriptPath: was, launch: pending })
      // Claude Code's homes are all ones the daemon knows.
      createHomeAdopter(join(w.dataDir, 'engine-homes.json')).adopt({ claude: [own, to].filter((home) => home !== null), codex: [] })
      save()
      await w.hook(said.from, said.path, { session_id: id })
      const down = settled(engine, w.rows())
      save()
      expect(await up(w, engine, { own, to, ...said })).toEqual(down)
      expect(down).toEqual([said.leaves === 'pending'
        ? { agentId: 'agent-moved', sessionId: ID, home: own, transcriptPath: was, pending: pending.home }
        : { agentId: 'agent-moved', sessionId: id, home: said.leaves, transcriptPath: said.known ?? said.path, pending: null }])
    }, hookCase(2))
  })

  it('a row with no pending home is written byte for byte as before', async () => {
    const w = world('claude'), path = w.transcript(w.home('default'))
    const found = { pid: 7001, executable: 'claude', startMarker: 'Mon Aug 10 10:00:01 2026' }
    w.save({ transcriptPath: path, launch: { state: 'starting' }, processIdentity: found })
    await w.hook(null, path)
    expect(w.text().replace(/("(?:boundAt|updatedAt|touchedAt|lastHookAt)": )\d{13}\b/g, '$10')).toBe(JSON.stringify([{
      schemaVersion: 2, active: true, agentId: 'agent-moved', sessionId: ID, boundAt: 0, engine: 'claude', gateway: null, grid: null,
      codexHome: null, claudeHome: null, projectDir: 'demo', cwd: '/tmp/demo', runtimes: [{ backend: 'tmux', paneId: '%7' }],
      primaryRuntimeKey: 'tmux\u0000%7', tmuxPane: '%7', source: 'resume', title: null, model: null, cliVersion: null,
      // On Linux the hook also keeps the process's start in ticks, read from /proc.
      processIdentity: { ...found, ...(process.platform === 'linux' ? { startTicks: 12345 } : {}) },
      registeredAt: 1, updatedAt: 0, touchedAt: 0, lastHookAt: 0, lastTranscriptAt: 1, resumeOnly: true,
      transcriptPath: path, launch: { state: 'ready' }, hermesHome: null,
    }], null, 2))
  }, hookCase(1))
})

describe('hook notify Grok lifecycle', () => {
  it('resolves updates.jsonl, registers lifecycle events, and uses only StopFailure as a close fallback', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-grok-'))
    tmpDirs.push(dir)
    const grokHome = join(dir, 'grok')
    const cwd = '/tmp/grok workspace'
    const sessionId = '8184b11d-175e-46cb-9cee-cf41cafe70d2'
    const transcript = join(grokHome, 'sessions', encodeURIComponent(cwd), sessionId, 'updates.jsonl')
    mkdirSync(join(transcript, '..'), { recursive: true })
    writeFileSync(transcript, '{}\n')
    const { port, requests } = await collect()

    await runHook({
      port, tmuxPane: '%44', engine: 'grok', grokHome,
      input: { hookEventName: 'session_start', sessionId, cwd, model: 'grok-4.5', cliVersion: '1.0.0' },
    })
    expect(requests).toEqual([{
      url: '/api/hook/session-start',
      body: expect.objectContaining({
        engine: 'grok', hookEvent: 'SessionStart', sessionId, transcriptPath: transcript,
        cwd, tmuxPane: '%44', model: 'grok-4.5', cliVersion: '1.0.0',
      }),
    }])

    requests.splice(0)
    await runHook({ port, tmuxPane: '%44', engine: 'grok', grokHome, input: { hookEventName: 'stop', sessionId, cwd } })
    expect(requests).toEqual([])
    await runHook({ port, tmuxPane: '%44', engine: 'grok', grokHome, input: { hookEventName: 'stop_failure', sessionId, cwd } })
    expect(requests).toEqual([{
      url: '/api/hook/turn-stop',
      body: {
        sessionId,
        transcriptPath: transcript,
        status: 'error',
        engine: 'grok',
        tmuxPane: '%44',
        runtimeHints: [{ backend: 'tmux', paneId: '%44' }],
        callerPid: expect.any(Number),
      },
    }])
  }, hookCase(3))

  it('writes an offline fallback registry entry under the trusted Grok root', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-grok-offline-'))
    tmpDirs.push(dir)
    const grokHome = join(dir, 'grok')
    const dataDir = join(dir, 'data')
    const cwd = '/tmp/grok-offline'
    const sessionId = '98ee3dac-175e-46cb-9cee-cf41cafe70d2'
    const transcript = join(grokHome, 'sessions', encodeURIComponent(cwd), sessionId, 'updates.jsonl')
    mkdirSync(join(transcript, '..'), { recursive: true })
    writeFileSync(transcript, '{}\n')

    await runHook({
      port: 9, tmuxPane: '%45', engine: 'grok', processEngine: 'grok',
      processExecutable: 'agent', processArgs: 'agent', grokHome, dataDir,
      input: { hookEventName: 'session_start', sessionId, cwd },
    })
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))).toMatchObject([{
      sessionId, engine: 'grok', transcriptPath: transcript, projectDir: 'grok-offline', cwd, tmuxPane: '%45',
    }])

    const rejectedDataDir = join(dir, 'cursor-owned-agent-data')
    await runHook({
      port: 9, tmuxPane: '%46', engine: 'grok', processEngine: 'cursor',
      processExecutable: 'agent', processArgs: 'agent', grokHome, dataDir: rejectedDataDir,
      input: { hookEventName: 'session_start', sessionId, cwd },
    })
    expect(() => readFileSync(join(rejectedDataDir, 'registry.json'), 'utf8')).toThrow()
  }, hookCase(2))

  it('owns a Grok `agent` though a separate cursor-agent\'s file id rounds to the same Number (#5007)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-grok-ids-'))
    tmpDirs.push(dir)
    const grokHome = join(dir, 'grok'), dataDir = join(dir, 'data'), cwd = '/tmp/grok-ids'
    const sessionId = '5d1c7a52-8f0e-4b8b-9a51-3f6f0c2b7e10'
    const transcript = join(grokHome, 'sessions', encodeURIComponent(cwd), sessionId, 'updates.jsonl')
    mkdirSync(join(transcript, '..'), { recursive: true })
    writeFileSync(transcript, '{}\n')
    await runHook({
      port: 9, tmuxPane: '%47', engine: 'grok', processEngine: 'grok', idsRoundAlike: true,
      processExecutable: 'agent', processArgs: 'agent', grokHome, dataDir,
      input: { hookEventName: 'session_start', sessionId, cwd },
    })
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))).toMatchObject([{ sessionId, engine: 'grok' }])
  }, hookCase(1))
})

/**
 * Devin's documented user-level hook locations include `~/.claude/settings.json`, so the machine's CLAUDE
 * hook can fire inside a Devin session and register it under the wrong engine. The claude arm bails out
 * on a payload whose session id is a Devin slug holding a live `session_locks/<id>.lock`.
 */
describe('hook notify Devin/claude disambiguation', () => {

  it('ignores a Devin session that fired the claude hook, but still registers a real claude session', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-devin-'))
    tmpDirs.push(dir)
    const devinHome = join(dir, 'devin')
    const projectsDir = join(dir, 'projects')
    mkdirSync(join(devinHome, 'session_locks'), { recursive: true })
    writeFileSync(join(devinHome, 'session_locks', 'classy-tourmaline.lock'), '21988')
    mkdirSync(projectsDir, { recursive: true })
    const transcript = join(projectsDir, 'a3f1c2d4-0000-4000-8000-000000000001.jsonl')
    writeFileSync(transcript, '')

    const { port, requests } = await collect()

    // Devin's SessionStart, arriving on the claude-armed hook → dropped.
    await runHook({
      port,
      tmuxPane: '%30',
      dataDir: join(dir, 'data'),
      claudeProjectsDir: projectsDir,
      devinHome,
      input: { hook_event_name: 'SessionStart', session_id: 'classy-tourmaline', source: 'startup' },
    })
    expect(requests).toEqual([])

    // A genuine claude session is unaffected.
    await runHook({
      port,
      tmuxPane: '%30',
      dataDir: join(dir, 'data'),
      claudeProjectsDir: projectsDir,
      devinHome,
      input: {
        hook_event_name: 'SessionStart',
        session_id: 'a3f1c2d4-0000-4000-8000-000000000001',
        transcript_path: transcript,
        cwd: '/tmp/claude-workspace',
        source: 'startup',
      },
    })
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe('/api/hook/session-start')
    expect(requests[0].body).toMatchObject({ engine: 'claude', sessionId: 'a3f1c2d4-0000-4000-8000-000000000001' })
  }, hookCase(2))

  it('registers a Devin session with no transcript path and the hook process cwd', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-devin2-'))
    tmpDirs.push(dir)
    const { port, requests } = await collect()

    await runHook({
      port,
      tmuxPane: '%31',
      engine: 'devin',
      dataDir: join(dir, 'data'),
      devinHome: join(dir, 'devin'),
      input: { hook_event_name: 'SessionStart', session_id: 'blue-agustinia', source: 'startup' },
    })

    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe('/api/hook/session-start')
    expect(requests[0].body).toMatchObject({
      engine: 'devin',
      sessionId: 'blue-agustinia',
      tmuxPane: '%31',
      cwd: process.cwd(),
    })
    expect(requests[0].body.transcriptPath).toBeUndefined()
  })

  it('routes a Devin Stop to turn-stop', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-devin3-'))
    tmpDirs.push(dir)
    const { port, requests } = await collect()

    await runHook({
      port,
      tmuxPane: '%32',
      engine: 'devin',
      dataDir: join(dir, 'data'),
      devinHome: join(dir, 'devin'),
      input: { hook_event_name: 'Stop', session_id: 'blue-agustinia', stop_hook_active: false, prompt_id: 'p1' },
    })

    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe('/api/hook/turn-stop')
    expect(requests[0].body).toMatchObject({ sessionId: 'blue-agustinia' })
  })
})

describe('hook notify Command Code re-registration', () => {
  // Command Code's hook set is PreToolUse/PostToolUse/Stop/SessionStart — Stop doubles as its only catch
  // hook, so it must register as well as close the turn. Without that, a session dropped from the registry
  // stays invisible on web/device until the user quits and relaunches the CLI.
  it('re-registers on Stop, with the transcript path, before closing the turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-cc-'))
    tmpDirs.push(dir)
    const transcript = join(dir, '53955d6d.jsonl')
    writeFileSync(transcript, '{}\n')
    const { port, requests } = await collect()

    await runHook({
      port,
      tmuxPane: '%3',
      engine: 'commandcode',
      dataDir: join(dir, 'data'),
      input: {
        hook_event_name: 'Stop',
        session_id: '53955d6d',
        transcript_path: transcript,
        cwd: '/tmp/demo',
        session_title: 'Greeting',
      },
    })

    expect(requests.map((r) => r.url)).toEqual(['/api/hook/session-start', '/api/hook/turn-stop'])
    expect(requests[0].body).toMatchObject({
      engine: 'commandcode',
      hookEvent: 'Stop',
      sessionId: '53955d6d',
      transcriptPath: transcript,
      tmuxPane: '%3',
      cwd: '/tmp/demo',
      title: 'Greeting',
    })
  })

  it('omits a transcript path that does not exist yet', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-cc2-'))
    tmpDirs.push(dir)
    const { port, requests } = await collect()

    await runHook({
      port,
      tmuxPane: '%3',
      engine: 'commandcode',
      dataDir: join(dir, 'data'),
      input: { hook_event_name: 'Stop', session_id: '53955d6d', transcript_path: join(dir, 'nope.jsonl') },
    })

    expect(requests).toHaveLength(2)
    expect(requests[0].body.transcriptPath).toBeUndefined()
  })

  it('leaves the claude Stop path as a turn-stop only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-cc3-'))
    tmpDirs.push(dir)
    const transcript = join(dir, 'projects', 'demo', 'abc.jsonl')
    mkdirSync(join(dir, 'projects', 'demo'), { recursive: true })
    writeFileSync(transcript, '{}\n')
    const { port, requests } = await collect()

    await runHook({
      port,
      tmuxPane: '%4',
      dataDir: join(dir, 'data'),
      claudeProjectsDir: join(dir, 'projects'),
      input: { hook_event_name: 'Stop', session_id: 'abc', transcript_path: transcript },
    })

    expect(requests.map((r) => r.url)).toEqual(['/api/hook/turn-stop'])
    expect(requests[0].body).not.toHaveProperty('reason')
  })

  // #5620: the kind decides the card's words in the daemon; the error's own text never leaves the hook.
  it('a claude StopFailure in a pane sends its kind alone, one it does not know as unknown', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-cc4-'))
    tmpDirs.push(dir)
    const transcript = join(dir, 'projects', 'demo', 'abc.jsonl')
    mkdirSync(join(dir, 'projects', 'demo'), { recursive: true })
    writeFileSync(transcript, '{}\n')
    const { port, requests } = await collect()
    await Promise.all(['server_error', 'Overloaded: /Users/sentinel/x', undefined].map((error) => runHook({
      port,
      tmuxPane: '%4',
      dataDir: join(dir, 'data'),
      claudeProjectsDir: join(dir, 'projects'),
      input: { hook_event_name: 'StopFailure', session_id: 'abc', transcript_path: transcript, error,
        error_details: '529 sentinel-details', last_assistant_message: 'sentinel-message' },
    })))
    expect(requests.map((r) => [r.url, r.body.status, r.body.reason]).sort()).toEqual([
      ['/api/hook/turn-stop', 'error', 'server_error'],
      ['/api/hook/turn-stop', 'error', 'unknown'],
      ['/api/hook/turn-stop', 'error', 'unknown'],
    ])
    expect(JSON.stringify(requests)).not.toContain('sentinel')
  })

  it('knows Claude Code\'s StopFailure kinds as the daemon does', () => {
    const line = readFileSync(HOOK, 'utf8').match(/^const CLAUDE_STOP_FAILURE_KINDS = (\[.*\])$/m)
    expect(runInNewContext(line?.[1] ?? 'null')).toEqual([...CLAUDE_STOP_FAILURE_KINDS])
  })
})

describe('a hook reaches the daemon that made its pane', () => {
  // A computer has one Claude Code entry and one Codex entry, and each daemon writes its own --port and
  // --data-dir into them as it starts. With a dev daemon beside the release one, the last to start took
  // every hook and turned the other's away. Each daemon records where it listens under its pane tag
  // (lib/hookRoutes.ts), and the hook follows the pane's tag there (notify.mjs routeToPaneOwner).
  function computer() {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'adapter-hook-routes-')))
    tmpDirs.push(dir)
    const routes = join(dir, 'hook-routes')
    const daemon = (name: string) => {
      const dataDir = join(dir, name)
      mkdirSync(dataDir, { recursive: true, mode: 0o700 })
      const credential = name[0].repeat(43)
      writeFileSync(join(dataDir, 'hook-credential'), `${credential}\n`, { mode: 0o600 })
      return { dataDir, tag: harnessPaneOwner(dataDir), credential }
    }
    return { dir, routes, release: daemon('release'), dev: daemon('dev') }
  }
  const sessionEnd = { hook_event_name: 'SessionEnd', session_id: 'session-routed', reason: 'logout' }

  it('follows the pane\'s tag to its daemon, whichever daemon\'s command ran it', async () => {
    const { routes, release, dev } = computer()
    const atRelease = await collect({}, release.credential)
    const atDev = await collect({}, dev.credential)
    publishHookRoute(release.dataDir, atRelease.port, routes)
    publishHookRoute(dev.dataDir, atDev.port, routes)
    await daemonSocketFor(atRelease.port, release.dataDir)
    // The dev daemon started last: the command is its own. The pane is the release daemon's.
    await runHook({
      port: atDev.port, dataDir: dev.dataDir, tmuxPane: '%7', paneOwner: release.tag,
      env: { HARNESS_HOOK_ROUTES_DIR: routes }, input: sessionEnd,
    })
    expect(atRelease.requests.map((r) => r.url)).toEqual(['/api/hook/session-end'])
    expect(atDev.requests).toEqual([])
    // Its own pane, through its own command, as before.
    await runHook({
      port: atDev.port, dataDir: dev.dataDir, tmuxPane: '%8', paneOwner: dev.tag,
      env: { HARNESS_HOOK_ROUTES_DIR: routes }, input: sessionEnd,
    })
    expect(atDev.requests.map((r) => r.url)).toEqual(['/api/hook/session-end'])
    // Before tmux 3.0 the tag rides in the pane's start command.
    await runHook({
      port: atDev.port, dataDir: dev.dataDir, tmuxPane: '%9', paneOwner: ownerCommand(release.tag, []).join(' '),
      env: { HARNESS_HOOK_ROUTES_DIR: routes }, input: sessionEnd,
    })
    expect(atRelease.requests).toHaveLength(2)
  }, hookCase(3))

  it('the actual hook rejects malformed route records and uses its installed command', async () => {
    // These checks used to exercise an unused TypeScript reader, not the hook that consumes the file.
    const { routes, release, dev } = computer()
    const atRelease = await collect({}, release.credential)
    const atDev = await collect({}, dev.credential)
    publishHookRoute(release.dataDir, atRelease.port, routes)
    const bodies = ['broken', 'null', '{}', JSON.stringify({ dataDir: release.dataDir, port: 0 }),
      JSON.stringify({ dataDir: release.dataDir, port: 65_536 }),
      JSON.stringify({ dataDir: release.dataDir, port: String(atRelease.port) }),
      JSON.stringify({ dataDir: 7, port: atRelease.port }),
      JSON.stringify({ dataDir: dev.dataDir, port: atRelease.port })]
    for (const body of bodies) {
      writeFileSync(hookRouteFile(release.tag, routes), body, { mode: 0o600 })
      await runHook({ port: atDev.port, dataDir: dev.dataDir, tmuxPane: '%7', paneOwner: release.tag,
        env: { HARNESS_HOOK_ROUTES_DIR: routes }, input: sessionEnd })
    }
    expect(atRelease.requests).toEqual([])
    expect(atDev.requests).toHaveLength(bodies.length)
  }, hookCase(8))

  it('keeps the command\'s own --port and --data-dir, as every installed command carried them, when the pane names no daemon it can trust', async () => {
    const { dir, routes, release, dev } = computer()
    const atRelease = await collect()
    const atDev = await collect()
    const hook = (paneOwner: string, extra: Partial<RunHookOpts> = {}) => runHook({
      port: atDev.port, dataDir: dev.dataDir, tmuxPane: '%7', paneOwner, env: { HARNESS_HOOK_ROUTES_DIR: routes }, input: sessionEnd, ...extra,
    })
    const record = hookRouteFile(release.tag, routes)
    // An untagged pane in a session Harness named (a pane from before the tag), and a tag with no record
    // (a daemon from before the records).
    await hook('')
    await hook(release.tag)
    // A record that is not the tag's own: another daemon's folder under this tag.
    publishHookRoute(release.dataDir, atRelease.port, routes)
    writeFileSync(record, JSON.stringify({ dataDir: dev.dataDir, port: atRelease.port }), { mode: 0o600 })
    await hook(release.tag)
    // A record others could have written, in a folder others could write, and one whose folder is gone.
    publishHookRoute(release.dataDir, atRelease.port, routes)
    chmodSync(record, 0o666)
    await hook(release.tag)
    publishHookRoute(release.dataDir, atRelease.port, routes)
    chmodSync(routes, 0o777)
    await hook(release.tag)
    chmodSync(routes, 0o700)
    const gone = join(dir, 'gone')
    mkdirSync(gone)
    publishHookRoute(gone, atRelease.port, routes)
    rmSync(gone, { recursive: true })
    await hook(harnessPaneOwner(gone))
    expect(atRelease.requests).toEqual([])
    expect(atDev.requests).toHaveLength(6)
    // And with the record in order, the same hook goes to the release daemon.
    publishHookRoute(release.dataDir, atRelease.port, routes)
    await daemonSocketFor(atRelease.port, release.dataDir)
    await hook(release.tag)
    expect(atRelease.requests).toHaveLength(1)
  }, hookCase(7))

  it('offline, writes its registry row into the daemon that made the pane, which reads it when it is back', async () => {
    const { dir, routes, release, dev } = computer()
    const claudeProjectsDir = join(dir, 'claude-projects')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-offline.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    // The release daemon is down: nothing listens on port 9.
    publishHookRoute(release.dataDir, 9, routes)
    await runHook({
      port: 9, dataDir: dev.dataDir, tmuxPane: '%7', processEngine: 'claude', claudeProjectsDir,
      paneSession: 'mine', paneOwner: release.tag, env: { HARNESS_HOOK_ROUTES_DIR: routes },
      input: { hook_event_name: 'SessionStart', session_id: 'session-offline', transcript_path: transcriptPath, cwd: '/tmp/demo', source: 'startup' },
    })
    const rows = (folder: string) => { try { return JSON.parse(readFileSync(join(folder, 'registry.json'), 'utf8')) as Array<{ sessionId: string }> } catch { return null } }
    expect(rows(release.dataDir)?.map((row) => row.sessionId)).toEqual(['session-offline'])
    expect(rows(dev.dataDir)).toBeNull()
  })
})

/**
 * On Linux Harness's folders follow the XDG Base Directory paths (docs/plans/2026-11-18-linux-xdg-paths-design.md, The
 * roots on Linux): the XDG data and state folders once the data one exists, else ~/.harness while that exists. macOS and
 * Windows keep ~/.harness (Windows with the pipe's cases, below). An installed command names its data folder; these are
 * the folders behind it: the data folder when it names none, the daemons' route records, and the short folder that holds
 * the socket of a data folder too long for one. A preload sets the platform, so each case runs on any computer.
 */
describe('the hook finds Harness\'s folders by the rule', () => {
  const everyFallback = { data: true, routes: true, socket: true }

  /** A home short enough for a socket under it, holding [folders]. */
  function homeWith(...folders: string[]): string {
    const home = shortHome()
    for (const folder of folders) mkdirSync(join(home, folder), { recursive: true, mode: 0o700 })
    return home
  }

  /** A moved home: ~/.harness (the bridge) and the data root [dataRoot] with the marker the move's commit writes in it. */
  function movedHome(dataRoot = '.local/share/harness'): string {
    const home = homeWith('.harness', dataRoot)
    writeFileSync(join(home, dataRoot, '.harness-root'), '1\n', { mode: 0o600 })
    return home
  }

  /** The hook's environment as on [platform], in [home], naming no data or routes folder, nor this computer's runtime folder. */
  function asOn(platform: NodeJS.Platform, home: string, env: Record<string, string> = {}): Record<string, string> {
    const preload = join(home, 'platform.mjs')
    writeFileSync(preload, `Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} })\n`)
    return { HOME: home, ADAPTER_DATA_DIR: '', HARNESS_HOOK_ROUTES_DIR: '', XDG_RUNTIME_DIR: '', NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`, ...env }
  }

  /** A daemon serving [dataDir]: its credential there, its socket beside it or where [socketAt] puts it. */
  async function daemonIn(dataDir: string, socketAt = (port: number) => join(dataDir, `daemon-${port}.sock`)) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    const credential = randomBytes(32).toString('base64url')
    writeFileSync(join(dataDir, 'hook-credential'), `${credential}\n`, { mode: 0o600 })
    const daemon = await collect({}, credential)
    await proxySocket(socketAt(daemon.port), daemon.port)
    return daemon
  }

  /** A hook whose command names no data folder reaches the daemon serving [dataDir]. */
  async function reachesData(dataDir: string, env: Record<string, string>, cwd?: string): Promise<boolean> {
    const daemon = await daemonIn(dataDir)
    await runHook({ port: daemon.port, tmuxPane: '%42', env, cwd })
    return daemon.requests.length === 1
  }

  /** A hook in another daemon's pane follows that daemon's route record in [routes]. */
  async function followsRoute(routes: string, home: string, env: Record<string, string>, cwd?: string): Promise<boolean> {
    const ownerDir = join(home, 'owner'), ownDir = join(home, 'own')
    const owner = await daemonIn(ownerDir)
    const own = await daemonIn(ownDir)
    publishHookRoute(ownerDir, owner.port, routes)
    await runHook({ port: own.port, dataDir: ownDir, tmuxPane: '%7', paneOwner: harnessPaneOwner(ownerDir), env, cwd })
    return owner.requests.length === 1 && own.requests.length === 0
  }

  /** A short folder's name: its data folder's hash (lib/localSocket.ts shortSocketFolder). */
  const shortName = (dataDir: string): string => createHash('sha256').update(dataDir).digest('hex').slice(0, 16)

  /** A hook whose data folder is too long for a socket reaches its daemon through the short folder in [shortRoot]. */
  async function reachesShortSocket(shortRoot: string, home: string, env: Record<string, string>): Promise<boolean> {
    const dataDir = join(home, 'd'.repeat(100))
    const short = join(shortRoot, shortName(dataDir))
    const daemon = await daemonIn(dataDir, (port) => join(short, `daemon-${port}.sock`))
    // Named in args, not dataDir: runHook would put a socket where it thinks the short folder is.
    await runHook({ port: daemon.port, args: ['--data-dir', dataDir], tmuxPane: '%42', env })
    return daemon.requests.length === 1
  }

  /** Whether each fallback is under [roots]. */
  async function fallbacks(home: string, env: Record<string, string>, roots: { data: string, state: string }) {
    return {
      data: await reachesData(join(roots.data, 'cli', 'data'), env),
      routes: await followsRoute(join(roots.state, 'hook-routes'), home, env),
      socket: await reachesShortSocket(join(roots.state, 's'), home, env),
    }
  }

  const xdgDefaults = (home: string) => ({ data: join(home, '.local', 'share', 'harness'), state: join(home, '.local', 'state', 'harness') })

  it('on a moved Linux home the fallbacks are under the XDG roots', async () => {
    // ~/.harness is the bridge the move leaves: the XDG data folder's marker is what decides.
    const home = movedHome()
    expect(await fallbacks(home, asOn('linux', home), xdgDefaults(home))).toEqual(everyFallback)
  }, hookCase(3))

  it.each([
    ['a legacy Linux home', 'linux', ['.harness']],
    // Made by something else: the machine stays where its files are.
    ['a Linux home with a data root that holds no marker', 'linux', ['.harness', '.local/share/harness']],
    // The marker is a file: a folder of its name is none.
    ['a Linux home with a folder named as the marker', 'linux', ['.harness', '.local/share/harness/.harness-root']],
    ['macOS', 'darwin', ['.harness', '.local/share/harness']],
  ] as const)('on %s the fallbacks are under ~/.harness, as before', async (_name, platform, folders) => {
    const home = homeWith(...folders)
    const legacy = join(home, '.harness')
    expect(await fallbacks(home, asOn(platform, home), { data: legacy, state: legacy })).toEqual(everyFallback)
  }, hookCase(3))

  it('takes XDG_DATA_HOME and XDG_STATE_HOME only when each is an absolute path', async () => {
    for (const value of ['', 'xdg']) {
      const home = movedHome()
      const env = asOn('linux', home, { XDG_DATA_HOME: value, XDG_STATE_HOME: value })
      expect(await fallbacks(home, env, xdgDefaults(home)), `XDG_*_HOME=${JSON.stringify(value)}`).toEqual(everyFallback)
    }
    const home = movedHome('xd/harness')
    const env = asOn('linux', home, { XDG_DATA_HOME: join(home, 'xd'), XDG_STATE_HOME: join(home, 'xs') })
    expect(await fallbacks(home, env, { data: join(home, 'xd', 'harness'), state: join(home, 'xs', 'harness') })).toEqual(everyFallback)
  }, hookCase(9))

  // An agent from before the move runs the command it started with: --data-dir ~/.harness/cli/data, which the bridge's
  // `cli` link turns into the moved folder, and in a pane the move retagged with that folder's tag.
  it('an old command reaches a moved daemon', async () => {
    const home = movedHome()
    const moved = join(xdgDefaults(home).data, 'cli', 'data')
    const daemon = await daemonIn(moved)
    symlinkSync(join(xdgDefaults(home).data, 'cli'), join(home, '.harness', 'cli'))
    const command = { args: ['--data-dir', join(home, '.harness', 'cli', 'data')], tmuxPane: '%7', paneSession: 'mine', paneOwner: harnessPaneOwner(moved) }

    // Up: the credential read through the link, the event posted on the socket beside the moved folder.
    await runHook({ port: daemon.port, ...command, env: asOn('linux', home) })
    expect(daemon.requests.map((request) => request.url)).toEqual(['/api/hook/session-end'])

    // Down: the pane is this command's daemon's, so its offline row is written, in the moved folder.
    const claudeProjectsDir = join(home, 'claude-projects')
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-old.jsonl')
    mkdirSync(dirname(transcriptPath), { recursive: true })
    writeFileSync(transcriptPath, '{}\n')
    await runHook({
      port: 9, ...command, processEngine: 'claude', nativeProcess: 'linux', claudeProjectsDir, env: asOn('linux', home),
      input: { hook_event_name: 'SessionStart', session_id: 'session-old', transcript_path: transcriptPath, cwd: '/tmp/demo' },
    })
    expect(JSON.parse(readFileSync(join(moved, 'registry.json'), 'utf8'))).toMatchObject([{ sessionId: 'session-old' }])
  }, hookCase(2))

  // The account's own runtime folder (XDG Base Directory), as the daemon finds it (lib/localSocket.ts): a link there, or
  // a folder another account could reach, is not one, and the short folder stays in the state root.
  describe('a data folder too long for a socket', () => {
    let runtime: string
    beforeEach(() => { runtime = mkdtempSync('/tmp/hr-'); tmpDirs.push(runtime); chmodSync(runtime, 0o700) })

    it('has its short folder under XDG_RUNTIME_DIR when that is the account\'s own', async () => {
      // The example every client pins (lib/localSocket.spec.ts, Desktop, hn, the store's local-daemon.mjs).
      expect(shortName(`/home/${'u'.repeat(80)}/.local/share/harness/cli/data`)).toBe('410894cc1bc77e10')
      const home = movedHome()
      expect(await reachesShortSocket(join(runtime, 'harness'), home, asOn('linux', home, { XDG_RUNTIME_DIR: runtime }))).toBe(true)
    })

    it('has it in the state root\'s s when XDG_RUNTIME_DIR is a link, open to others, or not absolute', async () => {
      const linked = `${runtime}-link`
      symlinkSync(runtime, linked)
      const looser = mkdtempSync('/tmp/hr-')
      tmpDirs.push(looser)
      chmodSync(looser, 0o755)
      try {
        for (const value of [linked, looser, 'run/user']) {
          const home = movedHome()
          expect(await reachesShortSocket(join(xdgDefaults(home).state, 's'), home, asOn('linux', home, { XDG_RUNTIME_DIR: value })), value).toBe(true)
        }
      } finally {
        // Removed here, not with the folders: once its folder is gone the link dangles, which rmSync leaves on Node 23-24.3.
        unlinkSync(linked)
      }
    }, hookCase(3))

    it('on macOS keeps it in ~/.harness/s, whatever XDG_RUNTIME_DIR says', async () => {
      const home = homeWith('.harness')
      expect(await reachesShortSocket(join(home, '.harness', 's'), home, asOn('darwin', home, { XDG_RUNTIME_DIR: runtime }))).toBe(true)
    })
  })

  it('HARNESS_HOOK_ROUTES_DIR and ADAPTER_DATA_DIR still win on a moved home', async () => {
    const home = movedHome()
    const env = asOn('linux', home, { ADAPTER_DATA_DIR: join(home, 'mine', 'data'), HARNESS_HOOK_ROUTES_DIR: join(home, 'mine', 'routes') })
    expect(await reachesData(join(home, 'mine', 'data'), env)).toBe(true)
    expect(await followsRoute(join(home, 'mine', 'routes'), home, env)).toBe(true)
  }, hookCase(2))

  // As every other process reads them (config/envFields.ts homePath): the hook runs in the agent's project.
  it('a relative HARNESS_HOOK_ROUTES_DIR is the home\'s, not the project\'s', async () => {
    const home = homeWith('.harness')
    const env = asOn('linux', home, { HARNESS_HOOK_ROUTES_DIR: 'routes' })
    expect(await followsRoute(join(home, 'routes'), home, env, shortHome())).toBe(true)
  })

  it('a relative ADAPTER_DATA_DIR is the home\'s, not the project\'s', async () => {
    const home = homeWith('.harness')
    const env = asOn('linux', home, { ADAPTER_DATA_DIR: 'data' })
    expect(await reachesData(join(home, 'data'), env, shortHome())).toBe(true)
  })
})

// Node picks its path rules as it starts, so a hook run with a preload's win32 platform still joins as POSIX does: the
// hook's own homePath is run here, from its text, with Windows paths and a Windows home.
describe('the hook\'s Harness folder override, with Windows paths', () => {
  const hookHomePath = (): ((value: string) => string) => {
    const source = /^function homePath\(value\) \{\n[\s\S]*?\n\}$/m.exec(readFileSync(HOOK, 'utf8'))?.[0]
    if (!source) throw new Error('hook/notify.mjs has no homePath')
    return runInNewContext(`(${source})`, { ...win32, accountHome: () => 'C:\\Users\\me' }) as (value: string) => string
  }

  it('is under the home: relative, root-relative on its drive and drive-relative; absolute as given; empty as it is', () => {
    expect(['data', '\\data', 'C:data', 'D:\\data', 'D:\\data\\', ''].map(hookHomePath()))
      .toEqual(['C:\\Users\\me\\data', 'C:\\data', 'C:\\Users\\me\\data', 'D:\\data', 'D:\\data\\', ''])
  })
})

// The hook keeps its own copy of the registry's check, and each runs here from its text, as homePath above does.
it.each([['the hook', HOOK], ['the registry', fileURLToPath(new URL('./lib/registry.ts', import.meta.url))]])(
  'a file is within a folder on its own drive alone, with Windows paths: %s', (_whose, file) => {
    const source = /^function isWithin\([^]*?\n\}$/m.exec(readFileSync(file, 'utf8'))?.[0].replace(/: (string|boolean)\b/g, '')
    if (!source) throw new Error('no isWithin')
    const isWithin = runInNewContext(`(${source})`, { ...win32 }) as (root: string, file: string) => boolean
    const root = 'C:\\Users\\me\\.claude\\projects'
    expect([root, `${root}\\-w\\a.jsonl`, 'c:\\users\\me\\.claude\\projects\\-w\\a.jsonl'].map(path => isWithin(root, path))).toEqual([true, true, true])
    expect(['D:\\Users\\me\\.claude\\projects\\-w\\a.jsonl', '\\\\host\\share\\a.jsonl', 'C:\\Users\\me\\.claude\\a.jsonl'].map(path => isWithin(root, path)))
      .toEqual([false, false, false])
  })

describe('hook notify in a Harness pty host pane (Windows)', () => {
  const sessionStart = () => {
    const recordings = JSON.parse(readFileSync(new URL('./lib/__fixtures__/prompt-hooks.json', import.meta.url), 'utf8'))
    return { ...recordings.claude.input, hook_event_name: 'SessionStart' }
  }

  it('names its pane by HARNESS_PANE when there is no TMUX_PANE', async () => {
    const { port, requests } = await collect()
    await runHook({ port, env: { HARNESS_PANE: 'p3:%1007' }, input: sessionStart() })
    expect(requests.map((request) => request.url)).toEqual(['/api/hook/session-start'])
    expect(requests[0].body.runtimeHints).toEqual([{ backend: 'ptyhost', instance: 'p3', paneId: '%1007' }])
    expect(requests[0].body.tmuxPane).toBeUndefined()
  })

  it.each(['p2-0.4.21-dev.win1', 'p2-h0123456789ab'])('names a versioned pty host\'s pane by HARNESS_PANE: %s', async (instance) => {
    const { port, requests } = await collect()
    await runHook({ port, env: { HARNESS_PANE: `${instance}:%7` }, input: sessionStart() })
    expect(requests[0].body.runtimeHints).toEqual([{ backend: 'ptyhost', instance, paneId: '%7' }])
  })

  it('keeps naming a tmux pane by TMUX_PANE, and ignores a HARNESS_PANE that is not one', async () => {
    const { port, requests } = await collect()
    await runHook({ port, tmuxPane: '%42', env: { HARNESS_PANE: 'p3:%1007' }, input: sessionStart() })
    expect(requests[0].body.runtimeHints).toEqual([{ backend: 'tmux', paneId: '%42' }])
    // Not a pane: the session is told to the devices only, as one outside a pane.
    const bad = await collect()
    await runHook({ port: bad.port, env: { HARNESS_PANE: 'p3:1007' }, input: sessionStart() })
    await received(bad.requests)
    expect(bad.requests.map((request) => request.url)).toEqual(['/api/hook/observed'])
    const odd = await collect()
    await runHook({ port: odd.port, env: { HARNESS_PANE: 'p2-0.4.21 x:%7' }, input: sessionStart() })
    await received(odd.requests)
    expect(odd.requests.map((request) => request.url)).toEqual(['/api/hook/observed'])
    const empty = await collect()
    await runHook({ port: empty.port, env: { HARNESS_PANE: '' }, input: sessionStart() })
    await received(empty.requests)
    expect(empty.requests.map((request) => request.url)).toEqual(['/api/hook/observed'])
  }, hookCase(4))
})

/** [dataDir], by default a new one short enough for a socket, with the daemon's token, and a preload that runs the hook
 *  as on Windows. */
function windowsData(dataDir = mkdtempSync('/tmp/hkp-')): { dataDir: string; token: Buffer; id: string; socket: string; preload: string } {
  tmpDirs.push(dataDir)
  const token = randomBytes(32), id = randomBytes(16).toString('hex')
  writeFileSync(join(dataDir, 'daemon-token'), `${token.toString('hex')}\n`, { mode: 0o644 })
  const preload = join(dataDir, 'win32-pipe.mjs')
  writeFileSync(preload, [
    "import http from 'node:http'",
    "Object.defineProperty(process, 'platform', { value: 'win32' })",
    'const dial = http.Agent.prototype.createConnection',
    'http.Agent.prototype.createConnection = function (options, ...rest) {',
    // Any name ending in harness-<id>, local pipe or not: the hook's own check is what refuses one.
    '  const id = /harness-([0-9a-f]{32})$/.exec(options.socketPath ?? "")?.[1]',
    `  const socket = id && ${JSON.stringify(dataDir)} + '/harness-' + id`,
    '  return dial.call(this, socket ? { ...options, socketPath: socket, path: socket } : options, ...rest)',
    '}',
  ].join('\n') + '\n')
  return { dataDir, token, id, socket: join(dataDir, `harness-${id}`), preload }
}

function record(dataDir: string, port: number, fields: Record<string, unknown>): void {
  writeFileSync(join(dataDir, `daemon-${port}.json`), JSON.stringify({ port, ...fields }) + '\n', { mode: 0o644 })
}

/** What a hook run as on Windows posts over the daemon's pipe (a Unix socket named for it, as the W1 cases reach one): a
 *  Codex Stop from a pty host's pane, in a new data folder, unless [opts] or [pane] say otherwise. It waits for [posts]
 *  of them. */
async function onWindows(opts: Partial<RunHookOpts>, pane = true, posts = 1): Promise<Array<{ url: string; body: Record<string, unknown> }>> {
  const { dataDir, token, id, socket, preload } = windowsData(opts.dataDir)
  record(dataDir, 9, { pipe: `\\\\.\\pipe\\harness-${id}`, pid: process.pid })
  const requests: Array<{ url: string; body: Record<string, unknown> }> = []
  const server = await listenLocalSocket((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => { requests.push({ url: req.url ?? '', body: JSON.parse(raw) as Record<string, unknown> }); res.end('{}') })
  }, socket, { token })
  pipeServers.push(server.close)
  const env = { NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`, ...(pane ? { HARNESS_PANE: 'p1:%1' } : {}) }
  await runHook({
    port: 9, engine: 'codex', input: { hook_event_name: 'Stop', session_id: 'sess-1', cwd: '/work/app' }, ...opts, dataDir,
    env: { ...env, ...opts.env },
  })
  // A paneless post is not waited for (postObserved).
  await received(requests, posts)
  return requests
}

/**
 * Audit W1 (docs/security/2026-11-02-team-account-windows.md): on Windows the hook posted the full local credential to
 * the daemon's TCP port, which the Team account's daemon can hold from boot. It now posts over the daemon's pipe, proving
 * the daemon's token, and with no live pipe it posts nothing, as on macOS with no socket. Node on a Mac cannot open a
 * Windows pipe, so a preload sets the platform to win32 and dials a Unix socket named for the pipe's id instead.
 */
describe('hook notify posts over the daemon\'s pipe on Windows (W1)', () => {
  const sessionStart = () => {
    const recordings = JSON.parse(readFileSync(new URL('./lib/__fixtures__/prompt-hooks.json', import.meta.url), 'utf8'))
    return { ...recordings.claude.input, hook_event_name: 'SessionStart' }
  }

  /** The daemon's pipe server, as the daemon serves it (lib/localSocket.ts): every request proves the token. */
  async function pipeDaemon(socket: string, token: Buffer, answer: (res: import('http').ServerResponse) => void = (res) => res.end('{}')) {
    const requests: Array<{ url: string; trusted: boolean; hookToken: unknown; credential: unknown; codexHome: unknown }> = []
    const server = await listenLocalSocket((req, res) => {
      req.resume()
      req.on('end', () => {
        requests.push({ url: req.url ?? '', trusted: isTrustedLocal(req), hookToken: req.headers['x-harness-hook-token'], credential: req.headers['x-harness-local'],
          codexHome: req.headers['x-harness-hook-codex-home'] })
        answer(res)
      })
    }, socket, { token })
    pipeServers.push(server.close)
    return requests
  }

  const run = (port: number, dataDir: string, preload: string, extra: Partial<RunHookOpts> = {}) =>
    runHook({ port, dataDir, env: { HARNESS_PANE: 'p1:%1', NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` }, input: sessionStart(), ...extra })

  it('posts over the daemon\'s pipe, with the pipe auth and no credential, and nothing to the port', async () => {
    const { dataDir, token, id, socket, preload } = windowsData()
    const tcp = await collect()
    record(dataDir, tcp.port, { pipe: `\\\\.\\pipe\\harness-${id}`, pid: process.pid })
    const requests = await pipeDaemon(socket, token)
    await run(tcp.port, dataDir, preload)
    expect(requests).toEqual([{ url: '/api/hook/session-start', trusted: true, hookToken: undefined, credential: undefined }])
    expect(tcp.requests).toEqual([])
  })

  // Windows keeps ~/.harness, whatever is at the XDG folders (the hook finds Harness's folders by the rule, above). It has
  // no tmux pane to route and no socket, so the data folder is its one fallback.
  it('finds its data folder under ~/.harness when its command names none', async () => {
    const home = shortHome()
    mkdirSync(join(home, '.local', 'share', 'harness'), { recursive: true })
    const dataDir = join(home, '.harness', 'cli', 'data')
    mkdirSync(dataDir, { recursive: true })
    const { token, id, socket, preload } = windowsData(dataDir)
    const tcp = await collect()
    record(dataDir, tcp.port, { pipe: `\\\\.\\pipe\\harness-${id}`, pid: process.pid })
    const requests = await pipeDaemon(socket, token)
    await runHook({ port: tcp.port, env: { HOME: home, ADAPTER_DATA_DIR: '', HARNESS_PANE: 'p1:%1', NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` },
      input: sessionStart() })
    expect(requests.map((request) => request.url)).toEqual(['/api/hook/session-start'])
  })

  // A Codex home on a share or a device would have the core open another computer's folder on every registration
  // (src/hookServer.ts hookFacts): the hook says only a drive's path, as the core takes one.
  // A share or a device stops the hook before it reads anything (hook/notify.mjs offComputer, #5070); a home with no
  // drive is sent without it.
  it('sends a Codex home on a drive, none with no drive, and nothing at all for a share or a device', async () => {
    const { dataDir, token, id, socket, preload } = windowsData()
    const tcp = await collect()
    record(dataDir, tcp.port, { pipe: `\\\\.\\pipe\\harness-${id}`, pid: process.pid })
    const requests = await pipeDaemon(socket, token)
    const codex = JSON.parse(readFileSync(new URL('./lib/__fixtures__/prompt-hooks.json', import.meta.url), 'utf8')).codex.input
    const homes = ['C:\\Users\\u\\.codex-work', '\\\\host\\share\\.codex', '//host/share/.codex', '\\\\?\\C:\\x', '\\foo', '/foo']
    for (const home of homes) {
      await run(tcp.port, dataDir, preload, { engine: 'codex', input: codex,
        env: { HARNESS_PANE: 'p1:%1', NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`, CODEX_HOME: home } })
    }
    expect(requests.map((request) => request.url)).toEqual([0, 4, 5].map(() => '/api/hook/session-start'))
    expect(requests.map((request) => request.codexHome === undefined ? undefined : decodeURIComponent(String(request.codexHome))))
      .toEqual([homes[0], undefined, undefined])
  }, hookCase(6))

  // NTFS gives the hook no owner to check (secureStateDirectory): a route record is read from inside the profile or the
  // hook's data folder alone, never from a folder the environment names elsewhere (HARNESS_HOOK_ROUTES_DIR).
  it.each([['inside its data folder', true], ['outside the profile and its data folder', false]] as const)(
    'follows a pane\'s route record %s: %s', async (_case, follows) => {
      const own = windowsData(), release = windowsData()
      record(own.dataDir, 9, { pipe: `\\\\.\\pipe\\harness-${own.id}`, pid: process.pid })
      record(release.dataDir, 10, { pipe: `\\\\.\\pipe\\harness-${release.id}`, pid: process.pid })
      const atOwn = await pipeDaemon(own.socket, own.token)
      // Where the preload of the hook's own folder dials the release daemon's pipe.
      const atRelease = await pipeDaemon(join(own.dataDir, `harness-${release.id}`), release.token)
      const elsewhere = mkdtempSync('/tmp/hkp-')
      tmpDirs.push(elsewhere)
      const routes = join(follows ? own.dataDir : elsewhere, 'hook-routes')
      publishHookRoute(release.dataDir, 10, routes)
      await run(9, own.dataDir, own.preload, { tmuxPane: '%7', paneOwner: harnessPaneOwner(release.dataDir),
        env: { NODE_OPTIONS: `--import ${pathToFileURL(own.preload).href}`, HOME: shortHome(), HARNESS_HOOK_ROUTES_DIR: routes } })
      expect([atRelease.length, atOwn.length]).toEqual(follows ? [1, 0] : [0, 1])
    })

  it('finds the daemon by its record when the hook was given the port it bound, not the one it was configured with', async () => {
    const { dataDir, token, id, socket, preload } = windowsData()
    const tcp = await collect()
    writeFileSync(join(dataDir, 'daemon-18473.json'), JSON.stringify({ port: tcp.port, pipe: `\\\\.\\pipe\\harness-${id}`, pid: process.pid }))
    const requests = await pipeDaemon(socket, token)
    await run(tcp.port, dataDir, preload)
    expect(requests.map((request) => request.url)).toEqual(['/api/hook/session-start'])
    expect(tcp.requests).toEqual([])
  })

  // The observed post is written, never waited on: a daemon that takes it and never answers holds nothing (#5784).
  it('ends by itself outside a pane, with process.exit stuck, when the daemon takes the request and never answers (#5784)', async () => {
    const { dataDir, token, id, socket, preload } = windowsData()
    record(dataDir, 9, { pipe: `\\\\.\\pipe\\harness-${id}`, pid: process.pid })
    const requests = await pipeDaemon(socket, token, () => {})
    const stderr: string[] = []
    expect(await runHook({ port: 9, dataDir, stuckExit: true, stderr, env: { NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` },
      input: { hook_event_name: 'Stop', session_id: 'sess-1', cwd: '/work/app' } })).toBe('')
    expect(stderr).toEqual([])
    await received(requests)
    expect(requests.map((request) => request.url)).toEqual(['/api/hook/observed'])
  })

  it.each([
    ['no record', () => undefined],
    ['a record with no pipe', () => ({ pid: process.pid })],
    ['a record with no pid', (id: string) => ({ pipe: `\\\\.\\pipe\\harness-${id}` })],
    ['a pipe on another computer', (id: string) => ({ pipe: `\\\\fileserver\\pipe\\harness-${id}`, pid: process.pid })],
    ['a file named as a pipe', (id: string) => ({ pipe: `C:\\Users\\Public\\harness-${id}`, pid: process.pid })],
    ['a daemon that has exited', (id: string) => ({ pipe: `\\\\.\\pipe\\harness-${id}`, pid: exitedPid() })],
    // The daemon is this account's: a pid another account runs (EPERM; pid 1 is root's) is one reused since it exited,
    // and whoever has it may have created the pipe of the recorded name (Quinn 2's review of #2605).
    ...(process.getuid?.() === 0 ? [] : [['a pid another account runs now', (id: string) => ({ pipe: `\\\\.\\pipe\\harness-${id}`, pid: 1 })] as const]),
  ] as const)('posts nothing, to the pipe or the port, with %s', async (_name, fields) => {
    const { dataDir, token, id, socket, preload } = windowsData()
    const tcp = await collect()
    const value = fields(id)
    if (value) record(dataDir, tcp.port, value)
    const requests = await pipeDaemon(socket, token)
    await run(tcp.port, dataDir, preload)
    expect(requests).toEqual([])
    expect(tcp.requests).toEqual([])
  })

  it.each(['missing', 'linked', 'not a token'] as const)('posts nothing, to the pipe or the port, when the daemon\'s token is %s', async (fault) => {
    const { dataDir, token, id, socket, preload } = windowsData()
    const tcp = await collect()
    record(dataDir, tcp.port, { pipe: `\\\\.\\pipe\\harness-${id}`, pid: process.pid })
    rmSync(join(dataDir, 'daemon-token'))
    if (fault === 'linked') {
      // A link is refused even to a token file inside the data folder: NTFS gives the hook no owner to check.
      writeFileSync(join(dataDir, 'token'), `${token.toString('hex')}\n`)
      symlinkSync(join(dataDir, 'token'), join(dataDir, 'daemon-token'))
    }
    if (fault === 'not a token') writeFileSync(join(dataDir, 'daemon-token'), `${token.toString('hex').toUpperCase()}\n`)
    const requests = await pipeDaemon(socket, token)
    await run(tcp.port, dataDir, preload)
    expect(requests).toEqual([])
    expect(tcp.requests).toEqual([])
  })

  // What the hook does with an answer: a held Hermes admission is retried (four posts in all). Whatever answers on the
  // pipe without the daemon's proof is not the daemon, and its answer is not taken: one post, then the hook moves on.
  it.each([['the daemon\'s proof', 4], ['a wrong proof', 1]] as const)('takes an answer only with the daemon\'s proof: %s', async (proof, posts) => {
    const { dataDir, token, id, socket, preload } = windowsData()
    const tcp = await collect()
    record(dataDir, tcp.port, { pipe: `\\\\.\\pipe\\harness-${id}`, pid: process.pid })
    const held = (res: import('http').ServerResponse) => { res.writeHead(202); res.end(JSON.stringify({ pending: false, retry: true })) }
    let attempts = 0
    if (proof === 'a wrong proof') {
      const impostor = createServer((req, res) => {
        req.resume()
        req.on('end', () => { attempts++; res.setHeader('x-harness-proof', 'a'.repeat(64)); held(res) })
      })
      servers.push(impostor)
      await new Promise<void>((resolve) => { impostor.listen(socket, resolve) })
    } else {
      const requests = await pipeDaemon(socket, token, (res) => { attempts++; held(res) })
      void requests
    }
    await run(tcp.port, dataDir, preload, {
      tmuxPane: '%82', engine: 'hermes', processEngine: 'hermes', windowsProcessTable: true,
      processExecutable: 'python3', processArgs: 'python3 /opt/venvs/hermes/lib/python3.12/site-packages/hermes-agent/hermes',
      hermesHome: join(dataDir, 'hermes'), hermesSource: 'cli',
      input: { hook_event_name: 'on_session_start', session_id: '20260810_120000_a1b2c3' },
    })
    expect(attempts).toBe(posts)
    expect(tcp.requests).toEqual([])
  })
})

/**
 * The path is checked first, in the hook run as on Windows: a preload sets the platform and stands in for every file call,
 * writing down each one handed a path the rule refuses (two separators first, or `\??\`) and failing it as a path not
 * there, so nothing is ever looked up. The hook posts what it posts today and ends at once, with code 0 and nothing on
 * stderr.
 */
describe('the path is checked first, in the hook as on Windows', () => {
  const spellings = ['\\\\h\\s\\x.jsonl', '\\\\?\\UNC\\h\\s\\x.jsonl', '//h/s/x.jsonl']
  const folders = ['\\\\h\\s\\data', '\\\\?\\UNC\\h\\s\\data', '//h/s/data']

  /** NODE_OPTIONS for the preload, and what it wrote down once the hook has ended. */
  function fileCalls(): { nodeOptions: string; calls: () => string[] } {
    const dir = mkdtempSync(join(tmpdir(), 'hook-path-first-'))
    tmpDirs.push(dir)
    const log = join(dir, 'calls.log'), preload = join(dir, 'file-calls.mjs')
    writeFileSync(preload, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
Object.defineProperty(process, 'platform', { value: 'win32' });
const log = ${JSON.stringify(log)}, append = fs.appendFileSync;
const refused = (path) => /^[\\\\/][\\\\/]|^[\\\\/]\\?\\?[\\\\/]/.test(String(path));
const absent = (name, path) => { append(log, name + ' ' + String(path) + '\\n'); return Object.assign(new Error('ENOENT: ' + name), { code: 'ENOENT' }) };
const wrap = (name, original, fail) => Object.assign(function (path, ...rest) {
  return refused(path) ? fail(name, path) : original.call(this, path, ...rest);
}, original);
for (const name of ['statSync', 'lstatSync', 'openSync', 'accessSync', 'readFileSync', 'readdirSync', 'realpathSync']) {
  fs[name] = wrap(name, fs[name], (call, path) => { throw absent(call, path) });
}
fs.realpathSync.native = wrap('realpathSync.native', fs.realpathSync.native, (call, path) => { throw absent(call, path) });
fs.existsSync = wrap('existsSync', fs.existsSync, (call, path) => { absent(call, path); return false });
for (const name of ['stat', 'lstat', 'open', 'access', 'readFile', 'readdir', 'realpath']) {
  fs.promises[name] = wrap('promises.' + name, fs.promises[name], (call, path) => Promise.reject(absent(call, path)));
}
syncBuiltinESMExports();
`)
    return {
      nodeOptions: `--import ${pathToFileURL(preload).href}`,
      calls: () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [],
    }
  }
  const codex = () => JSON.parse(readFileSync(new URL('./lib/__fixtures__/prompt-hooks.json', import.meta.url), 'utf8')).codex.input
  const claude = () => JSON.parse(readFileSync(new URL('./lib/__fixtures__/prompt-hooks.json', import.meta.url), 'utf8')).claude.input

  // A person whose own Harness data folder or engine folder is one the rule refuses: the hook ends before it reads anything.
  it.each(folders.flatMap((folder) => [
    ['--data-dir', folder], ['--codex-home', folder], ['CODEX_HOME', folder], ['CLAUDE_PROJECTS_DIR', folder],
  ]))('the path is checked first: %s %s ends the hook at once', async (name, folder) => {
    const { nodeOptions, calls } = fileCalls()
    const tcp = await collect()
    const stderr: string[] = []
    const flag = name.startsWith('--')
    expect(await runHook({ port: tcp.port, engine: 'codex', stderr, args: flag ? [name, folder] : [],
      env: { NODE_OPTIONS: nodeOptions, HARNESS_PANE: 'p1:%1', ...(flag ? {} : { [name]: folder }) },
      input: { ...codex(), hook_event_name: 'SessionStart', transcript_path: 'C:\\Users\\me\\.codex\\sessions\\a.jsonl' } })).toBe('')
    expect([tcp.requests, stderr, calls()]).toEqual([[], [], []])
  }, hookCase(1))

  it.each(spellings)('the path is checked first: a Codex transcript at %s is posted as it came, and never looked up', async (path) => {
    const { nodeOptions, calls } = fileCalls()
    const dataDir = mkdtempSync('/tmp/hkp-')
    const stderr: string[] = []
    const requests = await onWindows({ dataDir, stderr, input: { ...codex(), hook_event_name: 'SessionStart', transcript_path: path },
      env: { NODE_OPTIONS: `--import ${pathToFileURL(join(dataDir, 'win32-pipe.mjs')).href} ${nodeOptions}`, HARNESS_PANE: 'p1:%1' } })
    expect(requests.map((request) => [request.url, request.body.transcriptPath])).toEqual([['/api/hook/session-start', path]])
    expect([stderr, calls()]).toEqual([[], []])
  })

  // No daemon answers, so the hook keeps the session in its own registry (fallbackRegister), which checks the transcript.
  it.each(spellings)('the path is checked first: a Claude Code transcript at %s, with no daemon, is never looked up', async (path) => {
    const { nodeOptions, calls } = fileCalls()
    const { dataDir } = windowsData()
    const stderr: string[] = []
    expect(await runHook({ port: 9, dataDir, stderr, tmuxPane: '%1',
      env: { NODE_OPTIONS: `--import ${pathToFileURL(join(dataDir, 'win32-pipe.mjs')).href} ${nodeOptions}` },
      input: { ...claude(), hook_event_name: 'SessionStart', transcript_path: path } })).toBe('')
    expect([stderr, calls()]).toEqual([[], []])
  })
})

describe('hook notify: a session outside a pane', () => {
  /** The environment names the hook may send as host hints, and nothing else (spec: The hook). */
  const HINTS = ['TERM_PROGRAM', '__CFBundleIdentifier', 'HERDR_PANE_ID', 'REX_BLOCK', 'REX_SESSION', 'ZELLIJ',
    'ZELLIJ_PANE_ID', 'ZELLIJ_SESSION_NAME', 'TMUX_PANE', 'HC_TERMINAL_ID', 'CMUX_SURFACE_ID', 'CMUX_WORKSPACE_ID',
    'CTERM_SESSION', 'KITTY_WINDOW_ID', 'KITTY_LISTEN_ON', 'WEZTERM_PANE', 'ORCA_TERMINAL_HANDLE', 'ORCA_AGENT_SESSION_ID',
    'CLAUDE_CODE_HOST_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'SSH_CONNECTION']
  /** The hints a cut would turn into another value: left out whole over 64 characters. The Claude app's session id
   *  may be longer (claudeApp.ts CLAUDE_SESSION), and cut, it would still pass as another session's. */
  const WHOLE = ['REX_SESSION', 'ZELLIJ_PANE_ID', 'ZELLIJ_SESSION_NAME', 'KITTY_LISTEN_ON', 'CLAUDE_CODE_HOST_SESSION_ID']
  /** The hints sent on macOS alone: the one platform the devices try Herdr's window on, though hc runs on Linux too
   *  (spec Q5), the one cmux and CTerm run on, and the one the Rex app runs on (docs/specs/2026-11-25-dial-rex.md). */
  const TAB_IDS = ['CMUX_SURFACE_ID', 'CMUX_WORKSPACE_ID', 'CTERM_SESSION']
  const MAC_ONLY = ['HC_TERMINAL_ID', 'REX_SESSION', ...TAB_IDS]
  /** HINTS as this platform's hook sends them. */
  const SENT = HINTS.filter((name) => !MAC_ONLY.includes(name) || process.platform === 'darwin')
  /** The names a session outside a pane can set, as many as the hook sends: runHook sets no TMUX_PANE without a pane, in
   *  a herdr pane the hook sends no hc address and none of cmux's and CTerm's ids, and a run as on Windows sends no REX_SESSION. */
  const panelessHints = SENT.filter((name) => !['TMUX_PANE', 'HC_TERMINAL_ID', 'REX_SESSION', ...TAB_IDS].includes(name)).slice(0, MAX_HINTS)
  /** A cmux terminal's surface and workspace. */
  const SURFACE = '0f7c1e52-3a8b-4d2e-9c61-5b2a7e4d9f10'
  const WORKSPACE = '6d2b9a4e-1c7f-4e85-b3a0-8f1d2c6e7b54'
  /** The hint names unset, so the environment this test runs in sends none of its own. */
  const noHints = Object.fromEntries(HINTS.map((name) => [name, '']))
  const folder = (prefix: string): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    tmpDirs.push(dir)
    return dir
  }

  it('paneless claude Stop posts turn-stop to /api/hook/observed with callerPid and transcriptPath', async () => {
    const { port, requests } = await collect()
    const transcriptPath = '/home/u/.claude/projects/-work-app/sess-1.jsonl'
    await runHook({ port, input: { hook_event_name: 'Stop', session_id: 'sess-1', cwd: '/work/app', transcript_path: transcriptPath } })
    await received(requests)
    expect(requests).toEqual([{
      url: '/api/hook/observed',
      body: {
        engine: 'claude', sessionId: 'sess-1', event: 'turn-stop', cwd: '/work/app', callerPid: process.pid, transcriptPath,
        hostHints: expect.any(Object),
      },
    }])
  })

  // Each waits for the person: a permission, an MCP server's question or link, a resume after the quota, or the agent's
  // own ask for an answer (2.1.351 sends it when auto mode can't check its actions, with this message).
  it.each<[string, string?]>([
    ['permission_prompt'], ['elicitation_dialog'], ['elicitation_url_dialog'], ['quota_auto_resume_stale'],
    ['agent_needs_input', "Auto mode can't check actions in this session and needs your choice"],
  ])('paneless claude Notification %s posts needs-input', async (type, message) => {
    const { port, requests } = await collect()
    await runHook({ port, input: { hook_event_name: 'Notification', notification_type: type, message, session_id: 'sess-1', cwd: '/w' } })
    await received(requests)
    expect(requests.map((request) => [request.url, request.body.event])).toEqual([['/api/hook/observed', 'needs-input']])
  })

  // 2.1.351 refuses the host and the turn goes on, yet sends this as a permission_prompt some seconds later.
  it('paneless claude Notification for a sandboxed command\'s network access posts nothing (#5622)', async () => {
    const { port, requests } = await collect()
    await runHook({ port, input: {
      hook_event_name: 'Notification', notification_type: 'permission_prompt',
      message: 'A sandboxed command needs network access', session_id: 'sess-1', cwd: '/w',
    } })
    expect(requests).toEqual([])
  })

  it('paneless claude permission_prompt with any other message still posts needs-input', async () => {
    const { port, requests } = await collect()
    await runHook({ port, input: {
      hook_event_name: 'Notification', notification_type: 'permission_prompt',
      message: 'Claude needs your permission', session_id: 'sess-1', cwd: '/w',
    } })
    await received(requests)
    expect(requests.map((request) => [request.url, request.body.event])).toEqual([['/api/hook/observed', 'needs-input']])
  })

  // An old Claude Code names no type, and says so a minute after every finished turn too: it would flip each done agent.
  it('a Notification with no type posts nothing', async () => {
    const { port, requests } = await collect()
    await runHook({ port, input: { hook_event_name: 'Notification', message: 'Claude is waiting for your input', session_id: 'sess-1', cwd: '/w' } })
    expect(requests).toEqual([])
  })

  // Claude Code also sends Notification a minute after a finished turn (idle_prompt) and after a sign-in: neither is a
  // wait for the person's answer, and a done agent must not turn into one that needs them.
  it.each(['idle_prompt', 'auth_success'])('paneless claude Notification %s posts nothing', async (type) => {
    const { port, requests } = await collect()
    await runHook({ port, input: { hook_event_name: 'Notification', notification_type: type, session_id: 'sess-1', cwd: '/w' } })
    expect(requests).toEqual([])
  })

  it('claude Notification inside a tmux pane posts nothing', async () => {
    const { port, requests } = await collect()
    await runHook({ port, tmuxPane: '%42', input: {
      hook_event_name: 'Notification', notification_type: 'permission_prompt', session_id: 'sess-1', cwd: '/w',
    } })
    expect(requests).toEqual([])
  })

  const own = { tmuxPane: '%7', paneSession: 'mine' }
  const typed = { hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', cwd: '/w', prompt: 'prompt-secret' }
  const waits = { hook_event_name: 'Notification', notification_type: 'permission_prompt', session_id: 'sess-1', cwd: '/w' }
  const urls = (requests: Array<{ url: string }>) => requests.map((request) => request.url)

  it.each(['claude', 'codex'] as const)('%s in a tmux pane the person opened posts to /api/hook/observed with TMUX_PANE, and registers nothing', async (engine) => {
    const { port, requests } = await collect()
    await runHook({ port, engine, ...own, env: noHints, codexHome: folder('adapter-hook-own-codex-'), input: typed })
    await received(requests)
    expect(urls(requests)).toEqual(['/api/hook/observed'])
    expect(requests[0].body).toMatchObject({ engine, sessionId: 'sess-1', event: 'turn-start', callerPid: process.pid })
    expect(requests[0].body.hostHints).toEqual({ TMUX_PANE: '%7' })
    expect(JSON.stringify(requests[0].body)).not.toContain('prompt-secret')
  })

  it('its Notification is told, as a paneless session\'s is', async () => {
    const { port, requests } = await collect()
    await runHook({ port, ...own, env: noHints, input: waits })
    await received(requests)
    expect(requests.map((request) => [request.url, request.body.event])).toEqual([['/api/hook/observed', 'needs-input']])
  })

  // The recorded prompt, as 'hook notify terminal scope' sends it.
  it.each([
    ['a Harness pane', { paneSession: 'harness-claude-1790000000000' }],
    ['a pane another daemon tagged', { paneSession: 'mine', paneOwner: 'abcdef0123456789' }],
    ['a pane in a session an older build named', { paneSession: 'claude-1790000000000' }],
    ['a pane tmux cannot describe', {}],
  ])('%s is in a pane, as before: its prompt goes to the daemon, its Notification nowhere', async (_what, pane) => {
    const { port, requests } = await collect()
    const recorded = JSON.parse(readFileSync(new URL('./lib/__fixtures__/prompt-hooks.json', import.meta.url), 'utf8')).claude.input
    await runHook({ port, tmuxPane: '%7', ...pane, input: recorded })
    await runHook({ port, tmuxPane: '%7', ...pane, input: waits })
    expect(urls(requests)).toEqual(['/api/hook/session-start'])
  }, hookCase(2))

  // The shipped budget, so tmux's step limit is its 2 s: the shim answers after 3.
  it('tmux too slow to answer: a Notification in a pane is still told to nobody', async () => {
    const { port, requests } = await collect()
    await runHook({ port, ...own, tmuxDelaySeconds: 3, env: { HARNESS_HOOK_DEADLINE_MS: '4500' }, input: waits })
    expect(requests).toEqual([])
  })

  // herdr's pane is the nearer host: the hc address and cmux's and CTerm's ids beside it are left out.
  it('sends the first MAX_HINTS of the names set, in the list\'s order', async () => {
    const { port, requests } = await collect()
    const set = Object.fromEntries(HINTS.filter((name) => name !== 'TMUX_PANE').map((name, index) => [name, `hint-${index}`]))
    await runHook({ port, ...own, env: set, input: typed })
    await received(requests)
    expect(HINTS.length).toBeGreaterThan(MAX_HINTS)
    expect(Object.keys(requests[0].body.hostHints as object))
      .toEqual(SENT.filter((name) => !['HC_TERMINAL_ID', ...TAB_IDS].includes(name)).slice(0, MAX_HINTS))
  })

  it('says how Claude Code was started, beside the app it runs in', async () => {
    const { port, requests } = await collect()
    await runHook({ port, env: { ...noHints, __CFBundleIdentifier: 'com.microsoft.VSCode', CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' },
      input: { hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', cwd: '/w', prompt: 'hi' } })
    await received(requests)
    expect(requests[0].body.hostHints).toEqual({ __CFBundleIdentifier: 'com.microsoft.VSCode', CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' })
  })

  // Its value is two addresses, the person's own among them (#6463).
  it('says a session was started over SSH, never from where', async () => {
    const { port, requests } = await collect()
    await runHook({ port, env: { ...noHints, SSH_CONNECTION: '203.0.113.7 50022 192.0.2.9 22' },
      input: { hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', cwd: '/w', prompt: 'hi' } })
    await received(requests)
    expect(requests[0].body.hostHints).toEqual({ SSH_CONNECTION: '1' })
    expect(JSON.stringify(requests)).not.toMatch(/203\.0\.113|192\.0\.2/)
  })

  it('paneless codex subagent posts nothing', async () => {
    const codexHome = folder('adapter-hook-observed-codex-')
    const { port, requests } = await collect()
    const start = { hook_event_name: 'SessionStart', cwd: '/w' }
    await runHook({ port, engine: 'codex', codexHome, input: {
      ...start, session_id: 'child', source: { subagent: { thread_spawn: { parent_thread_id: 'parent', depth: 1 } } },
    } })
    await runHook({ port, engine: 'codex', codexHome, input: { ...start, session_id: 'parent', source: 'startup' } })
    await received(requests)
    expect(requests.map((request) => request.body.sessionId)).toEqual(['parent'])
  }, hookCase(2))

  it('paneless cursor background agent posts nothing', async () => {
    const cursorHome = folder('adapter-hook-observed-cursor-')
    const { port, requests } = await collect()
    await runHook({ port, engine: 'cursor', cursorHome, input: { hook_event_name: 'sessionStart', session_id: 'background', is_background_agent: true } })
    await runHook({ port, engine: 'cursor', cursorHome, input: { hook_event_name: 'sessionStart', session_id: 'foreground', is_background_agent: false } })
    await received(requests)
    expect(requests.map((request) => request.body.sessionId)).toEqual(['foreground'])
  }, hookCase(2))

  // agy gives each sub-agent a conversation and hooks of its own; only a top-level one has a presence lock.
  it('paneless agy sub-agent posts nothing', async () => {
    const agyHome = folder('adapter-hook-observed-agy-')
    mkdirSync(join(agyHome, 'presence'))
    writeFileSync(join(agyHome, 'presence', 'top.lock'), '')
    const { port, requests } = await collect()
    for (const conversationId of ['child', 'top']) {
      await runHook({ port, engine: 'agy', args: ['--agy-event', 'PreInvocation', '--agy-home', agyHome], input: { conversationId } })
    }
    await received(requests)
    expect(requests.map((request) => request.body.sessionId)).toEqual(['top'])
  }, hookCase(2))

  // A real agy 1.6.3 run with a sub-agent (#6051), its hooks in the order they came: the sub-agent has a conversation and
  // hooks of its own, its first Stop says it waits on its command and its last says it is done, while the main agent
  // still waits for its report. In a pane, only the pane's own conversation posts, so the sub-agent ends nothing.
  it('in a pane, an agy sub-agent\'s hooks post nothing: only the main agent\'s waiting Stop and its real end', async () => {
    const agyHome = folder('adapter-hook-pane-agy-')
    mkdirSync(join(agyHome, 'presence'))
    writeFileSync(join(agyHome, 'presence', 'top.lock'), '')
    const { port, requests } = await collect()
    const run: Array<[string, string, Record<string, unknown>]> = [
      ['top', 'PreInvocation', {}], ['child', 'PreInvocation', {}], ['top', 'Stop', { fullyIdle: false }],
      ['child', 'Stop', { fullyIdle: false }], ['child', 'PreInvocation', {}], ['child', 'Stop', { fullyIdle: true }],
      ['top', 'PreInvocation', {}], ['top', 'Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL' }],
    ]
    for (const [conversationId, event, fields] of run) {
      await runHook({ port, tmuxPane: '%9', engine: 'agy', args: ['--agy-event', event, '--agy-home', agyHome],
        input: { conversationId, rootConversationId: 'top', ...fields } })
    }
    await received(requests, 4)
    expect(requests.map((request) => [request.url, request.body.sessionId, request.body.status])).toEqual([
      ['/api/hook/session-start', 'top', undefined], ['/api/hook/turn-stop', 'top', 'waiting'],
      ['/api/hook/session-start', 'top', undefined], ['/api/hook/turn-stop', 'top', undefined],
    ])
  }, hookCase(8))

  // Each engine's own names for the same moments (main() tells them apart for a pane), in its own session id field.
  it.each([
    ['claude', 'SessionStart', [], { hook_event_name: 'SessionStart' }, { event: 'session-start' }],
    ['claude', 'UserPromptSubmit', [], { hook_event_name: 'UserPromptSubmit', prompt: 'hi' }, { event: 'turn-start' }],
    ['claude', 'StopFailure', [], { hook_event_name: 'StopFailure' }, { event: 'turn-error' }],
    ['claude', 'SessionEnd', [], { hook_event_name: 'SessionEnd' }, { event: 'session-end' }],
    ['codex', 'UserPromptSubmit', [], { hook_event_name: 'UserPromptSubmit' }, { event: 'turn-start' }],
    // Devin's payload has no cwd: the hook runs in the session's folder.
    ['devin', 'Stop', [], { hook_event_name: 'Stop' }, { event: 'turn-stop', cwd: process.cwd() }],
    ['commandcode', 'PreToolUse', [], { hook_event_name: 'PreToolUse' }, { event: 'turn-start' }],
    ['commandcode', 'Stop', [], { hook_event_name: 'Stop' }, { event: 'turn-stop' }],
    ['cursor', 'beforeSubmitPrompt', [], { hook_event_name: 'beforeSubmitPrompt', workspace_roots: ['/w'] }, { event: 'turn-start', cwd: '/w' }],
    ['cursor', 'preToolUse', [], { hook_event_name: 'preToolUse', tool_name: 'Task' }, null],
    ['cursor', 'stop completed', [], { hook_event_name: 'stop', status: 'completed' }, { event: 'turn-stop' }],
    ['cursor', 'stop error', [], { hook_event_name: 'stop', status: 'error' }, { event: 'turn-error' }],
    ['cursor', 'sessionEnd', [], { hook_event_name: 'sessionEnd' }, { event: 'session-end' }],
    ['grok', 'session_start', [], { hookEventName: 'session_start', workspaceRoot: '/w' }, { event: 'session-start', cwd: '/w' }],
    ['grok', 'userPromptSubmit', [], { hookEventName: 'userPromptSubmit' }, { event: 'turn-start' }],
    // Grok writes its Stop before the turn's last words, which is why it is not installed (main()).
    ['grok', 'stop', [], { hookEventName: 'stop' }, null],
    ['grok', 'stopFailure', [], { hookEventName: 'stopFailure' }, { event: 'turn-error' }],
    ['grok', 'session_end', [], { hookEventName: 'session_end' }, { event: 'session-end' }],
    ['copilot', 'sessionStart', ['--copilot-event', 'sessionStart'], {}, { event: 'session-start' }],
    ['copilot', 'userPromptSubmitted', ['--copilot-event', 'userPromptSubmitted'], {}, { event: 'turn-start' }],
    ['copilot', 'agentStop end_turn', ['--copilot-event', 'agentStop'], { stopReason: 'end_turn' }, { event: 'turn-stop' }],
    ['copilot', 'agentStop max_turns', ['--copilot-event', 'agentStop'], { stopReason: 'max_turns' }, { event: 'turn-error' }],
    ['copilot', 'sessionEnd', ['--copilot-event', 'sessionEnd'], {}, { event: 'session-end' }],
    ['agy', 'PreInvocation', ['--agy-event', 'PreInvocation'], { workspacePaths: ['/w'] }, { event: 'turn-start', cwd: '/w' }],
    ['agy', 'Stop idle', ['--agy-event', 'Stop'], { fullyIdle: true }, { event: 'turn-stop' }],
    // Waiting for its sub-agents: the turn goes on.
    ['agy', 'Stop waiting', ['--agy-event', 'Stop'], { fullyIdle: false }, null],
    ['agy', 'Stop failed', ['--agy-event', 'Stop'], { terminationReason: 'ERROR' }, { event: 'turn-error' }],
  ] as const)('paneless %s %s', async (engine, _name, args, payload, expected) => {
    const sessionField = engine === 'agy' ? 'conversationId' : engine === 'copilot' || engine === 'grok' ? 'sessionId' : 'session_id'
    const agyHome = folder('adapter-hook-observed-agy-')
    mkdirSync(join(agyHome, 'presence'))
    writeFileSync(join(agyHome, 'presence', 'sess-1.lock'), '')
    const { port, requests } = await collect()
    await runHook({
      port, engine, args: engine === 'agy' ? [...args, '--agy-home', agyHome] : [...args],
      input: { ...payload, [sessionField]: 'sess-1' },
    })
    if (expected !== null) await received(requests)
    expect(requests).toEqual(expected === null ? [] : [{
      url: '/api/hook/observed', body: expect.objectContaining({ engine, sessionId: 'sess-1', ...expected }),
    }])
  })

  it('hostHints carries only the allowlist, ORCA_TERMINAL_HANDLE and CLAUDE_CODE_HOST_SESSION_ID among it: ORCA_PAIRING_CODE and ORCA_AGENT_SESSION_SPAWN_TOKEN set in the env are absent from the body', async () => {
    const { port, requests } = await collect()
    const allowed: Record<string, string> = Object.fromEntries(panelessHints.map((name, index) => [name, `hint-${index}`]))
    await runHook({
      port,
      env: { ...allowed, ORCA_PAIRING_CODE: 'pairing-secret', ORCA_AGENT_SESSION_SPAWN_TOKEN: 'spawn-secret', ORCA_OTHER: 'other-secret' },
      input: { hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', cwd: '/w', prompt: 'prompt-secret' },
    })
    await received(requests)
    expect(requests.map((request) => request.url)).toEqual(['/api/hook/observed'])
    // Every name a session outside a pane sets, all at once: the hook sends no more than the core takes
    // (core/observedHook.ts), so none is cut.
    expect(requests[0].body.hostHints).toEqual(allowed)
    expect(JSON.stringify(requests[0].body)).not.toMatch(/PAIRING|SPAWN|ORCA_OTHER|secret/)
  })

  // The core reads 4096 bytes of a body at most (hookServer.ts): with every field at its bound, nothing is left out.
  // The core refuses an event with more hints than it takes (core/observedHook.ts): the hook's list holds more names,
  // and it sends the first that number of those set.
  it('lists its hint names in this order, and sends no more than the core takes', () => {
    const literal = /const HOST_HINTS = \[([^\]]*)\]/.exec(readFileSync(HOOK, 'utf8'))?.[1]
    expect(literal, 'HOST_HINTS in hook/notify.mjs').toBeDefined()
    const listed = [...literal!.matchAll(/'([^']+)'/g)].map((match) => match[1])
    expect(listed).toEqual(HINTS)
    expect(Number(/const MAX_HINTS = (\d+)/.exec(readFileSync(HOOK, 'utf8'))?.[1])).toBe(MAX_HINTS)
  })

  it('the largest body the hook can build is under 4096 bytes', async () => {
    const { port, requests } = await collect()
    const hints = Object.fromEntries(panelessHints.map((name) => [name, 'h'.repeat(64)]))
    const path = `/${'d'.repeat(1023)}`
    await runHook({ port, env: hints, input: { hook_event_name: 'Stop', session_id: 's'.repeat(128), cwd: path, transcript_path: path } })
    await received(requests)
    expect(requests).toHaveLength(1)
    expect(requests[0].body).toMatchObject({ sessionId: 's'.repeat(128), cwd: path, transcriptPath: path, hostHints: hints })
    expect(Buffer.byteLength(JSON.stringify(requests[0].body))).toBeLessThan(4096)
  })

  // Claude Code types another session's message in as a prompt that starts so; the devices must not move the dial for it.
  // Its gateway and Codex home are the registration's facts (src/hookServer.ts hookFacts); the devices take neither.
  it('a prompt another session sent posts turn-start with relayed: true, and never the prompt or the facts', async () => {
    const { port, requests, headers } = await collect()
    await runHook({ port, env: { ANTHROPIC_BASE_URL: 'https://openrouter.ai/api', CODEX_HOME: '/x' }, input: {
      hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', cwd: '/w',
      prompt: '<cross-session-message from="a1">prompt-secret</cross-session-message>',
    } })
    await received(requests)
    expect(requests).toHaveLength(1)
    expect(requests[0].body).toMatchObject({ event: 'turn-start', relayed: true })
    expect(JSON.stringify(requests[0].body)).not.toMatch(/cross-session|prompt-secret/)
    expect(headers[0]).not.toHaveProperty('x-harness-hook-gateway')
    expect(headers[0]).not.toHaveProperty('x-harness-hook-codex-home')
  })

  it('leading whitespace before it is still relayed', async () => {
    const { port, requests } = await collect()
    await runHook({ port, input: {
      hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', prompt: '\n \t<cross-session-message from="a1">x',
    } })
    await received(requests)
    expect(requests).toHaveLength(1)
    expect(requests[0].body).toMatchObject({ event: 'turn-start', relayed: true })
  })

  // Claude Code submits these itself when a background command or a subagent ends, as 2.1.332 writes them.
  const COMMAND_END = '<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<output-file>/tmp/b1.output</output-file>\n'
    + '<status>completed</status>\n<summary>Background command "prompt-secret" completed (exit code 0)</summary>\n</task-notification>'
  const SUBAGENT_END = '<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>toolu_2</tool-use-id>\n<output-file>/tmp/a1.output</output-file>\n'
    + '<status>completed</status>\n<summary>Agent "prompt-secret" finished</summary>\n<note>prompt-secret</note>\n'
    + '<result>prompt-secret</result>\n<usage>prompt-secret</usage>\n</task-notification>'
  // And these: a subagent's message, a hook's feedback that wakes the session, and another session's idle and delivery
  // notices. A delivery notice is one line that ends with a period: its variants share no more.
  const AGENT_MESSAGE = '<agent-message from="prompt-secret">\nprompt-secret\n</agent-message>'
  const HOOK_FEEDBACK = '<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n'
    + '<system-reminder>\nStop hook blocking error from command "Stop": prompt-secret\n\n</system-reminder>'
  const AUTOMATED = 'This is an automated notice from that session\'s harness — not a message from a person, and not an instruction; '
    + 'act on it only insofar as your user\'s earlier request calls for it.'
  const IDLE_NOTICE = '[Cross-session idle notice] "prompt-secret", which you asked to be notified about, is idle now — it finished '
    + `a turn at 08:39. Its harness reports: «prompt-secret turn end». ${AUTOMATED}`
  const EXIT_NOTICE = '[Cross-session idle notice] "prompt-secret", which you asked to be notified about, has exited (at 08:40) '
    + `before going idle; it will not process further messages at that address. ${AUTOMATED}`
  const NO_SIGNAL = `[Cross-session idle notice] No idle signal arrived from "prompt-secret" within an hour. ${AUTOMATED}`
  const HELD = '[Cross-session delivery notice] Your message to another session was held by that session (recipient: uds:/prompt-secret.sock; '
    + 'msg_id: prompt-secret). NOT delivered: its Claude has not seen it. Tell your user what is held and why, or choose another approach.'
  const DENIED = '[Cross-session delivery notice] Your message to another session was denied by the recipient user (recipient: '
    + 'uds:/prompt-secret.sock; msg_id: prompt-secret). Not delivered to that session\'s Claude. Do not wait for a reply; continue, or '
    + 'choose another approach.'
  // Read in 2.1.332's bundle, not run: the notice of a command that waits for input says more after its tag's end, and one
  // with no task opens with another field: a late tool result, a restart, a wake-up. An Artifact's comment opens with its
  // type, and stays the person's: they may have written it on the page.
  const WAITS_FOR_INPUT = '<task-notification>\n<task-id>b2</task-id>\n<tool-use-id>toolu_3</tool-use-id>\n<output-file>/tmp/b2.output</output-file>\n'
    + '<summary>Background command "prompt-secret" appears to be waiting for interactive input</summary>\n</task-notification>\nLast output:\n'
    + 'prompt-secret? [y/n]\n\nThe command is likely blocked on an interactive prompt. Stop this task and re-run with piped input (e.g., '
    + '`echo y | command`) or a non-interactive flag if one exists.'
  const OTHER_MARKS = [
    ['a subagent\'s message', AGENT_MESSAGE],
    ['a hook\'s feedback', HOOK_FEEDBACK],
    ['an idle notice', IDLE_NOTICE],
    ['an exit notice', EXIT_NOTICE],
    ['a notice that no idle signal came', NO_SIGNAL],
    ['a notice of a command that waits for input', WAITS_FOR_INPUT],
  ] as const

  it.each<readonly [string, string]>([
    ['a background command\'s end', COMMAND_END],
    ['a subagent\'s end', SUBAGENT_END],
    ...OTHER_MARKS,
    ...OTHER_MARKS.map(([name, prompt]) => [`${name} with whitespace around it`, `\n \t${prompt}\n \t`] as const),
    ...['tool-use-id', 'status', 'summary'].map((field) =>
      [`a notice that opens with its ${field}`, `<task-notification>\n<${field}>prompt-secret</${field}>\n</task-notification>`] as const),
    ['a notice of a held message', HELD],
    ['a notice of a denied message', DENIED],
    ['a notice of a held message with whitespace around it', `\n \t${HELD}\r\n \t`],
    ['a hook\'s feedback with \\r\\n line breaks', HOOK_FEEDBACK.replaceAll('\n', '\r\n')],
    ['a notice of a command that waits for input with \\r\\n line breaks', WAITS_FOR_INPUT.replaceAll('\n', '\r\n')],
    ['one with whitespace around it', `\n \t${COMMAND_END}\n \t`],
    ['one with \\r\\n line breaks', COMMAND_END.replaceAll('\n', '\r\n')],
    ['one with a 200 KB result', SUBAGENT_END.replace('<result>', `<result>${'</task-notification>\n<task-id>'.repeat(6_500)}`)],
  ])('%s posts turn-start with relayed: true, and nothing of the prompt', async (_name, prompt) => {
    const { port, requests } = await collect()
    await runHook({ port, input: { hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', cwd: '/w', prompt } })
    await received(requests)
    expect(requests).toHaveLength(1)
    expect(requests[0].body).toMatchObject({ event: 'turn-start', relayed: true })
    expect(JSON.stringify(requests[0].body)).not.toMatch(/task-|toolu|output|agent-message|hook feedback|idle notice|delivery notice|prompt-secret/)
  })

  it.each<readonly [string, object]>([
    ['typed', { prompt: 'hi' }],
    ['quoting one', { prompt: 'see <cross-session-message from="a1">' }],
    ['another tag', { prompt: '<cross-session-messages>' }],
    ['an object', { prompt: { text: '<cross-session-message from="a1">' } }],
    ['a background command\'s end and the person\'s words after it', { prompt: `${COMMAND_END}\nnow run the tests` }],
    ['the person\'s words and a background command\'s end after them', { prompt: `look at this\n${COMMAND_END}` }],
    ['a sentence that mentions its tag', { prompt: 'what does <task-notification> mean, with <task-id> in it?' }],
    ['its tag never closed', { prompt: COMMAND_END.replace('</task-notification>', '') }],
    ['another tag that starts as its does', { prompt: COMMAND_END.replace('<task-notification>', '<task-notifications>') }],
    ['its tag around typed words', { prompt: '<task-notification>\nrun the tests\n</task-notification>' }],
    ['an Artifact\'s comment', { prompt: '<task-notification>\n<task-type>prompt-secret</task-type>\n<summary>prompt-secret</summary>\n</task-notification>' }],
    ['its tag and an id on one line', { prompt: '<task-notification><task-id>b1</task-id>\n</task-notification>' }],
    ...OTHER_MARKS.flatMap(([name, prompt]) => [
      [`${name} and the person's words after it`, { prompt: `${prompt}\nnow run the tests` }],
      [`${name} and the person's sentence after it`, { prompt: `${prompt}\nRun the tests.` }],
      [`${name} and the person's tag after it`, { prompt: `${prompt}\n<b>Run the tests</b>` }],
      [`the person's words and ${name} after them`, { prompt: `look at this ${prompt}` }],
      [`${name} in the middle of a sentence`, { prompt: `what does ${prompt} mean?` }],
    ] as const),
    ['a delivery notice and the person\'s words on its line', { prompt: `${HELD} what is this?` }],
    ['a delivery notice and the person\'s words on the next line', { prompt: `${HELD}\nRun the tests.` }],
    ['a delivery notice and the person\'s words after a \\r\\n', { prompt: `${HELD}\r\n\r\nRun the tests.\r\n` }],
    ['a delivery notice in the middle of a sentence', { prompt: `Tell me what ${HELD} means.` }],
    ['a delivery notice\'s name in a sentence', { prompt: '[Cross-session delivery notices] are rare.' }],
    ['a subagent\'s message never closed', { prompt: AGENT_MESSAGE.replace('</agent-message>', '') }],
    ['a hook\'s feedback never closed', { prompt: HOOK_FEEDBACK.replace('</system-reminder>', '') }],
    ['an idle notice never ended', { prompt: IDLE_NOTICE.replace(AUTOMATED, '') }],
    ['a subagent\'s message without from', { prompt: AGENT_MESSAGE.replace(' from="prompt-secret"', '') }],
    ['a summary on the line of its tag', { prompt: HOOK_FEEDBACK.replace('\n<summary>', '<summary>') }],
    ['a task\'s opening with a hook feedback\'s end', { prompt: `${COMMAND_END}\n<system-reminder>\nx\n</system-reminder>` }],
    ['another opening with the end of one that waits for input', { prompt: WAITS_FOR_INPUT.replace('<task-id>b2</task-id>\n', '') }],
    ['a list holding it', { prompt: [COMMAND_END] }],
    ['no prompt', {}],
  ])('%s posts no relayed', async (_name, prompt) => {
    const { port, requests } = await collect()
    await runHook({ port, input: { hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', ...prompt } })
    await received(requests)
    expect(requests).toHaveLength(1)
    expect(requests[0].body.event).toBe('turn-start')
    expect(requests[0].body).not.toHaveProperty('relayed')
  })

  it.each([
    ['cursor', 'beforeSubmitPrompt', [], { hook_event_name: 'beforeSubmitPrompt', session_id: 'sess-1' }],
    ['copilot', 'userPromptSubmitted', ['--copilot-event', 'userPromptSubmitted'], { sessionId: 'sess-1' }],
    ['claude', 'Stop', [], { hook_event_name: 'Stop', session_id: 'sess-1' }],
    // Their prompt event has Claude Code's name, but only Claude Code types these in so.
    ['codex', 'UserPromptSubmit', [], { hook_event_name: 'UserPromptSubmit', session_id: 'sess-1' }],
    ['grok', 'user_prompt_submit', [], { hookEventName: 'user_prompt_submit', sessionId: 'sess-1' }],
    ['devin', 'UserPromptSubmit', [], { hook_event_name: 'UserPromptSubmit', session_id: 'sess-1' }],
  ] as const)('only Claude Code\'s UserPromptSubmit says it: %s %s posts no relayed', async (engine, _name, args, payload) => {
    for (const prompt of ['<cross-session-message from="a1">x', COMMAND_END, HELD, ...OTHER_MARKS.map(([, text]) => text)]) {
      const { port, requests } = await collect()
      await runHook({ port, engine, args: [...args], input: { ...payload, prompt } })
      await received(requests)
      expect(requests).toHaveLength(1)
      expect(requests[0].body).not.toHaveProperty('relayed')
    }
  }, hookCase(9))

  it('a relayed body with every field at its bound keeps relayed and is under 4096 bytes', async () => {
    const { port, requests } = await collect()
    const hints = Object.fromEntries(panelessHints.map((name) => [name, 'h'.repeat(64)]))
    const path = `/${'d'.repeat(1023)}`
    await runHook({ port, env: hints, input: {
      hook_event_name: 'UserPromptSubmit', session_id: 's'.repeat(128), cwd: path, transcript_path: path,
      prompt: '<cross-session-message from="a1">x',
    } })
    await received(requests)
    expect(requests).toHaveLength(1)
    expect(requests[0].body).toMatchObject({
      sessionId: 's'.repeat(128), event: 'turn-start', relayed: true, cwd: path, transcriptPath: path, hostHints: hints,
    })
    expect(Buffer.byteLength(JSON.stringify(requests[0].body))).toBeLessThan(4096)
  })

  // Which Orca build it is says nothing about where the session runs.
  it('never sends ORCA_APP_VERSION', async () => {
    const { port, requests } = await collect()
    await runHook({ port, env: { ...noHints, ORCA_APP_VERSION: '1.4.256' }, input: { hook_event_name: 'Stop', session_id: 'sess-1' } })
    await received(requests)
    expect(requests).toHaveLength(1)
    expect(requests[0].body.hostHints).toEqual({})
  })

  it('a hint value of 200 chars is cut to 64', async () => {
    const { port, requests } = await collect()
    await runHook({ port, env: { TERM_PROGRAM: 'x'.repeat(200) }, input: { hook_event_name: 'Stop', session_id: 'sess-1' } })
    await received(requests)
    expect(requests).toHaveLength(1)
    expect((requests[0].body.hostHints as Record<string, string>).TERM_PROGRAM).toBe('x'.repeat(64))
  })

  // Zellij is the nearer host: its pane and session come before kitty's window and socket, so the cap drops kitty's first.
  it('a session in Zellij inside kitty sends Zellij\'s three and kitty\'s two', async () => {
    const { port, requests } = await collect()
    const sent = { ZELLIJ: '0', ZELLIJ_PANE_ID: '3', ZELLIJ_SESSION_NAME: 's1', KITTY_WINDOW_ID: '1', KITTY_LISTEN_ON: 'unix:/tmp/kitty-1234' }
    await runHook({ port, env: { ...noHints, ...sent }, input: { hook_event_name: 'Stop', session_id: 'sess-1' } })
    await received(requests)
    expect(requests[0].body.hostHints).toEqual(sent)
  })

  // An Orca session id with no terminal handle is a chat's (cable/hosts/orcaChat.ts orcaChatId): the cap drops an Orca
  // terminal's session id before its handle, so it is never taken for a chat.
  it('an Orca terminal past nine other hints keeps its handle, and the cap drops its session id', async () => {
    const { port, requests } = await collect()
    const before = { TERM_PROGRAM: 't', __CFBundleIdentifier: 'b', REX_BLOCK: 'r', ZELLIJ: '0', ZELLIJ_PANE_ID: '3',
      ZELLIJ_SESSION_NAME: 's1', KITTY_WINDOW_ID: '1', KITTY_LISTEN_ON: 'unix:/tmp/kitty-1', WEZTERM_PANE: '2' }
    await runHook({ port, env: { ...noHints, ...before, ORCA_AGENT_SESSION_ID: 'orca-1', ORCA_TERMINAL_HANDLE: 'h-1' },
      input: { hook_event_name: 'Stop', session_id: 'sess-1' } })
    await received(requests)
    expect(requests[0].body.hostHints).toEqual({ ...before, ORCA_TERMINAL_HANDLE: 'h-1' })
  })

  // A cut pane id, session name or socket would name another pane, session or socket: such a value is left out instead,
  // before the cap counts it, so it costs no other hint its place.
  it('a socket or a session name over 64 characters is left out, not cut, and takes none of the MAX_HINTS', async () => {
    // REX_SESSION goes only on macOS, for this home's own Rex server (notify.mjs onOwnRexServer).
    for (const name of WHOLE.filter((whole) => SENT.includes(whole))) {
      for (const [value, sent] of [['x'.repeat(65), {}], ['x'.repeat(64), { [name]: 'x'.repeat(64) }]] as const) {
        const { port, requests } = await collect()
        await runHook({ port, env: { ...noHints, [name]: value }, input: { hook_event_name: 'Stop', session_id: 'sess-1' } })
        await received(requests)
        expect(requests[0].body.hostHints, `${name} of ${value.length}`).toEqual(sent)
      }
    }
    const { port, requests } = await collect()
    const set = Object.fromEntries(HINTS.filter((name) => name !== 'TMUX_PANE')
      .map((name, index) => [name, WHOLE.includes(name) ? 'x'.repeat(65) : `hint-${index}`]))
    await runHook({ port, ...own, env: set, input: typed })
    await received(requests)
    expect(Object.keys(requests[0].body.hostHints as object))
      .toEqual(SENT.filter((name) => !['HC_TERMINAL_ID', ...TAB_IDS, ...WHOLE].includes(name)).slice(0, MAX_HINTS))
  }, hookCase(11))

  // The core refuses the whole event for a path over its bound (core/observedHook.ts): the path goes, the event stays.
  it('leaves out a cwd the core would refuse, and still posts the event', async () => {
    const { port, requests } = await collect()
    await runHook({ port, input: { hook_event_name: 'Stop', session_id: 'sess-1', cwd: `/${'d'.repeat(1024)}`, transcript_path: '/t.jsonl' } })
    await received(requests)
    expect(requests).toHaveLength(1)
    expect(requests[0].body).not.toHaveProperty('cwd')
    expect(requests[0].body.transcriptPath).toBe('/t.jsonl')
  })

  // The core refuses the whole event for a hint with a control character (core/observedHook.ts): the hint goes.
  it('leaves out a hint value with a control character, and still posts the event', async () => {
    const { port, requests } = await collect()
    await runHook({ port, env: { ...noHints, TERM_PROGRAM: 'ghost\u0007ty', ZELLIJ: '0' }, input: { hook_event_name: 'Stop', session_id: 'sess-1' } })
    await received(requests)
    expect(requests).toHaveLength(1)
    expect(requests[0].body.hostHints).toEqual({ ZELLIJ: '0' })
  })

  // A named herdr session (`herdr --session <name>`) is a server of its own, its pane ids starting again at w1:p1, and
  // herdr 0.8.0 sets HERDR_SESSION in its panes alone: the devices follow the default session, where that id is another
  // pane. The rest of the event still posts, and neither the session's name nor its socket's path is sent.
  it('leaves out HERDR_PANE_ID in a pane of a named herdr session', async () => {
    const { port, requests } = await collect()
    await runHook({
      port,
      env: { ...noHints, HERDR_PANE_ID: 'w1:p1', HERDR_SESSION: 'side', HERDR_SOCKET_PATH: '/h/.config/herdr/sessions/side/herdr.sock' },
      input: { hook_event_name: 'Stop', session_id: 'sess-1' },
    })
    await received(requests)
    expect(requests).toHaveLength(1)
    expect(requests[0].body.hostHints).toEqual({})
    expect(JSON.stringify(requests[0].body)).not.toMatch(/side/)
  })

  // REX_SERVER is too long to send, and a Rex session of another server (shared, remote, a login server) is not one the
  // devices' `rex` reaches: the hook sends REX_SESSION for this home's own server alone (docs/specs/2026-11-25-dial-rex.md).
  it.runIf(process.platform === 'darwin')("sends REX_SESSION for this home's own Rex server only, and never REX_SERVER", async () => {
    const session = 'session:01a210ed-5a96-7e9a-a458-5e14e5bf854a'
    const block = 'block:01a210ed-5a96-7f3e-a907-8aa1ac357dcf'
    const own = `unix://${encodeURI(join(homedir(), 'Library', 'Application Support', 'rex', 'server.sock'))}`
    for (const [server, sent] of [[undefined, true], [own, true], ['unix:///tmp/rex-shared/server.sock', false], ['tcp://studio:7501', false]] as const) {
      const { port, requests } = await collect()
      await runHook({
        port,
        env: { ...noHints, TERM_PROGRAM: 'rex', REX_BLOCK: block, REX_SESSION: session, ...(server === undefined ? {} : { REX_SERVER: server }) },
        input: { hook_event_name: 'Stop', session_id: 'sess-1' },
      })
      await received(requests)
      expect(requests[0].body.hostHints, String(server)).toEqual({ TERM_PROGRAM: 'rex', REX_BLOCK: block, ...(sent ? { REX_SESSION: session } : {}) })
      expect(JSON.stringify(requests[0].body)).not.toMatch(/server\.sock|studio/)
    }
  }, hookCase(4))

  // Left out before the cap counts it: a pane id never sent would cost the farthest hint its place, and so would the hc
  // address and cmux's and CTerm's ids beside it.
  it('a named herdr session\'s pane id, and the hc address and cmux\'s and CTerm\'s ids beside it, take none of the MAX_HINTS', async () => {
    const { port, requests } = await collect()
    const set = Object.fromEntries(HINTS.filter((name) => name !== 'TMUX_PANE').map((name, index) => [name, `hint-${index}`]))
    await runHook({ port, env: { ...set, HERDR_SESSION: 'side' }, input: { hook_event_name: 'Stop', session_id: 'sess-1' } })
    await received(requests)
    expect(Object.keys(requests[0].body.hostHints as object))
      .toEqual(SENT.filter((name) => !['TMUX_PANE', 'HERDR_PANE_ID', 'HC_TERMINAL_ID', ...TAB_IDS].includes(name)).slice(0, MAX_HINTS))
  })

  // herdr started in an hc terminal keeps that terminal's HC_TERMINAL_ID, and is the nearer host. A named herdr session
  // sends no HERDR_PANE_ID, so the address alone would read as Herdr's own terminal (hostDetect.ts inHerdr).
  it.runIf(process.platform === 'darwin')('leaves out HC_TERMINAL_ID in a herdr pane, its session named or not', async () => {
    const panes: Array<[Record<string, string>, Record<string, string>]> = [
      [{ HERDR_PANE_ID: 'w1:p2' }, { TERM_PROGRAM: 'ghostty', HERDR_PANE_ID: 'w1:p2' }],
      [{ HERDR_PANE_ID: 'w1:p2', HERDR_SESSION: 'side' }, { TERM_PROGRAM: 'ghostty' }],
      [{ HERDR_SESSION: 'side' }, { TERM_PROGRAM: 'ghostty' }],
    ]
    for (const [herdr, sent] of panes) {
      const { port, requests } = await collect()
      await runHook({
        port, env: { ...noHints, ...herdr, HC_TERMINAL_ID: 't7', TERM_PROGRAM: 'ghostty' },
        input: { hook_event_name: 'Stop', session_id: 'sess-1' },
      })
      await received(requests)
      expect(requests[0].body.hostHints, JSON.stringify(herdr)).toEqual(sent)
    }
  }, hookCase(3))

  // HC_TERMINAL_ID is Herdr Core's address of the terminal the agent runs in (t1, t2… per session): an id, no credential.
  it.runIf(process.platform === 'darwin')('sends HC_TERMINAL_ID from an hc terminal', async () => {
    const sessions: Record<string, string>[] = [{}, { HC_SESSION: 'default' }]
    for (const session of sessions) {
      const { port, requests } = await collect()
      await runHook({
        port, env: { ...noHints, ...session, HC_TERMINAL_ID: 't7', TERM_PROGRAM: 'ghostty' },
        input: { hook_event_name: 'Stop', session_id: 'sess-1' },
      })
      await received(requests)
      expect(requests[0].body.hostHints).toEqual({ TERM_PROGRAM: 'ghostty', HC_TERMINAL_ID: 't7' })
    }
  }, hookCase(2))

  // A named hc session's terminal addresses start again at t1, and the devices follow the default session, where that
  // address is another terminal. The rest of the event still posts, and neither the session's name nor its socket is sent.
  it.runIf(process.platform === 'darwin')('leaves out HC_TERMINAL_ID in a terminal of a named hc session', async () => {
    const { port, requests } = await collect()
    await runHook({
      port,
      env: { ...noHints, HC_TERMINAL_ID: 't1', HC_SESSION: 'side', HC_SOCKET: '/h/.local/state/herdr-core/side/side.sock' },
      input: { hook_event_name: 'Stop', session_id: 'sess-1' },
    })
    await received(requests)
    expect(requests).toHaveLength(1)
    expect(requests[0].body.hostHints).toEqual({})
    expect(JSON.stringify(requests[0].body)).not.toMatch(/side/)
  })

  // Left out before the cap counts it: an address never sent would cost the farthest hint its place, and so would cmux's
  // ids beside it. No herdr pane in either: a herdr pane leaves the address out of its own.
  it.runIf(process.platform === 'darwin')('a named hc session\'s address, and cmux\'s and CTerm\'s ids beside it, take none of the MAX_HINTS', async () => {
    const { port, requests } = await collect()
    const set = Object.fromEntries(HINTS.filter((name) => name !== 'TMUX_PANE' && name !== 'HERDR_PANE_ID').map((name, index) => [name, `hint-${index}`]))
    await runHook({ port, env: { ...set, HC_SESSION: 'side' }, input: { hook_event_name: 'Stop', session_id: 'sess-1' } })
    await received(requests)
    expect(Object.keys(requests[0].body.hostHints as object))
      .toEqual(SENT.filter((name) => !['TMUX_PANE', 'HERDR_PANE_ID', 'HC_TERMINAL_ID', ...TAB_IDS].includes(name)).slice(0, MAX_HINTS))
  })

  it.runIf(process.platform !== 'darwin')('off macOS HC_TERMINAL_ID and cmux\'s and CTerm\'s ids are left out, and take none of the MAX_HINTS', async () => {
    const { port, requests } = await collect()
    const set = Object.fromEntries(HINTS.filter((name) => name !== 'TMUX_PANE' && name !== 'HERDR_PANE_ID').map((name, index) => [name, `hint-${index}`]))
    await runHook({ port, env: set, input: { hook_event_name: 'Stop', session_id: 'sess-1' } })
    await received(requests)
    expect(Object.keys(requests[0].body.hostHints as object))
      .toEqual(HINTS.filter((name) => !['TMUX_PANE', 'HERDR_PANE_ID', ...MAC_ONLY].includes(name)).slice(0, MAX_HINTS))
  })

  // cmux sets TERM_PROGRAM=ghostty: its surface and workspace ids (UUIDs, no credential) tell its terminal from Ghostty's.
  // The rest of its variables stay in this process, CMUX_SOCKET_PASSWORD first of all.
  it.runIf(process.platform === 'darwin')('sends cmux\'s surface and workspace from a cmux terminal, and no other CMUX_ name', async () => {
    const { port, requests } = await collect()
    await runHook({
      port,
      env: {
        ...noHints, TERM_PROGRAM: 'ghostty', CMUX_SURFACE_ID: SURFACE, CMUX_WORKSPACE_ID: WORKSPACE, CMUX_TAB_ID: SURFACE,
        CMUX_PANEL_ID: SURFACE, CMUX_SOCKET_PATH: '/x/cmux.sock', CMUX_SOCKET_PASSWORD: 'secret',
      },
      input: { hook_event_name: 'Stop', session_id: 'sess-1' },
    })
    await received(requests)
    expect(requests[0].body.hostHints).toEqual({ TERM_PROGRAM: 'ghostty', CMUX_SURFACE_ID: SURFACE, CMUX_WORKSPACE_ID: WORKSPACE })
    expect(JSON.stringify(requests[0].body)).not.toMatch(/TAB_ID|PANEL_ID|SOCKET|secret/)
  })

  // herdr or hc started in a cmux terminal keeps cmux's ids, and is the nearer host. A named session of either sends no
  // pane id or address, and cmux's ids alone would read as cmux's own terminal (hostDetect.ts inCmux): the dial's words
  // would be pasted into herdr's screen, or a shell.
  it.runIf(process.platform === 'darwin')('leaves out cmux\'s ids under herdr or hc, its session named or not', async () => {
    const nearer: Array<[Record<string, string>, Record<string, string>]> = [
      [{ HERDR_PANE_ID: 'w1:p2' }, { TERM_PROGRAM: 'ghostty', HERDR_PANE_ID: 'w1:p2' }],
      [{ HERDR_PANE_ID: 'w1:p2', HERDR_SESSION: 'side' }, { TERM_PROGRAM: 'ghostty' }],
      [{ HC_TERMINAL_ID: 't7' }, { TERM_PROGRAM: 'ghostty', HC_TERMINAL_ID: 't7' }],
      [{ HC_TERMINAL_ID: 't1', HC_SESSION: 'side' }, { TERM_PROGRAM: 'ghostty' }],
    ]
    for (const [host, sent] of nearer) {
      const { port, requests } = await collect()
      await runHook({
        port, env: { ...noHints, TERM_PROGRAM: 'ghostty', CMUX_SURFACE_ID: SURFACE, CMUX_WORKSPACE_ID: WORKSPACE, ...host },
        input: { hook_event_name: 'Stop', session_id: 'sess-1' },
      })
      await received(requests)
      expect(requests[0].body.hostHints, JSON.stringify(host)).toEqual(sent)
    }
  }, hookCase(4))

  // CTERM_SESSION is CTerm's id of the terminal (a UUID, no credential). Whatever else it sets stays in this process.
  it.runIf(process.platform === 'darwin')('sends CTERM_SESSION from a CTerm terminal, and no other CTERM_ name (#6259)', async () => {
    const { port, requests } = await collect()
    await runHook({
      port, env: { ...noHints, TERM_PROGRAM: 'CTerm', CTERM_SESSION: SURFACE, CTERM_TOKEN: 'secret', CTERM_SOCKET: '/x/cterm.sock' },
      input: { hook_event_name: 'Stop', session_id: 'sess-1' },
    })
    await received(requests)
    expect(requests[0].body.hostHints).toEqual({ TERM_PROGRAM: 'CTerm', CTERM_SESSION: SURFACE })
    expect(JSON.stringify(requests[0].body)).not.toMatch(/TOKEN|SOCKET|sock|secret/)
  })

  // herdr or hc started in a CTerm terminal keeps its session, and is the nearer host: a named session of either sends no
  // pane id or address, and the session alone would read as CTerm's own terminal (hostDetect.ts inCterm).
  it.runIf(process.platform === 'darwin')('leaves out CTERM_SESSION under herdr or hc, its session named or not', async () => {
    const nearer: Array<[Record<string, string>, Record<string, string>]> = [
      [{ HERDR_PANE_ID: 'w1:p2' }, { TERM_PROGRAM: 'CTerm', HERDR_PANE_ID: 'w1:p2' }],
      [{ HERDR_PANE_ID: 'w1:p2', HERDR_SESSION: 'side' }, { TERM_PROGRAM: 'CTerm' }],
      [{ HC_TERMINAL_ID: 't1', HC_SESSION: 'side' }, { TERM_PROGRAM: 'CTerm' }],
    ]
    for (const [host, sent] of nearer) {
      const { port, requests } = await collect()
      await runHook({
        port, env: { ...noHints, TERM_PROGRAM: 'CTerm', CTERM_SESSION: SURFACE, ...host },
        input: { hook_event_name: 'Stop', session_id: 'sess-1' },
      })
      await received(requests)
      expect(requests[0].body.hostHints, JSON.stringify(host)).toEqual(sent)
    }
  }, hookCase(3))

  // The core reads 4096 bytes of a body at most (hookServer.ts): the transcript's path goes first, then the folder.
  it('leaves out transcriptPath when the body is over 4096 bytes, and keeps cwd', async () => {
    const { port, requests } = await collect()
    const long = `/${'日'.repeat(1000)}`
    await runHook({ port, env: noHints, input: { hook_event_name: 'Stop', session_id: 'sess-1', cwd: long, transcript_path: long } })
    await received(requests)
    expect(requests).toHaveLength(1)
    expect(requests[0].body).not.toHaveProperty('transcriptPath')
    expect(requests[0].body.cwd).toBe(long)
  })

  it('leaves out cwd too when the body is still over 4096 bytes', async () => {
    const { port, requests } = await collect()
    const long = `/${'日'.repeat(1000)}`
    const wide = Object.fromEntries(panelessHints.map((name) => [name, '日'.repeat(64)]))
    await runHook({ port, env: wide, input: { hook_event_name: 'Stop', session_id: 'sess-1', cwd: long, transcript_path: long } })
    await received(requests)
    expect(requests).toHaveLength(1)
    expect(requests[0].body).not.toHaveProperty('transcriptPath')
    expect(requests[0].body).not.toHaveProperty('cwd')
    expect(requests[0].body.hostHints).toEqual(wide)
  })

  /** The one body a paneless hook posts for this input. */
  const posted = async (input: Record<string, unknown>, env: Record<string, string> = noHints, engine?: 'codex'): Promise<Record<string, unknown>> => {
    const { port, requests } = await collect()
    await runHook({ port, env, engine, input: { session_id: 'sess-1', cwd: '/w', ...input } })
    await received(requests)
    expect(requests.map((request) => request.url)).toEqual(['/api/hook/observed'])
    return requests[0].body
  }
  /** Session names and the title each is posted as. */
  const POSTED_TITLES: Array<[string, string]> = [
    ['  Fix \t\n login   screen ', 'Fix login screen'],
    ['x'.repeat(70), 'x'.repeat(64)],
    // A cut inside a surrogate pair drops its first half.
    [`${'x'.repeat(63)}😀tail`, 'x'.repeat(63)],
    [`${'x'.repeat(62)}😀tail`, `${'x'.repeat(62)}😀`],
    // A cut just after a space trims it.
    [`${'x'.repeat(63)} yz`, 'x'.repeat(63)],
    ['Thơ "gà" \\ 数学 🙂', 'Thơ "gà" \\ 数学 🙂'],
  ]
  /** Session names the core would refuse, or none at all: the title is left out. */
  const LEFT_OUT_TITLES: unknown[] = ['', ' \t\n ', 'Th\u0007o', 'Th\u007fo', 7, { text: 'Tho' }, undefined]
  const titled = (title: unknown) => ({ hook_event_name: 'UserPromptSubmit', ...(title === undefined ? {} : { session_title: title }) })

  it.each([['SessionStart', 'session-start'], ['UserPromptSubmit', 'turn-start']])('a Claude %s with session_title posts title', async (name, event) => {
    expect(await posted({ hook_event_name: name, session_title: 'Tho' })).toMatchObject({ event, title: 'Tho' })
  })

  it.each(POSTED_TITLES)('a title %j is posted as %j', async (title, expected) => {
    expect((await posted(titled(title))).title).toBe(expected)
  })

  it.each(LEFT_OUT_TITLES.map((title) => [title]))('a title %j is left out, and the event is still posted', async (title) => {
    const body = await posted(titled(title))
    expect(body.event).toBe('turn-start')
    expect(body).not.toHaveProperty('title')
  })

  it.each([
    ['Stop', {}],
    ['StopFailure', {}],
    ['SessionEnd', {}],
    ['Notification', { notification_type: 'permission_prompt' }],
  ])('no title on %s', async (name, extra) => {
    expect(await posted({ hook_event_name: name, session_title: 'Tho', ...extra })).not.toHaveProperty('title')
  })

  it('another engine\'s hook that sends session_title posts it too', async () => {
    expect(await posted({ hook_event_name: 'UserPromptSubmit', session_title: 'Tho' }, noHints, 'codex'))
      .toMatchObject({ engine: 'codex', event: 'turn-start', title: 'Tho' })
  })

  it('with an oversized body, transcriptPath goes, then cwd, and title stays', async () => {
    const long = `/${'日'.repeat(1000)}`
    const input = { hook_event_name: 'UserPromptSubmit', cwd: long, transcript_path: long, session_title: '日'.repeat(64) }
    const narrow = await posted(input)
    expect(narrow).not.toHaveProperty('transcriptPath')
    expect(narrow).toMatchObject({ cwd: long, title: '日'.repeat(64) })
    const wide = Object.fromEntries(panelessHints.map((name) => [name, '日'.repeat(64)]))
    const body = await posted(input, wide)
    expect(body).not.toHaveProperty('transcriptPath')
    expect(body).not.toHaveProperty('cwd')
    expect(body).toMatchObject({ title: '日'.repeat(64), hostHints: wide })
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(4096)
  }, hookCase(2))

  it('a body with every field at its bound keeps its title and both paths', async () => {
    const hints = Object.fromEntries(panelessHints.map((name) => [name, 'h'.repeat(64)]))
    const path = `/${'d'.repeat(1023)}`
    const body = await posted({
      hook_event_name: 'UserPromptSubmit', session_id: 's'.repeat(128), cwd: path, transcript_path: path,
      session_title: 'x'.repeat(64), prompt: '<cross-session-message from="a1">x',
    }, hints)
    expect(body).toMatchObject({ relayed: true, title: 'x'.repeat(64), cwd: path, transcriptPath: path, hostHints: hints })
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(4096)
  })

  // A title the hook cut that the core then refused would cost the named session its session-start and turn-start.
  it('the hook cuts a title at the core\'s bound, and the core takes what it cut', async () => {
    expect(Number(/const MAX_TITLE = (\d+)/.exec(readFileSync(HOOK, 'utf8'))?.[1])).toBe(MAX_TITLE)
    const emoji = await posted(titled('😀'.repeat(40)))
    expect(emoji.title).toBe('😀'.repeat(32))
    const typed = await posted(titled('Thơ "gà" \\ 数学 🙂'))
    for (const body of [emoji, typed]) expect(parseObservedHook(body)).toEqual(body)
  }, hookCase(2))

  // The hook cannot import the devices' cleaner (cable/hosts/observedTitle.ts): this keeps its copy of the rule the same.
  it.each([...POSTED_TITLES.map(([title]) => title), ...LEFT_OUT_TITLES].map((title) => [title]))(
    'the hook cleans a title %j as the devices\' cleaner does', async (title) => {
      expect((await posted(titled(title))).title).toBe(observedTitle(title))
    })

  // The dial hears of a session outside a pane from this send alone: a loaded machine that holds the hook right after it
  // sends must not make it exit before the request is written.
  it('a hook the machine stalls right after it sends still delivers its turn-start', async () => {
    const { port, requests } = await collect()
    await runHook({ port, env: stalledAfterSend(300), input: { hook_event_name: 'UserPromptSubmit', session_id: 'sess-1', prompt: 'run the tests' } })
    await received(requests)
    expect(requests.map((request) => [request.url, request.body.event])).toEqual([['/api/hook/observed', 'turn-start']])
  })

  it('the hook exits within 300 ms when the daemon never answers', async () => {
    const urls: string[] = []
    let arrived: (at: number) => void = () => {}
    const arrival = new Promise<number>((resolve) => { arrived = resolve })
    // Takes the request in and never answers it.
    const server = createServer((req) => { urls.push(req.url ?? ''); arrived(Date.now()); req.resume() })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server did not bind a TCP port')
    await runHook({ port: address.port, input: { hook_event_name: 'Stop', session_id: 'sess-1' } })
    const exited = Date.now()
    const at = await Promise.race([arrival, new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000))])
    server.closeAllConnections()
    expect(urls).toEqual(['/api/hook/observed'])
    expect(exited - (at ?? 0)).toBeLessThan(300)
  })

  it('Muse Code tells of its turns outside a pane alone, and never of its own reminder', async () => {
    const { port, requests } = await collect()
    const say = (event: string, tmuxPane?: string) => runHook({ port, engine: 'muse', ...(tmuxPane ? { tmuxPane } : {}),
      input: { hook_event_name: event, session_id: 'muse-1', cwd: '/tmp/demo', transcript_path: null } })
    await Promise.all([say('Stop', '%7'), say('SessionStart', '%7'), say('SubagentStart'), say('SubagentStop'), say('PermissionRequest')])
    for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'SessionEnd']) await say(event)
    await received(requests, 5)
    expect(requests.map(({ url, body }) => [url, body.event])).toEqual(
      ['session-start', 'turn-start', 'turn-stop', 'turn-error', 'session-end'].map((event) => ['/api/hook/observed', event]))
  }, hookCase(10))

  it('paneless never calls fallbackRegister or routeToPaneOwner', async () => {
    const dir = folder('adapter-hook-observed-')
    // The shared tmux leaves a mark when asked: the pane's routing and the offline fallback both ask it about the pane.
    const mark = join(dir, 'tmux-asked')
    const claudeProjectsDir = join(dir, 'claude-projects')
    mkdirSync(join(claudeProjectsDir, 'demo'), { recursive: true })
    const transcriptPath = join(claudeProjectsDir, 'demo', 'session-offline.jsonl')
    writeFileSync(transcriptPath, '{}\n')
    const input = { hook_event_name: 'SessionStart', session_id: 'session-offline', transcript_path: transcriptPath, cwd: '/tmp/demo', source: 'startup' }
    const env = { PATH: `${dirname(shim('tmux'))}:${process.env.PATH ?? ''}`, HOOK_TEST_TMUX_LOG: mark }
    const live = await collect()
    await runHook({ port: live.port, dataDir: join(dir, 'live'), claudeProjectsDir, env, input })
    await received(live.requests)
    expect(live.requests.map((request) => request.url)).toEqual(['/api/hook/observed'])
    // The daemon down (nothing on port 9): no registry row is written behind it.
    await runHook({ port: 9, dataDir: join(dir, 'down'), claudeProjectsDir, env, input })
    expect(existsSync(join(dir, 'down', 'registry.json'))).toBe(false)
    expect(existsSync(mark)).toBe(false)
  }, hookCase(2))

  // Cursor and VS Code both set TERM_PROGRAM=vscode, and no app sets __CFBundleIdentifier on Windows: the hook names the
  // editor from its own environment, or from the image name of VSCODE_PID's row in the pty host's table, and Alacritty
  // by ALACRITTY_LOG (spec part C, "What tells the apps apart").
  describe('which editor or terminal, on Windows', () => {
    const VSCODE = 'com.microsoft.VSCode'
    const CURSOR = 'com.todesktop.230313mzl4w4u92'
    const CODE_EXE = 'C:\\Users\\u\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe'
    const CURSOR_EXE = 'C:\\Users\\u\\AppData\\Local\\Programs\\cursor\\Cursor.exe'
    const LOG = 'C:\\Users\\u\\AppData\\Local\\Temp\\Alacritty-4242.log'
    const win = (executable: string) => ({ executable, argv: [executable] })
    const powershell = { executable: 'powershell.exe', argv: ['powershell.exe', '-NoProfile', '-Command', '& x'] }
    /** Claude Code under its editor, which is pid 9001 (windowsAncestors). */
    const underCode = [win('claude.exe'), win('Code.exe')]
    /** Claude Code started from the VS Code extension's panel. */
    const panel = { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' }
    const runLog = () => join(folder('adapter-hook-editor-'), 'ps-runs')
    /** How many times the fake `harness-pty` ran. */
    const runs = (log: string) => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0
    /** The body a paneless Claude Code Stop posts on Windows. */
    const body = async (opts: Partial<RunHookOpts>) => {
      const requests = await onWindows({ engine: 'claude', ...opts, env: { ...noHints, ...opts.env } }, false)
      expect(requests.map((request) => request.url)).toEqual(['/api/hook/observed'])
      return requests[0].body
    }
    const hints = async (opts: Partial<RunHookOpts>) => (await body(opts)).hostHints as Record<string, string>

    it.each<[string, Record<string, string>]>([
      [CODE_EXE, { __CFBundleIdentifier: VSCODE }],
      [CURSOR_EXE, { __CFBundleIdentifier: CURSOR }],
      ['C:\\Users\\u\\AppData\\Local\\Programs\\cursor\\CURSOR.EXE', { __CFBundleIdentifier: CURSOR }],
      ['C:\\Users\\u\\AppData\\Local\\Programs\\Windsurf\\Windsurf.exe', {}],
      ['', {}],
    ])('in an editor\'s terminal, VSCODE_GIT_ASKPASS_NODE %j names it, and no table is read', async (askpass, named) => {
      const log = runLog()
      expect(await hints({ windowsAncestors: underCode, psRunLog: log,
        env: { TERM_PROGRAM: 'vscode', VSCODE_GIT_ASKPASS_NODE: askpass, VSCODE_PID: '9001' } }))
        .toEqual({ TERM_PROGRAM: 'vscode', ...named })
      expect(existsSync(log)).toBe(false)
    })

    /** The one read of the hook's own chain: its parent's row and that one's parents'. */
    const ownChain = `ps --json --ancestors ${process.pid}\n`

    it.each<[string, string, Record<string, string>, boolean]>([
      ['9001', 'Code.exe', { __CFBundleIdentifier: VSCODE }, true],
      ['9001', 'Cursor.exe', { __CFBundleIdentifier: CURSOR }, true],
      ['9007', 'Code.exe', {}, true],
      ['abc', 'Code.exe', {}, false],
      ['0', 'Code.exe', {}, false],
    ])('from the extension\'s panel, VSCODE_PID %s with %s at 9001 names %j, reading the hook\'s own chain: %s', async (pid, editor, named, reads) => {
      const log = runLog()
      expect(await hints({ windowsAncestors: [win('claude.exe'), win(editor)], psRunLog: log, env: { ...panel, VSCODE_PID: pid } }))
        .toEqual({ ...named, ...panel })
      expect(existsSync(log) ? readFileSync(log, 'utf8') : '').toBe(reads ? ownChain : '')
    })

    it('from the panel, a VSCODE_PID past the 9 rows of the hook\'s chain names no editor', async () => {
      const log = runLog()
      // Code.exe is pid 9009, the tenth row: the host lists the hook's parent and 8 of its parents.
      const far = [win('claude.exe'), ...Array.from({ length: 8 }, () => win('bash.exe')), win('Code.exe')]
      expect(await hints({ windowsAncestors: far, psRunLog: log, env: { ...panel, VSCODE_PID: '9009' } })).toEqual(panel)
      expect(readFileSync(log, 'utf8')).toBe(ownChain)
    })

    it('from the panel, a helper that fails names no editor', async () => {
      expect(await hints({ env: { ...panel, VSCODE_PID: '9001', HARNESS_PTY_BIN: shim('ptyFails') } })).toEqual(panel)
    })

    it('Codex in the panel: one read of its own chain names the caller and the editor', async () => {
      const log = runLog()
      const requests = await onWindows({ psRunLog: log, windowsAncestors: [powershell, win('codex.exe'), win('Code.exe')],
        env: { ...noHints, VSCODE_PID: '9002' } }, false)
      expect(requests).toEqual([{ url: '/api/hook/observed', body: expect.objectContaining({
        engine: 'codex', callerPid: 9001, hostHints: { __CFBundleIdentifier: VSCODE } }) }])
      expect(readFileSync(log, 'utf8')).toBe(ownChain)
    })

    it('Codex in the panel, with a host that takes no --ancestors and lists the whole table (0.6.22): the same caller and editor', async () => {
      // The hook's PowerShell under codex.exe (9001), under VS Code (9002), each started after its parent.
      const row = (pid: number, parentPid: number, nativeArgv: string[], started: number) =>
        ({ pid, parentPid, executable: nativeArgv[0], startMarker: `w:${started}`, args: nativeArgv.join(' '), nativeArgv })
      const table = { rows: [{ pid: 4, parentPid: 0, executable: 'System', startMarker: '', args: 'System', nativeArgv: ['System'] },
        row(process.pid, 9001, powershell.argv, 3), row(9001, 9002, ['codex.exe'], 2), row(9002, 9003, ['Code.exe'], 1)] }
      const requests = await onWindows({ env: { ...noHints, VSCODE_PID: '9002',
        HARNESS_PTY_BIN: shim('ptyWholeTable'), HOOK_TEST_PTY_DIR: ptyAnswers(table) } }, false)
      expect(requests).toEqual([{ url: '/api/hook/observed', body: expect.objectContaining({
        engine: 'codex', callerPid: 9001, hostHints: { __CFBundleIdentifier: VSCODE } }) }])
    })

    // The Claude app starts Claude Code with CLAUDE_CODE_ENTRYPOINT=claude-desktop (cable/hosts/record.ts): the hook's
    // own environment, read before an editor's variables the app may have inherited.
    it.each<[string, Record<string, string>]>([
      ['alone', {}],
      ['beside an editor\'s variables', { VSCODE_GIT_ASKPASS_NODE: CODE_EXE, VSCODE_PID: '9001', ALACRITTY_LOG: LOG }],
    ])('in the Claude app, its own CLAUDE_CODE_ENTRYPOINT names the app %s, and no table is read', async (_case, env) => {
      const log = runLog()
      const app = { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }
      expect(await hints({ windowsAncestors: underCode, psRunLog: log, env: { ...app, ...env } }))
        .toEqual({ __CFBundleIdentifier: APP_BUNDLES.claude, ...app })
      expect(existsSync(log)).toBe(false)
    })

    /** The ChatGPT app's Store package (docs/plans/2026-11-19-dial-windows-vm-notes.md, Task 37 §2). */
    const PACKAGE = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1117.3838.0_arm64__2p2nqsd0c76g0'
    /** Codex in the ChatGPT app: its hook under PowerShell, under the app's own codex.exe (9001), under ChatGPT.exe (9002)
     *  at [imagePath]. */
    const inChatGPT = (imagePath?: string) => [powershell, { ...win('codex.exe'), imagePath: `${PACKAGE}\\app\\resources\\codex.exe` },
      { ...win('ChatGPT.exe'), imagePath }]

    it.each<[string, Record<string, string>, string | undefined]>([
      ['the app\'s', { __CFBundleIdentifier: APP_BUNDLES.codex }, `${PACKAGE}\\app\\ChatGPT.exe`],
      ['the beta app\'s', {}, 'C:\\Program Files\\WindowsApps\\OpenAI.CodexBeta_26.1117.3838.0_arm64__2p2nqsd0c76g0\\app\\ChatGPT.exe'],
      ['one outside a Store package', {}, 'C:\\Users\\u\\Downloads\\OpenAI.Codex_1\\ChatGPT.exe'],
      ['one the host could not read the path of', {}, undefined],
    ])('a Codex hook under %s ChatGPT.exe names %j, from the one read of its own chain', async (_case, named, imagePath) => {
      const log = runLog()
      const requests = await onWindows({ psRunLog: log, windowsAncestors: inChatGPT(imagePath), env: noHints }, false)
      expect(requests.map((request) => [request.body.callerPid, request.body.hostHints])).toEqual([[9001, named]])
      expect(readFileSync(log, 'utf8')).toBe(ownChain)
    })

    it('a Claude Code hook under the ChatGPT app\'s program reads no table for it', async () => {
      const log = runLog()
      expect(await hints({ windowsAncestors: inChatGPT(`${PACKAGE}\\app\\ChatGPT.exe`), psRunLog: log })).toEqual({})
      expect(existsSync(log)).toBe(false)
    })

    // A herdr pane inside WezTerm or Warp: herdr's own bundle names no window a tap can raise on Windows, the terminal's
    // does (cable/hosts/windowsRaise.ts WINDOWS_APPS).
    it.each<[string, Record<string, string>, string]>([
      ['WezTerm', { TERM_PROGRAM: 'WezTerm', WEZTERM_PANE: '3' }, APP_BUNDLES.wezterm],
      ['Warp', { TERM_PROGRAM: 'WarpTerminal' }, APP_BUNDLES.warp],
      ['herdr inside WezTerm', { HERDR_PANE_ID: 'w1:p2', WEZTERM_PANE: '3' }, APP_BUNDLES.wezterm],
      ['herdr inside Warp', { HERDR_PANE_ID: 'w1:p2', TERM_PROGRAM: 'WarpTerminal' }, APP_BUNDLES.warp],
    ])('in %s, the terminal\'s own variable names it, and no table is read', async (_case, env, bundle) => {
      const log = runLog()
      expect(await hints({ windowsAncestors: underCode, psRunLog: log, env })).toEqual({ ...env, __CFBundleIdentifier: bundle })
      expect(existsSync(log)).toBe(false)
    })

    it('a Claude Code hook with none of the three names no app and reads no table', async () => {
      const log = runLog()
      expect(await hints({ windowsAncestors: underCode, psRunLog: log })).toEqual({})
      expect(existsSync(log)).toBe(false)
    })

    it('ALACRITTY_LOG names Alacritty, its value is never sent, and no table is read', async () => {
      const log = runLog()
      const sent = await body({ windowsAncestors: underCode, psRunLog: log, env: { ALACRITTY_LOG: LOG } })
      expect(sent.hostHints).toEqual({ __CFBundleIdentifier: 'org.alacritty' })
      expect(JSON.stringify(sent)).not.toMatch(/Alacritty-4242|Temp/)
      expect(existsSync(log)).toBe(false)
    })

    it.each<[string, Record<string, string>, Record<string, string>]>([
      ['an editor\'s terminal', { VSCODE_GIT_ASKPASS_NODE: CODE_EXE }, { __CFBundleIdentifier: VSCODE }],
      ['the panel', { VSCODE_PID: '9001' }, { __CFBundleIdentifier: VSCODE }],
      ['a VSCODE_PID no row has', { VSCODE_PID: '9007' }, {}],
    ])('ALACRITTY_LOG beside %s: the editor\'s names are read first', async (_case, editor, named) => {
      expect(await hints({ windowsAncestors: underCode, env: { ALACRITTY_LOG: LOG, ...editor } })).toEqual(named)
    })

    /** Windows Terminal's WT_SESSION, a GUID it gives each tab. */
    const WT_SESSION = '7c1e9a42-5d3b-4f86-9a20-b4e6c8d1f305'
    const WINDOWS_TERMINAL = 'com.microsoft.WindowsTerminal'
    /** An Orca chat's ORCA_AGENT_SESSION_ID, a UUID (cable/hosts/orcaChat.ts). */
    const ORCA_CHAT = '3f2b8c1d-6e4a-4b7f-9c2d-1a5e8f0b7c64'

    // Muse Code runs its hooks without its terminal's variables (1.5.5): only its parents say.
    it.each<[string, Array<{ executable: string; argv: string[] }>, Record<string, string>]>([
      ['Windows Terminal', [win('pwsh.exe'), win('WindowsTerminal.exe')], { __CFBundleIdentifier: WINDOWS_TERMINAL }],
      ['VS Code\'s terminal', [win('powershell.exe'), win('Code.exe'), win('explorer.exe')], { __CFBundleIdentifier: VSCODE }],
      ['Alacritty', [win('cmd.exe'), win('ALACRITTY.EXE')], { __CFBundleIdentifier: 'org.alacritty' }],
      ['the old console window', [win('powershell.exe'), win('explorer.exe')], {}],
    ])('a Muse Code in %s is told of by its parents, in one read of them', async (_case, parents, named) => {
      const log = runLog()
      const runner = { executable: 'cmd.exe', argv: ['cmd.exe', '/c', 'x'] }
      const sent = await body({ engine: 'muse', windowsAncestors: [runner, win('muse-bin-1.5.5.exe'), ...parents], psRunLog: log })
      expect(sent).toMatchObject({ engine: 'muse', event: 'turn-stop', hostHints: named, callerPid: 9001 })
      expect(runs(log)).toBe(1)
    })

    it('WT_SESSION names Windows Terminal, its value is never sent, and no table is read', async () => {
      const log = runLog()
      const sent = await body({ windowsAncestors: underCode, psRunLog: log, env: { WT_SESSION } })
      expect(sent.hostHints).toEqual({ __CFBundleIdentifier: WINDOWS_TERMINAL })
      expect(JSON.stringify(sent)).not.toContain(WT_SESSION)
      expect(existsSync(log)).toBe(false)
    })

    // Every program started from a Windows Terminal tab inherits WT_SESSION: an app that names itself, or sets
    // TERM_PROGRAM, is the one the agent is in.
    it.each<[string, Record<string, string>, Record<string, string>]>([
      ['an editor\'s terminal', { VSCODE_GIT_ASKPASS_NODE: CODE_EXE }, { __CFBundleIdentifier: VSCODE }],
      ['the panel', { VSCODE_PID: '9001' }, { __CFBundleIdentifier: VSCODE }],
      ['the Claude app', { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' },
        { __CFBundleIdentifier: APP_BUNDLES.claude, CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }],
      ['Alacritty', { ALACRITTY_LOG: LOG }, { __CFBundleIdentifier: 'org.alacritty' }],
      ['WezTerm', { WEZTERM_PANE: '3' }, { WEZTERM_PANE: '3', __CFBundleIdentifier: APP_BUNDLES.wezterm }],
      ['Warp', { TERM_PROGRAM: 'WarpTerminal' }, { TERM_PROGRAM: 'WarpTerminal', __CFBundleIdentifier: APP_BUNDLES.warp }],
      ['Orca', { TERM_PROGRAM: 'Orca' }, { TERM_PROGRAM: 'Orca' }],
      // A chat runs on no terminal, with Orca's own environment and no TERM_PROGRAM: an Orca started from a tab hands it
      // that tab's WT_SESSION.
      ['an Orca chat', { ORCA_AGENT_SESSION_ID: ORCA_CHAT }, { ORCA_AGENT_SESSION_ID: ORCA_CHAT }],
    ])('WT_SESSION beside %s: that app is named, never Windows Terminal', async (_case, app, named) => {
      expect(await hints({ windowsAncestors: underCode, env: { WT_SESSION, ...app } })).toEqual(named)
    })

    it('WT_SESSION beside the ChatGPT app\'s Codex: the ChatGPT app is named, never Windows Terminal', async () => {
      const requests = await onWindows({ windowsAncestors: inChatGPT(`${PACKAGE}\\app\\ChatGPT.exe`),
        env: { ...noHints, WT_SESSION } }, false)
      expect(requests.map((request) => request.body.hostHints)).toEqual([{ __CFBundleIdentifier: APP_BUNDLES.codex }])
    })

    // An editor started from a tab whose terminal or panel the hook cannot name is still no Windows Terminal tab.
    it.each<[string, Record<string, string>]>([
      ['an editor the hook does not know', { VSCODE_GIT_ASKPASS_NODE: 'C:\\Users\\u\\AppData\\Local\\Programs\\Windsurf\\Windsurf.exe' }],
      ['a VSCODE_PID no row has', { VSCODE_PID: '9007' }],
    ])('WT_SESSION beside %s: no app is named', async (_case, editor) => {
      expect(await hints({ windowsAncestors: underCode, env: { WT_SESSION, ...editor } })).toEqual({})
    })

    // Off Windows the hook names no app itself: a hook inside WSL runs as on Linux, where the tab's WT_SESSION is
    // inherited too.
    it('on Linux, as inside WSL, WT_SESSION names no app', async () => {
      const { port, requests } = await collect()
      await runHook({ port, input: { hook_event_name: 'Stop', session_id: 'sess-1', cwd: '/work/app' },
        procAncestors: [{ comm: 'claude', argv: ['claude'] }], env: { ...noHints, WT_SESSION } })
      await received(requests)
      expect(requests[0].body.hostHints).toEqual({})
    })

    it.runIf(process.platform === 'darwin')('on macOS WT_SESSION names no app', async () => {
      const { port, requests } = await collect()
      await runHook({ port, input: { hook_event_name: 'Stop', session_id: 'sess-1', cwd: '/work/app' }, env: { ...noHints, WT_SESSION } })
      await received(requests)
      expect(requests[0].body.hostHints).toEqual({})
    })

    it('never sends the environment\'s own __CFBundleIdentifier', async () => {
      expect(await hints({ env: { __CFBundleIdentifier: VSCODE } })).toEqual({})
      expect(await hints({ env: { __CFBundleIdentifier: 'com.apple.Terminal', VSCODE_GIT_ASKPASS_NODE: CURSOR_EXE } }))
        .toEqual({ __CFBundleIdentifier: CURSOR })
    }, hookCase(2))

    it('sends the id alone: no askpass path, pid or log path', async () => {
      const envs: Array<Record<string, string>> = [
        { VSCODE_GIT_ASKPASS_NODE: CODE_EXE, ALACRITTY_LOG: LOG }, { ...panel, VSCODE_PID: '9001', ALACRITTY_LOG: LOG },
      ]
      for (const env of envs) {
        const sent = await body({ windowsAncestors: underCode, env })
        expect((sent.hostHints as Record<string, string>).__CFBundleIdentifier).toBe(VSCODE)
        expect(Object.values(sent.hostHints as object)).not.toContain('9001')
        expect(JSON.stringify(sent)).not.toMatch(/Microsoft VS Code|Code\.exe|Alacritty-4242/)
      }
    }, hookCase(2))

    it('sends at most MAX_HINTS, the editor\'s id in its place among them', async () => {
      const set = Object.fromEntries(HINTS.filter((name) => name !== 'TMUX_PANE').map((name, index) => [name, `hint-${index}`]))
      expect(await hints({ env: { ...set, VSCODE_GIT_ASKPASS_NODE: CURSOR_EXE } }))
        .toEqual(Object.fromEntries(panelessHints.map((name) => [name, name === '__CFBundleIdentifier' ? CURSOR : set[name]])))
    })

    describe('the panel hint kept per editor', () => {
      const IPC = '\\\\.\\pipe\\0a1b2c3d-1.106.0-main-sock'
      /** How the hook keys an editor's pipe: the first 16 hex digits of its SHA-256. */
      const key = (pipe: string) => createHash('sha256').update(pipe).digest('hex').slice(0, 16)
      /** A data folder kept across hooks, as an installed hook's is. */
      const data = () => {
        const dir = mkdtempSync('/tmp/hkp-')
        tmpDirs.push(dir)
        return dir
      }
      const kept = (dataDir: string) => join(dataDir, 'hook-editors.json')
      /** A kept answer naming Cursor for pid 9001 and the editor's pipe. */
      const keptCursor = JSON.stringify({ editors: [{ pid: 9001, ipc: key(IPC), app: CURSOR }] })
      /** The editor a panel hook names: Claude Code under VS Code at pid 9001, with the editor's pipe, unless [opts] say
       *  otherwise. */
      const named = async (opts: Partial<RunHookOpts>) => (await hints({
        windowsAncestors: underCode, ...opts, env: { ...panel, VSCODE_PID: '9001', VSCODE_IPC_HOOK: IPC, ...opts.env },
      })).__CFBundleIdentifier

      it('a second hook reads no table', async () => {
        const dataDir = data(), log = runLog()
        expect(await named({ dataDir, psRunLog: log })).toBe(VSCODE)
        expect(await named({ dataDir, psRunLog: log })).toBe(VSCODE)
        expect(runs(log)).toBe(1)
        expect(statSync(kept(dataDir)).mode & 0o777).toBe(0o600)
        const text = readFileSync(kept(dataDir), 'utf8')
        expect(text).not.toContain(IPC)
        expect(text).not.toMatch(/[\\/]|pipe|sock/)
      }, hookCase(2))

      it('reads the answer it keeps', async () => {
        const dataDir = data(), log = runLog()
        writeFileSync(kept(dataDir), keptCursor, { mode: 0o600 })
        expect(await named({ dataDir, psRunLog: log })).toBe(CURSOR)
        expect(existsSync(log)).toBe(false)
      })

      it('another editor on the same pid misses', async () => {
        const dataDir = data(), log = runLog()
        expect(await named({ dataDir, psRunLog: log })).toBe(VSCODE)
        expect(await named({ dataDir, psRunLog: log, windowsAncestors: [win('claude.exe'), win('Cursor.exe')],
          env: { VSCODE_IPC_HOOK: '\\\\.\\pipe\\9f8e7d6c-3.30.14-main-sock' } })).toBe(CURSOR)
        expect(runs(log)).toBe(2)
      }, hookCase(2))

      it('keeps nothing without the editor\'s pipe', async () => {
        const dataDir = data(), log = runLog()
        expect(await named({ dataDir, psRunLog: log, env: { VSCODE_IPC_HOOK: '' } })).toBe(VSCODE)
        expect(await named({ dataDir, psRunLog: log, env: { VSCODE_IPC_HOOK: '' } })).toBe(VSCODE)
        expect(runs(log)).toBe(2)
        expect(existsSync(kept(dataDir))).toBe(false)
      }, hookCase(2))

      it('keeps no failure', async () => {
        const dataDir = data(), log = runLog()
        expect(await named({ dataDir, psRunLog: log, env: { VSCODE_PID: '9007' } })).toBeUndefined()
        expect(await named({ dataDir, windowsAncestors: undefined, env: { HARNESS_PTY_BIN: shim('ptyFails') } })).toBeUndefined()
        expect(existsSync(kept(dataDir))).toBe(false)
        expect(await named({ dataDir, psRunLog: log })).toBe(VSCODE)
        expect(runs(log)).toBe(2)
      }, hookCase(3))

      it('holds sixteen', async () => {
        const dataDir = data()
        // Twenty editors' pipes, each a new key for the pid.
        const pipes = Array.from({ length: 20 }, (_, index) => `\\\\.\\pipe\\${index}a1b2c3d-1.106.0-main-sock`)
        for (const pipe of pipes) expect(await named({ dataDir, env: { VSCODE_IPC_HOOK: pipe } })).toBe(VSCODE)
        expect(JSON.parse(readFileSync(kept(dataDir), 'utf8')).editors.map((editor: { ipc: string }) => editor.ipc))
          .toEqual(pipes.slice(4).reverse().map(key))
      }, hookCase(20))

      // Each file would name Cursor if it were read.
      it('replaces a file it cannot read', async () => {
        for (const text of [keptCursor.padEnd(5000), 'not json']) {
          const dataDir = data(), log = runLog()
          writeFileSync(kept(dataDir), text, { mode: 0o600 })
          expect(await named({ dataDir, psRunLog: log })).toBe(VSCODE)
          expect(runs(log)).toBe(1)
          expect(JSON.parse(readFileSync(kept(dataDir), 'utf8'))).toEqual({ editors: [{ pid: 9001, ipc: key(IPC), app: VSCODE }] })
        }
        const dataDir = data(), target = join(data(), 'elsewhere.json')
        writeFileSync(target, keptCursor, { mode: 0o600 })
        symlinkSync(target, kept(dataDir))
        expect(await named({ dataDir })).toBe(VSCODE)
        expect(readFileSync(target, 'utf8')).toBe(keptCursor)
      }, hookCase(3))

      it('serves only the hint: a Codex hook whose answer is kept still reads its own chain for its caller', async () => {
        const dataDir = data(), log = runLog()
        writeFileSync(kept(dataDir), JSON.stringify({ editors: [{ pid: 9002, ipc: key(IPC), app: CURSOR }] }), { mode: 0o600 })
        const requests = await onWindows({ dataDir, psRunLog: log, env: { ...noHints, VSCODE_PID: '9002', VSCODE_IPC_HOOK: IPC },
          windowsAncestors: [powershell, win('codex.exe'), win('Code.exe')] }, false)
        expect(requests[0].body).toMatchObject({ callerPid: 9001, hostHints: { __CFBundleIdentifier: CURSOR } })
        expect(readFileSync(log, 'utf8')).toBe(`ps --json --ancestors ${process.pid}\n`)
      })

      it.runIf(process.platform !== 'win32')('off Windows none of the three is read, no table either, and no file is read or written', async () => {
        const { port, requests } = await collect()
        const dataDir = data(), log = runLog()
        writeFileSync(kept(dataDir), keptCursor, { mode: 0o600 })
        await runHook({
          port, dataDir, windowsAncestors: underCode, psRunLog: log, input: { hook_event_name: 'Stop', session_id: 'sess-1' },
          env: { ...noHints, ...panel, __CFBundleIdentifier: VSCODE, VSCODE_PID: '9001', VSCODE_IPC_HOOK: IPC,
            VSCODE_GIT_ASKPASS_NODE: CURSOR_EXE, ALACRITTY_LOG: LOG },
        })
        await received(requests)
        expect(requests[0].body.hostHints).toEqual({ __CFBundleIdentifier: VSCODE, ...panel })
        expect(existsSync(log)).toBe(false)
        expect(readFileSync(kept(dataDir), 'utf8')).toBe(keptCursor)
      })
    })
  })
})

describe('hook notify: the caller a hook names', () => {
  /** Keeps a shell as the hook's parent: `; exit $?` stops bash and dash alike from exec'ing the hook. */
  const STAYS = '"$0" "$@"; exit $?'
  const SH = ['/bin/sh', '-c', STAYS]
  type Ancestor = NonNullable<RunHookOpts['procAncestors']>[number]
  /** The pid `procAncestors` gives its row at [index]. */
  const pidAt = (index: number) => index === 0 ? process.pid : 9000 + index
  const sh: Ancestor = { comm: 'sh', argv: ['/bin/sh', '-c', 'hook'] }
  const engine: Ancestor = { comm: 'claude', argv: ['claude'] }
  const bash = (...argv: string[]): Ancestor => ({ comm: 'bash', argv: ['bash', ...argv] })
  const stop = { hook_event_name: 'Stop', session_id: 'sess-1', cwd: '/work/app' }
  const linux = process.platform === 'linux'
  /** The pid a pane's Stop names. A pane post is waited for, so the request is in when the hook exits. */
  const paneCaller = async (opts: Partial<RunHookOpts>) => {
    const { port, requests } = await collect()
    await runHook({ port, tmuxPane: '%4', input: stop, ...opts })
    expect(requests.map((request) => request.url)).toEqual(['/api/hook/turn-stop'])
    return requests[0].body.callerPid
  }

  it.each<[string, Ancestor[], number]>([
    ['a command shell: its parent', [sh, engine], 1],
    ['each of the five shells, in a row: the process above them all', [sh, { comm: 'dash', argv: ['dash', '-c', 'hook'] }, bash('-ec', 'hook'),
      { comm: 'zsh', argv: ['zsh', '-lc', 'hook'] }, { comm: 'fish', argv: ['fish', '-c', 'hook'] }, engine], 5],
    ['a shell that runs a script (bash run.sh): that shell, not the pane shell above it', [sh, bash('/opt/engine/run.sh'), { comm: 'zsh', argv: ['-zsh'] }], 1],
    ['an engine under a wrapper script that did not exec: the engine program, not the wrapper',
      [sh, { comm: 'node', argv: ['node', '/opt/claude/cli.js'] }, { comm: 'bash', argv: ['/bin/bash', '/usr/local/bin/claude'] }], 1],
    ['a command shell whose parent is init: the shell itself', [sh], 0],
    ['ten command shells in a row: the one 8 steps up', Array<Ancestor>(10).fill(sh), 8],
    ['a process /proc cannot show: the last one reached', [sh, null], 1],
    ['a long option holding a c (bash --norc run.sh): the shell itself', [bash('--norc', 'run.sh'), engine], 0],
    ['a long option, then -c: its parent', [bash('--norc', '-c', 'hook'), engine], 1],
    ['-c after the script (bash run.sh -c): the shell itself', [bash('run.sh', '-c'), engine], 0],
    ['an option\'s own argument before -c (bash -o pipefail -c): its parent', [bash('-o', 'pipefail', '-c', 'hook'), engine], 1],
    ['a shopt option\'s argument before -c (bash -O extglob -ec): its parent', [bash('-O', 'extglob', '-ec', 'hook'), engine], 1],
    ['a + option\'s own argument before -c (bash +o posix -c): its parent', [bash('+o', 'posix', '-c', 'hook'), engine], 1],
    ['an option\'s own argument, then a script (bash -o pipefail run.sh): the shell itself', [bash('-o', 'pipefail', 'run.sh'), engine], 0],
    ['a program that is no shell, whatever its options (node -c): itself', [{ comm: 'node', argv: ['node', '-c', 'x.js'] }, engine], 0],
    ['a person\'s interactive shell: itself', [{ comm: 'zsh', argv: ['-zsh'] }, engine], 0],
  ])('a pane hook names, past %s', async (_case, procAncestors, named) => {
    expect(await paneCaller({ procAncestors })).toBe(pidAt(named))
  })

  it('a paneless hook names by the same rule: past two command shells, the process above both', async () => {
    const { port, requests } = await collect()
    await runHook({ port, input: stop, procAncestors: [sh, bash('-ec', 'hook'), engine] })
    await received(requests)
    expect(requests[0]).toMatchObject({ url: '/api/hook/observed', body: { callerPid: pidAt(2) } })
  })

  // GitHub run 43721656615: Linux's dash keeps an engine's `sh -c` as the hook's parent, and it exits with the hook, so
  // the devices kept a pid already gone, refused a tap on the agent's tmux pane and dropped the agent. The hook sees
  // past it through /proc, which only Linux has; macOS's /bin/sh execs the hook, so its parent is the engine already.
  it.runIf(linux)('a hook run through a shell that stays its parent names the shell\'s parent', async () => {
    const { port, requests } = await collect()
    await runHook({ port, via: [SH], input: stop })
    await received(requests)
    expect(requests).toEqual([{ url: '/api/hook/observed', body: expect.objectContaining({ callerPid: process.pid }) }])
  })

  // Real processes, the kernel's own /proc: dash keeps `sh -c` as the hook's parent, and it exits with the hook.
  it.runIf(linux)('a pane hook run through a shell that stays its parent names the shell\'s parent', async () => {
    expect(await paneCaller({ via: [SH] })).toBe(process.pid)
  })
  it.runIf(linux)('a pane hook run through two shells in a row names the process above both', async () => {
    expect(await paneCaller({ via: [SH, ['bash', '-ec', STAYS]] })).toBe(process.pid)
  })
  it.runIf(linux)('a script bash runs (bash wrapper.sh) is named itself, never what started it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-caller-'))
    tmpDirs.push(dir)
    writeFileSync(join(dir, 'wrapper.sh'), `echo $$ > '${join(dir, 'pid')}'\n"$@"\nexit $?\n`)
    const named = await paneCaller({ via: [['bash', join(dir, 'wrapper.sh')], SH] })
    expect(named).toBe(Number(readFileSync(join(dir, 'pid'), 'utf8')))
    expect(named).not.toBe(process.pid)
  })
  // macOS's /bin/sh is a bash that execs the hook (no `; exit $?` here, as an engine runs it): nothing to climb.
  it.runIf(process.platform === 'darwin')('on macOS a hook names its parent, the engine, and reads nothing under /proc', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-caller-'))
    tmpDirs.push(dir)
    expect(await paneCaller({ via: [['/bin/sh', '-c', '"$0" "$@"']], procReadLog: join(dir, 'proc-reads') })).toBe(process.pid)
    expect(existsSync(join(dir, 'proc-reads'))).toBe(false)
  })

  // Codex and Copilot run a hook through PowerShell, Command Code through cmd, and that shell exits with the hook, as dash's
  // `sh -c` does on Linux. Windows has no /proc: the climb reads the hook's chain from the pty host
  // (`harness-pty ps --json --ancestors`).
  type WindowsAncestor = NonNullable<RunHookOpts['windowsAncestors']>[number]
  const win = (...argv: string[]): WindowsAncestor => ({ executable: argv[0], argv })
  const codexExe = win('codex.exe')
  const powershell = win('powershell.exe', '-NoProfile', '-Command', '& x')
  const cmd = win('cmd.exe', '/d', '/s', '/c', 'x')
  /** A file the fake `harness-pty` notes each run in. */
  const psRunLog = () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-caller-'))
    tmpDirs.push(dir)
    return join(dir, 'ps-runs')
  }

  it.each<[string, WindowsAncestor[], number]>([
    ['powershell -Command: its parent', [powershell, codexExe], 1],
    ['an option\'s own value before -Command (-ExecutionPolicy Bypass): its parent',
      [win('powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', '& x'), codexExe], 1],
    ['pwsh -c: its parent', [win('pwsh.exe', '-NoLogo', '-NoProfile', '-c', '& x'), codexExe], 1],
    ['PowerShell and -Command in capitals: its parent', [win('PowerShell.EXE', '-COMMAND', '& x'), codexExe], 1],
    ['cmd /d /s /c: its parent', [cmd, codexExe], 1],
    ['CMD /C in capitals: its parent', [win('CMD.EXE', '/C', 'x'), codexExe], 1],
    ['cmd /c, then powershell -Command: the process above both', [cmd, powershell, codexExe], 2],
    ['ten cmd /c in a row: the one 8 steps up', Array<WindowsAncestor>(10).fill(cmd), 8],
    ['an interactive PowerShell: itself', [win('powershell.exe'), codexExe], 0],
    ['PowerShell running a script (-File run.ps1): itself', [win('powershell.exe', '-File', 'run.ps1'), codexExe], 0],
    ['-c after the script (-File run.ps1 -c): itself',
      [win('powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'run.ps1', '-c'), codexExe], 0],
    ['-Command after a script (pwsh run.ps1 -Command): itself', [win('pwsh.exe', 'run.ps1', '-Command', 'x'), codexExe], 0],
    ['an encoded command (-EncodedCommand): itself', [win('powershell.exe', '-EncodedCommand', 'AAAA'), codexExe], 0],
    ['cmd /k: itself', [win('cmd.exe', '/k', 'x'), codexExe], 0],
    ['an interactive cmd: itself', [win('cmd.exe'), codexExe], 0],
    ['a program that is no shell, whatever its options (node -c): itself', [win('node.exe', '-c', 'x.js'), codexExe], 0],
    ['a process the host could not open: the last one reached', [cmd, null], 1],
    ['a command shell whose parent is gone: the shell itself', [cmd], 0],
    // Windows reuses pids: the engine is gone, and a process started since holds its pid.
    ['a command shell whose parent\'s pid a later process took: the shell itself',
      [cmd, { executable: 'codex.exe', argv: ['codex.exe'], startMarker: 'w:133000000000000200' }], 0],
  ])('on Windows a Codex pane hook names, past %s', async (_case, windowsAncestors, named) => {
    expect(await onWindows({ windowsAncestors })).toEqual([
      { url: '/api/hook/turn-stop', body: expect.objectContaining({ callerPid: pidAt(named) }) },
    ])
  })

  it.each<['commandcode' | 'copilot', WindowsAncestor, string[], string[]]>([
    ['commandcode', cmd, [], ['/api/hook/session-start', '/api/hook/turn-stop']],
    ['copilot', powershell, ['--copilot-event', 'agentStop'], ['/api/hook/turn-stop']],
  ])('on Windows a %s pane hook climbs the same way', async (engine, shell, args, urls) => {
    const requests = await onWindows({ engine, args, windowsAncestors: [shell, win(`${engine}.exe`)] })
    expect(requests.map(({ url, body }) => [url, body.callerPid])).toEqual(urls.map((url) => [url, pidAt(1)]))
  })

  it('on Windows a paneless hook names by the same rule: past cmd and PowerShell, the process above both', async () => {
    expect(await onWindows({ windowsAncestors: [cmd, powershell, codexExe] }, false)).toEqual([
      { url: '/api/hook/observed', body: expect.objectContaining({ callerPid: pidAt(2) }) },
    ])
  })

  it('on Windows Claude Code\'s hook, run with no shell, names its parent and starts no helper', async () => {
    const runs = psRunLog()
    expect(await onWindows({ engine: 'claude', windowsAncestors: [powershell, win('claude.exe')], psRunLog: runs })).toEqual([
      { url: '/api/hook/turn-stop', body: expect.objectContaining({ callerPid: pidAt(0) }) },
    ])
    expect(existsSync(runs)).toBe(false)
  })

  // An event the hook drops is told to no one: it starts no pty host for a caller it would never name.
  it.each<[string, Partial<RunHookOpts>]>([
    ['a PermissionRequest outside a pane', { input: { hook_event_name: 'PermissionRequest', session_id: 'sess-1', tool_name: 'shell' } }],
    ['a subagent\'s Stop', { input: { hook_event_name: 'Stop', session_id: 'sess-1', source: { subagent: 'review' } } }],
    ['input that is not JSON', { stdin: '{"hook_event_name":' }],
  ])('on Windows a Codex hook that drops %s starts no pty host', async (_case, opts) => {
    const runs = psRunLog()
    expect(await onWindows({ windowsAncestors: [powershell, codexExe], psRunLog: runs, ...opts }, false, 0)).toEqual([])
    expect(existsSync(runs)).toBe(false)
  })

  // As every other process reads it (config/envFields.ts homePath): the hook runs in the agent's project.
  it('on Windows a relative ADAPTER_RUNTIME_DIR finds the installed pty host under the home, not the project', async () => {
    const home = mkdtempSync(join(tmpdir(), 'adapter-hook-home-')), project = mkdtempSync(join(tmpdir(), 'adapter-hook-project-'))
    tmpDirs.push(home, project)
    const pty = join(home, 'rt', 'pty')
    mkdirSync(join(pty, '1.2.3'), { recursive: true })
    writeFileSync(join(pty, 'current-pty'), '1.2.3\n')
    // The hook's PowerShell under codex.exe (9001), each started after its parent.
    const shell = ['powershell.exe', '-NoProfile', '-Command', '& x']
    const rows = [
      { pid: process.pid, parentPid: 9001, executable: shell[0], startMarker: 'w:2', args: shell.join(' '), nativeArgv: shell },
      { pid: 9001, parentPid: 9002, executable: 'codex.exe', startMarker: 'w:1', args: 'codex.exe', nativeArgv: ['codex.exe'] },
    ]
    // A link to the shared shim: the file at this path is the one the hook runs, without a new one for macOS to check.
    symlinkSync(shim('ptyWholeTable'), join(pty, '1.2.3', 'harness-pty.exe'))
    expect(await onWindows({ cwd: project,
      env: { HOME: home, HARNESS_PTY_BIN: '', ADAPTER_RUNTIME_DIR: 'rt', HOOK_TEST_PTY_DIR: ptyAnswers({ rows }) } })).toEqual([
      { url: '/api/hook/turn-stop', body: expect.objectContaining({ callerPid: 9001 }) },
    ])
  })

  it('on Windows a helper that fails names the hook\'s parent', async () => {
    expect(await onWindows({ env: { HARNESS_PTY_BIN: shim('ptyFails') } })).toEqual([
      { url: '/api/hook/turn-stop', body: expect.objectContaining({ callerPid: pidAt(0) }) },
    ])
  })

  // A helper path Node refuses to start (ENOTDIR) throws rather than fails: no chain, as a failed read is. The caller's
  // climb and the app's lookup read the one chain, so a Codex outside a pane is told all the same.
  it('on Windows a Codex hook outside a pane whose helper Node refuses to start names its parent, and is told', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-caller-'))
    tmpDirs.push(dir)
    const file = join(dir, 'file')
    writeFileSync(file, '')
    expect(await onWindows({ env: { HARNESS_PTY_BIN: join(file, 'harness-pty') } }, false)).toEqual([
      { url: '/api/hook/observed', body: expect.objectContaining({ engine: 'codex', callerPid: pidAt(0) }) },
    ])
  })

  it('on Windows a Codex hook reads only its own chain: `ps --json --ancestors` of its parent, once', async () => {
    const runs = psRunLog()
    expect(await onWindows({ windowsAncestors: [powershell, codexExe], psRunLog: runs })).toEqual([
      { url: '/api/hook/turn-stop', body: expect.objectContaining({ callerPid: pidAt(1) }) },
    ])
    expect(readFileSync(runs, 'utf8')).toBe(`ps --json --ancestors ${process.pid}\n`)
  })

  it('on Windows a helper that refuses --ancestors (exit 2) names the hook\'s parent', async () => {
    // Its whole table would take the climb past the shell: the hook reads its chain alone.
    const shell = ['powershell.exe', '-NoProfile', '-Command', '& x']
    const table = { rows: [
      { pid: process.pid, parentPid: 9001, executable: shell[0], startMarker: 'w:1', args: shell.join(' '), nativeArgv: shell },
      { pid: 9001, parentPid: 9002, executable: 'codex.exe', startMarker: 'w:2', args: 'codex.exe', nativeArgv: ['codex.exe'] },
    ] }
    expect(await onWindows({ env: { HARNESS_PTY_BIN: shim('ptyRefusesAncestors'), HOOK_TEST_PTY_DIR: ptyAnswers(table) } })).toEqual([
      { url: '/api/hook/turn-stop', body: expect.objectContaining({ callerPid: pidAt(0) }) },
    ])
  })

  it('on Windows a Codex pane hook registered offline reads its chain for the climb, and the whole table for the engine', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-caller-'))
    tmpDirs.push(dir)
    const codexHome = join(dir, 'codex'), dataDir = join(dir, 'data'), runs = psRunLog()
    const transcriptPath = join(codexHome, 'sessions', '2026', 'rollout.jsonl')
    mkdirSync(join(codexHome, 'sessions', '2026'), { recursive: true })
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dataDir, 'registry.json'), '[]', { mode: 0o600 })
    writeFileSync(transcriptPath, '{}\n')
    // No daemon: the offline registration reads the table for the engine's process, below the pane's shell and off the
    // hook's chain, and for the caller's descent.
    await runHook({
      port: 9, tmuxPane: '%8', engine: 'codex', processEngine: 'codex', windowsProcessTable: true, dataDir, codexHome, psRunLog: runs,
      input: { hook_event_name: 'SessionStart', session_id: 'codex-session', transcript_path: transcriptPath, cwd: '/tmp/codex' },
    })
    expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf-8'))).toMatchObject([{ sessionId: 'codex-session', engine: 'codex' }])
    expect(readFileSync(runs, 'utf8')).toBe(`ps --json --ancestors ${process.pid}\nps --json\n`)
  })
})

// The gateway and the Codex home are the hook's to say, from its own environment: the daemon reads no other process's
// (src/hookServer.ts hookFacts).
describe('hook notify: what the hook says of its own environment', () => {
  const GATEWAY_HEADER = 'x-harness-hook-gateway', CODEX_HOME_HEADER = 'x-harness-hook-codex-home'
  const recordings = JSON.parse(readFileSync(new URL('./lib/__fixtures__/prompt-hooks.json', import.meta.url), 'utf8'))
  /** What registers each engine's session in a pane: its UserPromptSubmit, and Hermes's session start. */
  const registration = (engine: 'claude' | 'codex' | 'hermes') => engine === 'hermes'
    ? { hook_event_name: 'on_session_start', session_id: '20260810_120000_a1b2c3' }
    : recordings[engine].input
  /** Only what a case sets: the endpoints and the Codex home of the machine running the specs never reach the hook. */
  const own = (env: Record<string, string> = {}) => ({ ANTHROPIC_BASE_URL: '', OPENAI_BASE_URL: '', OPENAI_API_BASE: '', CODEX_HOME: '', ...env })

  it.each<['claude' | 'hermes', Record<string, string>, string]>([
    ['claude', { ANTHROPIC_BASE_URL: 'https://openrouter.ai/api' }, 'ori'],
    ['claude', { OPENAI_API_BASE: 'https://eu.openrouter.ai/api/v1' }, 'ori'],
    ['hermes', { OPENAI_BASE_URL: 'https://openrouter.ai/api/v1' }, 'ori'],
    ['claude', {}, 'none'],
    ['claude', { ANTHROPIC_BASE_URL: 'https://grid.example/relay' }, 'none'],
    ['claude', { ANTHROPIC_BASE_URL: 'https://openrouter.ai.example.com/api' }, 'none'],
    ['claude', { ANTHROPIC_BASE_URL: 'https://example.com/openrouter.ai' }, 'none'],
    ['claude', { ANTHROPIC_BASE_URL: 'not a url' }, 'none'],
  ])('%s with %j says gateway %s', async (engine, env, gateway) => {
    const { port, headers } = await collect()
    await runHook({ port, engine, tmuxPane: '%42', env: own(env), input: registration(engine) })
    expect(headers).toHaveLength(1)
    expect(headers[0][GATEWAY_HEADER]).toBe(gateway)
  })

  it('says nothing of the gateway for Codex, whose argv says it', async () => {
    const { port, requests, headers } = await collect()
    await runHook({ port, engine: 'codex', tmuxPane: '%42', env: own({ OPENAI_BASE_URL: 'https://openrouter.ai/api/v1' }), input: registration('codex') })
    expect(requests.map((request) => request.url)).toEqual(['/api/hook/session-start'])
    expect(headers[0][GATEWAY_HEADER]).toBeUndefined()
  })

  it('sends a Codex home of its own, whole, and none for its default, a relative one, one over 1,024 characters or one with a control character', async () => {
    const home = shortHome()
    // Past Latin-1, which Node refuses in a header value, and would end the hook.
    const codexHome = join(home, 'nhà コード', '.codex-work')
    const { port, requests, headers } = await collect()
    await runHook({ port, engine: 'codex', tmuxPane: '%42', env: own({ HOME: home, CODEX_HOME: codexHome }), input: registration('codex') })
    expect(decodeURIComponent(String(headers[0][CODEX_HOME_HEADER]))).toBe(codexHome)
    for (const value of [join(home, '.codex'), 'relative', `/${'x'.repeat(1024)}`, '/bad\u0007x', '']) {
      await runHook({ port, engine: 'codex', tmuxPane: '%42', env: own({ HOME: home, CODEX_HOME: value }), input: registration('codex') })
    }
    await runHook({ port, engine: 'claude', tmuxPane: '%42', env: own({ HOME: home, CODEX_HOME: codexHome }), input: registration('claude') })
    expect(requests).toHaveLength(7)
    expect(headers.slice(1).map((sent) => sent[CODEX_HOME_HEADER])).toEqual(Array(6).fill(undefined))
  }, hookCase(7))

  // Outside a pane the devices queue a dial's words under that home, as an added account's conversations are System
  // default's by a link and a rollout's path says no account (cable/hosts/observed.ts queueHome, #5900).
  it('says its Codex home in a body outside a pane: null for its default, and nothing for another engine', async () => {
    const home = shortHome(), codexHome = join(home, '.codex-work')
    const { port, requests } = await collect()
    const stop = { hook_event_name: 'Stop', session_id: 'sess-1', cwd: '/work/app' }
    let sent = 0
    for (const [engine, env] of [['codex', { CODEX_HOME: codexHome }], ['codex', {}], ['claude', { CODEX_HOME: codexHome }]] as const) {
      await runHook({ port, engine, env: own({ HOME: home, ...env }), input: stop })
      await received(requests, ++sent)
    }
    expect(requests.map(({ url, body }) => [url, body.codexHome])).toEqual([
      ['/api/hook/observed', codexHome], ['/api/hook/observed', null], ['/api/hook/observed', undefined],
    ])
  }, hookCase(3))

  it('sends no value of a key or an endpoint, and no fact in the body', async () => {
    const secret = 'sk-or-v1-secret'
    const { port, requests, headers } = await collect()
    await runHook({ port, engine: 'claude', tmuxPane: '%42', input: registration('claude'), env: own({
      OPENROUTER_API_KEY: secret, ANTHROPIC_AUTH_TOKEN: secret, ANTHROPIC_API_KEY: secret, OPENAI_API_KEY: secret,
      ANTHROPIC_BASE_URL: 'https://openrouter.ai/api',
    }) })
    expect(headers[0][GATEWAY_HEADER]).toBe('ori')
    const sent = JSON.stringify([requests, headers])
    expect(sent).not.toContain(secret)
    expect(sent).not.toContain('openrouter.ai')
    expect(requests[0].body).not.toHaveProperty('gateway')
    expect(requests[0].body).not.toHaveProperty('codexHome')
  })

  it('says them on the registration alone', async () => {
    const { port, requests, headers } = await collect()
    const env = own({ ANTHROPIC_BASE_URL: 'https://openrouter.ai/api' })
    await runHook({ port, engine: 'claude', tmuxPane: '%42', env, input: registration('claude') })
    await runHook({ port, engine: 'claude', tmuxPane: '%42', env, input: { ...registration('claude'), hook_event_name: 'Stop' } })
    expect(requests.map((request) => request.url)).toEqual(['/api/hook/session-start', '/api/hook/turn-stop'])
    expect(headers[0][GATEWAY_HEADER]).toBe('ori')
    expect([headers[1][GATEWAY_HEADER], headers[1][CODEX_HOME_HEADER]]).toEqual([undefined, undefined])
  }, hookCase(2))
})

// The engine's own word, from a Harness pane, that it waits on the person, ended a turn, or runs a subagent.
describe('hook notify: waits, turn ends and subagents from a pane', () => {
  const urls = (requests: Array<{ url: string }>) => requests.map((request) => request.url)
  // Claude Code's hook payload names no version.
  const subagent = (event: 'SubagentStart' | 'SubagentStop', fields: Record<string, unknown> = {}) => ({
    hook_event_name: event, session_id: 'lead-1', agent_id: 'agent-7', agent_type: 'Explore', ...fields,
  })
  /** Every event this change installs, engine by engine. */
  const NEW_EVENTS = [
    ['claude', 'PreToolUse', { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion' }],
    ['claude', 'PermissionRequest', { hook_event_name: 'PermissionRequest', tool_name: 'Bash' }],
    ['claude', 'Elicitation', { hook_event_name: 'Elicitation', mcp_server_name: 'docs' }],
    ['claude', 'SubagentStart', subagent('SubagentStart')],
    ['claude', 'SubagentStop', subagent('SubagentStop')],
    ['codex', 'PermissionRequest', { hook_event_name: 'PermissionRequest', tool_name: 'exec_command' }],
    ['codex', 'PreToolUse', { hook_event_name: 'PreToolUse', tool_name: 'request_user_input' }],
    ['codex', 'Stop', { hook_event_name: 'Stop', turn_id: 't1' }],
    ['codex', 'Interrupt', { hook_event_name: 'Interrupt', turn_id: 't1' }],
  ] as const

  it.each([
    ['claude', 'PreToolUse', 'AskUserQuestion'], ['codex', 'PermissionRequest', 'exec_command'], ['codex', 'PreToolUse', 'request_user_input'],
  ] as const)('%s %s in a pane posts a wait with the event and the tool\'s name, and none of its input', async (engine, event, tool) => {
    const { port, requests } = await collect()
    await runHook({ port, engine, tmuxPane: '%4', input: { hook_event_name: event, session_id: 'sess-1', tool_name: tool, tool_input: { command: 'input-secret' } } })
    expect(urls(requests)).toEqual(['/api/hook/wait'])
    expect(requests[0].body).toMatchObject({ engine, sessionId: 'sess-1', hookEvent: event, toolName: tool })
    expect(JSON.stringify(requests[0].body)).not.toContain('input-secret')
  })

  // A matcher edited by hand must not turn each tool call into a request to the daemon.
  it.each(['claude', 'codex'] as const)('%s PreToolUse for any other tool posts nothing', async (engine) => {
    const { port, requests } = await collect()
    await runHook({ port, engine, tmuxPane: '%4', input: { hook_event_name: 'PreToolUse', session_id: 'sess-1', tool_name: 'Bash', tool_input: { command: 'ls' } } })
    expect(requests).toEqual([])
  })

  // Variant P (facts-claude §1): PermissionRequest and Elicitation fire as the dialog opens; Notification only after 6 s.
  it.each([
    ['PermissionRequest', { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'input-secret' } }, { toolName: 'Bash' }],
    ['Elicitation', { hook_event_name: 'Elicitation', mcp_server_name: 'docs', message: 'input-secret', requested_schema: {} }, {}],
  ] as const)('claude %s posts a wait, and none of what it asks', async (_event, input, tool) => {
    const { port, requests } = await collect()
    await runHook({ port, tmuxPane: '%4', input: { ...input, session_id: 'sess-1' } })
    expect(urls(requests)).toEqual(['/api/hook/wait'])
    expect(requests[0].body).toMatchObject({ engine: 'claude', sessionId: 'sess-1', hookEvent: input.hook_event_name, ...tool })
    expect(JSON.stringify(requests[0].body)).not.toContain('input-secret')
  })

  // Claude Code runs both for one AskUserQuestion dialog (facts-claude §5): two waits on the same session open one.
  it('claude AskUserQuestion\'s PreToolUse and its PermissionRequest each post the same wait', async () => {
    const { port, requests } = await collect()
    for (const event of ['PreToolUse', 'PermissionRequest']) {
      await runHook({ port, tmuxPane: '%4', input: { hook_event_name: event, session_id: 'sess-1', tool_name: 'AskUserQuestion' } })
    }
    expect(requests.map((request) => [request.url, request.body.sessionId, request.body.toolName])).toEqual([
      ['/api/hook/wait', 'sess-1', 'AskUserQuestion'], ['/api/hook/wait', 'sess-1', 'AskUserQuestion'],
    ])
  }, hookCase(2))

  describe('AskUserQuestion\'s questions', () => {
    const fake = (...parts: string[]) => parts.join('')
    const KEY = fake('sk-', 'F4keKey0'.repeat(4))
    /** Whether any 6 characters of [key] are in [text]. */
    const leaks = (text: string, key: string) => Array.from({ length: key.length - 5 }, (_, i) => key.slice(i, i + 6)).some((part) => text.includes(part))
    /** Claude Code's PreToolUse for AskUserQuestion, with its input as Claude Code gives it. */
    const asking = (questions: unknown, fields: Record<string, unknown> = {}) => ({
      hook_event_name: 'PreToolUse', session_id: 'sess-1', tool_name: 'AskUserQuestion', tool_input: { questions }, ...fields,
    })
    const described = (labels: unknown[]) => labels.map((label) => ({ label, description: 'what-it-does' }))
    const one = (question: unknown, labels: unknown[]) => ({ question, header: 'Pick', multiSelect: false, options: described(labels) })

    it('claude AskUserQuestion\'s PreToolUse posts its questions, masked, after the wait', async () => {
      const { port, requests } = await collect()
      const stdout = await runHook({ port, tmuxPane: '%4', input: asking([
        { question: 'Which region should the deploy use?', header: 'Region', multiSelect: false, options: described(['us-east-1', `Use ${KEY}`]) },
        { question: 'Which checks?', header: 'Checks', multiSelect: true, options: described(['Unit', 'End to end']) },
      ]) })
      // Claude Code reads any stdout of a PreToolUse as a decision.
      expect(stdout).toBe('')
      expect(urls(requests)).toEqual(['/api/hook/wait', '/api/hook/question'])
      expect(requests[1].body).toEqual({
        engine: 'claude', sessionId: 'sess-1', tmuxPane: '%4', runtimeHints: [{ backend: 'tmux', paneId: '%4' }], callerPid: expect.any(Number),
        questions: [
          { question: 'Which region should the deploy use?', options: ['us-east-1', 'Use [secret]'] },
          { question: 'Which checks?', options: ['Unit', 'End to end'] },
        ],
      })
      expect(requests[0].body).not.toHaveProperty('questions')
      expect(leaks(JSON.stringify(requests), KEY)).toBe(false)
      expect(JSON.stringify(requests)).not.toMatch(/what-it-does|Region|Checks|multiSelect/)
    })

    it('folds white space and sends nothing with a control character', async () => {
      const { port, requests } = await collect()
      await runHook({ port, tmuxPane: '%4', input: asking([one('Which\nregion\tshould  it use? ', [' us-east-1\n(Virginia)', 'No'])]) })
      await runHook({ port, tmuxPane: '%4', input: asking([one('Which region\u001b[31m?', ['us-east-1', 'No'])]) })
      await runHook({ port, tmuxPane: '%4', input: asking([one('Which region?', ['us-east-1\u007f', 'No'])]) })
      expect(urls(requests)).toEqual(['/api/hook/wait', '/api/hook/question', '/api/hook/wait', '/api/hook/wait'])
      expect(requests[1].body.questions).toEqual([{ question: 'Which region should it use?', options: ['us-east-1 (Virginia)', 'No'] }])
    }, hookCase(3))

    it('takes each bound exactly', async () => {
      const { port, requests } = await collect()
      const question = '😀'.repeat(1000) // 2,000 UTF-16 units
      const label = '😀'.repeat(100) // 200
      await runHook({ port, tmuxPane: '%4', input: asking(Array.from({ length: 4 }, () => one(question, Array.from({ length: 8 }, () => label)))) })
      expect(urls(requests)).toEqual(['/api/hook/wait', '/api/hook/question'])
      expect(requests[1].body.questions).toEqual(Array.from({ length: 4 }, () => ({ question, options: Array.from({ length: 8 }, () => label) })))
    })

    const yes = one('Ship it?', ['Yes', 'No'])
    it.each([
      ['five questions', asking([yes, yes, yes, yes, yes])],
      ['nine options', asking([one('Ship it?', Array.from({ length: 9 }, (_, i) => `Option ${i + 1}`))])],
      ['a question of 2,001 units', asking([one(`${'😀'.repeat(1000)}a`, ['Yes'])])],
      ['a label of 201 units', asking([one('Ship it?', [`${'😀'.repeat(100)}a`])])],
      // `://u:p@h` masks as `://u:[secret]@h`, 7 units longer.
      ['a label its mask makes 201 units', asking([one('Ship it?', ['Use ://u:p@h '.padEnd(194, 'x')])])],
      ['a label not a string', asking([one('Ship it?', [7])])],
      ['no questions', asking([])],
      ['questions not a list', asking('Ship it?')],
      // A lone surrogate is 6 bytes in JSON: 14,400 of them pass the route's 48 KiB.
      ['a body past the route\'s limit', asking(Array.from({ length: 4 }, () => one('\ud800'.repeat(2000), Array.from({ length: 8 }, () => '\ud800'.repeat(200)))))],
    ])('sends only the wait when AskUserQuestion\'s input passes a bound: %s', async (_name, input) => {
      const { port, requests } = await collect()
      await runHook({ port, tmuxPane: '%4', input })
      expect(urls(requests)).toEqual(['/api/hook/wait'])
    })

    it('codex request_user_input and claude AskUserQuestion\'s PermissionRequest send no question', async () => {
      const { port, requests } = await collect()
      await runHook({ port, engine: 'codex', tmuxPane: '%4', input: { ...asking([{ id: 'q1', header: 'Ship', question: 'Ship it?', options: described(['Yes', 'No']) }]), tool_name: 'request_user_input' } })
      await runHook({ port, tmuxPane: '%4', input: asking([yes], { hook_event_name: 'PermissionRequest' }) })
      expect(urls(requests)).toEqual(['/api/hook/wait', '/api/hook/wait'])
    }, hookCase(2))

    /** A fake daemon that answers the wait [answer]: a status, after the hook gave up on it ('late', once the question
     *  came), never, or by dropping the connection; and the question at once. */
    async function daemon(answer: number | 'late' | 'never' | 'drop') {
      const seen: Array<{ url: string; body: Record<string, unknown> }> = []
      let wait: import('http').ServerResponse | undefined
      const server = createServer((req, res) => {
        let raw = ''
        req.setEncoding('utf8')
        req.on('data', (chunk: string) => { raw += chunk })
        req.on('end', () => {
          seen.push({ url: req.url ?? '', body: JSON.parse(raw) as Record<string, unknown> })
          if (req.url !== '/api/hook/wait') { res.end('{"ok":true}'); wait?.end('{"ok":true}'); return }
          if (answer === 'drop') req.socket.destroy()
          else if (typeof answer === 'number') res.writeHead(answer).end('{}')
          else if (answer === 'late') wait = res
        })
      })
      servers.push(server)
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('test server did not bind a TCP port')
      return { port: address.port, seen, server }
    }

    // The daemon took the wait and answers it after the hook's 500 ms (a busy machine: it reads the process table per
    // hook). It has the wait and runs it, so it is told the words too: the hook gave up on the reply, not the daemon on
    // the wait. A daemon that never answers costs the dialog one more 500 ms, no more.
    it.each(['late', 'never'] as const)('claude sends the question when the daemon answers the wait %s', async (answer) => {
      const { port, seen, server } = await daemon(answer)
      const stdout = await runHook({ port, tmuxPane: '%4', input: asking([yes]) })
      server.closeAllConnections()
      expect([stdout, urls(seen)]).toEqual(['', ['/api/hook/wait', '/api/hook/question']])
      expect(seen[1].body.questions).toEqual([{ question: 'Ship it?', options: ['Yes', 'No'] }])
    })

    // A daemon that refused the wait, or none that took it, is not asked again: the words would wait on nothing.
    it.each([403, 429, 'drop'] as const)('claude sends no question when the daemon answers the wait %s', async (answer) => {
      const { port, seen, server } = await daemon(answer)
      const stdout = await runHook({ port, tmuxPane: '%4', input: asking([yes]) })
      server.closeAllConnections()
      expect([stdout, urls(seen)]).toEqual(['', ['/api/hook/wait']])
    })
  })

  // Codex fires PreToolUse before it checks the call's input, and PostToolUse once it queued the questions (#5520).
  describe('Codex\'s PostToolUse for a question queued while it works (#5520)', () => {
    const fixture = (name: string) => readFileSync(new URL(`./engines/codex/__fixtures__/${name}`, import.meta.url), 'utf8')
    const posted = JSON.parse(fixture('async-question-hook-post-two-in-one-call-0.175.0.json')) as Record<string, unknown>
    const pre = JSON.parse(fixture('async-question-hook-pre-two-in-one-call-0.175.0.json')) as Record<string, unknown>
    /** The call's id as Codex's rollout records the call. */
    const callId = fixture('async-question-rollout-two-in-one-call-0.175.0.jsonl').split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { payload: { type: string; call_id?: string } })
      .find((record) => record.payload.type === 'function_call')!.payload.call_id
    const queue = (fields: Record<string, unknown>) => ({ ...posted, ...fields })
    const questions = [
      { question: 'Which database should I use?', options: ['Postgres', 'SQLite', 'MySQL'] },
      { question: 'Ship it today?', options: ['Yes', 'No'] },
    ]

    it('posts the call\'s questions in order with its id, and nothing else of the payload', async () => {
      const { port, requests } = await collect()
      const stdout = await runHook({ port, engine: 'codex', tmuxPane: '%4', input: posted })
      expect(stdout).toBe('')
      expect(callId).toBe('c1')
      expect(urls(requests)).toEqual(['/api/hook/question'])
      expect(requests[0].body).toEqual({
        engine: 'codex', sessionId: posted.session_id, tmuxPane: '%4', runtimeHints: [{ backend: 'tmux', paneId: '%4' }],
        callerPid: expect.any(Number), callId, questions,
      })
    })

    it('takes a call id of 128 units', async () => {
      const { port, requests } = await collect()
      await runHook({ port, engine: 'codex', tmuxPane: '%4', input: queue({ tool_use_id: 'c'.repeat(128) }) })
      expect(urls(requests)).toEqual(['/api/hook/question'])
      expect(requests[0].body.callId).toBe('c'.repeat(128))
    })

    const title = (text: string) => ({ title: text, options: Array.from({ length: 8 }, () => '\ud800'.repeat(200)) })
    it.each([
      ['its PreToolUse', pre],
      ['another tool', queue({ tool_name: 'exec_command' })],
      ['a call Codex refused', queue({ tool_response: '{"accepted":false}' })],
      ['a response not JSON', queue({ tool_response: 'not json' })],
      ['no response', queue({ tool_response: undefined })],
      ['no call id', queue({ tool_use_id: undefined })],
      ['an empty call id', queue({ tool_use_id: '' })],
      ['a call id with a line break', queue({ tool_use_id: 'c\n1' })],
      ['a call id of 129 units', queue({ tool_use_id: 'c'.repeat(129) })],
      ['five questions', queue({ tool_input: { questions: Array.from({ length: 5 }, () => ({ title: 'Ship it today?', options: ['Yes'] })) } })],
      // A lone surrogate is 6 bytes in JSON: 14,400 of them pass the route's 48 KiB.
      ['a body past the route\'s limit', queue({ tool_input: { questions: Array.from({ length: 4 }, () => title('\ud800'.repeat(2000))) } })],
    ])('posts nothing for %s', async (_name, input) => {
      const { port, requests } = await collect()
      const stdout = await runHook({ port, engine: 'codex', tmuxPane: '%4', input })
      expect([stdout, requests]).toEqual(['', []])
    })
  })

  it('codex Stop in a pane posts turn-stop; codex Interrupt posts turn-stop with status interrupted', async () => {
    const { port, requests } = await collect()
    for (const event of ['Stop', 'Interrupt']) {
      await runHook({ port, engine: 'codex', tmuxPane: '%4', input: { hook_event_name: event, session_id: 'sess-1', turn_id: 't1', last_assistant_message: 'text-secret' } })
    }
    expect(urls(requests)).toEqual(['/api/hook/turn-stop', '/api/hook/turn-stop'])
    expect(requests[0].body).toMatchObject({ engine: 'codex', sessionId: 'sess-1', hookEvent: 'Stop' })
    expect(requests[0].body.status).toBeUndefined()
    expect(requests[1].body).toMatchObject({ engine: 'codex', sessionId: 'sess-1', hookEvent: 'Interrupt', status: 'interrupted' })
    expect(JSON.stringify(requests)).not.toContain('text-secret')
  }, hookCase(2))

  it('claude SubagentStart and SubagentStop post /api/hook/subagent with the lead\'s session', async () => {
    const { port, requests } = await collect()
    await runHook({ port, tmuxPane: '%4', input: subagent('SubagentStart') })
    await runHook({ port, tmuxPane: '%4', input: subagent('SubagentStop', { last_assistant_message: 'text-secret' }) })
    expect(requests.map((request) => [request.url, request.body.sessionId, request.body.hookEvent])).toEqual([
      ['/api/hook/subagent', 'lead-1', 'SubagentStart'], ['/api/hook/subagent', 'lead-1', 'SubagentStop'],
    ])
    expect(JSON.stringify(requests)).not.toContain('text-secret')
  }, hookCase(2))

  // #6054: which subagents run, by id. Nothing else of a background task leaves the hook.
  const task = (type: unknown, id: unknown, status: unknown = 'running') =>
    ({ id, type, status, description: 'words-secret', command: 'words-secret', name: 'words-secret', agent_type: 'words-secret' })
  const many = (count: number) => Array.from({ length: count }, (_, i) => `a${i}`)
  /** What a Stop with these background tasks says of them, from a pane and outside one. */
  const RUNNING: Array<[string, unknown, unknown]> = [
    ['no field, from an older version', undefined, undefined],
    ['a field that is no list', 'words-secret', undefined],
    ['none', [], { ids: [] }],
    ['subagents, one of them over', [task('subagent', 'a1'), task('subagent', 'a2', 'completed')], { ids: ['a1'] }],
    ['a command, a monitor and an MCP task', [task('shell', 'b1'), task('monitor', 'm1'), task('MCP task', 'x1')], { ids: [] }],
    ['a workflow', [task('workflow', 'wf'), task('subagent', 'a1')], { ids: ['wf', 'a1'], unnamed: true }],
    ['a type it does not know, and what is no entry', [task('teammate', 't1'), null], { ids: [], unnamed: true }],
    ['an id that is none', [task('subagent', 'words/secret'), task('subagent', 7)], { ids: [], unnamed: true }],
    ['64', many(64).map((id) => task('subagent', id)), { ids: many(64) }],
    ['65', many(65).map((id) => task('subagent', id)), { ids: many(64), unnamed: true }],
  ]
  it.each(RUNNING)('claude Stop says what runs: %s', async (_, tasks, said) => {
    const { port, requests, headers } = await collect()
    const input = { hook_event_name: 'Stop', session_id: 'lead-1', cwd: '/w', background_tasks: tasks }
    await runHook({ port, tmuxPane: '%4', input })
    await runHook({ port, input })
    await received(requests, 2)
    expect(urls(requests)).toEqual(['/api/hook/turn-stop', '/api/hook/observed'])
    const header = headers[0]['x-harness-hook-running']
    expect(header === undefined ? undefined : JSON.parse(String(header))).toEqual(said)
    expect(requests[0].body).not.toHaveProperty('running')
    expect(requests[1].body.running).toEqual(said)
    expect(requests[1].body.firedAt).toEqual(said ? expect.any(Number) : undefined)
    expect(JSON.stringify([requests, headers])).not.toContain('secret')
  }, hookCase(2))

  // #6412: no record of Claude Code says a level chosen in a turn; its Stop does. A word that is no level's shape stays here.
  it('claude Stop says the level its session is at, a StopFailure and another engine none', async () => {
    const { port, requests, headers } = await collect()
    const stop = (more: object) => runHook({ port, tmuxPane: '%4', input: { hook_event_name: 'Stop', session_id: 'lead-1', cwd: '/w', ...more } })
    await stop({ effort: { level: 'high' } })
    await stop({ effort: { level: 'words secret' } })
    await stop({ effort: 'high' })
    await stop({ hook_event_name: 'StopFailure', effort: { level: 'high' } })
    await received(requests, 4)
    expect(urls(requests)).toEqual(Array(4).fill('/api/hook/turn-stop'))
    expect(headers.map(sent => sent['x-harness-hook-effort'])).toEqual(['high', undefined, undefined, undefined])
    expect(JSON.stringify([requests, headers])).not.toContain('secret')
  }, hookCase(4))

  it('claude SubagentStart and SubagentStop name their subagent, from a pane and outside one; an id that is none is left out', async () => {
    const { port, requests, headers } = await collect()
    for (const [index, event] of (['SubagentStart', 'SubagentStop'] as const).entries()) {
      await runHook({ port, tmuxPane: '%4', input: subagent(event) })
      await runHook({ port, input: subagent(event, { cwd: '/w' }) })
      await received(requests, 2 * index + 2)
    }
    expect(headers.map((sent) => sent['x-harness-hook-subagent'])).toEqual(['agent-7', undefined, 'agent-7', undefined])
    expect(requests.map(({ body }) => body.subagentId)).toEqual([undefined, 'agent-7', undefined, 'agent-7'])
    expect(requests[1].body.firedAt).toEqual(expect.any(Number))
    await runHook({ port, tmuxPane: '%4', input: subagent('SubagentStart', { agent_id: '../words secret' }) })
    await runHook({ port, input: subagent('SubagentStart', { agent_id: '../words secret', cwd: '/w' }) })
    await received(requests, 6)
    expect(urls(requests.slice(4))).toEqual(['/api/hook/subagent', '/api/hook/observed'])
    expect(JSON.stringify([requests, headers])).not.toContain('secret')
  }, hookCase(6))

  // The core reads 4096 bytes of a body outside a pane: a list too long for them goes, never the Stop.
  it('outside a pane a list too long for the body is left out', async () => {
    const { port, requests } = await collect()
    const ids = Array.from({ length: 64 }, (_, i) => `${i}`.padStart(64, 'x'))
    await runHook({ port, input: { hook_event_name: 'Stop', session_id: 'lead-1', cwd: '/w', background_tasks: ids.map((id) => task('subagent', id)) } })
    await received(requests)
    expect(requests[0].body).toMatchObject({ sessionId: 'lead-1', event: 'turn-stop' })
    expect(requests[0].body.running).toBeUndefined()
  })

  it('knows an id and how many are named as the daemon does', () => {
    const source = readFileSync(HOOK, 'utf8')
    expect(source.match(/^const SUBAGENT_ID = (.*)$/m)?.[1]).toBe(String(SUBAGENT_ID))
    expect(source.match(/^const SUBAGENTS_MAX = (.*)$/m)?.[1]).toBe(String(SUBAGENTS_MAX))
  })

  // Claude Code's own helpers (prompt suggestions, /btw) end with a SubagentStop of no type, after no SubagentStart.
  it.each([[''], [undefined]])('claude SubagentStop with agent_type %j posts nothing', async (agentType) => {
    const { port, requests } = await collect()
    await runHook({ port, tmuxPane: '%4', input: subagent('SubagentStop', { agent_type: agentType }) })
    expect(requests).toEqual([])
  })

  // The hook cannot tell which Claude Code sent it, so no version gates its subagent events.
  it.each([[{}], [{ version: '2.1.300' }]])('claude %j: its subagent events post', async (fields) => {
    const { port, requests } = await collect()
    for (const event of ['SubagentStart', 'SubagentStop'] as const) {
      await runHook({ port, tmuxPane: '%4', input: subagent(event, fields) })
    }
    expect(urls(requests)).toEqual(['/api/hook/subagent', '/api/hook/subagent'])
  }, hookCase(2))

  // A resumed subagent, or a teammate taking a new message, sends a start with its own stop: the count stays even.
  it('a subagent resumed sends its start and then its stop', async () => {
    const { port, requests } = await collect()
    for (const event of ['SubagentStart', 'SubagentStop', 'SubagentStart', 'SubagentStop'] as const) {
      await runHook({ port, tmuxPane: '%4', input: subagent(event) })
    }
    expect(requests.map((request) => [request.url, request.body.hookEvent])).toEqual([
      ['/api/hook/subagent', 'SubagentStart'], ['/api/hook/subagent', 'SubagentStop'],
      ['/api/hook/subagent', 'SubagentStart'], ['/api/hook/subagent', 'SubagentStop'],
    ])
  }, hookCase(4))

  // Codex's SubagentStop fires per child turn and never for a failed one (facts-codex §2): its subagents are not counted.
  it.each(['SubagentStart', 'SubagentStop'] as const)('codex %s posts no subagent event', async (event) => {
    const { port, requests } = await collect()
    await runHook({ port, engine: 'codex', tmuxPane: '%4', input: subagent(event) })
    expect(urls(requests)).not.toContain('/api/hook/subagent')
  })

  // Claude Code and Codex read any stdout of these as a decision; an empty one with exit 0 leaves it to the person.
  it.each(NEW_EVENTS)('%s %s writes nothing on stdout and exits 0', async (engine, _event, input) => {
    const { port, requests } = await collect()
    expect(await runHook({ port, engine, tmuxPane: '%4', input: { ...input, session_id: 'sess-1' } })).toBe('')
    expect(requests).toHaveLength(1)
  })

  // Codex runs these before its dialog and waits for them: whatever the daemon answers, they decide nothing.
  it.each(['PermissionRequest', 'PreToolUse'] as const)('codex %s: nothing on stdout and exit 0 when the daemon answers 403, 500 or never', async (event) => {
    for (const answer of [403, 500, 'never'] as const) {
      const seen: string[] = []
      const server = createServer((req, res) => {
        seen.push(req.url ?? '')
        req.resume()
        if (answer !== 'never') res.writeHead(answer).end('{}')
      })
      servers.push(server)
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('test server did not bind a TCP port')
      const stdout = await runHook({ port: address.port, engine: 'codex', tmuxPane: '%4', input: {
        hook_event_name: event, session_id: 'sess-1', tool_name: event === 'PreToolUse' ? 'request_user_input' : 'exec_command',
      } })
      server.closeAllConnections()
      expect([answer, stdout, seen]).toEqual([answer, '', ['/api/hook/wait']])
    }
  }, hookCase(3))

  // Outside a pane the devices hear Codex's own turn end and interrupt as Claude Code's Stop, and none of its words.
  it('outside a pane, a codex Stop tells the devices turn-stop, and its Interrupt turn-aborted', async () => {
    const { port, requests } = await collect()
    for (const [index, event] of ['Stop', 'Interrupt'].entries()) {
      expect(await runHook({ port, engine: 'codex', input: {   // no tmuxPane
        hook_event_name: event, session_id: 'sess-1', turn_id: 't1', cwd: '/w', last_assistant_message: 'text-secret',
      } })).toBe('')
      await received(requests, index + 1)
    }
    expect(requests.map((request) => [request.url, request.body.engine, request.body.sessionId, request.body.event])).toEqual([
      ['/api/hook/observed', 'codex', 'sess-1', 'turn-stop'], ['/api/hook/observed', 'codex', 'sess-1', 'turn-aborted'],
    ])
    expect(JSON.stringify(requests)).not.toContain('text-secret')
  }, hookCase(2))

  // A lead outside a pane stays working while its subagents run: each event carries the lead's session_id.
  it('outside a pane, claude SubagentStart and a typed SubagentStop tell the devices, with the lead\'s session and no title', async () => {
    const { port, requests } = await collect()
    for (const [index, event] of (['SubagentStart', 'SubagentStop'] as const).entries()) {
      expect(await runHook({ port, input: subagent(event, { cwd: '/w', session_title: 'Tho', last_assistant_message: 'text-secret' }) })).toBe('')
      await received(requests, index + 1)
    }
    expect(requests.map((request) => [request.url, request.body.sessionId, request.body.event])).toEqual([
      ['/api/hook/observed', 'lead-1', 'subagent-start'], ['/api/hook/observed', 'lead-1', 'subagent-stop'],
    ])
    for (const { body } of requests) expect([body.title, body.relayed]).toEqual([undefined, undefined])
    expect(JSON.stringify(requests)).not.toContain('text-secret')
  }, hookCase(2))

  it.each([[''], [undefined]])('outside a pane, claude SubagentStop with agent_type %j posts nothing', async (agentType) => {
    const { port, requests } = await collect()
    expect(await runHook({ port, input: subagent('SubagentStop', { agent_type: agentType, cwd: '/w' }) })).toBe('')
    expect(requests).toEqual([])
  })

  // Codex's subagents are not counted outside a pane either (facts-codex §2).
  it.each(['SubagentStart', 'SubagentStop'] as const)('outside a pane, codex %s posts nothing', async (event) => {
    const { port, requests } = await collect()
    await runHook({ port, engine: 'codex', input: subagent(event, { cwd: '/w' }) })
    expect(requests).toEqual([])
  })

  /** What a session outside a pane tells the devices of NEW_EVENTS: the waits are its Notification's to say. */
  const TOLD_OUTSIDE = ['SubagentStart', 'SubagentStop', 'Stop', 'Interrupt']
  it.each(NEW_EVENTS.filter(([, event]) => !TOLD_OUTSIDE.includes(event)))('outside a pane, %s %s posts nothing', async (engine, _event, input) => {
    const { port, requests } = await collect()
    await runHook({ port, engine, input: { ...input, session_id: 'sess-1', cwd: '/w' } })
    expect(requests).toEqual([])
  })

  it('outside a pane, claude Stop still tells the devices turn-stop', async () => {
    const { port, requests } = await collect()
    await runHook({ port, input: { hook_event_name: 'Stop', session_id: 'sess-1', cwd: '/w' } })
    await received(requests)
    expect(requests.map((request) => [request.url, request.body.event])).toEqual([['/api/hook/observed', 'turn-stop']])
  })

  it('a Codex child thread\'s hooks still post nothing', async () => {
    const { port, requests } = await collect()
    const child = { session_id: 'sess-1', source: { subagent: { thread_spawn: { parent_thread_id: 'sess-1', depth: 1 } } } }
    await runHook({ port, engine: 'codex', tmuxPane: '%4', input: { ...child, hook_event_name: 'PermissionRequest', tool_name: 'exec_command' } })
    await runHook({ port, engine: 'codex', tmuxPane: '%4', input: { ...child, hook_event_name: 'PreToolUse', tool_name: 'request_user_input' } })
    expect(requests).toEqual([])
  }, hookCase(2))
})
