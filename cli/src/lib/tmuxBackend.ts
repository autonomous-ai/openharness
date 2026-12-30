import { execFile, type ExecFileException } from 'node:child_process'
import { OUTPUT_HOLD_ASKS, outputHold, paneStartFormat } from './nativePaneHold.js'
import { endHeldOutput, patientDeadline, patientExec, type ExecDone } from './patientExec.js'
import type { TerminalBackend, TerminalBackendPrepared } from './terminalBackend.js'
import type { AgentEngine } from '../engines/types.js'
import {
  PANE_CHANGED,
  PANE_OUT_OF_REACH,
  TERMINAL_ACTION_SUCCEEDED,
  terminalActionNotStarted,
  terminalActionPossiblyExecuted,
  terminalActionRejected,
  terminalEnterWithheld,
  type SubmitOptions,
  type TerminalActionResult,
  type TerminalBackendCapabilities,
  type TerminalCaptureOptions,
  type TerminalCreateRequest,
  type TerminalCreateResult,
  type TerminalInventoryResult,
  type TerminalLogicalKey,
  type TerminalPaneInfo,
  type TerminalPaneRead,
  type TerminalProcessExpectation,
  type TerminalReadResult,
  type TerminalRespawnRequest,
  type TerminalStreamHandle,
  type TerminalStreamSink,
  type TerminalStreamSize,
  type TmuxRuntimeRef,
  type RuntimeValidation,
} from './terminalTypes.js'
import { codeOrLength } from './log.js'
import { inTmuxRoom } from './tmuxControlGate.js'
import { onPaneServer, paneServerFormat, refusedBy, SAY_REFUSED, TMUX_SERVER_FORMAT, tmuxServerIn, tmuxServerRuns } from './paneServers.js'
import { TmuxControlStream } from './tmuxStream.js'
import {
  asksTmux,
  captureTmuxPane,
  cleanPaneTitle,
  ENGINE_EXIT_PANE_OPTION,
  heardTmuxServer,
  isNoTmuxServerError,
  sendKeyToTmux,
  sendLiteralToTmux,
  paneOptionScope,
  paneStyleArgs,
  sendToTmux,
  setPaneMouseOn,
  setPaneStyle,
  tmuxCall,
  tmuxPaneInfo,
  tmuxPanePid,
  tmuxPaneState,
  tmuxServerKnown,
} from './tmux.js'
import { lookupPaneEngineProcess } from './paneEngineProcess.js'
import { LSTART_MARKER_RE } from './processTable.js'
import { env } from '../config/env.js'
import { ACCOUNT_FOLDERS, accountFoldersOf, type AccountProfiles } from '../config/loadEnv.js'
import { HARNESS_OWNER_OPTION, harnessPaneOwner, ownerCommand } from './harnessSessionLabel.js'
import {
  TMUX_FEATURE_MIN,
  tmuxFeatures,
  tmuxSupportsSessionEnv,
  tmuxTooOldForEnv,
  tmuxTooOldForSessionEnv,
  tmuxVersion,
  type TmuxFeatures,
} from './tmuxVersion.js'

import { ensureTmuxOnPath, type TmuxPathOutcome } from './tmuxOnPath.js'
import { harnessdEnv, isHarnessdVariable } from './harnessdEnv.js'
import { AGENT_SESSION_VARIABLES, ORCA_VARIABLES } from './agentSessionEnv.js'
import { LEAN_CORE_SCRIPT_ENV } from '../harnessd/protocol.js'
import { serviceProcessesEnv } from '../harnessd/services.js'
import { DEFAULT_HOST_THEME, windowStyleOf, type HostTheme } from './hostTheme.js'
import { machineNames } from './machineNames.js'
import { adoptLegacyHarnessSessions, listTmuxPanes } from './tmuxAgentDiscovery.js'
import { processAmong, sameProcessIdentity } from './terminalRuntime.js'
import { TMUX_KEYS } from './terminalKeys.js'

// Every tmux call here: a held event loop must not turn a timeout into a failure, or into an empty
// answer that reads as a pane that was never made (patientExec.ts).
const run = asksTmux(patientExec(execFile))

/** Why nothing was sent for a pane whose server is not known (paneServers.ts). */
const NO_SERVER_ON_RECORD = 'the pane has no tmux server on record'

/** What became of a pane on [server] as [other] refused to close it: it ended with its own, once that one runs no more.
 *  Null when that is its own. */
function endedWith(server: string, other: string): TerminalActionResult | null {
  if (other === server) return null
  return tmuxServerRuns(server, other) ? terminalActionRejected(PANE_OUT_OF_REACH) : TERMINAL_ACTION_SUCCEEDED
}

/** Test seams for `prepare`: where tmux is looked for (`ensureTmuxOnPath`). */
export interface TmuxBackendPrepareSeams {
  ensureOnPath?: () => Promise<TmuxPathOutcome>
}

function legacyActionResult(ok: boolean, operation: string): TerminalActionResult {
  // The legacy helper has spawned tmux before it reports false, so execution cannot safely be ruled out.
  return ok ? TERMINAL_ACTION_SUCCEEDED : terminalActionPossiblyExecuted(`${operation} did not complete`)
}

/**
 * The argv for removing [names] from the environment of the session [pane] is in.
 *
 * Exported so a spec can pin the exact command without a tmux server. `-u` REMOVES the variable;
 * the `-e VAR=` form that `respawn-pane` accepts would set it to an empty string instead, and an
 * engine handed an empty base URL does not fall back to its own login — it dials the empty string.
 */
export function clearEnvArgs(pane: string, names: readonly string[]): string[] {
  const args: string[] = []
  for (const name of names) {
    if (args.length) args.push(';')
    args.push('set-environment', '-t', pane, '-u', name)
  }
  return args
}

/**
 * The `HARNESSD_*` names harnessd sets in the environment of a process it starts, whether or not this core was given
 * them: the supervisor's for a core (harnessd/supervisor.ts), the master's for a core and the updater
 * (harnessd/master.ts, harnessd/services.ts), the service supervisor's (harnessd/serviceSupervisor.ts), this core's for
 * the updater beside it (core/main.ts), a lean bundle's and a handover's for a master (masterProcess.ts,
 * harnessd/reexec.ts), and the service definition's (harnessd/platform.ts: launchd's plist, systemd's unit). Those in
 * the core's own files come from them; the rest are written out, as importing their files would load them into the
 * core, and tmuxBackend.spec.ts holds the constants among them to their files.
 */
