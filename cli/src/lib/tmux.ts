/** tmux process matching, runtime validation, pane capture, and input injection. */

import { execFile, spawn } from 'child_process'
import { existsSync } from 'node:fs'
import { basename } from 'path'
import { ENGINE_EXIT_PANE_OPTION } from './engineExitOption.js'
import { psEnv } from './childLocale.js'
import { errorKind } from './log.js'
import { neutralizePasteControls } from './pasteText.js'
import { submitContent, submitSettleMs } from './submitTiming.js'
import { patientDeadline, patientExec, timedOut, type ExecDone } from './patientExec.js'
import { TMUX_SERVER_FORMAT, tmuxServerIn, tmuxServerRuns } from './paneServers.js'
import { inTmuxRoom } from './tmuxControlGate.js'
import { tmuxFeatures, type TmuxFeatures } from './tmuxVersion.js'
import type { SubmitOptions, TerminalPaneInfo, TerminalPaneRead, TerminalPaneState } from './terminalTypes.js'
import { processRows, type ProcessRow } from './processTable.js'
import { isKittyGraphicsCommand } from './terminalTitle.js'
export { captureTmuxPane, tmuxCaptureArgs } from './tmuxCapture.js'

// Every tmux and `ps` call here: a held event loop must not turn a timeout into an empty answer
// (patientExec.ts).
const run = asksTmux(patientExec(execFile))

/** A pane's title as a harness name, or none: a kitty graphics query tmux took as a title is none (terminalTitle.ts). */
export function cleanPaneTitle(title: string): string | null {
  if (isKittyGraphicsCommand(title)) return null
  const cleaned = title
    .trim()
    .replace(/^[\s"'`*✳✱✲✴✶✷✸✹✺✻✼✽✾✿❃❉❋•·.-]+/, '')
    .trim()
    .slice(0, 80)
  return cleaned || null
}

/**
 * Whether tmux failed because no server is running on its socket: then it has no panes at all, which
 * is an answer, not a tmux that cannot be asked. tmux says it two ways (measured on 3.7c):
 *
 * - "no server running on <socket>": the socket file is there, with nothing listening on it.
 * - "error connecting to <socket> (No such file or directory)": the file is gone. This is what
 *   `kill-server`, a tmux crash and a reboot all leave.
 *
 * Only the first was recognised. After the server died, every pane read as "tmux unavailable", so no
 * agent was ever taken off and the apps showed dead agents as active until a new server happened to
 * start. A fresh machine also published a scary "tmux unavailable" before its first agent
 * (e2e/machine.e2e.ts). The socket file is checked too, so a translated message still counts. Any
 * other failure (a timeout, "Permission denied") still says nothing either way.
 */
export function isNoTmuxServerError(error: string): boolean {
  if (/no server running on\s+\S+/i.test(error)) return true
  const connecting = /error connecting to (.+) \(([^)]*)\)\s*$/im.exec(error)
  if (!connecting) return false
  return /no such file or directory/i.test(connecting[2]) || !existsSync(connecting[1])
}

/** How long "no server" on a socket whose file is missing is taken as the answer without asking tmux again. */
export const NO_SERVER_RECHECK_MS = 60_000

/**
 * The socket tmux last said had no server, its file missing, and when. Until that file is there (a server made it)
 * or a minute has passed, there are no panes and tmux need not be asked: a daemon at rest started `tmux list-panes`
 * every pass to hear "no server", a fifth of an idle core's CPU (#3880, measured 2026-11-10). The socket is the one
 * tmux named, never one worked out here. A server makes its socket as it starts, so it is seen on the next pass.
 */
let noServer: { socket: string; at: number } | null = null

/** The socket tmux named in [error] as one it could not reach, when its file is missing; else null. */
function missingSocket(error: string): string | null {
  const connecting = /error connecting to (.+) \(([^)]*)\)\s*$/im.exec(error)
  return connecting && !existsSync(connecting[1]) ? connecting[1] : null
}

/** Note a failed tmux read: "no server" on a socket whose file is missing holds off the next reads (`noTmuxServerYet`). */
export function heardFromTmux(error: string | null): void {
  const socket = error === null ? null : missingSocket(error)
  noServer = socket === null ? null : { socket, at: Date.now() }
}

