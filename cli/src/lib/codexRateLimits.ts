/**
 * Codex's rate limits, as Codex itself reports them: `account/rateLimits/read` asked of `codex app-server` over stdio,
 * under the owner's own CODEX_HOME. Harness never opens Codex's sign-in; the CLI answers with its own (#4137).
 *
 * The protocol is the one engines/codex/nativeControl.ts speaks over the proxy, framed here as the stdio transport
 * frames it: one JSON object per line, `{ id, method, params }` requests with no `jsonrpc` field (Codex 0.166).
 *
 * Nothing of Harness's ends a read. Codex may renew the login while it runs, and whatever Harness does, a renewal the
 * server has answered must be saved. So a read is started by lib/engineProcess.ts and ends when Codex does, once its input
 * is closed: when it has answered or refused, or 3 minutes of awake time after its start, as Codex too stands still while
 * the computer sleeps. Its output is a pipe, as it must be read, and breaks with this process: what that can still cut is
 * in docs/plans/2026-11-30-engine-login-kill-design.md. One slower than 10 s is `late`, and still delivers its answer. One
 * that never ends is named in the log, and they are bounded: two a home, one when it never answered, and once 8 are left
 * none starts in any home.
 */
import { createInterface } from 'node:readline'
import { engineBin } from './engineBin.js'
import { withEnginePath } from './enginePath.js'
import { startEngine, type EngineProcess } from './engineProcess.js'
import { awakeTimeout } from './sleepAware.js'
import { VERSION } from '../version.js'

/** One window as Codex reports it (`RateLimitWindow`): `resetsAt` in unix seconds. */
export interface CodexWindow { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null }
export type CodexRateLimits =
  /** `at`: when Codex answered, in ms (Date.now()). An answer is kept a minute. `account`: the user's email and the
   *  workspace's id, as Codex's own id is the workspace's and the limits are each user's. Only ever hashed (`accountKey`). */
  | { ok: true; at: number; account: string | null; primary: CodexWindow | null; secondary: CodexWindow | null }
  | { ok: false; reason: 'missing' | 'signedOut' | 'failed' }
  /** `since`: when the oldest reader in the way started, in ms (Date.now()). */
  | { ok: false; reason: 'busy'; since: number }
  /** Not answered 10 s after its start. `settled` is what it comes to: never rejects, never late or busy. */
  | { ok: false; reason: 'late'; settled: Promise<CodexRateLimits> }

export interface CodexRateLimitsOptions {
  /** A profile's CODEX_HOME; without it the child inherits the daemon's own environment unchanged. */
  codexHome?: string
  start?: typeof startEngine
  codexPath?: string
  /** After a sign-in: neither the answer kept for this home nor a read that began before it, which may be the old
   *  account's. */
  fresh?: boolean
}

const INITIALIZE = 1, READ = 2, WHO = 3
/** Codex answering that the read needs a login, in the words its errors use. */
const SIGNED_OUT = /auth|log ?in|sign(ed)? ?in|unauthori[sz]ed/i

const FAILED: CodexRateLimits = { ok: false, reason: 'failed' }

/** Not answered by then, a read is late. */
const OVERDUE_MS = 10_000
/** Not answered by then, a read has failed, and its input is closed. Awake time: a plain timer set before a sleep would close
 *  it at the wake, on a Codex that has not had its 3 minutes. */
const UNANSWERED_MS = 3 * 60_000
/** How long the limits wait for who is signed in: Codex may ask its server for that, and has the limits already. */
const WHO_WAIT_MS = 2_000
/** How long an answer serves its home: longer than the 5 s Codex lives past the end of its input. */
const ANSWER_FRESH_MS = 60_000
/** Still running so long after its input was closed, a reader is left. */
const LEFT_MS = 60_000
/** Past this much output with no answer it is read no more: one line without end would grow until the read has failed. */
const MAX_UNANSWERED_BYTES = 1024 * 1024
const MAX_LEFT = 8
const MAX_IN_HOME = 2