export const HARNESSD_SET_VARIABLES: readonly string[] = [
  ...Object.keys(serviceProcessesEnv([], 0)), LEAN_CORE_SCRIPT_ENV,
  'HARNESSD_SUPERVISED', 'HARNESSD_RESTARTS', 'HARNESSD_WATCHDOG_MS', 'HARNESSD_JUDGES_SUPERSEDED', 'HARNESSD_UPDATES',
  'HARNESSD_LAST_EXIT', 'HARNESSD_SAFE_MODE', 'HARNESSD_SERVICE_TOKEN', 'HARNESSD_JUDGES_PTY', 'HARNESSD_SERVICE',
  'HARNESSD_UPDATER_BESIDE_CORE', 'HARNESSD_BUNDLE', 'HARNESSD_BUNDLE_SHA256', 'HARNESSD_LEAN_FINGERPRINT',
  'HARNESSD_RESUME', 'HARNESSD_PLATFORM',
]

/**
 * What the core unsets in the tmux server's global environment: every agent session name, Orca's known names, every
 * `HARNESSD_*` harnessd sets, and every `HARNESSD_*` [own] has, this process's as it was started by default, its names
 * alone. For Orca only the fixed ORCA_VARIABLES list applies: dropAgentSessionEnv() has cleared every `ORCA_*` from this
 * process before tmux is prepared, so [own] holds none. Named, never listed from the server: that environment is the
 * person's, their keys among it. A `HARNESSD_*` only an older build set, and an `ORCA_*` not in ORCA_VARIABLES, stay
 * until the server restarts.
 */
export function serverVariablesToUnset(own: NodeJS.ProcessEnv = harnessdEnv()): string[] {
  const ownNames = Object.keys(own).filter(isHarnessdVariable)
  return [...new Set([...AGENT_SESSION_VARIABLES, ...ORCA_VARIABLES, ...HARNESSD_SET_VARIABLES, ...ownNames])]
}

/** How many names one tmux call unsets: tmux refuses a command line over 16 KiB ("command too long"), and 64 of
 *  these names take some 4 KiB. */
const UNSET_PER_CALL = 64

/** The argv for removing [names] from the tmux server's global environment, which every new pane starts from. */
export function unsetServerEnvArgs(names: readonly string[]): string[] {
  return names.flatMap((name, i) => [...(i ? [';'] : []), 'set-environment', '-g', '-u', name])
}

/**
 * [word] as one word of tmux's command syntax, the one `source-file` and `if-shell` parse: single-quoted,
 * each `'` closed, given in double quotes and reopened. A newline or carriage return goes as a double-quoted
 * escape: measured on tmux 3.7, a raw newline inside single quotes lost the next line when it began with `#`.
 */
export function tmuxWord(word: string): string {
  return `'${word.replace(/'/g, `'"'"'`).replace(/\n/g, `'"\\n"'`).replace(/\r/g, `'"\\r"'`)}'`
}

/** The tmux command list [args] (`;` separating its commands, as on a command line) as a `source-file` script. */
export function tmuxScript(args: readonly string[]): string {
  return `${args.map((word) => word === ';' ? ';' : tmuxWord(word)).join(' ')}\n`
}

