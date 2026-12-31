/** Listen reads the devices process's committed files, never another computer's daemon.
 *  The stream says which files to look at. A duplicate line or a restart repeats no words. */
import { errorKind } from '../../lib/log.js'
import { openOthersFile, type OtherComputer } from '../shared/othersFile.js'
import { FILES_MOST } from '../shared/words.js'
import type { ChiefAgent, ChiefChange, ChiefLine, Log, Reader } from '../types.js'
import type { AccountThere } from './accounts.js'
import { Agents } from './agents.js'
import { Kept } from './kept.js'

type News = Extract<ChiefLine, { words: string }>
export interface Others {
  name(): string | undefined
  agents(): ChiefAgent[]
  machines(): ReturnType<Reader['machines']>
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
  // A peer can briefly have no rows during a restart. Its files still hold the last words we delivered.
  const missing = new Map<string, Map<string, number>>()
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
      missing.delete(id)
      for (const agent of agents.list()) agents.gone(agent.id)
    }
    for (const peer of peers) {
      if (peer.isOld) continue
      const { id, rows } = peer
      let agents = byMachine.get(id)
      if (!agents) byMachine.set(id, agents = new Agents({ id, name: peer.name }, { kept, changed, tookBack }))
      agents.rename(peer.name)
      const ids = new Set(rows.map((row) => row.id))
      let gone = missing.get(id)
      for (const agent of agents.list()) if (!ids.has(agent.id)) {
        if (!gone) missing.set(id, gone = new Map())
        gone.set(agent.id, agent.last)
        if (gone.size > FILES_MOST) gone.delete(gone.keys().next().value!)
        agents.gone(agent.id)
      }
      // Only a new stream or an older sender lacks a list of the files written by this page.
      const written = news?.words === id && news.agents ? new Set(news.agents) : undefined
      const tops = !news || (news.words === id && !written) ? kept.newest(id, (_, error) => log(`[chief] listen: a peer's words could not be read · ${errorKind(error)}`)) : undefined
      // On opening, a peer's rows can still be on their way. Its committed history is already known.
      if (!news && tops?.size) {
        gone = new Map([...tops].slice(-FILES_MOST).map(([agent, { n }]) => [agent, n]))
        missing.set(id, gone)
      }
      for (const row of rows) {
        const agent = agents.get(row.id), last = tops?.get(row.id)?.n
        const after = agent?.last ?? gone?.get(row.id) ?? 0
        // The first row can arrive after its words, even on a different page.
        if (written?.has(row.id) || (news && !agent && !tops) || (last !== undefined && last > after)) {
          try {
            const messages = kept.read(id, row.id, { after, limit: 16_384 })
            if (messages.length) agents.words(row.id, messages, news?.tookBack)
          } catch (error) { log(`[chief] listen: a peer's words could not be read · ${errorKind(error)}`) }
        }
        gone?.delete(row.id)
        agents.row(row)
      }
    }
    if (news && (was !== name || JSON.stringify(before) !== JSON.stringify(peers))) moved()
  }
  refresh()
  return {
    name: () => name,
    agents: () => [...byMachine.values()].flatMap((agents) => agents.list()),
    machines: () => peers.map((peer) => ({ id: peer.id, name: peer.name, reachable: reachable(peer), ...(peer.isOld && { isOld: true as const }) })),
    accounts: () => peers.filter(({ isOld }) => !isOld).map(({ name, accounts }) => ({ machine: name, accounts: accounts ?? [] })),
    runs(id) {
      const peer = peers.find((one) => byMachine.get(one.id)?.get(id))
      return peer && reachable(peer) ? byMachine.get(peer.id)!.runs(id) : null
    },
    line: refresh,
    follow(tell) { followers.add(tell); return () => { followers.delete(tell) } },
    close() { closed = true; followers.clear() },
  }
}
