/**
 * How this computer's agents stand, from Listen to the devices' process, each in a process of its own: `states.json` in Chief's
 * folder. Listen writes it whenever a row is another; the devices' process gives it to the person's other computers (words.ts).
 */
import { statSync } from 'node:fs'
import { uptime } from 'node:os'
import { join } from 'node:path'
import type { AccountThere } from '../listen/accounts.js'
import type { States } from '../listen/own/states.js'
import { errorKind } from '../../lib/log.js'
import { watchReplaced } from '../../lib/replacedFile.js'
import { atomicWriteJson, jsonObject, probeState } from '../../lib/secureState.js'
import type { Log } from '../types.js'
import type { AgentRow } from './words.js'

const FILE = 'states.json'
/** From one write to the next, for the rows of many agents at work; and after the file is another, for the reader. */
const NEXT_MS = 250
const SOON_MS = 50
/** After a write that failed, and until an agent that was deleted is told of again. */
const AGAIN_MS = 5_000
/** How long the rows of before serve while the file is broken or gone, and after Listen ended, which begins again at once as a rule:
 *  told that every agent is gone, Chief on another computer would ask again what it had asked. */
const GONE_MS = 60_000
/** The agents deleted last that are still told of: far fewer than words.ts keeps, so that none is told of twice there. */
const PURGED_MOST = 200

/** [purged]: the agents that were deleted, the last one last. Their words are gone from this computer. [accounts]: the person's that it is
 *  signed in to. [isOver]: Listen ended, and nobody tells of a change. */
interface Saved { rows: AgentRow[]; purged: string[]; accounts: AccountThere[]; isOver?: true }

/** Null: there is none, or none that is whole. */
function savedIn(folder: string): Saved | null {
  const read = probeState(join(folder, FILE), jsonObject)
  if (read.state !== 'ok') return null
  const { rows, purged, accounts, isOver } = read.value
  if (!Array.isArray(rows) || !Array.isArray(purged)) return null
  return { rows: rows.filter((row) => typeof (row as Partial<AgentRow> | null)?.id === 'string') as AgentRow[], purged: purged.filter((id) => typeof id === 'string'), accounts: Array.isArray(accounts) ? accounts as AccountThere[] : [], ...(isOver === true && { isOver }) }
}

/** Listen's half: keeps the file as [states] is. Until all there are have been looked at the file stays as it was, and as this ends
 *  it says so. */
export function keepStates(states: Pick<States, 'rows' | 'accounts' | 'follow' | 'met'>, { folder, log }: { folder: string; log: Log }): { close(): void } {
  let purged = savedIn(folder)?.purged ?? [], written: string | undefined, writtenAt = -Infinity, timer: NodeJS.Timeout | undefined, isMet = false, isOver = false, hasFailed = false
  const write = (): void => {
    clearTimeout(timer)
    timer = undefined
    if (!(isMet || isOver)) return
    // One that ends before it has looked at them knows no more than the one before it.
    const now: Saved = { rows: isMet ? states.rows() : savedIn(folder)?.rows ?? [], purged, accounts: states.accounts(), ...(isOver && { isOver }) }, text = JSON.stringify(now)
    if (text === written) return
    writtenAt = performance.now()
    try {
      atomicWriteJson(join(folder, FILE), now, 'cache')
      written = text
      hasFailed = false
    } catch (error) {
      if (!hasFailed) log(`[chief] listen: how the agents stand was not written, and is tried again · ${errorKind(error)}`)
      hasFailed = true
      if (!isOver) timer = setTimeout(write, AGAIN_MS)
    }
  }
  const stop = states.follow((news) => {
    if (!('purged' in news)) { timer ??= setTimeout(write, Math.max(0, writtenAt + NEXT_MS - performance.now())); return }
    purged = [...purged.filter((id) => id !== news.purged), news.purged].slice(-PURGED_MOST)
    // At once: were this to end before it is written, nobody else would hear of it.
    write()
  })
  void states.met().then(() => { isMet = true; if (!isOver) write() })
  return { close() { isOver = true; stop(); write(); clearTimeout(timer) } }
}

export interface StatesFile { rows(): AgentRow[]; accounts(): AccountThere[]; close(): void }

/** The devices' half. [changed]: the rows or the accounts are others. [purged]: an agent was deleted, told once each and again until it is taken. */
export function openStatesFile({ folder, changed, purged, gone = GONE_MS }: { folder: string; changed(): void; purged(agent: string): Promise<void>; gone?: number }): StatesFile {
  let rows: AgentRow[] = [], accounts: AccountThere[] = [], missing: NodeJS.Timeout | undefined, again: NodeJS.Timeout | undefined
  let isOver = false, hasNone = false
  const told = new Set<string>()
  const set = (next: AgentRow[], its = accounts): void => {
    if (JSON.stringify([next, its]) === JSON.stringify([rows, accounts])) return
    rows = next
    accounts = its
    changed()
  }
  const look = (): void => {
    const now = savedIn(folder)
    if (!now || now.isOver || isOfBefore()) missing ??= setTimeout(() => { hasNone = true; set([]) }, gone)
    else { clearTimeout(missing); missing = undefined; hasNone = false }
    if (!now) return
    for (const id of now.purged) if (!told.has(id)) {
      told.add(id)
      purged(id).catch(() => {
        told.delete(id)
        if (!isOver) again ??= setTimeout(() => { again = undefined; look() }, AGAIN_MS)
      })
    }
    set(hasNone ? [] : now.rows, now.accounts)
  }
  /** Written before this computer started: Listen had no time to say that it ended. */
  const isOfBefore = (): boolean => { try { return statSync(join(folder, FILE)).mtimeMs < Date.now() - uptime() * 1_000 } catch { return true } }
  const stop = watchReplaced(join(folder, FILE), SOON_MS, look)
  look()
  return { rows: () => rows, accounts: () => accounts, close() { isOver = true; stop(); clearTimeout(missing); clearTimeout(again) } }
}
