/**
 * `harness browser <command>`: an agent drives its own browser
 * (docs/superpowers/specs/2026-11-11-browser-from-chat-design.md, docs/plans/2026-12-10-agent-browser-from-help-design.md).
 * It proves the pane it runs in from its parent processes, asks that pane's daemon `agent_browser_run` over the local
 * socket, and prints the tool's words; a screenshot and the whole of a long output go to files in the agent's `$TMPDIR`
 * (browserOutput.ts). It names no agent: the daemon finds the agent by the pane, so a command reaches only its own
 * agent's browser. It starts its own browser with any command and stops it with `stop`.
 */
import type { Readable, Writable } from 'node:stream'
import { runningPane, UNPROVEN, type PaneProbe } from '../lib/callerPane.js'
import { shownLines, shownOneLine } from '../lib/cleanText.js'
import { browserHelp, parseBrowserArgs } from './browserArgs.js'
import { BrowserFilesError, capOutput, saveScreenshot } from './browserOutput.js'
import { EXIT } from './commands.js'
import { AgentClientError, openDaemon, whereFor, type Where } from './daemon.js'

const ON_WINDOWS = "Browser doesn't run on Windows yet."
const NOT_THIS_AGENT = "Browser isn't available for this agent."
const NO_PANE = 'Run harness browser from your own Harness pane.'
const UNAVAILABLE = "Browser isn't available right now"

/** How long this waits for the daemon: the tool's own limit (20 s, navigation 60 s, wait 30 s), 10 s the service gives a
 *  running call more, and 5 s more here, so the service's own answer comes first. */
const WAIT_MS: Record<string, number> = { navigate: 75_000, wait: 45_000 }
const DEFAULT_WAIT_MS = 35_000

const AGAIN = 'Run this command again.'
// Retry while the browser shows its failure; Start once the agent's own stop turned it off, which keeps the failure.
const PERSON_RETRIES = 'Ask your person to press Retry or Start in your Browser.'
/** Linux's install, which needs the person's password: an agent told to ask for it collected it into its transcript.
 *  Ubuntu 22.04's and Debian 12's package managers give a Podman older than 4.6. */
const ADMIN_INSTALL = 'This needs an admin password: ask your person to run `sudo apt install podman` '
  + '(or `sudo dnf install podman`) in their own terminal. Never ask for their password. '
  + 'If it gives no 4.6 or newer, ask your person. Then run this again.'
const INSTALL_YOURSELF: Fix = (mac) => mac
  ? 'Install Podman yourself: `brew install podman`. Then run this again.'
  : `Podman needs installing. ${ADMIN_INSTALL}`

/** [mac] is this computer's platform, [m] the Podman machine's name with its space, or nothing. */
type Fix = (mac: boolean, m: string, reply: Record<string, unknown>) => string

/** A browser that is not ready, by its state or its failure's name: what the agent reads, and the fix it can run
 *  itself. Only this computer's fix: the CLI runs where the browser does. Every machine command names the machine the
 *  browser uses, so the agent changes no other. A cause this CLI does not know is the line it gave before it had any. */
