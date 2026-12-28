// Sends a dial's days by account (#6375), which the devices' process counts into a file of its own (cable/accountUsage.ts), to the
// account signed in now. It owns the choice file: with none the devices count nothing. The person's choice and the backend's switch
// come with the settings the gateway reads anyway (gateway/productUsage.ts), whose ticks drive this too.
import { createHash } from 'node:crypto'
import { readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isDay, readAccountChoice, readAccounts, type AccountChoice } from '../lib/accountUsageFile.js'
import {
  ACCOUNT_TURN_RANGES, ACCOUNT_TURNS_MAX, ACCOUNT_USAGE_CHOICE_FILE, ACCOUNT_USAGE_FILE, ACCOUNT_USAGE_FILE_VERSION, type AccountUsageDay,
} from '../lib/dialUsageContract.js'
import { errorKind } from '../lib/log.js'
import { atomicWriteFile } from '../lib/secureState.js'
import { reportFailure } from './reportFailure.js'

const SEND_EVERY_MS = 6 * 3_600_000
/** The backend is switched on for everybody at once: the first question for the start day waits up to this long, at random. */
const ASK_WITHIN_MS = 10 * 60_000
const RETRY_WITHIN_MS = 30 * 60_000
/** The devices write every few seconds while they count: a file this old has no writer. */
const UNWRITTEN_MS = 86_400_000
/** Under the route's 32 KB. */
const MAX_BODY_BYTES = 30 * 1024

export interface AccountUsageDeps {
  dataDir: string
  /** This computer's record id for the account signed in. */
  machineId: string
  system: AccountUsageDay['system']
  request(method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown>; retryAfterMs?: number }>
  /** A send failed: one count in the totals. */
  failed(): void
  /** The backend has another choice than the one read last. */
  choiceStale(): void
  now?(): number
  /** In [0, 1). */
  random?(): number
  remove?(file: string): void
  /** Fixed lines only. */
  log(line: string): void
}
export type AccountUsage = ReturnType<typeof createAccountUsage>
type Going = Required<AccountChoice>

const rangeOf = (turns: number): number => turns >= ACCOUNT_TURNS_MAX ? ACCOUNT_TURN_RANGES.length - 1 : turns >= 10 ? 2 : turns >= 1 ? 1 : 0
const hashOf = (day: AccountUsageDay): string => createHash('sha256').update(JSON.stringify(day)).digest('hex').slice(0, 12)

