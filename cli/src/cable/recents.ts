import { dialText } from './dialText.js'
import { pagesOf } from './hosts/select.js'
import type { HostAgent } from './hosts/types.js'

/** The agents the log remembers: past them the one talked to longest ago goes. */
export const TALKED_MAX = 64
/** The items a `recents` frame carries: the Pro's `POD_TALKED_MAX` (#5122 reverses #5088's 5). With the wire's
 *  bounds on each item, 10 items keep the frame under the Pro's JSON guard. */
export const RECENTS_MAX = 10

const ID_MAX = 47
const NAME_MAX = 39
const ENGINE_MAX = 11
const AGE_MAX_S = 86_400

/** The agents the person talked to from the board, newest first. Kept in memory only: after a restart Recents falls
 *  back to last activity (D17). */
export class TalkedLog {
  /** In insertion order, oldest first: a stamp deletes and sets again, so the newest is last. */
  private talked = new Map<string, number>()

  /** True when the order changed. */
  stamp(agentId: string, atMs: number): boolean {
    const keys = [...this.talked.keys()]
    const moved = keys[keys.length - 1] !== agentId
    this.talked.delete(agentId)
    this.talked.set(agentId, atMs)
    if (this.talked.size > TALKED_MAX) this.talked.delete(this.talked.keys().next().value as string)
    return moved
  }

  forget(agentId: string): boolean {
    return this.talked.delete(agentId)
  }

  /** Drops every agent `listed` does not hold; true when any went. */
  keep(listed: ReadonlySet<string>): boolean {
    let gone = false
    for (const id of this.talked.keys()) if (!listed.has(id)) gone = this.talked.delete(id) || gone
    return gone
  }

  entries(): ReadonlyArray<{ agentId: string; at: number }> {
    return [...this.talked].reverse().map(([agentId, at]) => ({ agentId, at }))
  }
}

export interface RecentItem {
  id: string
  name: string
  engine: string
  host: string
  state: 'needs' | 'working' | 'done' | 'idle'
  ageS: number
}

const STATES: Record<HostAgent['state'], RecentItem['state']> = {
  'needs-you': 'needs', working: 'working', done: 'done', error: 'done', idle: 'idle',
}

/** The Recents list: the logged agents newest first, then the rest by last activity, up to RECENTS_MAX (D17). An
 *  ended agent, or an id too long for the board, is left out rather than cut, since the board sends the id back. */
export function recentItems(log: TalkedLog, agents: readonly HostAgent[], nowMs: number): RecentItem[] {
  const live = new Map<string, HostAgent>()
  for (const a of agents) if (!a.ended && Buffer.byteLength(a.id, 'utf8') <= ID_MAX) live.set(a.id, a)
  const order: HostAgent[] = []
  for (const { agentId } of log.entries()) {
    const a = live.get(agentId)
    if (a) { order.push(a); live.delete(agentId) }
  }
  order.push(...[...live.values()].sort((x, y) => y.lastActivityAt - x.lastActivityAt))
  return order.slice(0, RECENTS_MAX).map((a) => ({
    id: a.id,
    name: dialText(a.name, NAME_MAX),
    engine: dialText(a.engine, ENGINE_MAX),
    // An id of APP_IDS, 12 B at most, within the wire's 15.
    host: pagesOf(a)[0],
    state: STATES[a.state],
    ageS: Math.min(AGE_MAX_S, Math.max(0, Math.floor((nowMs - a.lastActivityAt) / 1000))),
  }))
}

/** What decides whether the frame changed: the age leaves it out, or the frame would go every second. */
export function recentsKey(items: readonly RecentItem[]): string {
  return JSON.stringify(items.map(({ ageS: _ageS, ...rest }) => rest))
}
