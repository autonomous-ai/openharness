/** The devices side of Listen. A local change wakes the existing Words exchange, and each
 *  peer's file is published only once its messages are on disk. */
import { existsSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFile } from '../lib/secureState.js'
import { keepOthers, openOthersFile, type OtherComputer } from '../chief/shared/othersFile.js'
import { openStatesFile, type StatesFile } from '../chief/shared/statesFile.js'
import { Words, type WordsDeps } from '../chief/shared/words.js'
import { errorKind } from '../lib/log.js'
import type { ChiefSharingDeps } from './devicesChief.js'

type Deps = Omit<WordsDeps, 'states' | 'accounts' | 'changed'> & Pick<ChiefSharingDeps, 'machines' | 'tell' | 'dataDir'>

export function openChiefListen(deps: Deps) {
  let states: StatesFile | undefined
  let written = ''
  /** A computer that is off can only be known by its last committed roster. */
  let before = new Map<string, OtherComputer>()
  let previous = new Map<string, string>()
  const publish = (machine?: string, tookBack?: number[], agents?: string[]): void => {
    const folder = deps.folder()
    if (!folder || !words.isOn) return
    const name = deps.machines.find(deps.self())?.name ?? 'This computer'
    const computers = words.machines().map((peer) => {
      if (words.hasTold(peer.id)) before.delete(peer.id)
      const saved = before.get(peer.id)
      return {
        ...peer, name: deps.machines.find(peer.id)?.name ?? 'Another computer',
        rows: saved?.rows ?? words.states(peer.id), accounts: saved?.accounts ?? words.accounts(peer.id),
      }
    })
    const next = JSON.stringify({ name, computers })
    const rows = new Map(computers.map((peer) => [peer.id, JSON.stringify(peer)]))
    if (next !== written || !existsSync(join(folder, 'others.json'))) {
      keepOthers(folder, computers, name)
      written = next
    }
    // A removed peer has no more messages to trigger a read. Its last id still tells Listen to drop it.
    const changed = new Set([...previous.keys(), ...rows.keys()])
    if (machine) changed.add(machine)
    for (const id of changed) {
      if (id === machine) deps.tell({ words: id, ...(tookBack && { tookBack }), ...(agents && { agents }) })
      else if (previous.get(id) !== rows.get(id)) deps.tell({ words: id })
    }
    previous = rows
  }
  const words = new Words({
    ...deps,
    // The master needs only a wake-up time, never an account, a conversation or a Pro's identity.
    saved: (last) => {
      if (!Number.isFinite(last)) return
      const file = join(deps.dataDir, 'chief-listen'), time = new Date(last)
      atomicWriteFile(file, '', 'cache')
      utimesSync(file, time, time)
    },
    states: () => states?.rows() ?? [],
    accounts: () => states?.accounts() ?? [],
    changed: publish, reach: publish,
    desk: (deskAt) => { deps.tell({ deskAt }) },
    turned: (isOn, alone) => {
      states?.close()
      states = undefined
      written = ''
      previous.clear()
      const folder = deps.folder()
      if (isOn && folder) {
        before = new Map(openOthersFile({ folder, log: deps.log }).computers().map((peer) => [peer.id, peer]))
        states = openStatesFile({
          folder, changed: () => words.wrote('states'),
          purged: (agent) => words.forgot(deps.self(), agent),
        })
        try { publish() } catch (error) { deps.log(`[chief] listen: the other computers could not be written · ${errorKind(error)}`) }
      }
      deps.turned(isOn, alone)
    },
  })
  return { words, publish, forgot() { before.clear(); publish() }, close() { states?.close(); words.stop() } }
}
