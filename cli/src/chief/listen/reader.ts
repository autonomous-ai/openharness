/**
 * Listen: every agent of the person's, on every computer of theirs, read and written down (devices/harness-pro/docs/
 * chief.md). No model is involved. Another account's agents are never here: only the account's own computers are asked,
 * never one shared with it, and a guest's agents on its own are left out (computer.ts `isAnothers`).
 */
import { join } from 'node:path'
import { openDaemon, whereFor, type Where } from '../../agentClient/daemon.js'
import { Ledger, ledgerPath } from '../../agentClient/ledger.js'
import { errorKind } from '../../lib/log.js'
import { daemonFetch } from '../../lib/localTransport.js'
import { atomicWriteFile, jsonObject, readState } from '../../lib/secureState.js'
import type { ChiefAgent, ChiefChange, Log, OpenReader, Presence, Reader } from '../types.js'
import { accountsOf } from './accounts.js'
import { Computer, PACE, type ComputerDeps, type Pace, type Resumed } from './computer.js'
import { isFileName, Kept } from './kept.js'
import { watchDesk } from './desk.js'
import { openPresence, type Seen } from './presence.js'
import { watchRoster, type Roster } from './roster.js'
import { search } from './search.js'
import { Slots } from './slots.js'

const READS_AT_ONCE = 8
/** How often the account's computers are asked for: a new one, a name, one that is on again. */
const LIST_MS = 5 * 60_000
/** And after a computer fell. Most are back in a minute (an update, a blink of the network), and the relay asks for one
 *  only now and then, for up to 5 minutes, unless a list has it on again (lib/remoteRelay.ts OFFLINE_BACKOFF_MAX_MS). */
const LIST_AFTER_FALL_MS = [0, 15_000, 45_000, 120_000]
const PRUNE_MS = 6 * 60 * 60_000
/** How soon what is known is written after news of an agent, and after anything else: with a dozen agents at work it was
 *  written every two seconds, 3 GB a day. What was written of messages meanwhile is in their files. */
const SAVE_MS = 1_000
const SAVE_LATER_MS = 15_000
/** How long a reader of one agent waits for what it is writing now. */
const FRESH_MS = 1_500
/** Chief starts with what it has when this computer cannot be read by then. */
const FIRST_READ_MS = 20_000

/** A computer of the account's own. */
export interface Listed { id: string; name: string; isOn: boolean }

export interface ReaderDeps {
  where: Where
  open: ComputerDeps['open']
  /** Null: the list could not be had. */
  computers(): Promise<Listed[] | null>
  roster(changed: () => void): Roster
  starterOf: ComputerDeps['starterOf']
  now(): number
  pace: Pace
  listMs: number
  listAfterFallMs: readonly number[]
  /** This computer's keyboard and mouse. */
  desk?: typeof watchDesk
}

/** The account's own computers, as the daemon has them: `sharedMachines` beside them are other accounts'. */
export function ownComputers(body: unknown): Listed[] | null {
  const { data, machines } = (body ?? {}) as { data?: { machines?: unknown }; machines?: unknown }
  const rows = data?.machines ?? machines
  if (!Array.isArray(rows)) return null
  return (rows as Array<Record<string, unknown> | null>).flatMap((row) => {
    const id = row?.machineId
    if (typeof id !== 'string' || !isFileName(id) || row?.share || row?.shared === true) return []
    const name = [row?.name, row?.hostname].find((value): value is string => typeof value === 'string' && !!value.trim())
    return [{ id, name: name?.trim() ?? id.slice(0, 8), isOn: row?.status === 'running' }]
  })
}

function realDeps(): ReaderDeps {
  const where = whereFor(undefined), ledger = new Ledger(ledgerPath(where.dataDir))
  return {
    where,
    open: (at, machineId, asked) => openDaemon(at, machineId, undefined, asked),
    computers: async () => {
      const reply = await daemonFetch(where.dataDir, where.port)(`http://127.0.0.1:${where.port}/api/machines`, { signal: AbortSignal.timeout(20_000) })
      return reply.ok ? ownComputers(await reply.json()) : null
    },
    roster: (changed) => watchRoster(where.dataDir, changed),
    starterOf: (machineId, agentId) => ledger.parentOf({ machineId, agentId })?.by.name || undefined,
    now: Date.now,
    pace: PACE,
    listMs: LIST_MS,
    listAfterFallMs: LIST_AFTER_FALL_MS,
    desk: watchDesk,
  }
}