/** One `codex app-server`, from its start until it has settled and ended. */
interface Reader {
  readonly since: number
  /** What every caller is given: what it settles to, or `late` from 10 s after its start. */
  readonly reply: Promise<CodexRateLimits>
  /** `asked` while its input is open. `unanswered`: it has settled with no answer, and may still be saving the login. */
  state: 'asked' | 'answered' | 'unanswered'
}
/** When something was, on two clocks: `date` can be set back, and `steady` may stand still while the computer sleeps. */
interface Moment { date: number; steady: number }
const moment = (): Moment => ({ date: Date.now(), steady: performance.now() })
const age = (at: Moment): number => Math.max(Date.now() - at.date, performance.now() - at.steady)
/** `order`: its reader's, by their starts. */
interface Home { readers: Set<Reader>; started: number; answer?: { result: CodexRateLimits; at: Moment; order: number } }

const homes = new Map<string, Home>()
/** The readers left, of every home. */
const left = new Set<Reader>()

export function readCodexRateLimits(options: CodexRateLimitsOptions = {}): Promise<CodexRateLimits> {
  const key = options.codexHome ?? ''
  const home = homes.get(key) ?? { readers: new Set(), started: 0 }
  homes.set(key, home)
  if (!options.fresh && home.answer && age(home.answer.at) < ANSWER_FRESH_MS) return Promise.resolve(home.answer.result)
  const readers = [...home.readers]
  const asked = readers.find(({ state }) => state === 'asked')
  if (asked && !options.fresh) return asked.reply
  if (readers.length >= MAX_IN_HOME || readers.some(({ state }) => state === 'unanswered')) return busy(readers)
  if (left.size >= MAX_LEFT) return busy([...left])
  return startReader(home, options)
}

function busy(readers: Reader[]): Promise<CodexRateLimits> {
  return Promise.resolve({ ok: false, reason: 'busy', since: Math.min(...readers.map(({ since }) => since)) })
}