export function createAccountUsage(deps: AccountUsageDeps) {
  const now = deps.now ?? Date.now, random = deps.random ?? Math.random
  const remove = deps.remove ?? ((path: string) => rmSync(path, { force: true }))
  const file = join(deps.dataDir, ACCOUNT_USAGE_FILE), choiceFile = join(deps.dataDir, ACCOUNT_USAGE_CHOICE_FILE)
  // `revision`: the choice counted under now, null while nothing is. `going`: what the choice file says of it.
  let revision: number | null = null, going: Going | null = null
  // When the start day is asked for, and before when nothing is sent after a failure.
  let askAt = 0, retryAt = 0
  let busy = false, stopped = false, leftover = false

  /** Off means gone. The choice goes first, so the devices see it gone at their next write and put nothing back. */
  function off(): void {
    revision = null; going = null
    try {
      remove(choiceFile); remove(file)
      leftover = false
    } catch (error) {
      // Its kind, never the message, which names the path. Said once; the next tick tries again.
      if (!leftover) deps.log(`account usage · not removed · ${errorKind(error)}`)
      leftover = true
    }
  }

  function save(next: Going): void {
    try {
      atomicWriteFile(choiceFile, `${JSON.stringify({ version: 1, ...next })}\n`, 'cache')
      going = next
    } catch (error) {
      deps.log(`account usage · not saved · ${errorKind(error)}`)
      retryAt = now() + RETRY_WITHIN_MS
    }
  }

  function failed(answer: { status: number; body: Record<string, unknown>; retryAfterMs?: number }): void {
    deps.log(`account usage · not sent · ${reportFailure(answer)}`)
    deps.failed()
    retryAt = now() + Math.min(RETRY_WITHIN_MS, Math.max(answer.retryAfterMs ?? 0, random() * RETRY_WITHIN_MS))
  }

  /** The days that changed since they were last sent, as many as one send holds; null while the file cannot be read. */
  function due(from: Going): { days: AccountUsageDay[]; hashes: Record<string, string>; more: boolean } | null {
    const accounts = readAccounts(file, now(), deps.system)
    if (accounts === 'unreadable') return null
    const kept = typeof accounts === 'object' ? accounts[deps.machineId]?.days ?? {} : {}
    const days: AccountUsageDay[] = [], hashes: Record<string, string> = {}
    let bytes = 1024
    for (const name of Object.keys(kept).filter(day => day >= from.startDay).sort()) {
      const day = { ...kept[name], turns: rangeOf(kept[name].turns) }, hash = hashOf(day)
      if (from.sending.sent[name] === hash) { hashes[name] = hash; continue }
      bytes += Buffer.byteLength(JSON.stringify(day)) + 1
      if (days.length && bytes > MAX_BODY_BYTES) return { days, hashes, more: true }
      days.push(day); hashes[name] = hash
    }
    return { days, hashes, more: false }
  }

  async function send(at: number): Promise<void> {
    const asked = revision!, from = going
    const waiting = from ? due(from) : { days: [], hashes: {}, more: false }
    if (!waiting) return
    const sending = { revision: asked, at: waiting.more ? now() : now() + SEND_EVERY_MS, sent: waiting.hashes }
    if (from && !waiting.days.length) return save({ ...from, sending })
    let answer: Awaited<ReturnType<AccountUsageDeps['request']>>
    try {
      answer = await deps.request('POST', '/api/product-usage/days', { schemaVersion: 1, revision: asked, machineId: deps.machineId, days: waiting.days })
    } catch { answer = { status: 0, body: {} } }
    // Sharing went off, or this gateway stopped, while it was on its way.
    if (stopped || revision !== asked) return
    const result = answer.body?.data as { accepted?: unknown; from?: unknown; reason?: unknown } | undefined
    if (answer.status === 200 && result?.accepted === true && isDay(result.from)) {
      const startDay = result.from
      if (!from) save({ machineId: deps.machineId, startDay, sending: { revision: asked, at: at + Math.floor(random() * SEND_EVERY_MS), sent: {} } })
      // Another start day: the devices drop what is from before it once the choice says so.
      else save({ ...from, startDay, sending: startDay === from.startDay ? sending : { ...sending, sent: {} } })
      return
    }
    if (answer.status === 200 && result?.accepted === false) {
      off()
      if (result.reason === 'CHOICE_CHANGED') deps.choiceStale()
      return
    }
    failed(answer)
    if (answer.status !== 400 && answer.status !== 413) return
    // Refused for what it says: the same again would be too.
    if (from) save({ ...from, sending })
    else retryAt = now() + SEND_EVERY_MS
  }

  async function tick(): Promise<void> {
    if (stopped || busy) return
    if (leftover) off()
    const at = now()
    if (revision === null || at < retryAt && retryAt - at <= SEND_EVERY_MS) return
    const next = going ? going.sending.at : askAt
    // Further off than a send ever is: the clock was wrong when it was set.
    if (at < next && next - at <= SEND_EVERY_MS) return
    busy = true
    try { await send(at) } finally { busy = false }
  }

  return {
    tick,
    /** The settings as the backend just gave them: the person's choice, its revision, and whether counts by account are on. */
    choice(value: { enabled: boolean; revision: number; accountUsage?: unknown }): void {
      if (stopped) return
      if (!value.enabled || value.accountUsage !== true) return off()
      if (revision === value.revision) return
      const saved = readAccountChoice(choiceFile)
      // Not read this once: the next reading of the settings looks again.
      if (saved === 'unreadable') return
      const ours = saved?.machineId === deps.machineId
      // Counted under another choice: off and on again since.
      if (ours && saved.sending?.revision !== value.revision || revision !== null) off()
      revision = value.revision
      going = ours && saved.sending?.revision === value.revision ? { ...saved, sending: saved.sending } : null
      retryAt = 0
      // Another account's: until this one's is written the devices count nothing, so it is asked for at once.
      askAt = saved && !ours ? now() : now() + Math.floor(random() * ASK_WITHIN_MS)
      if (saved && !ours) void tick()
    },
    /** Removes the days past their fourteen from a file nobody writes, signed in or not: the devices do it only as they write. */
    tidy(): void {
      try {
        if (now() - (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) < UNWRITTEN_MS) return
        const accounts = readAccounts(file, now(), deps.system)
        if (accounts === 'dropped') return remove(file)
        if (typeof accounts !== 'object') return
        const text = `${JSON.stringify({ version: ACCOUNT_USAGE_FILE_VERSION, accounts })}\n`
        if (text !== readFileSync(file, 'utf8')) atomicWriteFile(file, text, 'cache')
      } catch (error) { deps.log(`account usage · not tidied · ${errorKind(error)}`) }
    },
    stop(): void { stopped = true },
  }
}
