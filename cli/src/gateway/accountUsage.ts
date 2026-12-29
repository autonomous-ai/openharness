// Sends a dial's days by account (#6375), which the devices' process counts into a file of its own (cable/accountUsage.ts), to the
// account signed in now. It owns the choice file: with none the devices count nothing. The person's choice and the backend's switch
// come with the settings the gateway reads anyway (gateway/productUsage.ts), whose ticks drive this too.
import { createHash } from 'node:crypto'
import { rmSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDay, readAccountChoice, readAccounts, type AccountChoice } from '../lib/accountUsageFile.js'
import {
  ACCOUNT_TURN_RANGES, ACCOUNT_TURNS_MAX, ACCOUNT_USAGE_CHOICE_FILE, ACCOUNT_USAGE_FILE, ACCOUNT_USAGE_FILE_VERSION, type AccountUsageDay,
} from '../lib/dialUsageContract.js'
import { errorKind } from '../lib/log.js'
import { atomicWriteFileAsync } from '../lib/secureState.js'
import { reportFailure } from './reportFailure.js'

const SEND_EVERY_MS = 6 * 3_600_000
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
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
const hashOf = (day: AccountUsageDay): string => createHash('sha256').update(JSON.stringify(day)).digest('hex').slice(0, 12)

export function createAccountUsage(deps: AccountUsageDeps) {
  const now = deps.now ?? Date.now, random = deps.random ?? Math.random
  const remove = deps.remove ?? ((path: string) => rmSync(path, { force: true }))
  const file = join(deps.dataDir, ACCOUNT_USAGE_FILE), choiceFile = join(deps.dataDir, ACCOUNT_USAGE_CHOICE_FILE)
  // `revision`: the choice counted under now, null while nothing is. `going`: what the choice file says of it.
  let revision: number | null = null, going: Going | null = null
  // Before when the start day is not asked for again once that was refused, and before when nothing is sent after a failure.
  let askAt = 0, retryAt = 0
  let running: Promise<void> | null = null, stopped = false, leftover = false
  // Several days were refused together: they go one at a time, so the wrong one takes no other with it.
  let single = false

  /** Off means gone. The choice goes first, so the devices see it gone at their next write and put nothing back. */
  function off(): void {
    revision = null; going = null
    clear()
  }

  function clear(): void {
    try {
      remove(choiceFile); remove(file)
      leftover = false
    } catch (error) {
      // Its kind, never the message, which names the path. Said once; the next tick tries again.
      if (!leftover) deps.log(`account usage · not removed · ${errorKind(error)}`)
      leftover = true
    }
  }

  async function save(next: Going): Promise<void> {
    try {
      await atomicWriteFileAsync(choiceFile, `${JSON.stringify({ version: 1, ...next })}\n`, 'cache')
      // The choice changed while it was being written: it is back on disk after its deletion.
      if (revision !== next.sending.revision) return clear()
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

  /** The days counted from this start day that changed since they were last sent, as many as one send holds; null while the file cannot be read. */
  function due(from: Going): { days: AccountUsageDay[]; hashes: Record<string, string>; more: boolean } | null {
    const accounts = readAccounts(file, now(), deps.system)
    if (accounts === 'unreadable') return null
    const account = typeof accounts === 'object' ? accounts[deps.machineId] : undefined
    // Another start day: what an earlier choice left here.
    const kept = account?.startDay === from.startDay ? account.days : {}
    const days: AccountUsageDay[] = [], hashes: Record<string, string> = {}
    let bytes = 1024
    for (const name of Object.keys(kept).sort()) {
      const day = { ...kept[name], turns: rangeOf(kept[name].turns) }, hash = hashOf(day)
      if (from.sending.sent[name] === hash) { hashes[name] = hash; continue }
      bytes += Buffer.byteLength(JSON.stringify(day)) + 1
      if (days.length && (single || bytes > MAX_BODY_BYTES)) return { days, hashes, more: true }
      days.push(day); hashes[name] = hash
    }
    return { days, hashes, more: false }
  }

  async function send(): Promise<void> {
    const asked = revision!, from = going
    const waiting = from ? due(from) : { days: [], hashes: {}, more: false }
    if (!waiting) return
    const sending = { revision: asked, at: waiting.more ? now() : now() + SEND_EVERY_MS, sent: waiting.hashes }
    // A start day still to come is asked for again: a wrong one would hold everything back.
    if (from && !waiting.days.length && from.startDay <= dayOf(now())) return save({ ...from, sending })
    let answer: Awaited<ReturnType<AccountUsageDeps['request']>>
    try {
      answer = await deps.request('POST', '/api/product-usage/days', { schemaVersion: 1, revision: asked, machineId: deps.machineId, days: waiting.days })
    } catch { answer = { status: 0, body: {} } }
    // Sharing went off, or this gateway stopped, while it was on its way.
    if (stopped || revision !== asked) return
    const result = answer.body?.data as { accepted?: unknown; from?: unknown; taken?: unknown; reason?: unknown; enabled?: unknown } | undefined
    if (answer.status === 200 && result?.accepted === true && isDay(result.from)) {
      const startDay = result.from
      if (!waiting.more) single = false
      if (from?.startDay === startDay) {
        // Today, when the backend did not take it: on a clock that is ahead its day is still to come there.
        const taken = Array.isArray(result.taken) ? result.taken : []
        for (const { day } of waiting.days) if (day >= dayOf(now()) && !taken.includes(day)) delete sending.sent[day]
        return save({ ...from, sending })
      }
      await save({ machineId: deps.machineId, startDay, sending: { revision: asked, at: now() + Math.floor(random() * SEND_EVERY_MS), sent: {} } })
      dropOthers(startDay)
      return
    }
    if (answer.status === 200 && result?.accepted === false) {
      const changed = result.reason === 'CHOICE_CHANGED'
      // Still on, saved again since: what waits stays for the start day the next question brings.
      if (changed && result.enabled === true && from) { revision = null; going = null } else off()
      // Asked again under the same choice, it waits: a backend that always refuses is not asked at every tick.
      const wait = now() + Math.floor(random() * RETRY_WITHIN_MS)
      if (from) retryAt = wait
      else askAt = wait
      if (changed) deps.choiceStale()
      return
    }
    failed(answer)
    if (answer.status !== 400 && answer.status !== 413) return
    // Refused for what it says: the same again would be too.
    if (waiting.days.length > 1) single = true
    else if (from) await save({ ...from, sending })
    else retryAt = now() + SEND_EVERY_MS
  }

  /** What this account counted from another start day goes: off and on again since. The choice already says the new one. */
  function dropOthers(startDay: string): void {
    const accounts = readAccounts(file, now(), deps.system)
    const left = typeof accounts === 'object' ? accounts[deps.machineId] : undefined
    if (!left || left.startDay === startDay) return
    try { remove(file) } catch (error) { deps.log(`account usage · not removed · ${errorKind(error)}`) }
  }

  /** One send at a time: a tick during one ends with it. */
  function tick(): Promise<void> {
    return running ??= next().finally(() => { running = null })
  }

  async function next(): Promise<void> {
    if (stopped) return
    if (leftover) clear()
    const at = now()
    if (revision === null || at < retryAt && retryAt - at <= SEND_EVERY_MS) return
    const due = going ? going.sending.at : askAt
    // Further off than a send ever is: the clock was wrong when it was set.
    if (at < due && due - at <= SEND_EVERY_MS) return
    try { await send() } catch (error) { deps.log(`account usage · failed · ${errorKind(error)}`) }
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
      // None: what waits was counted under a choice that is gone, its own deletion refused or cut short.
      if (!saved) clear()
      const same = saved?.machineId === deps.machineId && saved.sending?.revision === value.revision
      revision = value.revision
      going = same ? { ...saved, sending: saved.sending! } : null
      single = false
      if (same) return
      retryAt = 0
      // One person's change, a choice saved anew or another account signed in, is asked about at once: until then the devices count
      // under the old one. Whether what waits stays is the answer's start day to say. A computer with no start day asks at the next
      // tick, whose own moment is random (productUsage.ts): what a new customer does before the answer is not counted.
      if (!saved) return
      askAt = 0
      void tick()
    },
    /** Removes the days past their fourteen from a file nobody writes, signed in or not: the devices do it only as they write. Never
     *  at a start, when the devices may hold counts they have not written yet. */
    async tidy(): Promise<void> {
      const written = (): number => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Infinity
      try {
        const at = written()
        if (now() - at < UNWRITTEN_MS) return
        const accounts = readAccounts(file, now(), deps.system)
        if (accounts === 'dropped') return remove(file)
        if (typeof accounts !== 'object') return
        const text = `${JSON.stringify({ version: ACCOUNT_USAGE_FILE_VERSION, accounts })}\n`
        if (text !== await readFile(file, 'utf8') && written() === at) await atomicWriteFileAsync(file, text, 'cache')
      } catch (error) { deps.log(`account usage · not tidied · ${errorKind(error)}`) }
    },
    stop(): void { stopped = true },
  }
}