/** Whether tmux said, under a minute ago, that no server runs, and the socket it named is still missing. */
export function noTmuxServerYet(): boolean {
  return noServer !== null && !existsSync(noServer.socket) && Date.now() - noServer.at < NO_SERVER_RECHECK_MS
}

/** The tmux server last read from, as it says itself (`TMUX_SERVER_FORMAT`): the last listing's, or the one that made a
 *  pane. Null until one was, and once it is known to have ended. */
let knownServer: string | null = null

/** Note which server answered. */
export function heardTmuxServer(server: string | undefined): void { if (server) knownServer = server }

/** Whether a server was read from that is not known to have ended: then none is started (tmuxBackend.ts `create`). */
export const tmuxServerKnown = (): boolean => knownServer !== null

/** How far a server's start as `ps` prints it, to the second, may be from the one tmux took a moment later. */
const START_DIFFERS_MS = 5_000

/**
 * Whether [server] still runs: a tmux server has its pid, and started when it did, never another program or another tmux
 * that got the pid since, nor one that ended and is still listed. Null when `ps` does not answer, which proves neither.
 * macOS names a server by its executable (`/opt/homebrew/bin/tmux`). Linux names it as tmux names itself, `tmux: server`
 * (`prctl(PR_SET_NAME)` in tmux's compat/setproctitle.c), and there a client (`tmux: client`) is not the server.
 * The start counts on macOS alone: on Linux a clock set since moves what `ps` says of it, and not what tmux says.
 */