const NOT_READY: Record<string, Fix> = {
  setup: (_mac, _m, { step }) => `${step === 'starting_podman' ? 'Starting Podman'
    : step === 'building' ? 'Building the image (first time, about 3 min)' : 'Browser is being set up'}. ${AGAIN}`,
  starting: (_mac, _m, { step }) => `${step === 'checking_podman' ? 'Checking Podman' : 'Browser is starting'}. ${AGAIN}`,
  podman_memory: (mac, m) => mac
    ? 'Podman\'s machine has less than 3 GB of memory; the browser needs 3 GB (4 GB advised). Run `podman ps`: if anything '
      + `runs, ask your person first. Then: \`podman machine stop${m} && podman machine set --memory 4096${m} && `
      + `podman machine start${m}\`, and run this again.`
    // Linux's Podman has no machine to give more: the memory is the computer's.
    : "This computer has less than 3 GB for Podman; the browser can't run here. Ask your person.",
  needs_setup: (mac, m, { cause }) => {
    if (cause === 'no_podman') return mac
      ? "Podman isn't installed. Run `brew install podman && podman machine init --memory 4096 && podman machine start`, then run this again."
      : `Podman isn't installed. ${ADMIN_INSTALL}`
    // A machine is macOS's alone: Linux runs Podman on the computer itself.
    if (mac && cause === 'no_machine') return `Podman has no machine. Run \`podman machine init --memory 4096${m} && podman machine start${m}\`, then run this again.`
    if (mac && cause === 'wont_start') return `Podman's machine won't start. Run \`podman machine start${m}\` and read its error; ask your person if it needs them.`
    return "Browser isn't set up"
  },
  podman_manual: INSTALL_YOURSELF,
  podman_install_failed: INSTALL_YOURSELF,
  // Homebrew upgrades only its own: Podman's pkg installer puts it in /opt/podman.
  podman_old: (mac) => mac
    ? 'Podman is older than 4.6. If Homebrew installed it: `brew upgrade podman`; otherwise ask your person to install the '
      + 'newer one from podman.io. Then run this again.'
    : `Podman is older than 4.6. ${ADMIN_INSTALL}`,
  // On macOS this is a machine `machine list` shows running whose Podman fails: `machine start` on it fails ("VM already
  // running or starting"), so the agent looped on it.
  podman_down: (mac, m) => mac
    ? 'Podman\'s machine runs but isn\'t answering. Restarting it stops what runs on it: run `podman ps`; if anything runs, '
      + `ask your person first. Then: \`podman machine stop${m} && podman machine start${m}\`, and run this again.`
    : "Podman isn't answering. `podman info` shows why. Then run this again.",
  browser_limit: () => 'Too many browsers run on this computer for its memory. Ask your person to stop one, then run this again.',
  // The states below are not the agent's to fix: its next command does not retry them (the service's AGENT_FIXABLE).
  image_failed: () => `The browser's image didn't build. ${PERSON_RETRIES}`,
  profile_unwritable: () => `Browser can't save its login. ${PERSON_RETRIES}`,
  proxy_failed: () => `Proxy is not reachable. ${PERSON_RETRIES}`,
  device_failed: () => `Device settings didn't apply. ${PERSON_RETRIES}`,
  browser_stopped: () => `Browser stopped. ${PERSON_RETRIES}`,
  state_unreadable: () => "Harness can't read its browser data. Ask your person.",
}

/** The line for a `NOT_READY` reply on [platform]; a state this CLI does not know is [UNAVAILABLE]. */
export function notReadyLine(reply: Record<string, unknown>, platform: NodeJS.Platform): string {
  // Its machine's name, which the line puts in a command too: on one line as it is (`shownOneLine`).
  const m = typeof reply.machine === 'string' ? ` ${shownOneLine(reply.machine)}` : ''
  return own(NOT_READY, reply.state)?.(platform === 'darwin', m, reply) ?? UNAVAILABLE
}

/** The daemon's refusals: what the agent reads, and the exit code that tells it whether to retry. */
const REFUSED: Record<string, [line: string, code: number]> = {
  BUSY: ['Browser is busy. Try again.', EXIT.failed],
  TOOL_FAILED: ['Browser is not reachable', EXIT.failed],
  SERVICE_UNAVAILABLE: ["Browser didn't answer. Try again.", EXIT.failed],
  HELD: ['Your person stopped your browser. Ask them to start it: Browser in your chat.', EXIT.stopped],
  STOPPED_BY_AGENT: ['Browser stopped.', EXIT.stopped],
  // An older daemon's: today's answers a command on a browser that is off by starting it, or with HELD.
  OFF: ['Your browser is off. Ask your person to start it: Browser in your chat.', EXIT.stopped],
  STOPPED: ['Your person stopped your browser.', EXIT.stopped],
  NOT_ALLOWED: [NOT_THIS_AGENT, EXIT.refused],
  NO_AGENT: [NO_PANE, EXIT.refused],
  NOT_ON_WINDOWS: [ON_WINDOWS, EXIT.refused],
}

export interface BrowserIo { stdout: Writable; stderr: Writable; stdin: Readable }

export interface BrowserDeps {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  probe?: PaneProbe
  where?: (pane: string) => Where
  open?: typeof openDaemon
}