function startReader(home: Home, { codexHome, start = startEngine, codexPath = engineBin('codex') }: CodexRateLimitsOptions): Promise<CodexRateLimits> {
  const env = withEnginePath(codexHome ? { ...process.env, CODEX_HOME: codexHome } : process.env)
  let engine: EngineProcess
  try {
    engine = start({ file: codexPath, args: ['app-server'], env, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' })
  } catch (error) {
    return Promise.resolve({ ok: false, reason: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'failed' })
  }
  const { child, pid, ended } = engine
  const { stdin, stdout } = child
  // Out of fds, nothing started.
  if (!stdin || !stdout) return ended.then(() => FAILED)

  let settle: (result: CodexRateLimits) => void
  const settled = new Promise<CodexRateLimits>(resolve => { settle = resolve })
  const reader: Reader = {
    since: Date.now(),
    reply: new Promise(resolve => {
      const overdue = setTimeout(() => resolve({ ok: false, reason: 'late', settled }), OVERDUE_MS).unref()
      void settled.then(result => { clearTimeout(overdue); resolve(result) })
    }),
    state: 'asked',
  }
  home.readers.add(reader)
  const order = ++home.started
  const lines = createInterface({ input: stdout })
  // Whatever it still writes is read and dropped: a full pipe would hold its end.
  const drop = () => {
    stdout.off('data', count)
    lines.close()
    stdout.resume()
  }
  let received = 0
  // After the lines, so an answer in the chunk that passes the bound still counts.
  const count = (chunk: Buffer) => {
    received += chunk.length
    if (received > MAX_UNANSWERED_BYTES) drop()
  }
  stdout.on('data', count)
  let running = true
  let leaving: NodeJS.Timeout | undefined
  const finish = (state: 'answered' | 'unanswered', result: CodexRateLimits) => {
    if (reader.state !== 'asked') return
    reader.state = state
    // One that answers after a later one is the older word.
    if (state === 'answered' && !(home.answer && home.answer.order > order)) home.answer = { result, at: moment(), order }
    unanswered.cancel()
    clearTimeout(waiting)
    stdin.end()
    drop()
    if (running) leaving = setTimeout(leave, LEFT_MS).unref()
    else home.readers.delete(reader)
    settle(result)
  }
  let who: string | null | undefined, limits: unknown, waiting: NodeJS.Timeout | undefined
  const answer = () => finish('answered', rateLimitsOf(limits, who ?? null))
  const leave = () => {
    left.add(reader)
    console.log(`[usage] codex read left running 60 s after its input closed · pid ${pid}`)
  }
  const unanswered = awakeTimeout(() => finish('unanswered', FAILED), UNANSWERED_MS, { tickMs: 1_000 })
  void ended.then(() => {
    running = false
    clearTimeout(leaving)
    if (left.delete(reader)) console.log(`[usage] codex read ended · pid ${pid}`)
    if (reader.state !== 'asked') home.readers.delete(reader)
  })
  // Only once its output is read, so an answer written just before it exits still counts.
  child.once('close', () => limits === undefined ? finish('unanswered', FAILED) : answer())
  // A server gone before the request is written, or an output that breaks: its close or the 3 minutes say so. The lines
  // give the output's error again while they are read, and unheard it would end this process.
  for (const pipe of [stdin, stdout, lines]) pipe.on('error', () => {})
  const send = (message: Record<string, unknown>) => { stdin.write(JSON.stringify(message) + '\n') }
  lines.on('line', line => {
    // What is left of a chunk is given even once the lines are closed.
    if (reader.state !== 'asked') return
    let message: { id?: unknown; method?: unknown; result?: unknown; error?: { message?: unknown } }
    try { message = JSON.parse(line) ?? {} } catch { return }
    // With a method it is a request or a notification of Codex's own, whose ids are not this read's.
    if (message.method !== undefined || (message.id !== INITIALIZE && message.id !== READ && message.id !== WHO)) return
    if (message.id === WHO) {
      who = message.error ? null : userOf(message.result)
      if (limits !== undefined) answer()
    } else if (message.error) {
      finish('answered', { ok: false, reason: message.id === READ && SIGNED_OUT.test(String(message.error.message ?? '')) ? 'signedOut' : 'failed' })
    } else if (message.id === READ) {
      limits = message.result ?? null
      if (who !== undefined) answer()
      else waiting = setTimeout(answer, WHO_WAIT_MS)
    } else if (running) {
      send({ method: 'initialized' })
      send({ id: WHO, method: 'account/read', params: {} })
      send({ id: READ, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } })
    }
  })
  send({ id: INITIALIZE, method: 'initialize', params: { clientInfo: { name: 'harness', title: 'Harness', version: VERSION }, capabilities: null } })
  return reader.reply
}

/** In one letter case, as an account's key is the same on every computer. */
function userOf(result: unknown): string | null {
  const email = record(record(result)?.account)?.email
  return typeof email === 'string' && email ? email.toLowerCase() : null
}

function rateLimitsOf(result: unknown, who: string | null): CodexRateLimits {
  const value = record(result), limits = record(value?.rateLimits)
  if (!limits) return { ok: false, reason: 'failed' }
  const workspace = value!.accountId
  return { ok: true, at: Date.now(), account: who && typeof workspace === 'string' ? `${who}:${workspace}` : null, primary: windowOf(limits.primary), secondary: windowOf(limits.secondary) }
}

function windowOf(raw: unknown): CodexWindow | null {
  const w = record(raw)
  if (!w || !finite(w.usedPercent) || w.usedPercent < 0 || w.usedPercent > 100) return null
  return { usedPercent: w.usedPercent, windowDurationMins: finite(w.windowDurationMins) ? w.windowDurationMins : null, resetsAt: finite(w.resetsAt) ? w.resetsAt : null }
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const record = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
