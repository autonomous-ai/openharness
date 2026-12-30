import type { AppCounts } from './appFilter.js'
import { APP_IDS, UNKNOWN_APP } from './hostDetect.js'
import type { HostAgent } from './types.js'

/** The firmware's `CABLE_MAX_AGENTS` (devices/harness-device/firmware/main/cable_client.h): the dial holds no more. */
export const RING_PLACES = 16

/** The firmware's `CABLE_MAX_APPS` (cable_client.h): the dial keeps the first 16 rows of the `apps` frame and drops a
 *  17th. */
export const APP_LIMIT = 16

const needsYou = (a: HostAgent): boolean => a.state === 'needs-you'
/** Idle for the ring, wider than the state 'idle': done (seen or not) and error too, as nobody is following those. */
const idle = (a: HostAgent): boolean => a.state !== 'working' && !needsYou(a)
/** No process runs it and nothing goes on in it. An Orca chat rests too, yet works and waits on the person. */
const asleep = (a: HostAgent): boolean => a.resting === true && idle(a)

/** A place per agent id in its app's own order (Orca's tabs). One object per read that landed: told apart by identity. */
export type RingRank = ReadonlyMap<string, number>

/**
 * This computer's agents in a fixed ring for the dial with no Harness window. The list used to be sorted again on every
 * change (65 pushes in one hour of Diego's log, 2026-11-14), so the agent a swipe landed on changed under the finger. The
 * firmware keeps the agent on screen by its id and walks the list it holds, so a fixed list is a fixed ring: an agent
 * keeps its place from when it enters, and a new one enters at the end. Only an idle agent gives up its place (Diego,
 * 2026-11-14): one that works or waits on the person is one the person is following. An agent with no known activity
 * (a Harness agent nobody has reported on yet) counts from when it entered: missing data is not rest (PM, 2026-11-14).
 * An idle resting row has no process, so nobody follows it: it gives up its place before any other agent, takes none of
 * theirs, and is a new agent when a process runs it again (#6331).
 * With a rank the fixed order is the app's own (Orca's tabs, 2026-11-16) instead of first entry: the ring is put in rank
 * order only when its members change or a new rank lands, and holds still between two.
 */
export class DialRing {
  private ring: string[] = []
  /** When each ring id entered: the time of one with no known activity when choosing who goes. */
  private enteredAt = new Map<string, number>()
  /** The ids the last pass listed, each with whether a process ran it: one met before enters a full ring only when it
   *  needs the person or has woken. */
  private seen = new Map<string, boolean>()
  /** The last pass's rank: the same object again is the same read, so it moves nobody. */
  private rank: RingRank | undefined

  constructor(private readonly now: () => number = Date.now) {}

  select(agents: HostAgent[], rank?: RingRank): { rows: HostAgent[]; total: number } {
    const byId = new Map(agents.map((a) => [a.id, a]))
    const before = this.ring.filter((id) => byId.has(id))
    const inRing = new Set(before)
    const outside = agents
      .map((a, i) => ({ a, i }))
      .filter((x) => !inRing.has(x.a.id))
      .sort((x, y) => Number(needsYou(y.a)) - Number(needsYou(x.a)) || Number(asleep(x.a)) - Number(asleep(y.a)) || y.a.lastActivityAt - x.a.lastActivityAt || x.i - y.i)
      .map((x) => x.a)
    const entered = new Set<string>()
    const restedSince = (a: HostAgent): number => (a.lastActivityAt > 0 ? a.lastActivityAt : this.enteredAt.get(a.id)!)
    /** Whether `b` gives up its place before `out`. */
    const goesBefore = (b: HostAgent, out: HostAgent): boolean =>
      asleep(b) === asleep(out) ? restedSince(b) < restedSince(out) : asleep(b)
    for (const a of outside) {
      if (inRing.size < RING_PLACES) {
        inRing.add(a.id)
        entered.add(a.id)
        continue
      }
      const ran = this.seen.get(a.id)
      if (ran !== undefined && (ran || a.resting) && !needsYou(a)) continue
      // Only an agent that was in the ring before this pass may go, so none that just entered is replaced.
      let out: HostAgent | undefined
      for (const id of before) {
        const b = byId.get(id)!
        if (inRing.has(id) && idle(b) && (!asleep(a) || asleep(b)) && (!out || goesBefore(b, out))) out = b
      }
      if (!out) break
      inRing.delete(out.id)
      inRing.add(a.id)
      entered.add(a.id)
    }
    const rows = [...before.filter((id) => inRing.has(id)).map((id) => byId.get(id)!), ...agents.filter((a) => entered.has(a.id))]
    // Nobody entered and nobody left: the same members, as every one kept is from the last ring.
    const sameMembers = entered.size === 0 && rows.length === this.ring.length
    if (rank && (!sameMembers || rank !== this.rank)) {
      const place = (a: HostAgent): number => rank.get(a.id) ?? Infinity
      // The sort is stable: equal places, and the unranked after the ranked, keep their ring order.
      rows.sort((x, y) => (place(x) === place(y) ? 0 : place(x) - place(y)))
    }
    this.rank = rank
    this.ring = rows.map((a) => a.id)
    const at = this.now()
    this.enteredAt = new Map(this.ring.map((id) => [id, this.enteredAt.get(id) ?? at]))
    this.seen = new Map(agents.map((a) => [a.id, !a.resting]))
    return { rows, total: agents.length }
  }
}