/** [text] as it is, in a pattern of tmux's `#{m:…}`. */
const inPattern = (text: string): string => text.replace(/[\\*?[\]]/g, '\\$&').replace(/[#,}]/g, '#$&')

/**
 * The argv that has the tmux server take Harness's own account folders out of its global environment, and print the engine
 * of each it took. The server compares, so nothing of its environment is read here (cli/AGENTS.md, Protect the core, rule
 * 4). `$NAME` is the server's own value alone, kept in an option to compare it: `#{NAME}` is a session's, where it has one.
 */
export function leaveOutServerFoldersArgs(foldersOf: (profiles: AccountProfiles) => readonly string[] = accountFoldersOf): string[] {
  const option = '@harness_account_folder'
  const commands = ACCOUNT_FOLDERS.flatMap(({ engine, variable, profiles }) => [
    `set-option -g ${option} "$${variable}"`,
    ...foldersOf(profiles).map((folder) => `if-shell -F ${tmuxWord(`#{m:${inPattern(folder)}/*,#{${option}}}`)} `
      + tmuxWord(`set-environment -g -u ${variable} ; display-message -p ${engine}`)),
  ])
  return ['if-shell', '-F', '1', [...commands, `set-option -g -u ${option}`].join(' ; ')]
}

/**
 * The target that names the session called [label] exactly, and its active pane (its only one when it has just
 * been made), or null when there is no such target: a session with no name, or one whose name tmux would read
 * as a window or pane separator.
 */
export function scriptTarget(label: string | undefined): string | null {
  return label && !/[:.]/.test(label) ? `=${label}:` : null
}

/**
 * The command line that runs a script given on stdin. It does not start a server ("no server running"): `start-server`
 * comes first where one may be, and a server it starts takes this as its title, with no value in it.
 */
const SCRIPT_ON_STDIN = ['source-file', '-'] as const

/**
 * Run the tmux command list [args] with none of its words on a command line: every account on the machine
 * reads every process's command line (`ps -axww`). `new-session -e KEY=VALUE` as argv showed a Team
 * account's relay token to every account on the Mac Studio for as long as the tmux server it started lived,
 * since a server keeps that command line as its title (audit M2, docs/security/2026-11-02-team-account-boundary.md);
 * and with a server running, the short-lived client still showed it to a loop of `ps`. The list goes on stdin,
 * which only its own account can read, and touches no disk, so a crash leaves nothing behind. `source-file -` is
 * tmux 3.1. The deadline is patientExec's, for the same held-loop reason; tmux answers exactly as on argv: a
 * failing command stops the rest of the list, with its message on stderr. [starts]: a server too, where none runs.
 * [before] and [after]: lines of their own around the list, which run whatever fails in it.
 */
function runScript(args: readonly string[], timeout: number, starts: boolean, answered: ExecDone, [before, after] = ['', '']): void {
  tmuxCall((done) => sendScript(before + tmuxScript(args) + after, timeout, starts, done), args, timeout, answered)
}
function sendScript(script: string, timeout: number, starts: boolean, done: ExecDone): void {
  let finished = false
  let cancel = (): void => {}
  // A child this kills for its deadline is reported `killed`, which `create` reads as a timeout.
  const child = execFile('tmux', [...(starts ? ['start-server', ';'] : []), ...SCRIPT_ON_STDIN], { encoding: 'utf8' }, (error: ExecFileException | null, stdout: string, stderr: string) => {
    finished = true
    cancel()
    done(error, stdout ?? '', stderr ?? '')
  })
  // A tmux that cannot be started (ENOENT) closes its stdin; the error is the callback's to report, not a throw.
  child.stdin?.on('error', () => {})
  child.stdin?.end(script)
  if (!finished) cancel = patientDeadline(timeout, () => {
    // Not SIGTERM, on which a tmux client exits 0 (patientExec.ts).
    child.kill('SIGKILL')
    // A server that has yet to read of its client holds that one's output open, and with it this answer.
    endHeldOutput('tmux', child)
  })
}

export class TmuxBackend implements TerminalBackend<TmuxRuntimeRef> {
  readonly name = 'tmux' as const
  readonly instanceId = 'tmux:default'

  /** What each Harness pane's `window-style` was last set to, so a scan re-applies only changes. */
  private readonly styledPanes = new Map<string, string>()
  private readonly desiredStyles = new Map<string, string>()
  private readonly stylingPanes = new Set<string>()

  /**
   * [hostTheme] answers with the desktop's current pane colours (see `hostTheme.ts`); read at every
   * use rather than captured, so a theme the app sends later reaches sessions created after it.
   * [owner] is the tag this daemon's panes carry (`HARNESS_OWNER_OPTION`), read at every create for
   * the same reason as the theme: the data folder is the daemon's to move.
   * [observeMachineName] reads the machine's name as tmux titles the new pane with it (lib/machineNames.ts).
   */
  constructor(
    private readonly hostTheme: () => HostTheme = () => DEFAULT_HOST_THEME,
    private readonly owner: () => string = () => harnessPaneOwner(env.ADAPTER_DATA_DIR),
    private readonly observeMachineName: () => void = () => machineNames.observe(),
    /** What this machine's tmux can do (`tmuxVersion.ts`): a command an older tmux does not know fails
     *  the whole command list it is chained into, and every agent create with it. */
    private readonly features: () => Promise<TmuxFeatures> = tmuxFeatures,
    private readonly seams: TmuxBackendPrepareSeams = {},
  ) {}

  async prepare({ ownedPanes }: { ownedPanes: ReadonlyMap<string, AgentEngine> }): Promise<TerminalBackendPrepared> {
    // Before ANY tmux call: a daemon that came up outside a terminal (the usual shape after a reboot)
    // has a minimal PATH, and every `execFile('tmux', …)` below would ENOENT. Ask the user's own login
    // shell where tmux is and adopt that directory, the same way the engine launch already consults it.
    // The daemon starts this alongside its own login-shell capture (`warmLoginShellEnvironment`), so
    // their wall-clock cost overlaps instead of adding up.
    const tmuxPath = await (this.seams.ensureOnPath ?? (() => ensureTmuxOnPath()))()
    // Missing tmux is a STATE, not a reason to refuse to start. The daemon already models a machine
    // without it — no backend to make panes on whenever the config omits tmux, every caller tests it, and
    // the create/restart/resume paths answer `TMUX_UNAVAILABLE` — so it can still serve its status, the
    // local socket and the backend link, leave for an update, and say what is missing. Refusing instead left a
    // machine whose PATH lost tmux with a daemon that could not start and therefore could not be fixed.
    if (tmuxPath.state === 'absent') {
      console.error(`[tmux] unavailable: ${codeOrLength(tmuxPath.reason)} · install tmux and verify \`tmux -V\`,`
        + ' then restart — agents cannot be created or restored until then')
      return { state: 'unavailable', code: 'TMUX_UNAVAILABLE', reason: tmuxPath.reason }
    }
    if (tmuxPath.state === 'adopted') {
      console.log(`[tmux] not on the daemon PATH · adopted tmux from the ${tmuxPath.from}`)
    }
    // Before the first inventory: sessions a pre-prefix build named `<engine>-<ts>` are renamed to
    // `harness-<engine>-<ts>` so discovery's whitelist sees the registry's own panes again.
    for (const adopted of await adoptLegacyHarnessSessions(ownedPanes)) {
      console.log(`[terminal] renamed tmux session ${adopted.from} → ${adopted.to} (pane ${adopted.paneId}) · named by a build before the harness- prefix`)
    }
    // Before the first pane this boot makes or restarts: a server an earlier core started still has that
    // core's HARNESSD_* (the service token among them) in the environment it gives every new pane, and one
    // started from an agent's shell that agent's session (lib/agentSessionEnv.ts).
    const unset = await this.unsetServerEnvironment(serverVariablesToUnset())
    if (unset) console.log(`[terminal] tmux: unset ${unset} harnessd and agent session names in the environment new panes start with`)
    // And one a daemon with an added account's folder started gives that to every new pane, a Terminal's too (#6416).
    const left = unset ? await this.leaveOutServerFolders() : []
    if (left.length) console.log(`[terminal] tmux: ${left.join(', ')} · an added account's folder is out of the environment new panes start with`)
    // A first inventory that cannot be read is said, not fatal: tmux is there, and the next scan asks again.
    const startup = await this.inventory()
    console.log(startup.state === 'available'
      ? '[terminal] tmux: available'
      : `[terminal] tmux: ${startup.state} (${codeOrLength(startup.reason)})`)
    return { state: 'ready' }
  }

  /** `sessionEnv`: whether `create` can be given an `env` — tmux 3.2 (`TMUX_SESSION_ENV_MIN`), probed once per process. */
  async capabilities(): Promise<TerminalBackendCapabilities> {
    return { sessionEnv: await tmuxSupportsSessionEnv() }
  }

  async create(request: TerminalCreateRequest): Promise<TerminalCreateResult<TmuxRuntimeRef>> {
    // tmux titles the pane it is about to make with the machine's name as it is now, and an engine
    // that sets no title keeps it. Read here, that name is refused even if the machine has another
    // by the next title sweep: a name it had only between two sweeps would otherwise never be seen.
    this.observeMachineName()
    const features = await this.features()
    const variables = Object.entries(request.env ?? {})
    // `-e` (tmux 3.2+) puts these in the SESSION environment rather than the engine's argv, and a list
    // that carries them goes to tmux on stdin (`runScript`), never on tmux's own command line: either
    // would put a grid relay key in `ps` output. Callers refuse a grid or a
    // harness on an older tmux by name (`capabilities().sessionEnv`); whatever else reaches here with
    // variables on one is refused here, saying why, rather than handed to tmux to answer with its
    // usage text — and never moved into the argv, where a secret would show.
    if (variables.length && !features.sessionEnv) return terminalActionNotStarted(tmuxTooOldForEnv(TMUX_FEATURE_MIN.sessionEnv, 'a new session'))
    // On a command line, tmux gives the options chained after `new-session` to the session it just made.
    // From `source-file` it does not: they went to the session tmux takes as current, another one's pane
    // when the server had one, which took this daemon's tag and left the new pane with none, nor
    // `remain-on-exit`, nor `destroy-unattached off` (found in review of #2542, tmux 3.7 and 3.8). There each
    // option names the new session exactly (`=NAME:`), so the session needs a name that target can hold.
    const target = variables.length ? scriptTarget(request.label) : undefined
    if (target === null) return terminalActionNotStarted('a session with its own variables needs a name without ":" or "."')
    const option = target ? ['-t', target] : []
    const owner = this.owner()
    const args = ['new-session', '-d', '-P', '-F', `#{pane_id} ${TMUX_SERVER_FORMAT}`]
    if (request.cwd) args.push('-c', request.cwd)
    if (request.label) args.push('-s', request.label)
    for (const [key, value] of variables) args.push('-e', `${key}=${value}`)
    // Trailing args after this point become the session's shell-command. tmux execs them directly
    // (no shell interposed) when given as separate argv elements, so no quoting/escaping is needed.
    if (request.command?.length) args.push(...this.ownedCommand(features, owner, request.command))
    // Pane options where tmux has them, so these go with the pane wherever the person moves it and never
    // change the rest of a window of theirs; the agent's own new window before tmux 3.0.
    const scope = paneOptionScope(features)
    // Keep the pane when its process dies, so an engine that exits immediately (not logged in, bad
    // config) still has its error text readable afterwards instead of taking the whole session down
    // with it. Chained into THIS tmux invocation on purpose: an engine can exit in under a
    // millisecond, and a second `set-option` call loses that race — measured, the session was
    // already gone before the follow-up command could reach the server.
    // Whoever created the pane owns turning this back off; see `releaseHold`.
    args.push(';', 'set-option', scope, ...option, 'remain-on-exit', 'on')
    // An agent's session never has a client attached, so a person's `set -g destroy-unattached on`
    // (in their ~/.tmux.conf, which this server loads) ended every agent the moment it was made, and
    // Harness could not run at all on their machine (found end to end, e2e/tmuxconf.e2e.ts). Turned
    // off for this session only, in this same invocation, before the server can act on it.
    args.push(';', 'set-option', ...option, 'destroy-unattached', 'off')
    // Same invocation, same reason: an engine asks its terminal for its colours (OSC 10/11) in its
    // first milliseconds and never again, so the style has to be there before the engine is.
    const style = windowStyleOf(this.hostTheme())
    args.push(';', ...paneStyleArgs(features, style, target))
    // Whose pane it is, from its first instant: another daemon on this tmux server scanning a moment
    // later must already see it is not its own. On the pane, which keeps it wherever the person moves
    // it (see HARNESS_OWNER_OPTION); before tmux 3.0, on the window, and in the start command.
    args.push(';', 'set-option', scope, ...option, HARNESS_OWNER_OPTION, owner)
    // `killed`/`signal` come from execFile's own error shape, which ErrnoException alone does not declare.
    type ExecError = NodeJS.ErrnoException & { killed?: boolean; signal?: NodeJS.Signals | null }
    // A new session is a notification to every control client: on a tmux before 3.7, not while one
    // attaches (tmuxControlGate.ts).
    const result = await inTmuxRoom('notify', async (): Promise<{ error: ExecError | null; stdout: string; stderr: string }> => {
      if (request.current?.() === false) return { error: Object.assign(new Error('The harness changed before pane dispatch'), { code: 'HARNESS_CANCELLED' }), stdout: '', stderr: '' }
      try { const prepared = request.onDispatch?.(); if (prepared) await prepared }
      catch (error) { return { error: Object.assign(error instanceof Error ? error : new Error('Pane dispatch could not be committed'), { code: 'HARNESS_CANCELLED' }), stdout: '', stderr: '' } }
      const make = (starts: boolean) => new Promise<{ error: ExecError | null; stdout: string; stderr: string }>((resolve) => {
        if (request.current?.() === false) { resolve({ error: Object.assign(new Error('The harness changed before pane dispatch'), { code: 'HARNESS_CANCELLED' }), stdout: '', stderr: '' }); return }
        const done: ExecDone = (error, stdout, stderr) => resolve({ error: error as ExecError | null, stdout, stderr })
        const send = (flags: string[]) => run('tmux', [...flags, ...args], { timeout: 5_000 }, done)
        if (variables.length) runScript(args, 5_000, starts, done)
        else if (starts) send([])
        else if (features.neverStart) send(['-N'])
        // An older tmux cannot be told: its server is asked right before.
        else run('tmux', ['display-message', '-p', '#{pid}'], { timeout: 2_000 }, (error, stdout, stderr) => { if (error) done(error, stdout, stderr); else send([]) })
      })
      // `new-session` starts a server where tmux says that none runs, which it says of one that lives too (tmux.ts
      // `tmuxCall`): with one known, it is told not to, until that one has ended.
      const known = tmuxServerKnown()
      const made = await make(!known)
      return known && !tmuxServerKnown() && made.error && isNoTmuxServerError(made.stderr) ? make(true) : made
    }, features)
    if (result.error) {
      if (result.error.code === 'HARNESS_CANCELLED') return terminalActionNotStarted(result.error.message)
      if (result.error.code === 'ENOENT') return terminalActionNotStarted('tmux is unavailable')
      // tmux says exactly why it refused — "duplicate session", "protocol version mismatch",
      // a .tmux.conf error, a directory it cannot enter. Dropping stderr here turned every one of
      // those into the same unactionable SPAWN_FAILED, diagnosable only by reading the daemon log
      // on the machine that failed, which does not have the reason either.
      const detail = result.stderr.trim().split('\n')[0]?.slice(0, 200)
        // execFile reports a timeout kill as SIGTERM with no stderr — the one failure whose cause
        // is not in tmux's own output.
        || (result.error.killed ? 'tmux did not answer within 5s' : result.error.message.slice(0, 200))
      return terminalActionPossiblyExecuted(`tmux session creation did not complete: ${detail}`)
    }
    // The first line: on stdin, a tmux that `start-server` just started prints its ~/.tmux.conf's errors to the
    // client after the pane id, where on a command line it shows them in the session instead.
    const [paneId = '', said = ''] = result.stdout.trim().split('\n')[0].split(' ')
    if (!/^%\d+$/.test(paneId)) {
      return terminalActionPossiblyExecuted('tmux created a session without returning its root pane')
    }
    await setPaneMouseOn(paneId)
    this.styledPanes.set(paneId, style)
    const server = tmuxServerIn(said)
    heardTmuxServer(server)
    return { state: 'succeeded', dispatch: 'executed', runtime: { backend: 'tmux', paneId }, ...(server ? { server } : {}) }
  }

  /**
   * [command] as this daemon starts it. Before tmux 3.0, through `ownerCommand`, so the pane's start
   * command carries the tag that a window option cannot keep once the person moves the pane. An empty
   * command is tmux's default shell, and stays that: `/usr/bin/env` with nothing to run would print the
   * environment and exit.
   */
  private ownedCommand(features: TmuxFeatures, owner: string, command: readonly string[] = []): string[] {
    return features.paneOptions || !command.length ? [...command] : ownerCommand(owner, command)
  }

  /**
   * Replace the process running in an existing pane, with a different environment.
   *
   * `-k` kills what is there first; without it tmux refuses a live pane. `remain-on-exit` is turned on
   * in the SAME invocation and for the same reason as in `create`: a respawned engine that dies
   * immediately (a rejected key, a model the grid does not serve) must leave its error on screen
   * instead of taking the pane down with it. Whoever calls this owns turning it back off.
   *
   * All of it runs only on the pane's own server, and in a pane started as the request `expects`, in the one tmux command
   * that asks: the next server gives a pane's number out again. It answers with the server that ran it.
   */
  /**
   * Why [respawn] would refuse this request on this machine's tmux, or null when it would try. Asked by a
   * restart BEFORE it stops the engine it replaces: a respawn refused after the kill left the agent with
   * a dead pane and no engine.
   */
  async respawnRefusal(request: Pick<TerminalRespawnRequest, 'env'>): Promise<string | null> {
    // `respawn-pane -e` is tmux 3.0, and the stdin its list goes on (`runScript`) 3.1; refused before, for
    // the reason `create` gives.
    return Object.keys(request.env ?? {}).length && !(await this.features()).respawnEnv ? tmuxTooOldForEnv(TMUX_FEATURE_MIN.respawnEnv, 'a respawned pane') : null
  }

  async respawn(runtime: TmuxRuntimeRef, request: TerminalRespawnRequest): Promise<TerminalActionResult> {
    const refused = await this.respawnRefusal(request)
    if (refused) return terminalActionNotStarted(refused)
    const features = await this.features()
    const variables = Object.entries(request.env ?? {})
    const scope = paneOptionScope(features)
    // The engine-exit marker is the pane's, and a respawned pane is a new launch: cleared here, in
    // the same invocation, or the new engine would read as exited the moment it started. A `-p` here
    // before tmux 3.0 failed the whole list, the respawn with it, so no agent could restart there. Unset, not made
    // empty: before 3.0 a list inside `if-shell` is refused whole for an empty value.
    const setup = [
      ['set-option', scope, '-t', runtime.paneId, 'remain-on-exit', 'on'],
      ['set-option', scope, '-u', '-t', runtime.paneId, ENGINE_EXIT_PANE_OPTION],
    ]
    const args = ['respawn-pane', '-k']
    if (request.cwd) args.push('-c', request.cwd)
    for (const [key, value] of variables) args.push('-e', `${key}=${value}`)
    // A respawn replaces the pane's start command, which carries its tag before tmux 3.0 (`create`).
    args.push('-t', runtime.paneId, ...this.ownedCommand(features, this.owner(), request.command))
    const commands = [...setup, args]
    const start = request.expects ? paneStartFormat(request.expects) : undefined
    if (start === null) return terminalActionNotStarted('invalid waiting pane identity')
    const server = paneServerFormat(request.server)
    const own = server && start ? `#{&&:${server},${start}}` : server ?? start
    if (!own) return terminalActionNotStarted(NO_SERVER_ON_RECORD)
    const command = ['if-shell', '-F', '-t', runtime.paneId, own,
      [...commands.map(parts => parts.map(tmuxWord).join(' ')), `display-message -p "ran ${TMUX_SERVER_FORMAT}"`].join('; '), SAY_REFUSED]
    if (request.current?.() === false) return terminalActionNotStarted('The harness changed before pane dispatch')
    try { const prepared = request.onDispatch?.(); if (prepared) await prepared }
    catch (error) { return terminalActionNotStarted(error instanceof Error ? error.message : 'Pane dispatch could not be committed') }
    type Answer = { error: NodeJS.ErrnoException | null; stdout: string; stderr: string }
    const heard = (resolve: (answer: Answer) => void): ExecDone => (error, stdout, stderr) =>
      resolve({ error: error as NodeJS.ErrnoException | null, stdout: stdout.trim(), stderr })
    // No terminal of ours attaches between the ask and the replace: it would not be held (`outputHold`).
    const result = await inTmuxRoom('replace', async () => {
      const asked = await new Promise<Answer>((resolve) => run('tmux', OUTPUT_HOLD_ASKS, { timeout: 2_000 }, heard(resolve)))
      // Not answered, the replace goes all the same: the engine it replaces has ended, and what is held against is rare.
      // Our own terminals are held then, which need no asking; a control client of the person's is not.
      const version = asked.error && await tmuxVersion()
      const answer = version ? `tmux ${version.major}.${version.minor}\n${TmuxControlStream.own(runtime.paneId)}` : asked.stdout
      return new Promise<Answer | null>((resolve) => {
        if (request.current?.() === false) { resolve(null); return }
        // On stdin, as `create` with variables: a tmux client takes no command over 16 KB, and a quote is five characters of
        // this one. A tmux before 3.1 has only its command line, which no variable goes on (`respawnRefusal`).
        if (features.respawnEnv) runScript(command, 5_000, false, heard(resolve), outputHold(answer, runtime.paneId))
        else run('tmux', command, { timeout: 5_000 }, heard(resolve))
      })
    }, features)
    if (!result) return terminalActionNotStarted('The harness changed before pane dispatch')
    if (result.error?.code === 'ENOENT') return terminalActionNotStarted('tmux is unavailable')
    // tmux cleared the pane and told its control clients nothing, so a window and a phone kept the old screen and the
    // new agent drew over it (#5842): every stream open on the pane takes a keyframe. Here, where every respawn of a
    // tmux pane the daemon makes goes (a restart, an account switch, a retarget, a restore, a move), whether or not it
    // then started, and a refused one too, as the hold drops what was on its way. One respawn is not the daemon's: a native
    // launch whose guard fails replaces itself, inside tmux, with the held shell (nativePaneHold.ts). It is left: the respawn
    // that ends the hold, into the engine, comes through here.
    TmuxControlStream.respawned(runtime.paneId)
    // Said by the last of the list, which tmux stops at the first that fails, on a line of its own.
    const ran = /^ran (.*)$/m.exec(result.stdout)
    // A terminal client that went after the ask is said by its own lines, and is no word on the respawn.
    const detail = result.stderr.replace(/^can't find client.*$/gm, '').trim().split('\n')[0]?.slice(0, 200) || (result.error?.message ?? 'tmux did not say that it ran').slice(0, 200)
    // Another pane, on this server or the next, or none: gone with its server, or as the first of the list finds.
    if (!ran && (refusedBy(result.stdout) || isNoTmuxServerError(result.stderr) || /^(?:no such (?:pane|window)|can't find pane)/.test(detail))) return terminalActionNotStarted(PANE_CHANGED)
    // The client sent nothing.
    if (!ran && detail.startsWith('command too long')) return terminalActionNotStarted(`tmux could not respawn the pane: ${detail}`)
    if (ran) return { state: 'succeeded', dispatch: 'executed', server: tmuxServerIn(ran[1]!) }
    // `-k` means the old process may already be gone even though the new one never started, so this
    // cannot be reported as "nothing happened".
    return terminalActionPossiblyExecuted(`tmux could not respawn the pane: ${detail}`)
  }

  /** As the listing says it (tmuxAgentDiscovery.ts `paneFormat`). */
  async server(): Promise<string | null> {
    return new Promise(resolve => run('tmux', ['display-message', '-p', '#{pid}:#{start_time}'], { timeout: 2_000 },
      (error, stdout) => resolve(error ? null : /^\d+:\d+$/.exec(stdout.trim())?.[0] ?? null)))
  }

  /** Read only. The dispatch repeats this predicate inside tmux; this read grants no later write. */
  async isHeld(runtime: TmuxRuntimeRef, token: string): Promise<boolean | 'unknown'> {
    if (!/^%\d+$/.test(runtime.paneId) || !/^[a-f0-9-]{36}$/.test(token)) return 'unknown'
    return new Promise(resolve => run('tmux', ['display-message', '-p', '-t', runtime.paneId,
      paneStartFormat({ is: 'waiting', token })!], { timeout: 2_000 }, (error, stdout) => {
      if (error) { resolve(isNoTmuxServerError(error.message) || /can't find pane: %\d+/.test(error.message) ? false : 'unknown'); return }
      resolve(stdout.trim() === '1' ? true : stdout.trim() === '0' ? false : 'unknown')
    }))
  }

  /** Only an agent's own waiting shell is closed, even after tmux gave the pane's number out again: its server is
   *  asked too, where it is known. */
  async killHeld(runtime: TmuxRuntimeRef, token: string | undefined, current: () => boolean, server?: string): Promise<TerminalActionResult> {
    const held = paneStartFormat({ is: 'waiting', token }), own = paneServerFormat(server)
    if (!/^%\d+$/.test(runtime.paneId) || !held) return terminalActionNotStarted('invalid waiting pane identity')
    const result = await inTmuxRoom('notify', () => new Promise<{ error: Error | null; stdout: string }>(resolve => {
      if (!current()) { resolve({ error: new Error('Adoption changed before pane close'), stdout: '' }); return }
      // Evaluated inside the tmux server, in the same command that kills: no check/use gap for %N.
      run('tmux', ['if-shell', '-F', '-t', runtime.paneId, own ? `#{&&:${own},${held}}` : held,
        `kill-pane -t ${runtime.paneId}`, SAY_REFUSED], { timeout: 5_000 },
      (error, stdout) => resolve({ error, stdout }))
    }))
    const refused = refusedBy(result.stdout)
    if (!result.error && !refused || result.error && (isNoTmuxServerError(result.error.message) || /can't find pane: %\d+/.test(result.error.message))) return TERMINAL_ACTION_SUCCEEDED
    const elsewhere = own && refused && endedWith(server!, refused)
    if (elsewhere) return elsewhere
    // if-shell can evaluate against the active pane when its target has already gone. A mismatch
    // is an idempotent close only when an authoritative inventory confirms this exact pane is gone.
    if (await this.paneAbsent(runtime)) return TERMINAL_ACTION_SUCCEEDED
    return terminalActionNotStarted('The waiting pane no longer has this adoption identity')
  }

  async kill(runtime: TmuxRuntimeRef, current?: () => boolean, server?: string): Promise<TerminalActionResult> {
    if (!/^%\d+$/.test(runtime.paneId)) return terminalActionNotStarted('invalid tmux pane identity')
    // Discovered harnesses can share a tmux session with unrelated work. The
    // canonical pane id is the entire target; never widen this to kill-session.
    // The last pane gone closes its session, a notification to every control client: on a tmux before
    // 3.7, not while one attaches (tmuxControlGate.ts).
    const close = onPaneServer(server, `kill-pane -t ${runtime.paneId}`)
    const said = close && await inTmuxRoom('notify', () => new Promise<string | null | undefined>((resolve) => {
      if (current && !current()) { resolve(undefined); return }
      run('tmux', close, { timeout: 5_000 }, (error, stdout) => resolve(error ? null : stdout.trim()))
    }))
    if (said === undefined) return terminalActionNotStarted('The harness changed before pane close')
    const refused = refusedBy(said ?? '')
    if (said !== null && !refused) return TERMINAL_ACTION_SUCCEEDED
    const elsewhere = refused && endedWith(server!, refused)
    if (elsewhere) return elsewhere
    // The engine may have exited and removed its pane before the parallel PID
    // check completed. Only authoritative inventory makes that an idempotent success.
    // Use all panes here: discovery deliberately hides sessions that were renamed
    // or created elsewhere, and their absence from discovery is not proof of exit.
    if (await this.paneAbsent(runtime)) return TERMINAL_ACTION_SUCCEEDED
    return close ? legacyActionResult(false, 'tmux pane close') : terminalActionNotStarted(NO_SERVER_ON_RECORD)
  }

  private paneAbsent(runtime: TmuxRuntimeRef): Promise<boolean> {
    return new Promise<boolean>(resolve => {
      run('tmux', ['list-panes', '-a', '-F', '#{pane_id}'], { timeout: 2_000 }, (error, stdout) => {
        if (error) { resolve(isNoTmuxServerError(error.message)); return }
        // Pane ids alone.
        const ids = stdout.split('\n').filter(line => /^%\d+$/.test(line))
        // A running server lists a pane at the least: an empty listing is a read that was lost, not proof.
        resolve(ids.length > 0 && !ids.includes(runtime.paneId))
      })
    })
  }

  /**
   * Remove [names] from the environment of the session that owns [runtime].
   *
   * A pane created by `new-session -e` put those variables in the SESSION environment, and
   * `respawn-pane` inherits it — so respawning with no `-e` flags would leave the old grid in place
   * while reporting a clean swap. This is what makes "back to your own login" actually true.
   */
  async clearEnv(runtime: TmuxRuntimeRef, names: readonly string[], current?: () => boolean, server?: string): Promise<TerminalActionResult> {
    if (!names.length) return legacyActionResult(true, 'tmux clear environment')
    if (current?.() === false) return terminalActionNotStarted('The harness changed before clearing its environment')
    return this.onServer(server, clearEnvArgs(runtime.paneId, names), 'tmux clear environment', 5_000)
  }

  /** [args] run on [server], the pane's own, and on no other (paneServers.ts). */
  private async onServer(server: string | undefined, args: readonly string[], action: string, timeout = 2_000): Promise<TerminalActionResult> {
    const command = onPaneServer(server, tmuxScript(args).trim())
    if (!command) return terminalActionNotStarted(NO_SERVER_ON_RECORD)
    return new Promise((resolve) => run('tmux', command, { timeout }, (error, stdout) => {
      resolve(refusedBy(stdout) ? terminalActionRejected('another tmux server answers') : legacyActionResult(!error, action))
    }))
  }

  /**
   * Re-arm `remain-on-exit` on an already-live pane, mirroring what `create()` does at spawn time.
   *
   * Restart must call this BEFORE killing the pane's engine process. `releaseHold` turns
   * this off the moment an agent is first confirmed (see `cli.ts`'s `onCreateAgent`), so without
   * re-arming it here tmux destroys the pane — and, being its only pane, the whole session — the
   * instant the old process exits.
   */
  async holdOpen(runtime: TmuxRuntimeRef, current?: () => boolean, server?: string): Promise<TerminalActionResult> {
    const scope = paneOptionScope(await this.features())
    if (current?.() === false) return terminalActionNotStarted('The harness changed before retaining its pane')
    return this.onServer(server, ['set-option', scope, '-t', runtime.paneId, 'remain-on-exit', 'on'], 'tmux remain-on-exit re-arm')
  }

  /**
   * Remove [names] from the tmux server's global environment, and say how many tmux took: an unset of a name it
   * lacks is one it takes.
   *
   * A tmux server keeps the environment it was started with as its global environment, and builds every
   * new pane's from it (with the session's own on top). A server a core started before that core held
   * harnessd's variables back (lib/harnessdEnv.ts), an earlier boot's or an older build's, hands them to
   * every pane it makes until it is told to forget them, and it outlives the core. Nothing to do with no
   * server, which the first call finds: the next one starts from this core's environment, which no longer has
   * them. Asked once, as the core takes the server over at start; a failure costs only this, never the start.
   */
  async unsetServerEnvironment(names: readonly string[]): Promise<number> {
    let unset = 0
    for (let at = 0; at < names.length; at += UNSET_PER_CALL) {
      const batch = names.slice(at, at + UNSET_PER_CALL)
      const taken = await new Promise<boolean>((resolve) => {
        run('tmux', unsetServerEnvArgs(batch), { timeout: 5_000 }, (error) => resolve(!error))
      })
      if (!taken) break
      unset += batch.length
    }
    return unset
  }

  /** The engines whose account folder the tmux server gave new panes until now (`leaveOutServerFoldersArgs`). A failure
   *  costs only this, as above. */
  async leaveOutServerFolders(foldersOf?: (profiles: AccountProfiles) => readonly string[]): Promise<string[]> {
    return new Promise((resolve) => {
      run('tmux', leaveOutServerFoldersArgs(foldersOf), { timeout: 5_000 }, (error, stdout) =>
        resolve(error ? [] : stdout.split('\n').filter(Boolean)))
    })
  }

  async inventory(): Promise<TerminalInventoryResult> {
    const result = await listTmuxPanes(this.owner())
    if (!result.ok) return { state: 'unavailable', reason: result.error }
    this.restyle(result.panes.map((pane) => pane.tmuxPane))
    return {
      state: 'available',
      roots: result.panes.map((pane) => {
        const title = pane.title === undefined ? null : cleanPaneTitle(pane.title)
        return {
          runtime: { backend: 'tmux' as const, paneId: pane.tmuxPane },
          rootPid: pane.rootPid,
          cwd: pane.cwd,
          ...(title ? { title } : {}),
        }
      }),
      ...(result.noServer ? { serverGone: true as const } : {}),
      ...(result.server !== undefined ? { server: result.server } : {}),
    }
  }

  /**
   * Retroactive, on every scan: a pane from before this build, one that outlived a daemon restart,
   * or every pane after the app changed its palette. Fire-and-forget — a scan that misses one
   * because tmux was briefly slow catches it on the next pass. Panes that are gone are forgotten
   * so a reused pane id is styled afresh. Each pane on its own (`setPaneStyle`), never its window:
   * the person may have moved it into a window of theirs.
   */
  private restyle(panes: readonly string[]): void {
    const style = windowStyleOf(this.hostTheme())
    const live = new Set(panes)
    for (const pane of this.desiredStyles.keys()) {
      if (!live.has(pane)) this.desiredStyles.delete(pane)
    }
    for (const pane of this.styledPanes.keys()) {
      if (!live.has(pane)) this.styledPanes.delete(pane)
    }
    for (const pane of panes) {
      this.desiredStyles.set(pane, style)
      this.applyStyle(pane)
    }
  }

  private applyStyle(pane: string): void {
    const style = this.desiredStyles.get(pane)
    if (style === undefined || this.stylingPanes.has(pane) || this.styledPanes.get(pane) === style) return
    // Serialize writes per pane: scans can overlap a slow tmux command or a theme change.
    this.stylingPanes.add(pane)
    void setPaneStyle(pane, style).then((applied) => {
      if (applied && this.desiredStyles.has(pane)) this.styledPanes.set(pane, style)
    }).finally(() => {
      this.stylingPanes.delete(pane)
      // Apply a newer theme immediately, but retry a failed unchanged write on the next scan.
      if (this.desiredStyles.get(pane) !== style) this.applyStyle(pane)
    })
  }

  async validate(runtime: TmuxRuntimeRef, expected: TerminalProcessExpectation): Promise<RuntimeValidation> {
    try {
      const found = await lookupPaneEngineProcess(this, runtime, expected.engine, expected.server)
      if (!found.ok) {
        // The process the agent was bound to still runs in the pane under another name while its engine loads
        // (a wrapper that `exec`s): a message sent then would be refused as sent to a stopped agent (#4259).
        if (processAmong(expected.processIdentity, found.paneProcesses)) return { state: 'alive' }
        return { state: found.unknown ? 'unknown' : 'gone', reason: found.reason }
      }
      const live = found.identity
      // A saved marker that is not a C-locale `lstart` stamp was written either by the pre-fix parser,
      // with its fields shifted, or by a `ps` that still inherited the user's LC_TIME (see psEnv in
      // lib/childLocale.ts). Either way it can never equal the corrected stamp for the same live
      // process, so comparing it would report a running engine as gone — once, on the upgrade that
      // fixed the reading. The pane still has a matching engine process; take it.
      //
      // Resume's checkSessionRuntime makes the same allowance. The coordinator passes persisted
      // identities directly here when validating or acquiring a terminal lease.
      if (expected.processIdentity && !LSTART_MARKER_RE.test(expected.processIdentity.startMarker)) {
        return { state: 'alive' }
      }
      if (expected.processIdentity && !sameProcessIdentity(expected.processIdentity, live)) {
        return { state: 'gone', reason: 'process changed under tmux pane', replaced: true }
      }
      return { state: 'alive' }
    } catch {
      return { state: 'unknown', reason: 'tmux runtime probe failed' }
    }
  }

  /**
   * Hand a pane back to tmux's default disposal after `create()` asked tmux to keep it when dead.
   *
   * Called as soon as a created pane becomes a real agent: from then on it must vanish when its engine
   * exits, exactly like a pane the user started themselves, rather than lingering as a dead pane.
   */
  async releaseHold(runtime: TmuxRuntimeRef, current?: () => boolean, server?: string): Promise<void> {
    // The pane's own option where tmux has one (`paneOptionScope`): restarting an agent the person had
    // moved into a window of their own must not switch remain-on-exit off for their panes there.
    const scope = paneOptionScope(await this.features())
    if (current?.() === false) return
    await this.onServer(server, ['set-option', scope, '-t', runtime.paneId, 'remain-on-exit', 'off'], 'tmux remain-on-exit release')
  }

  paneState(runtime: TmuxRuntimeRef, server?: string): Promise<TerminalPaneRead> {
    return tmuxPaneState(runtime.paneId, server)
  }

  async paneInfo(runtime: TmuxRuntimeRef, server?: string): Promise<TerminalPaneInfo | null> {
    return server ? tmuxPaneInfo(runtime.paneId, server) : null
  }

  rootProcess(runtime: TmuxRuntimeRef, server?: string): Promise<number | 'missing' | null> {
    return tmuxPanePid(runtime.paneId, server)
  }

  async capture(runtime: TmuxRuntimeRef, options: TerminalCaptureOptions = {}, server?: string): Promise<TerminalReadResult<string>> {
    if (!server) return { state: 'failed', reason: NO_SERVER_ON_RECORD }
    const captured = await captureTmuxPane(runtime.paneId, server, options.historyLines, {
      visible: options.mode === 'visible',
      ansi: options.ansi,
      sized: options.sized,
    })
    return captured === null
      ? { state: 'failed', reason: 'tmux capture failed' }
      : { state: 'succeeded', value: captured.text, pane: captured.pane }
  }

  async typeLiteral(runtime: TmuxRuntimeRef, text: string, allowed?: () => boolean): Promise<TerminalActionResult> {
    return legacyActionResult(await sendLiteralToTmux(runtime.paneId, text, allowed), 'tmux literal input')
  }

  async submitText(runtime: TmuxRuntimeRef, text: string, options?: SubmitOptions): Promise<TerminalActionResult> {
    const sent = await sendToTmux(runtime.paneId, text, options)
    if (typeof sent === 'boolean') return legacyActionResult(sent, 'tmux submission')
    if ('notPasted' in sent) return terminalActionNotStarted(sent.notPasted)
    return terminalEnterWithheld(sent.withheld)
  }

  async sendKey(runtime: TmuxRuntimeRef, key: TerminalLogicalKey, allowed?: () => boolean, leaveScroll?: true): Promise<TerminalActionResult> {
    if (allowed?.() === false) return terminalActionNotStarted('terminal control revoked')
    return legacyActionResult(await sendKeyToTmux(runtime.paneId, TMUX_KEYS[key], allowed, leaveScroll), 'tmux key input')
  }

  setTitle(runtime: TmuxRuntimeRef, title: string, server?: string): Promise<TerminalActionResult> {
    return this.onServer(server, ['select-pane', '-t', runtime.paneId, '-T', title.slice(0, 200)], 'tmux title update')
  }

  /**
   * Stream a pane's bytes. Deliberately NOT gated on identifying the engine process in it.
   *
   * Streaming and injection need different thresholds, and they used to share one. This path
   * addresses the PANE — `capture-pane -t %N` out, `send-keys -t %N` in — and a tmux pane id is
   * monotonic and never reused within a server. The next server numbers its panes from %0 again, so
   * the id is an address only with its server: [expected] names the one the agent's pane is on, and
   * the stream opens on no other (`TmuxControlStream.open`), nor with none named. Injection is the
   * one that types into whatever process owns the pane, and it keeps validating: see
   * `TerminalBackendCoordinator.validateLease` and the lease dispatch fallbacks. The reaper
   * (`coordinator.validate`) keeps validating too.
   *
   * Requiring a match here made the pane unviewable in exactly the situations where seeing it is the
   * whole point: an engine that crashed, one stopped at a first-run prompt under a process the
   * matcher does not cover, or a pane that has fallen back to a bare shell. The agent was listed, and
   * clicking it produced "TERMINAL FROZEN · no <engine> process under tmux pane" instead of the
   * screen that would have explained why. A pane that is genuinely gone still fails, one line later:
   * `TmuxControlStream.open` reads `paneMeta` first and refuses a missing pane and a multi-pane
   * window. Dropping the check also takes a whole-process-table `ps` scan off every terminal open.
   *
   * The rest of [expected], the engine and its process, is intentionally unused here.
   */
  async openStream(
    runtime: TmuxRuntimeRef,
    expected: TerminalProcessExpectation,
    size: TerminalStreamSize,
    sink: TerminalStreamSink,
    readOnly?: boolean,
  ): Promise<TerminalReadResult<TerminalStreamHandle<TmuxRuntimeRef>>> {
    if (!expected.server) return { state: 'failed', reason: 'TERMINAL_RUNTIME_UNAVAILABLE' }
    return TmuxControlStream.open(runtime.paneId, expected.server, size, sink, readOnly)
  }
}