function serverRuns(server: string): Promise<boolean | null> {
  const [pid, start] = server.split(':')
  try { process.kill(Number(pid), 0) } catch { return Promise.resolve(false) }
  return new Promise((resolve) => {
    run('ps', ['-o', 'stat=,lstart=,comm=', '-p', pid!], { timeout: 2_000, env: { ...psEnv(), TZ: 'UTC' } }, (error, stdout) => {
      if (error) { resolve(typeof error.code === 'number' ? false : null); return }
      const row = /^(\S+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(stdout.trim())
      const name = basename(row?.[3] ?? '')
      resolve(!!row && !row[1]!.startsWith('Z') && (name === 'tmux' || name === 'tmux: server')
        // Before tmux 2.2 a server does not say its start.
        && (process.platform === 'linux' || !start || Math.abs(Date.parse(`${row[2]} UTC`) - Number(start) * 1_000) <= START_DIFFERS_MS))
    })
  })
}

/** How long a server that took no client is not asked for its socket again. */
const REFUSED_ASK_MS = 60_000
/** The server last asked for a socket whose file was there, and when: by the monotonic clock, which nobody sets. */
let refusedAsk: { server: string; at: number } | null = null

/** Whether [server], which runs, is asked to make its socket again after tmux [said] that none does: at once where the
 *  file is missing, and once a minute where a client was refused, for a stalled one hears it only as it goes on. */
function asksForSocket(server: string, said: string): boolean {
  if (missingSocket(said) !== null) return true
  const at = performance.now()
  if (refusedAsk?.server === server && at - refusedAsk.at < REFUSED_ASK_MS) return false
  refusedAsk = { server, at }
  return true
}

/**
 * [call], a run of tmux with [args], where "no server" is believed only once the server last read from has ended: the
 * one place that decides it, as tmux can say it of one that lives (#6185, e2e/tmuxsocket.e2e.ts). That one is asked to
 * make its socket again ([asksForSocket]; SIGUSR1, tmux(1)), and [call] is made once more.
 * Still none: it did not answer, and that is what [done] hears.
 *
 * [allowed]: asked again before the second [call], as what a key or words were for may be over by then.
 */
export function tmuxCall(call: (heard: ExecDone) => void, args: readonly string[], timeout: number, done: ExecDone, allowed?: () => boolean, revived = false): void {
  call((error, stdout, stderr) => {
    const server = knownServer, said = stderr || error?.message || ''
    if (!error || server === null || !isNoTmuxServerError(said)) { done(error, stdout, stderr); return }
    void serverRuns(server).then(async (runs) => {
      if (runs === false) {
        if (knownServer === server) knownServer = null
        done(error, stdout, stderr)
      } else if (runs && !revived && asksForSocket(server, said) && await askForSocket(server, missingSocket(said) !== null) && allowed?.() !== false) tmuxCall(call, args, timeout, done, allowed, true)
      else done(timedOut('tmux', args, timeout, 'SIGKILL'), '', '')
    })
  })
}

/** [exec], its runs of tmux through [tmuxCall]. */
export function asksTmux(exec: ReturnType<typeof patientExec>): (...run: [...Parameters<typeof exec>, allowed?: () => boolean]) => void {
  return (file, args, options, done, allowed) => {
    if (file === 'tmux') tmuxCall((heard) => exec(file, args, options, heard), args, options.timeout ?? 0, done, allowed)
    else exec(file, args, options, done)
  }
}

/** Has [server] make its socket again, whose file is [missing] or takes no client: false when it has ended meanwhile. */
async function askForSocket(server: string, missing: boolean): Promise<boolean> {
  const pid = Number(server.split(':')[0])
  try { process.kill(pid, 'SIGUSR1') } catch { return false }
  // tmux makes the socket when it handles the signal, on its next turn of its loop.
  await new Promise((resolve) => setTimeout(resolve, 200))
  console.log(`[terminal] tmux's socket ${missing ? 'was removed' : 'took no client'} while its server (pid ${pid}) still ran — asked it to make a new one`)
  return true
}

/** Test seam. */
export function forgetTmuxServer(): void { knownServer = null; noServer = null; refusedAsk = null }

/**
 * The pane's root pid; `'missing'` when tmux answered that it has no such pane, or that no server is
 * running (then no pane is); null when tmux could not be asked (a timeout, a socket it cannot reach),
 * which says nothing about the pane. tmux 3.7 answers `display-message -t` for an unknown pane with an
 * empty line and exit 0; older versions say "can't find pane". With [server], its own pane alone, as `tmuxPaneState`.
 */
export function tmuxPanePid(pane: string, server?: string): Promise<number | 'missing' | null> {
  return new Promise((resolve) => {
    run('tmux', ['display-message', '-p', '-t', pane, `${server ? `${TMUX_SERVER_FORMAT}|` : ''}#{pane_pid}`], { timeout: 2000 }, (err, stdout, stderr) => {
      const [said, own] = String(stdout ?? '').trim().split('|')
      const answers = server && !err ? tmuxServerIn(said) : undefined
      if (server && !err && answers !== server) { resolve(answers && !tmuxServerRuns(server, answers) ? 'missing' : null); return }
      const text = (server ? own : said) ?? ''
      const pid = Number(text)
      if (!err && Number.isSafeInteger(pid) && pid > 0) resolve(pid)
      // A pane tmux does not know is an empty LINE: tmux always ends its answer with a newline, and no
      // bytes at all is an answer that was lost (patientExec.ts), never "no such pane".
      else if (!err && text === '' && String(stdout ?? '') !== '') resolve('missing')
      else if (err && /can't find pane/.test(String(stderr ?? ''))) resolve('missing')
      else if (err && isNoTmuxServerError(String(stderr ?? ''))) resolve('missing')
      else resolve(null)
    })
  })
}

async function panePid(pane: string): Promise<number | null> {
  const found = await tmuxPanePid(pane)
  return typeof found === 'number' ? found : null
}

/**
 * Every process under a pane, shallowest first — the answer to "then WHAT was running?".
 *
 * `selectEngineProcess` returning null says only that nothing matched the engine, which is the least
 * useful half of the finding. The processes it walked past are what identify an install layout the
 * matcher does not cover, or a launcher that has not exec'd the engine yet, and reading them off the
 * failing machine is exactly what a person diagnosing a remote New Agent failure cannot do.
 */
export async function tmuxPaneProcessTree(
  pane: string,
  limit = 4,
): Promise<Array<{ executable: string; args: string }>> {
  const rootPid = await panePid(pane)
  if (!rootPid) return []
  const rows = await processRows()
  if (!rows) return []
  const children = new Map<number, ProcessRow[]>()
  for (const row of rows) {
    const list = children.get(row.parentPid) ?? []
    list.push(row)
    children.set(row.parentPid, list)
  }
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const found: Array<{ executable: string; args: string }> = []
  const queue = [rootPid]
  const seen = new Set<number>()
  // Breadth-first for the same reason `selectEngineProcess` is: the shallowest processes are the
  // launch chain, and a deep child is the least likely to explain the failure.
  while (queue.length && found.length < limit) {
    const pid = queue.shift()!
    // A root whose parent pid names its own descendant (a reused pid) would list it again (#4268).
    if (seen.has(pid)) continue
    seen.add(pid)
    const row = byPid.get(pid)
    if (row) found.push({ executable: row.executable, args: row.args })
    for (const child of children.get(pid) ?? []) queue.push(child.pid)
  }
  return found
}

// A NAMED tmux buffer so we never clobber the user's default paste buffer; `-d` deletes it after paste.
let injectBufferSequence = 0

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function tmuxEnter(pane: string, allowed?: () => boolean): Promise<boolean> {
  return new Promise((resolve) => {
    run('tmux', ['send-keys', '-t', pane, 'Enter'], { timeout: 2000 }, (err) => {
      if (err) console.error(`[tmux] Enter to ${pane} failed:`, errorKind(err))
      resolve(!err)
    }, allowed)
  })
}

/**
 * How long a buffer may take to load before the paste is given up. A tmux client waits as long as its
 * server does not answer, and this one runs in the gate's notify room (tmuxControlGate.ts): unbounded, it
 * held every terminal open, session made or killed, and terminal closed behind it for as long. The other
 * tmux commands here get 2 s; this one also carries the text over stdin.
 */
export const LOAD_BUFFER_TIMEOUT_MS = 5_000

/** Stage text in a NAMED tmux buffer via stdin (avoids arg-length limits + the user's default buffer). */
type BufferLoad = 'loaded' | 'timed_out' | 'failed'

function tmuxLoadBuffer(name: string, content: string): Promise<BufferLoad> {
  return new Promise((resolve) => {
    let settled = false
    let cancel = (): void => {}
    const settle = (result: BufferLoad): void => {
      if (settled) return
      settled = true
      cancel()
      resolve(result)
    }
    const c = spawn('tmux', ['load-buffer', '-b', name, '-'])
    // Answered without waiting for its pipes to close: a client killed here may leave one open behind it.
    cancel = patientDeadline(LOAD_BUFFER_TIMEOUT_MS, () => {
      c.kill('SIGKILL')
      settle('timed_out')
    })
    c.on('error', () => settle('failed'))
    c.on('close', (code) => settle(code === 0 ? 'loaded' : 'failed'))
    c.stdin.on('error', () => { /* EPIPE if tmux died first — 'close' still reports failure */ })
    c.stdin.end(content)
  })
}

/**
 * Session-scoped (no `-g`) so this never touches tmux mouse behavior outside sessions this app
 * created — `-t` resolves a pane id up to its session's option table. Without this, scrolling over a
 * program in the alternate screen buffer (Claude Code's own TUI, most chat CLIs) is forwarded to
 * that program as raw wheel/arrow-key bytes instead of being caught by tmux, which mostly has no
 * binding for it — scrolling silently does nothing. Idempotent and best-effort: safe to call on
 * every discovery scan, including for a pane whose mouse option is already on.
 */
export function setPaneMouseOn(pane: string): Promise<void> {
  return new Promise((resolve) => {
    run('tmux', ['set-option', '-t', pane, 'mouse', 'on'], { timeout: 2_000 }, () => resolve())
  })
}

/**
 * Where an option Harness keeps for one of its panes lives: on the pane, where tmux has pane options
 * (3.0), so it goes with the pane into any window the person moves it to and touches nothing else
 * there; on the window before that, which is the agent's own for as long as the person leaves it be.
 * A window option on a pane the person had joined into a window of their own changed their panes too,
 * and a `-p` on tmux 2.x is a usage error that, chained into `new-session`, failed every agent create
 * (PR #789's review). Never `-g`: the daemon shares the person's tmux server.
 */
export function paneOptionScope(features: Pick<TmuxFeatures, 'paneOptions'>): '-p' | '-w' {
  return features.paneOptions ? '-p' : '-w'
}

/**
 * The tmux command that gives one pane [style] (see `hostTheme.ts`), aimed at [pane] or, without one,
 * at the pane a command list just made. The pane's own `window-style` from tmux 3.0; before that
 * `select-pane -P`, the style tmux 2.x kept for each pane. Never the window's: an agent pane the
 * person had moved into a window of their own repainted their shells there in Harness's colours on
 * every scan (PR #789's review, e2e/tmuxmoves.e2e.ts).
 */
export function paneStyleArgs(features: Pick<TmuxFeatures, 'paneOptions'>, style: string, pane?: string): string[] {
  const target = pane ? ['-t', pane] : []
  return features.paneOptions
    ? ['set-option', '-p', ...target, 'window-style', style]
    : ['select-pane', ...target, '-P', style]
}

/**
 * The colours tmux reports to a program in the pane that asks (`OSC 10;?`/`OSC 11;?`) — see
 * `hostTheme.ts` for why a TUI's palette depends on it. Pane-scoped (`paneStyleArgs`), never the
 * window's and never `-g`: the daemon shares the user's default tmux server and must not restyle
 * panes it did not create. Best-effort and idempotent, like [setPaneMouseOn].
 */
export async function setPaneStyle(pane: string, style: string): Promise<boolean> {
  const features = await tmuxFeatures()
  return new Promise((resolve) => {
    run('tmux', paneStyleArgs(features, style, pane), { timeout: 2_000 }, (error) => resolve(!error))
  })
}

/** What tmux knows about a pane right now. See `core/agents/newPane.ts` for why this is read. */
export { ENGINE_EXIT_PANE_OPTION }

export type TmuxPaneState = TerminalPaneState

/**
 * What tmux said about a pane: its state, `'gone'`, or `'unknown'`.
 *
 * `'gone'` when tmux does not know the pane, or no server is running: the process exited and took its
 * window (and, for a one-pane session, the session) with it. `'unknown'` when tmux could not be asked
 * (a timeout, a socket it may not use), which says nothing about the pane, and a caller acts on
 * `'gone'` only. The two used to be one null. A core whose event loop was held for a few seconds wakes
 * to every timer that came due before it reads the answers that arrived meanwhile, so a call in flight
 * times out with its answer sitting unread, and the null read as "gone" failed restored agents,
 * relaunched a resumed engine fresh over its conversation, and stopped a new agent's watcher
 * (e2e/stall.e2e.ts).
 */
export type TmuxPaneRead = TerminalPaneRead

/** Pane liveness plus, for a pane kept alive by `remain-on-exit`, how its process ended (see TmuxPaneRead). With [server],
 *  its own (paneServers.ts), never another's of that number: the pane is gone once its server runs no more. */
export function tmuxPaneState(pane: string, server?: string): Promise<TmuxPaneRead> {
  return new Promise((resolve) => {
    const format = `${TMUX_SERVER_FORMAT}|#{pane_dead}|#{pane_dead_status}|#{${ENGINE_EXIT_PANE_OPTION}}|#{pane_current_command}`
    run('tmux', ['display-message', '-p', '-t', pane, format], { timeout: 2_000 }, (err, stdout, stderr) => {
      if (err) {
        const said = String(stderr ?? '')
        resolve(/can't find pane/.test(said) || isNoTmuxServerError(said) ? 'gone' : 'unknown')
        return
      }
      const [said, ...fields] = String(stdout ?? '').trim().split('|')
      const answers = tmuxServerIn(said)
      if (server && answers !== server) { resolve(answers && !tmuxServerRuns(server, answers) ? 'gone' : 'unknown'); return }
      // Not the four fields asked for (no bytes at all is an answer that was lost): nothing to go on.
      if (fields.length < 4) { resolve('unknown'); return }
      // tmux 3.7 answers a pane it does not know with the four fields empty and exit 0; a pane it knows
      // is dead or not, 1 or 0. Older versions say "can't find pane", above.
      if (fields[0] === '') { resolve('gone'); return }
      const status = Number(fields[1])
      const engineExit = Number(fields[2])
      resolve({
        dead: fields[0] === '1',
        exitStatus: fields[1] !== '' && Number.isSafeInteger(status) ? status : null,
        engineExit: fields[2] !== '' && Number.isSafeInteger(engineExit) ? engineExit : null,
        // A command name cannot contain `|`, but rejoining costs nothing and keeps a surprising
        // one from silently truncating the field.
        command: fields.slice(3).join('|'),
      })
    })
  })
}

/** What a pane is running and where, as tmux knows it (terminal clients' #{pane_current_*}). */
export type TmuxPaneInfo = TerminalPaneInfo

/**
 * The foreground command, live working directory, pid, tty and height of a pane — tmux's
 * `#{pane_current_command}` and `#{pane_current_path}`, which a terminal client (hn) shows and a
 * vim-tmux-navigator style check asks. Null when tmux does not know the pane, or is not [server], the pane's own.
 */
export function tmuxPaneInfo(pane: string, server: string, socket?: string): Promise<TmuxPaneInfo | null> {
  return new Promise((resolve) => {
    // A path can hold any character but a newline; the command, pid, tty and height cannot hold one either.
    const format = `${TMUX_SERVER_FORMAT}\n#{pane_current_command}\n#{pane_pid}\n#{pane_tty}\n#{pane_height}\n#{pane_current_path}`
    // `socket` names a server outright (tests pass their own); without it, the daemon's server.
    const args = [...(socket ? ['-S', socket] : []), 'display-message', '-p', '-t', pane, format]
    run('tmux', args, { timeout: 2_000 }, (err, stdout) => {
      if (err) { resolve(null); return }
      const [said, command = '', pid = '', tty = '', rows = '', ...path] = stdout.replace(/\n$/, '').split('\n')
      const n = Number(pid)
      // tmux 3.5 answers a pane it does not know with empty fields rather than an error.
      if (tmuxServerIn(said) !== server || pid === '' || !Number.isSafeInteger(n)) { resolve(null); return }
      resolve({ command, path: path.join('\n'), pid: n, tty, rows: Number(rows) || null })
    })
  })
}

function tmuxDeleteBuffer(name: string): Promise<void> {
  return new Promise((resolve) => {
    run('tmux', ['delete-buffer', '-b', name], { timeout: 2_000 }, () => resolve())
  })
}

/** Paste text from a uniquely named stdin-loaded buffer so its bytes never enter argv or errors. A
 *  bracketed paste carries text and nothing else (pasteText.ts), not even its own end marker; an
 *  unbracketed one is typing, and is typed as it was given.
 *
 *  A buffer set and deleted is a notification to every control client, which on a tmux before 3.7
 *  crashed the server while one was attaching: the paste waits for none to be (tmuxControlGate.ts). */
type PasteResult = 'pasted' | 'not_pasted' | 'uncertain'

/** Runs the `paste-buffer` command [args]; false when it failed. */
type RunPaste = (args: readonly string[]) => Promise<boolean>

function tmuxPasteText(pane: string, content: string, bracketed: boolean, allowed?: () => boolean, at?: SubmitOptions['at'], paste?: RunPaste): Promise<PasteResult> {
  return inTmuxRoom('notify', () => pasteThroughBuffer(pane, content, bracketed, allowed, at, paste))
}

async function pasteThroughBuffer(pane: string, content: string, bracketed: boolean, allowed?: () => boolean, at?: SubmitOptions['at'], paste?: RunPaste): Promise<PasteResult> {
  let bufferName = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    if (allowed && !allowed()) return 'not_pasted'
    bufferName = `machinemsg-${process.pid}-${++injectBufferSequence}`
    const loaded = await tmuxLoadBuffer(bufferName, bracketed ? neutralizePasteControls(content) : content)
    if (loaded === 'loaded') break
    await tmuxDeleteBuffer(bufferName)
    // No paste command has run. A timed-out client may still finish loading its unique buffer,
    // but only the next, separately named buffer can be pasted into the pane.
    if (loaded !== 'timed_out' || attempt === 1) {
      console.error(`[tmux] load-buffer for ${pane} failed`)
      return 'not_pasted'
    }
  }
  if (allowed && !allowed()) { await tmuxDeleteBuffer(bufferName); return 'not_pasted' }
  const args = ['paste-buffer', '-t', pane, '-b', bufferName]
  if (bracketed) args.push('-p')
  args.push('-d')
  at?.('pasting')
  const pasted = paste ? await paste(args) : await new Promise<boolean>((resolve) => {
    run('tmux', args, { timeout: 2_000 }, (err) => {
      if (err) console.error(`[tmux] paste-buffer to ${pane} failed:`, errorKind(err))
      resolve(!err)
    }, allowed)
  })
  if (pasted) at?.('pasted')
  else await tmuxDeleteBuffer(bufferName)
  return pasted ? 'pasted' : 'uncertain'
}

/**
 * Type a message into a tmux pane and submit it — the web-chat/device → terminal injection point.
 *
 * All text is loaded into a uniquely named tmux buffer over stdin so prompt bytes never enter argv,
 * environment, logs, or child-process error strings. Every message is bracketed-pasted as one unit
 * (`paste-buffer -p`) so the terminal can distinguish the paste from the separate submit Enter.
 * Short single-line input is submitted immediately after that explicit paste boundary.
 *
 * Long/multiline input is allowed to settle before Enter. (Verified: reliably submits up to ~28 KB.)
 *
 * `beforeEnter` is asked once the text is in, right before the Enter: a reason it gives keeps the Enter
 * from being pressed, and comes back as `{ withheld }`, the text left typed. An engine can open a dialog
 * in that gap, mid-turn, and the Enter would answer it.
 */
export function sendToTmux(pane: string, text: string, { beforeEnter, allowed, at }: SubmitOptions = {}): Promise<boolean | { withheld: string } | { notPasted: string }> {
  const content = submitContent(text)
  return (async () => {
    const settle = submitSettleMs(content)
    const pasted = await tmuxPasteText(pane, content, true, allowed, at)
    if (pasted === 'not_pasted') return { notPasted: 'tmux buffer was not pasted' }
    if (pasted === 'uncertain') return false
    if (settle) await sleep(settle)
    const withheld = beforeEnter ? await beforeEnter() : null
    if (withheld) return { withheld }
    if (allowed && !allowed()) return { withheld: 'terminal control revoked' }
    at?.('entering')
    return tmuxEnter(pane, allowed)
  })()
}

/** Send a control key (e.g. 'C-c' to interrupt) to a pane. */
/**
 * Type text into a pane WITHOUT submitting it. Needed by filter boxes that act on every keystroke: pi's
 * settings list opens a row as soon as the filter narrows to one, so the Enter `sendToTmux` appends would
 * land on the row that just opened and pick whatever was already highlighted.
 */
export function sendLiteralToTmux(pane: string, text: string, allowed?: () => boolean): Promise<boolean> {
  return tmuxPasteText(pane, text, false, allowed).then((result) => result === 'pasted')
}

/**
 * Dump a live terminal stream's clipboard paste into a pane as ONE bracketed paste, no submit.
 *
 * The desktop app's raw keyboard/paste path used to run a large clipboard paste through the same
 * byte-oriented pipeline as ordinary typing (`TerminalStreamHandle.writeRaw`), which chunks at
 * `INPUT_CHUNK_BYTES` to stay under tmux's `send-keys -H` command-line length — and each chunk landed
 * in the pane far enough apart that the engine's own paste-detector (readline/Ink) registered it as a
 * separate paste, producing dozens of `[Pasted text #N]` markers for what was one clipboard paste.
 * `tmuxPasteText`'s stdin-loaded buffer has no such length limit, so it is the same single-shot
 * mechanism `sendToTmux` already uses for composer messages — just without the trailing Enter, since a
 * paste into a live terminal must not auto-submit.
 *
 * The stream runs the `paste-buffer` itself ([paste]), on its own client. A buffer loaded into another server is not
 * there for it, and is deleted where it was loaded.
 */
export function pasteRawIntoTmux(pane: string, text: string, allowed?: () => boolean, paste?: RunPaste): Promise<boolean> {
  return tmuxPasteText(pane, text, true, allowed, undefined, paste).then((result) => result === 'pasted')
}

/** [leaveScroll]: a pane in tmux's own scroll mode takes any key for itself, so it is left first, by tmux's command and in the
 *  same one, where nothing comes between: the engine gets [key] alone. */
export function sendKeyToTmux(pane: string, key: string, allowed?: () => boolean, leaveScroll?: true): Promise<boolean> {
  if (allowed?.() === false) return Promise.resolve(false)
  const leave = leaveScroll ? ['if-shell', '-F', '-t', pane, '#{pane_in_mode}', `send-keys -t ${pane} -X cancel`, ';'] : []
  return new Promise((resolve) => {
    run('tmux', [...leave, 'send-keys', '-t', pane, key], { timeout: 2000 }, (err) => resolve(!err), allowed)
  })
}
