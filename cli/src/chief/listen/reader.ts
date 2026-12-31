/**
 * Listen: every agent of the person's, on every computer of theirs, read and written down (devices/harness-pro/docs/
 * chief.md). No model is involved. This computer's are read from their own conversations as they are written (own/own.ts) and
 * stand as its daemon tells (own/states.ts); another's come from its own Listen, which gives them to the person's computers
 * alone (others.ts). A guest's agents are never here.
 */
import { join } from 'node:path'
import { openDaemon, whereFor, type Where } from '../../agentClient/daemon.js'
import { Ledger, ledgerPath } from '../../agentClient/ledger.js'
import { errorKind } from '../../lib/log.js'
import { atomicWriteFile, jsonObject, readState } from '../../lib/secureState.js'
import type { Hands } from '../brain/moment.js'
import { keepStates } from '../shared/statesFile.js'
import type { ChiefAgent, ChiefChange, OpenReader, Presence, Reader } from '../types.js'
import { accountsOf } from './accounts.js'
import { Agents } from './agents.js'
import { watchDesk } from './desk.js'
import { isFileName, Kept, KEPT_DAYS } from './kept.js'
import { openOthers } from './others.js'
import { harnessAgents, type HarnessAgents } from './own/harness.js'
import { openOutside } from './own/outside.js'
import { openOwn, type OwnOptions, type OwnParts } from './own/own.js'
import { isOutsideId } from '../shared/outsideFile.js'
import { openStates, STATES_PACE, type StatesOptions, type StatesPace } from './own/states.js'
import { openStores } from './own/stores.js'
import { openPresence, type Seen } from './presence.js'
import { leftAlone, remainsIn, watchRoster, watchStopped } from './roster.js'
import { search } from './search.js'

/** How soon what is known is written after news of an agent, and after anything else: with a dozen agents at work it was
 *  written every two seconds, 3 GB a day. What was written of messages meanwhile is in their files. */
const SAVE_MS = 1_000
const SAVE_LATER_MS = 15_000
/** How long a reader of one agent waits for what it is writing now. */
const FRESH_MS = 1_500
/** Chief starts with what it has when this computer cannot be read by then. */
const FIRST_READ_MS = 20_000
const DAY_MS = 86_400_000

export interface ReaderDeps extends Pick<OwnOptions, 'stores'>, Pick<StatesOptions, 'open' | 'roster' | 'remains' | 'leftAlone' | 'gone' | 'starterOf'> {
  where: Pick<Where, 'dataDir' | 'machineId'>
  source: HarnessAgents
  /** Not in a Listen that runs alone: nobody here would hear of them. */
  others: typeof openOthers
  now(): number
  pace?: StatesPace
  parts?: OwnParts
  /** The keyboard and mouse of the computer with the Pro. */
  desk?: typeof watchDesk
}

function realDeps(): ReaderDeps {
  const where = whereFor(undefined), { dataDir, machineId } = where, ledger = new Ledger(ledgerPath(dataDir))
  return {
    where,
    open: (asked) => openDaemon(where, machineId, undefined, asked),
    source: harnessAgents(dataDir),
    stores: openStores,
    roster: (changed) => watchRoster(dataDir, changed),
    remains: (after) => remainsIn(dataDir, after),
    leftAlone: (agent) => leftAlone(dataDir, agent),
    gone: (heard) => watchStopped(dataDir, heard),
    starterOf: (agentId) => ledger.parentOf({ machineId, agentId })?.by.name || undefined,
    others: openOthers,
    now: Date.now,
    pace: STATES_PACE,
    desk: watchDesk,
  }
}

/** `state.json`. `person`: whether they are there, for Listen alone. The rest is for whoever looks at Chief (watch/watcher.ts), and to
 *  know this computer's agents by until its daemon answers. */
interface Saved { agents?: unknown; person?: Seen }