interface AppRing {
  ring: DialRing
  rows: HostAgent[]
  waiting: number
  working: number
}

/**
 * The pages an agent is on, the one rule every reader of the page goes through: its app's, then, for an agent in tmux
 * or herdr, that multiplexer's (Diego, 2026-11-26, docs/plans/2026-11-26-dial-mux-host-pages-design.md §1). An app
 * outside the set is the unknown one, so there are never more pages than APP_IDS. A nested agent whose app is none of the set
 * (the unknown one, or still pending) has no app page: its client is in no app the dial can show. Orca's ring keeps its
 * tab order with tmux in it: `devices.ts orcaAgents` takes `app === 'orca'`.
 */
export const pagesOf = (a: HostAgent): string[] => {
  const app = APP_IDS.includes(a.app) ? a.app : UNKNOWN_APP
  if (!a.nest) return [app]
  return app === UNKNOWN_APP || app === a.nest ? [a.nest] : [app, a.nest]
}

/** The one app the person sees it in: the first of its pages. */
export const appOf = (a: HostAgent): string => pagesOf(a)[0]!

/**
 * One `DialRing` per app, for the dial that shows one app at a time. The apps keep the order they appeared in, so the
 * dial's list of apps holds still as the rings do. An app with no agents left loses its ring: back again, it starts a
 * new one, as an agent back under its id is new.
 */
export class AppRings {
  /** Each app's ring, in the order the apps appeared. */
  private rings = new Map<string, AppRing>()
  private sizes = new Map<string, number>()

  /** `scanLearnsApps`: whether the open scan learns the app of an agent it found (scannedApp.ts). */
  constructor(private readonly scanLearnsApps = true) {}

  update(agents: HostAgent[], ranks?: ReadonlyMap<string, RingRank>): void {
    const byApp = new Map<string, HostAgent[]>()
    for (const a of agents) {
      for (const app of pagesOf(a)) {
        const list = byApp.get(app)
        if (list) list.push(a)
        else byApp.set(app, [a])
      }
    }
    for (const app of this.rings.keys()) if (!byApp.has(app)) this.rings.delete(app)
    for (const [app, list] of byApp) {
      const entry = this.rings.get(app) ?? { ring: new DialRing(), rows: [], waiting: 0, working: 0 }
      entry.rows = entry.ring.select(list, ranks?.get(app)).rows
      entry.waiting = list.filter(needsYou).length
      entry.working = list.filter((a) => a.state === 'working').length
      this.rings.set(app, entry)
    }
    this.sizes = new Map([...this.rings.keys()].map((app) => [app, byApp.get(app)!.length]))
  }

  /** Each app with its count; waiting and working are counted over the same list as count, so neither exceeds it. */
  apps(): Array<{ id: string; count: number; waiting: number; working: number }> {
    return [...this.rings].map(([id, r]) => ({ id, count: this.sizes.get(id)!, waiting: r.waiting, working: r.working }))
  }

  ring(app: string): { rows: HostAgent[]; total: number } {
    return { rows: this.rings.get(app)?.rows ?? [], total: this.sizes.get(app) ?? 0 }
  }

  /** Each app's agents among these, of those the ones whose app is known (`inFront`), and of those the ones a process
   *  runs (`known`), on each page each is on: an app in front holding only tmux clients has agents in front. Counted
   *  from the agents given, not the last update: the filter decides a settle or a pick between two list reads on the
   *  agents there now. */
  counts(agents: readonly HostAgent[]): AppCounts {
    const all = new Map<string, number>()
    const known = new Map<string, number>()
    const inFront = new Map<string, number>()
    for (const a of agents) {
      for (const app of pagesOf(a)) {
        all.set(app, (all.get(app) ?? 0) + 1)
        // Where the scan learns few apps (Windows, where it never learns Windows Terminal, the default terminal) and
        // nothing reports the app in front, most agents it found are placed by their first hook alone, which can be
        // hours away: such an agent counts as known, or the few agents that hooked would decide the dial's default over
        // the many the person runs.
        if (a.appPending && this.scanLearnsApps) continue
        inFront.set(app, (inFront.get(app) ?? 0) + 1)
        if (!a.resting) known.set(app, (known.get(app) ?? 0) + 1)
      }
    }
    return { all, known, inFront }
  }
}
