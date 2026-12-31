/**
 * The environment the user's own shell would give a command — for engine one-shots only.
 *
 * A recap child inherits the DAEMON's environment, and the daemon is detached: its parent is launchd
 * (or systemd), not a shell, so it never read the user's profile. An engine that resolves its
 * credential from an environment variable therefore works in the user's pane and fails in the recap.
 *
 * Measured, and this is the whole bug behind "pi stopped recapping": `~/.pi/agent/models.json` holds
 *     "apiKey": "$LOCAL_API_KEY"
 * and that variable is exported from `~/.zshrc`. The daemon has no such variable, so pi exited 1 with
 * "No API key found for the selected model" after 14ms, every time, while `pi` in a tmux pane was fine.
 *
 * INTERACTIVE login shell, deliberately. `zsh -lc` reads .zprofile/.zlogin and would NOT have found it;
 * `.zshrc` is only read for interactive shells. Verified both ways on the reporting machine.
 *
 * This is not a new privilege: an engine started in a pane already runs with exactly this environment.
 * All it does is let the recap run where the agent it summarises runs.
 */
import { askShell } from './askShell.js'
import { currentUserShell } from './userShell.js'

/** Printed before the dump so anything a chatty rc file writes to stdout is skipped, not parsed. */
const SENTINEL = '__HARNESS_ENV_BEGIN__'
/**
 * A variable given to `env` itself, which prints it after all the others: one it already has would keep its old place, so
 * that goes first (`-u`). No command follows `env`: its exit code is the shell's, and zsh, which becomes the last program it
 * is given, never comes to its own end, where a `.zlogout` may stop the person's ssh-agent.
 */
const END = '__HARNESS_ENV_END__'
const CAPTURE_TIMEOUT_MS = 5_000
const CAPTURE_MAX_BYTES = 1024 * 1024
/** A shell that failed or was too slow once, at a busy start, may say it the next time. */
const EMPTY_STANDS_MS = 60_000

let cached: NodeJS.ProcessEnv | null = null
let capturedKey = ''
let capturedAt = 0
let flightKey = ''
// The in-flight capture, not just its resolved value — two overlapping warm-up calls (there is only
// ever one production caller today, but this keeps it true regardless) must join the same spawn
// rather than each starting their own shell.
let inFlight: Promise<NodeJS.ProcessEnv> | null = null

/** What was captured, or `{}` if nothing has been. NEVER spawns — see warmLoginShellEnvironment. */
export function loginShellEnvironment(): NodeJS.ProcessEnv {
  return cached ?? {}
}

/** Where the environment that begins at [start] ends, or -1 for one cut short: no value holds the NUL before the mark. */
const endOf = (stdout: string, start: number): number => start < 0 ? -1 : stdout.indexOf(`\0${END}=\0`, start)

function parse(stdout: string): NodeJS.ProcessEnv {
  const start = stdout.indexOf(SENTINEL), end = endOf(stdout, start)
  if (end < 0) return {}
  const parsed: NodeJS.ProcessEnv = {}
  for (const entry of stdout.slice(start + SENTINEL.length, end).split('\0')) {
    const eq = entry.indexOf('=')
    if (eq <= 0) continue
    parsed[entry.slice(0, eq)] = entry.slice(eq + 1)
  }
  return parsed
}

/** The code a capture that gave no environment is logged by, for each way the shell ended: one that exited with
 *  nothing to parse, or not 0, failed. */
const FAILURES = {
  exited: 'LOGIN_SHELL_FAILED', failed: 'LOGIN_SHELL_FAILED', deadline: 'LOGIN_SHELL_TIMEOUT', limit: 'LOGIN_SHELL_OUTPUT_LIMIT',
} as const

async function capture(shell: string): Promise<NodeJS.ProcessEnv> {
  // A shell that does not answer in time, or prints past the cap, is cut with all it started (lib/askShell.ts).
  const answer = await askShell(shell, ['-lic', `printf %s ${SENTINEL}; env -0 -u ${END} ${END}=`], {
    deadlineMs: CAPTURE_TIMEOUT_MS, maxBytes: CAPTURE_MAX_BYTES, whole: (stdout) => endOf(stdout, stdout.indexOf(SENTINEL)) >= 0,
  })
  const value = answer.ended === 'exited' && answer.code === 0 ? parse(answer.stdout) : {}
  if (!Object.keys(value).length) {
    console.error(`[env] ${FAILURES[answer.ended]}: login shell environment unavailable; using daemon environment`)
  }
  return value
}

/** Capture once for this shell/PATH, and again a minute after a capture that came to nothing. Overlapping readers share
 *  one bounded asynchronous shell. */
export function warmLoginShellEnvironment(): Promise<NodeJS.ProcessEnv> {
  const shell = process.platform === 'win32' ? undefined : currentUserShell()
  const key = `${shell ?? ''}\0${process.env.PATH ?? ''}`
  if (inFlight) return flightKey === key ? inFlight : inFlight.then(() => warmLoginShellEnvironment())
  const stands = cached && (!shell || Object.keys(cached).length > 0 || performance.now() - capturedAt < EMPTY_STANDS_MS)
  if (cached && stands && capturedKey === key) return Promise.resolve(cached)
  cached = null
  capturedKey = flightKey = key
  inFlight = (shell ? capture(shell) : Promise.resolve({})).then(value => (cached = value)).finally(() => {
    capturedAt = performance.now()
    inFlight = null
  })
  return inFlight
}

/** Whether the login shell said its environment, for who must not go by the daemon's alone. One that said nothing is asked
 *  again now, as a person who tries again waits for that. True where there is no shell to ask. */
export async function loginShellAnswers(): Promise<boolean> {
  if (process.platform === 'win32' || !currentUserShell()) return true
  if (cached && !Object.keys(cached).length) capturedAt = -Infinity
  return Object.keys(await warmLoginShellEnvironment()).length > 0
}

/**
 * The base environment for a one-shot child: the user's shell environment, with the daemon's own
 * environment layered ON TOP.
 *
 * That precedence is the safety property — every variable the daemon already has keeps its current
 * value, so nothing that works today can change. The shell only fills in what is missing.
 */
export function oneShotParentEnv(): NodeJS.ProcessEnv {
  return { ...loginShellEnvironment(), ...process.env }
}

/** Test seam. */
export function resetLoginShellEnvironmentCache(): void {
  cached = null
  capturedKey = flightKey = ''
  inFlight = null
}

/**
 * The one startup line about the capture, or null when there is nothing to say. Windows has no POSIX
 * login shell, so the empty capture there is the normal case, not a failure worth a line at every
 * start.
 */
export function loginShellCaptureLine(
  count: number,
  elapsedMs: number,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (count > 0) return `[env] read ${count} variables from the login shell in ${elapsedMs}ms (engine one-shots only)`
  if (platform === 'win32') return null
  return '[env] could not read a login shell environment — engine one-shots use the daemon environment only'
}