/** `marks`: how far each agent was read, and `person`: whether they are there, for Listen alone. */
interface Saved { machines?: unknown; agents?: unknown; marks?: unknown; person?: Seen }
type Marks = Record<string, Omit<Resumed, 'agent'>>

export async function createReader({ folder, log, past }: Parameters<OpenReader>[0], deps: ReaderDeps): Promise<Reader> {
  const kept = new Kept(folder), reads = new Slots(READS_AT_ONCE), stateFile = join(folder, 'state.json')
  const before = readState(stateFile, 'cache', jsonObject), saved: Saved = before.state === 'ok' ? before.value : {}
  const computers = new Map<string, Computer>(), followers = new Set<(change: ChiefChange) => void>(), watchers = new Set<(presence: Presence) => void>(), atDesk = new Set<() => void>()
  const tell = <T>(told: ReadonlySet<(news: T) => void>, news: T): void => {
    for (const one of [...told]) try { one(news) } catch (error) { log(`[chief] listen: a change was not taken · ${errorKind(error)}`) }
  }
  const person = openPresence((presence) => { moved(true); tell(watchers, presence) }, saved.person, deps.now, () => tell(atDesk, undefined))
  const timers = new Set<NodeJS.Timeout>()
  let afterFall: NodeJS.Timeout[] = []
  let isClosed = false, saving: NodeJS.Timeout | undefined, saveAt = Infinity, written = ''
  /** Which agents a decision waits on: every one until the brain says (`waitsOn`). */
  let waits: (agentId: string) => boolean = () => true

  const agents = (): ChiefAgent[] => [...computers.values()].flatMap((computer) => [...computer.agents.values()].map(({ agent }) => agent))
  const machines = (): ReturnType<Reader['machines']> => [...computers.values()].map(({ id, name, isReachable }) => ({ id, name, reachable: isReachable }))
  const computerOf = (agentId: string): Computer | undefined => [...computers.values()].find((computer) => computer.agents.has(agentId))
  const save = (): void => {
    clearTimeout(saving)
    saveAt = Infinity
    const marks: Marks = Object.fromEntries([...computers.values()].flatMap((computer) => computer.known().map(({ agent, ...read }) => [agent.id, read])))
    const state = JSON.stringify({ machines: machines(), agents: agents(), marks, person: person.known() })
    if (state === written) return
    try { atomicWriteFile(stateFile, state, 'cache'); written = state } catch (error) { log(`[chief] listen: state.json was not written · ${errorKind(error)}`) }
  }
  /** When they last wrote to an agent, wherever it is. */
  const wroteAt = (): number => Math.max(0, ...agents().map(({ personAt }) => Date.parse(personAt) || 0))
  const moved = (isNews = false): void => {
    if (isClosed) return
    person.wrote(wroteAt())
    const now = performance.now(), at = now + (isNews ? SAVE_MS : SAVE_LATER_MS)
    if (at >= saveAt) return
    clearTimeout(saving)
    saveAt = at
    saving = setTimeout(save, at - now)
  }
  const unwatch = deps.desk?.({ touched: person.touched, untold: person.untold, log })

  const fell = (): void => {
    for (const timer of afterFall) clearTimeout(timer)
    afterFall = deps.listAfterFallMs.map((ms) => setTimeout(() => void list(), ms))
  }
  const roster = deps.roster(() => computers.get(deps.where.machineId)?.soon())
  const add = (id: string, name: string): Computer => {
    const computer = new Computer(id, name, {
      where: deps.where, open: deps.open, kept, reads, roster, starterOf: deps.starterOf, ownFolder: folder, log, now: deps.now, pace: deps.pace, moved, fell,
      matters: (agentId) => waits(agentId),
      tookBack: (was) => person.tookBack(Date.parse(was) || 0, wroteAt()),
      changed: (change) => {
        moved(change.agent.state !== 'working' || !change.messages.length)
        tell(followers, change)
      },
    })
    computers.set(id, computer)
    return computer
  }

  const known = new Map<string, Resumed[]>()
  for (const agent of (Array.isArray(saved.agents) ? saved.agents : []) as ChiefAgent[]) {
    if (!agent || !isFileName(String(agent.id)) || !isFileName(String(agent.machine))) continue
    known.set(agent.machine, [...known.get(agent.machine) ?? [], { agent, ...(saved.marks as Marks | undefined)?.[agent.id] }])
  }
  for (const { id, name } of (Array.isArray(saved.machines) ? saved.machines : []) as Array<{ id: string; name: string }>) if (isFileName(String(id))) add(id, String(name)).resume(known.get(id) ?? [])
  for (const computer of computers.values()) computer.settleKept()

  const here = computers.get(deps.where.machineId) ?? add(deps.where.machineId, 'This computer')
  /** The account's computers as they are now: a new one is followed, one that is on again opened once [ready], one it no
   *  longer has let go. */
  const list = async (ready?: Promise<unknown>): Promise<void> => {
    const listed = await deps.computers().catch((error: unknown) => { log(`[chief] listen: the computers were not listed · ${errorKind(error)}`); return null })
    if (!listed || isClosed) return
    for (const { id, name, isOn } of listed) {
      const computer = computers.get(id) ?? add(id, name)
      computer.rename(name)
      if (computer === here) continue
      if (isOn) void Promise.resolve(ready).then(() => computer.start())
      else if (!computer.isReachable) computer.turnedOff()
    }
    // Its files go with their age (kept.ts `prune`).
    const ids = new Set(listed.map(({ id }) => id))
    if (ids.has(here.id)) for (const [id, computer] of computers) if (!ids.has(id)) { computer.close(); computers.delete(id) }
    moved()
  }
  const prune = (): void => { void kept.prune(deps.now()).catch((error: unknown) => log(`[chief] listen: old words were not taken out · ${errorKind(error)}`)) }

  // This computer first: the others' reads take their time over the relay, and nothing waits for them.
  let late: NodeJS.Timeout | undefined
  const first = Promise.race([here.start(), new Promise<void>((done) => { late = setTimeout(done, FIRST_READ_MS) })])
  void list(first)
  await first
  clearTimeout(late)
  timers.add(setInterval(() => void list(), deps.listMs)).add(setInterval(prune, PRUNE_MS))
  prune()
  save()

  return {
    agents,
    agent: (id) => computerOf(id)?.agents.get(id)?.agent,
    runs: async (id) => await computerOf(id)?.runs(id) ?? null,
    async read(id, options) {
      const computer = computerOf(id)
      if (!computer) return []
      if (options?.before === undefined) await Promise.race([computer.refresh(id), new Promise<void>((done) => { setTimeout(done, FRESH_MS).unref() })])
      return kept.read(computer.id, id, options)
    },
    search: (words, options) => search(kept, words, { ...options, agentOf: (machine, id) => computers.get(machine)?.agents.get(id)?.agent }),
    follow(changed) { followers.add(changed); return () => { followers.delete(changed) } },
    machines,
    accounts: () => accountsOf([here, ...[...computers.values()].filter((computer) => computer !== here)].map(({ name, accounts }) => ({ machine: name, accounts })), deps.now()),
    past,
    presence: person.now,
    followPresence(changed) { watchers.add(changed); return () => { watchers.delete(changed) } },
    followDesk(touched) { atDesk.add(touched); return () => { atDesk.delete(touched) } },
    waitsOn(has) { waits = has },
    line(line) {
      if ('locked' in line) person.locked(line.locked)
      // `speaking` tells of the microphone, which opens by itself after whatever Chief says: no sign of them.
      else if ('seen' in line || 'touch' in line || 'perhaps' in line || ('heard' in line && line.heard.text)) person.seen()
    },
    async close() {
      if (isClosed) return
      save()
      unwatch?.()
      person.close()
      isClosed = true
      for (const timer of [...timers, ...afterFall]) clearTimeout(timer)
      roster.close()
      for (const computer of computers.values()) computer.close()
      followers.clear()
      watchers.clear()
      atDesk.clear()
    },
  }
}

export const openReader: OpenReader = (options) => createReader(options, realDeps())