/** [table]'s own entry for [key]: a name from the daemon is never one of an object's inherited ones. */
const own = <T>(table: Record<string, T>, key: unknown): T | undefined =>
  typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined

const readAll = async (stream: Readable): Promise<string> => {
  let text = ''
  stream.setEncoding('utf8')
  for await (const chunk of stream) text += chunk as string
  return text
}

export async function browserCommand(argv: readonly string[], io: BrowserIo = process, deps: BrowserDeps = {}): Promise<number> {
  const say = (stream: Writable, line: string, code: number): number => { stream.write(`${line}\n`); return code }
  const platform = deps.platform ?? process.platform
  // Before anything starts: the browser's container runs on macOS and Linux only (docs/windows-rules.md).
  if (platform === 'win32') return say(io.stderr, ON_WINDOWS, EXIT.refused)
  const parsed = parseBrowserArgs(argv)
  if ('help' in parsed) return say(io.stdout, browserHelp(platform), EXIT.ok)
  if ('usage' in parsed) return say(io.stderr, parsed.usage, EXIT.usage)
  const env = deps.env ?? process.env
  // The pane from the command's parents: a TMUX_PANE that names another pane, or no pane at all (a person's terminal, a
  // pty host's on macOS or Linux), is refused rather than taken at its word. A pane its environment keeps it from proving
  // (Codex's sandbox refuses ps and the tmux socket) fails with the proof's reason, so it is run again
  // outside the sandbox.
  const { pane, ancestors, refused } = runningPane(env, deps.probe, platform)
  if (refused === UNPROVEN) return say(io.stderr, UNPROVEN, EXIT.failed)
  if (!pane) return say(io.stderr, NO_PANE, EXIT.refused)
  const { command } = parsed
  const args = parsed.stdin === 'text' ? { ...parsed.args, text: await readAll(io.stdin) } : parsed.args
  let reply: Record<string, unknown>
  try {
    const daemon = await (deps.open ?? openDaemon)((deps.where ?? whereFor)(pane))
    try {
      reply = await daemon.request('agent_browser_run', { pane, ancestors, command, args }, WAIT_MS[command] ?? DEFAULT_WAIT_MS)
    } finally { daemon.close() }
  } catch (error) {
    if (!(error instanceof AgentClientError)) throw error
    return say(io.stderr, error.code === 'TIMEOUT' ? `${command} timed out` : shownOneLine(error.message), EXIT.failed)
  }
  if (reply.ok !== true) {
    if (reply.error === 'NOT_READY') return say(io.stderr, notReadyLine(reply, platform), EXIT.failed)
    if (reply.error === 'TOOL_TIMEOUT') return say(io.stderr, `${command} timed out`, EXIT.failed)
    const refusal = own(REFUSED, reply.error)
    if (refusal) return say(io.stderr, refusal[0], refusal[1])
    // The agent's start or stop that could not read the state file answers its failure's name, as the person's does.
    const state = typeof reply.error === 'string' && reply.error === reply.error.toUpperCase() ? reply.error.toLowerCase() : undefined
    return say(io.stderr, own(NOT_READY, state) ? notReadyLine({ state }, platform) : UNAVAILABLE, EXIT.failed)
  }
  if (command === 'stop') return say(io.stdout, 'Browser stopped.', EXIT.ok)
  // The page's words, written here and not through the agent verbs' guard (commands.ts `run`): each line as it is shown
  // (`shownLines`), with no escape sequence, bidi override or zero-width mark. A cut file keeps them as the page has them.
  const text = typeof reply.text === 'string' ? reply.text : ''
  if (reply.failed === true) return say(io.stderr, shownLines(text), EXIT.failed)
  try {
    // No image bytes reach the terminal: the agent reads the file with its own file tool.
    const out = typeof reply.image === 'string' ? saveScreenshot(env, reply.image) : shownLines(capOutput(env, text))
    return say(io.stdout, out, EXIT.ok)
  } catch (error) {
    if (!(error instanceof BrowserFilesError)) throw error
    return say(io.stderr, error.message, EXIT.failed)
  }
}
