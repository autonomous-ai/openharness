/** Listen reads the devices process's committed files, never another computer's daemon.
 *  The stream says which files to look at. A duplicate line or a restart repeats no words. */
import { errorKind } from '../../lib/log.js'
import { openOthersFile, type OtherComputer } from '../shared/othersFile.js'
import type { ChiefAgent, ChiefChange, ChiefLine, Log } from '../types.js'
import type { AccountThere } from './accounts.js'
import { Agents } from './agents.js'
import { Kept } from './kept.js'

type News = Extract<ChiefLine, { words: string }>
export interface Others {
  name(): string | undefined
  agents(): ChiefAgent[]
  machines(): Array<{ id: string; name: string; reachable: boolean; isOld: boolean }>
  accounts(): Array<{ machine: string; accounts: AccountThere[] }>
  runs(id: string): number | null
  follow(changed: (change: ChiefChange) => void): () => void
  line(line: News): void
  close(): void
}

const reachable = (peer: OtherComputer): boolean => peer.isOn && peer.isHeard && !peer.isOld

export function openOthers({ folder, log, tookBack, moved }: {
  folder: string; log: Log; tookBack(was: string): void; moved(): void
}): Others {
  const file = openOthersFile({ folder, log }), kept = new Kept(folder)
  const followers = new Set<(change: ChiefChange) => void>(), byMachine = new Map<string, Agents>()
  let peers: OtherComputer[] = [], name: string | undefined, closed = false
  const changed = (change: ChiefChange): void => { for (const tell of followers) tell(change) }

  const refresh = (news?: News): void => {
    if (closed) return
    const before = peers, was = name
    peers = file.computers()
    name = file.name()
    const present = new Set(peers.filter((peer) => !peer.isOld).map(({ id }) => id))
    for (const [id, agents] of byMachine) if (!present.has(id)) {
      byMachine.delete(id)
      for (const agent of agents.list()) agents.gone(agent.id)
    }
    for (const peer of peers) {
      if (peer.isOld) continue
      const { id, rows } = peer
      let agents = byMachine.get(id)
      if (!agents) byMachine.set(id, agents = new Agents({ id, name: peer.name }, { kept, changed, tookBack }))
      agents.rename(peer.name)
      const ids = new Set(rows.map((row) => row.id))
      for (const agent of agents.list()) if (!ids.has(agent.id)) agents.gone(agent.id)
      // A row may arrive after the words. Only the changed computer needs its files checked.
      const tops = news?.words === id ? kept.newest(id, (_, error) => log(`[chief] listen: a peer's words could not be read · ${errorKind(error)}`)) : undefined
      for (const row of rows) {
        const agent = agents.get(row.id), last = tops?.get(row.id)?.n
        if (last !== undefined && last > (agent?.last ?? 0)) {
          const messages = kept.read(id, row.id, { after: agent?.last ?? 0, limit: 16_384 })
          agents.words(row.id, messages, news?.tookBack)
        }
        agents.row(row)
      }
    }
    if (news && (was !== name || JSON.stringify(before) !== JSON.stringify(peers))) moved()
  }
  refresh()
  return {
    name: () => name,
    agents: () => [...byMachine.values()].flatMap((agents) => agents.list()),
    machines: () => peers.map((peer) => ({ id: peer.id, name: peer.name, reachable: reachable(peer), isOld: peer.isOld })),
    accounts: () => peers.filter(({ isOld }) => !isOld).map(({ name, accounts }) => ({ machine: name, accounts: accounts ?? [] })),
    runs(id) {
      const peer = peers.find((one) => one.rows.some((row) => row.id === id))
      return peer && reachable(peer) ? peer.rows.find((row) => row.id === id)?.background?.count ?? 0 : null
    },
    line: refresh,
    follow(tell) { followers.add(tell); return () => { followers.delete(tell) } },
    close() { closed = true; followers.clear() },
  }
}