export async function createReader({ folder, log, past, forgotten, wrote, readsApps, isAlone }: Parameters<OpenReader>[0], deps: ReaderDeps): Promise<Reader> {
  const { machineId, dataDir } = deps.where, { now } = deps, kept = new Kept(folder), stateFile = join(folder, 'state.json')
  const before = readState(stateFile, 'cache', jsonObject), saved: Saved = before.state === 'ok' ? before.value : {}
  const followers = new Set<(change: ChiefChange) => void>(), watchers = new Set<(presence: Presence) => void>()
  const atDesk = new Set<() => void>(), withHands = new Set<(one: Hands) => void>()
  const tell = <T>(told: ReadonlySet<(news: T) => void>, news: T): void => {
    for (const one of [...told]) try { one(news) } catch (error) { log(`[chief] listen: a change was not taken · ${errorKind(error)}`) }
  }
  const person = openPresence((presence) => { moved(true); tell(watchers, presence) }, saved.person, now, () => tell(atDesk, undefined))
  let isClosed = false, saving: NodeJS.Timeout | undefined, saveAt = Infinity, written = '', isMet = false

  const changed = (change: ChiefChange): void => {
    moved(change.agent.state !== 'working' || !change.messages.length)
    tell(followers, change)
  }
  const tookBack = (was: string): void => person.tookBack(Date.parse(was) || 0, wroteAt())
  const machine = { id: machineId, name: 'This computer' }, here = new Agents(machine, { kept, changed, tookBack })
  const named = (): void => { const name = others?.name(); if (name && name !== machine.name) here.rename(name) }
  const others = isAlone ? undefined : deps.others({ folder, log, tookBack, moved: () => { named(); moved() } })
  named()
  const agents = (): ChiefAgent[] => [...here.list(), ...others?.agents() ?? []]
  const agentOf = (id: string): ChiefAgent | undefined => here.get(id) ?? others?.agents().find((agent) => agent.id === id)
  const machines = (): ReturnType<Reader['machines']> => [{ ...machine, reachable: isMet }, ...others?.machines() ?? []]
  const save = (): void => {
    clearTimeout(saving)
    saveAt = Infinity
    const state = JSON.stringify({ machines: machines(), agents: agents(), person: person.known() })
    if (state === written) return
    try { atomicWriteFile(stateFile, state, 'cache'); written = state } catch (error) { log(`[chief] listen: state.json was not written · ${errorKind(error)}`) }
  }
  /** When they last wrote to an agent, wherever it is. */
  const wroteAt = (): number => Math.max(0, ...agents().map(({ personAt }) => Date.parse(personAt) || 0))
  const moved = (isNews = false): void => {
    if (isClosed) return
    person.wrote(wroteAt())
    const ms = performance.now(), at = ms + (isNews ? SAVE_MS : SAVE_LATER_MS)
    if (at >= saveAt) return
    clearTimeout(saving)
    saveAt = at
    saving = setTimeout(save, at - ms)
  }
  const unwatch = isAlone ? undefined : deps.desk?.({ touched: person.touched, hands: (one) => tell(withHands, one), untold: person.untold, log }, { folder })

  // Those in other apps stand in a file of the devices' process, which has none before the person was told that they are read.
  const outside = openOutside({ folder, harness: deps.source, log })
  // What each of them says is told once it is kept, so its file and what is known of it here are of one moment.
  const own = openOwn({ folder, data: dataDir, machine: machineId, source: outside.source, stores: deps.stores, log, now, forgotten }, deps.parts)
  const month = new Date(now() - KEPT_DAYS * DAY_MS).toISOString()
  // One that nothing is kept of for so long is known again once it does something.
  for (const agent of (Array.isArray(saved.agents) ? saved.agents : []) as ChiefAgent[]) if (agent?.machine === machineId && isFileName(String(agent.id)) && agent.at > month) here.resume(agent)
  own.follow(({ agent, messages, tookBack: numbers = [] }) => {
    if (!messages.length && !numbers.length) return
    here.words(agent, messages, numbers)
    wrote()
  })
  const states = outside.states(openStates({
    open: deps.open, own, roster: deps.roster, remains: deps.remains, leftAlone: deps.leftAlone, gone: deps.gone, stood: (id) => here.get(id)?.state, starterOf: deps.starterOf, ownFolder: folder, log, now, ...(deps.pace && { pace: deps.pace }),
  }), own)
  states.follow((news) => {
    if ('row' in news) here.row(news.row)
    else if ('purged' in news) here.gone(news.purged)
  })
  const file = keepStates(states, { folder, log })
  const unfollow = others?.follow(changed)

  let late: NodeJS.Timeout | undefined
  const met = states.met().then(() => { if (isClosed) return; isMet = true; here.met() })
  await Promise.race([met, new Promise<void>((done) => { late = setTimeout(done, FIRST_READ_MS) })])
  clearTimeout(late)
  save()

  /** What is being read of an agent as they ask about it. */
  const asking = new Map<string, Promise<void>>()

  return {
    readsOutside: true,
    readOutside: () => readsApps?.(),
    agents,
    agent: agentOf,
    runs: async (id) => (here.get(id) ? await states.runs(id) : others?.runs(id) ?? null),
    async read(id, options) {
      const agent = agentOf(id)
      if (!agent) return []
      if (asking.has(id)) await Promise.race([asking.get(id), new Promise<void>((done) => { setTimeout(done, FRESH_MS).unref() })])
      if (agent.machine === machineId && agent.state === 'working' && options?.before === undefined) await Promise.race([own.stands(id, 'work'), new Promise<void>((done) => { setTimeout(done, FRESH_MS).unref() })])
      return kept.read(agent.machine, id, options)
    },
    search: (words, options) => search(kept, words, { ...options, agentOf: (machine, id) => { const agent = agentOf(id); return agent?.machine === machine ? agent : undefined } }),
    follow(told) { followers.add(told); return () => { followers.delete(told) } },
    machines,
    accounts: () => accountsOf([{ machine: machine.name, accounts: states.accounts() }, ...others?.accounts() ?? []], now()),
    past,
    asksAbout(ids) {
      for (const id of ids) if (isOutsideId(id) && !asking.has(id)) asking.set(id, own.ask(id).finally(() => asking.delete(id)))
    },
    presence: person.now,
    followPresence(told) { watchers.add(told); return () => { watchers.delete(told) } },
    followDesk(touched) { atDesk.add(touched); return () => { atDesk.delete(touched) } },
    followHands(did) { withHands.add(did); return () => { withHands.delete(did) } },
    line(line) {
      // A note for one agent is no talk with Chief.
      if (('touch' in line && (line.touch === 'next' || (line.touch === 'talk' && !('to' in line)))) || 'speaks' in line) own.talks(true)
      else if ('over' in line) own.talks(false)
      if ('words' in line) others?.line(line)
      else if ('locked' in line) person.locked(line.locked)
      // `speaking` tells of the microphone, which opens by itself after whatever Chief says: no sign of them.
      else if ('seen' in line || 'touch' in line || 'perhaps' in line || ('heard' in line && line.heard.text)) person.seen()
    },
    async close() {
      if (isClosed) return
      save()
      unwatch?.()
      person.close()
      isClosed = true
      unfollow?.()
      others?.close()
      // Before what it tells of ends: nobody would say that a state is another from here on.
      file.close()
      states.close()
      await own.close()
      outside.close()
      followers.clear()
      watchers.clear()
      atDesk.clear()
    },
  }
}

export const openReader: OpenReader = (options) => createReader(options, realDeps())
