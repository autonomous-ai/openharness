// This computer's own rows at its dial hosts (#5683), both ends real: RowsOut posts and closes them, and a RemoteNotices a
// host shows them, over random orders of what happens to the rows, the way between, the dials and the links. The orders are
// seeded, so a failure is the same each run: its line names the profile and the seed.

import { describe, expect, it } from 'vitest'
import type { NeedRow } from './needs.js'
import { parseNoticeClose, parseNoticePost, parseNoticeSyncAnswer, type NoticeSync } from './noticeFrames.js'
import { RowsOut } from './noticePosts.js'
import { RemoteNotices, type RemoteRow } from './remoteNotices.js'

const SEEDS = 80
const B = 'machine-b'
/** What asks, each with one row id however often it asks, but for a quota stop (`u`), whose id is its own. The last is the
 *  menu in its quota row's place. */
const ROWS = ['d00000001', 'd00000002', 's00000003', 'w00000004', 'u', 'q00000006']
const [QUOTA, MENU] = [4, 5]

/** How often each step comes, and how long after the one before. A `late` ask is given up here and lands there all the same. */
interface Profile { hosts: number; ms: number; steps: Record<string, number> }
const ROW_STEPS = { open: 6, again: 2, change: 4, shut: 4, menu: 2, land: 8, answer: 8 }
const SYNC_STEPS = { sync: 2, syncLand: 3, syncAnswer: 3 }
const LOSSES = { loseAsk: 1, loseAnswer: 1, late: 1, twice: 1 }
const COMES_AND_GOES = { dialOut: 1, dialIn: 2, list: 2, away: 1, back: 2, down: 1, up: 2, restart: 1 }
const PROFILES: Record<string, Profile> = {
  'nothing lost': { hosts: 1, ms: 1_000, steps: { ...ROW_STEPS, ...SYNC_STEPS } },
  'past the burst': { hosts: 1, ms: 10, steps: { ...ROW_STEPS, open: 12, change: 8 } },
  'lost and late': { hosts: 1, ms: 1_000, steps: { ...ROW_STEPS, ...SYNC_STEPS, ...LOSSES } },
  'dials and links that come and go': { hosts: 1, ms: 1_000, steps: { ...ROW_STEPS, ...SYNC_STEPS, ...COMES_AND_GOES } },
  'two hosts, all of it': { hosts: 2, ms: 300, steps: { ...ROW_STEPS, ...SYNC_STEPS, ...LOSSES, ...COMES_AND_GOES } },
}

/** mulberry32. */
function random(seed: number): () => number {
  return () => {
    seed = seed + 0x6D2B79F5 | 0
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
/** Every promise that can go on has. */
const settled = () => new Promise<void>((resolve) => { setImmediate(resolve) })

interface Asking { type: string; payload: Record<string, unknown>; at: number; answer?: Record<string, unknown>; given: boolean; end(answer?: Record<string, unknown>): void }
interface Sync { at: number; payload: Record<string, unknown>; answer?: Record<string, unknown> }

/** The orders of [seed] run to their end: what went wrong, in words. */
async function run(profile: Profile, seed: number): Promise<string[]> {
  const chance = random(seed)
  const pick = (n: number) => Math.floor(chance() * n)
  let now = 1_000
  let timers: Array<{ at: number; run: () => void }> = []
  const setTimer = (ms: number, then: () => void) => {
    const timer = { at: now + ms, run: then }
    timers.push(timer)
    return { cancel: () => { timers = timers.filter((each) => each !== timer) } }
  }

  // ── this computer ──
  /** [asked]: one number each time something asks, the menu's its quota row's. */
  const needs = new Map<string, { asked: number; newAt?: number; at: number; version: number }>()
  const quotaRow = (asked: number) => `u${asked.toString(16).padStart(8, '0')}`
  const needRows = (): NeedRow[] => [...needs].map(([id, { asked, newAt, at, version }]) => ({
    id: id === ROWS[QUOTA] ? quotaRow(asked) : id, agentId: `9f0b7c1e-0000-4000-8000-00000000000${ROWS.indexOf(id)}`, engine: 'claude', text: `${asked} ${version}`, at, newAt, where: '', takes: true,
    kind: id === ROWS[3] ? 'wait' : 'pane', act: '',
    ...(id === ROWS[MENU] && { act: 'm', opts: [{ key: 'stop', label: 'Stop' }, { key: 'wait', label: 'Wait' }], pick: true, replaces: quotaRow(asked) }),
  }) as NeedRow)
  const machines = Array.from({ length: profile.hosts }, (_, k) => {
    const host = {
      machineId: `machine-a${k}`, asks: [] as Asking[], syncs: [] as Sync[], rows: undefined as unknown as RemoteNotices,
      /** Its dial there, and as this computer's list has it, since when. The link to it, and this computer's to it. */
      dial: true, listed: true, since: now, up: true, away: false,
      /** By `asked`: how often it rang there; what a post lost on the way carried; and what a sync told after that, quiet. */
      rang: new Map<string, number>(), lost: new Set<string>(), told: new Set<string>(),
      /** The rows it held, or that were on their way to it, as this computer's devices started again, which know of none. */
      before: [] as string[],
    }
    let row = k * 0x1000
    host.rows = new RemoteNotices({
      now: () => now, clock: () => now, hex8: () => (0xa0000000 + row++).toString(16), setTimer, machineOf: () => '', changed: () => {},
      rowsChanged: ({ rang }) => { for (const each of rang) host.rang.set(askedOf(each), (host.rang.get(askedOf(each)) ?? 0) + 1) },
    })
    return host
  })
  type Host = (typeof machines)[number]
  const askedOf = ({ line }: Pick<RemoteRow, 'line'>) => line.split(' ')[0]
  const named = (machineId: string) => machines.find((host) => host.machineId === machineId)!
  let asks = 0
  let starts = 0
  /** Its devices as they start: what the ones before asked still lands, and they ask no more. */
  const started = (life = ++starts) => new RowsOut({
    hosts: () => machines.filter(({ listed }) => listed).map(({ machineId }) => ({ machineId, name: machineId })),
    ask: (machineId, type, payload) => new Promise((resolve, reject) => {
      if (life !== starts) return
      asks += 1
      const host = named(machineId)
      const asking: Asking = {
        type, payload: copy(payload), at: now, given: false,
        end: (answer) => {
          if (asking.given) return
          asking.given = true
          if (answer) {
            rowsOut.link(machineId, true)
            return resolve(answer)
          }
          for (const { line } of (asking.payload.rows ?? []) as RemoteRow[]) host.lost.add(askedOf({ line }))
          reject(new Error(`${type} timed out`))
        },
      }
      if (host.up) host.asks.push(asking)
      else setTimer(100, () => asking.end())
    }),
    noDial: (machineId) => { list(named(machineId), false) },
    self: () => B, now: () => now, setTimer, log: () => {}, offline: (machineId) => !named(machineId).up,
    agent: ({ agentId }) => ({ id: agentId, name: 'api', engine: 'claude', pane: false }),
    refused: (kind) => { throw new Error(`refused ${kind}`) }, rowPosted: () => {}, postFailed: () => {},
  })
  let rowsOut = started()
  const list = (host: Host, dial: boolean) => {
    if (host.listed === dial) return
    Object.assign(host, { listed: dial, since: now })
    void rowsOut.changed(needRows())
  }

  // ── a dial host ──
  const land = (host: Host, { type, payload }: Asking) => {
    if (type === 'notice_close') {
      const close = parseNoticeClose(payload, B)
      if ('refused' in close) throw new Error('a close refused')
      return { closed: host.rows.close(B, close.ids) }
    }
    const post = parseNoticePost(payload, B)
    if ('refused' in post || post.kind !== 'post') throw new Error('a post refused')
    return host.dial ? { ...host.rows.post(B, post), dial: true } : { taken: [], limited: [], dial: false }
  }
  // Only the latest sync's answer counts (noticeSyncs.ts).
  const sync = (host: Host) => {
    if (host.dial && !host.away) host.syncs = [{ at: now, payload: { kind: 'sync', machineId: host.machineId, held: [], heldRows: host.rows.heldRows(B) } }]
  }

  /** Its time is over: one that did not land yet still does. */
  const give = (host: Host, asking: Asking) => {
    if (asking.answer) drop(host, asking)
    asking.end()
  }
  const drop = (host: Host, asking: Asking) => { host.asks = host.asks.filter((other) => other !== asking) }
  const pass = (ms: number) => {
    for (const end = now + ms; ;) {
      const next = timers.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0]
      now = next ? Math.max(now, next.at) : end
      if (!next) break
      timers = timers.filter((each) => each !== next)
      next.run()
    }
    for (const host of machines) for (const each of host.asks) if (now - each.at >= 15_000) give(host, each)
  }
  const open = (k: number, newAt: number | undefined) => needs.set(ROWS[k], { asked: ++now, newAt: newAt && now, at: now, version: 0 })
  const step = async (name: string, host: Host): Promise<void> => {
    const k = pick(QUOTA + 1)
    const need = needs.get(ROWS[k])
    const first = host.asks.find(({ answer }) => answer === undefined)
    const answered = host.asks.find(({ answer }) => answer !== undefined)
    switch (name) {
      // One in seven is quiet there too. A quota row is a new stop's only once the last one's menu went.
      case 'open': if (!need && !(k === QUOTA && needs.has(ROWS[MENU]))) open(k, pick(7)); break
      case 'again': if (need && !(k === QUOTA && needs.has(ROWS[MENU]))) open(k, 1); break
      case 'change': if (need) need.version += 1; break
      case 'shut': needs.delete(ROWS[pick(ROWS.length)]); break
      case 'menu': {
        const quota = needs.get(ROWS[QUOTA])
        if (quota && !needs.has(ROWS[MENU])) needs.set(ROWS[MENU], { ...quota, at: ++now })
        break
      }
      case 'land': if (first) {
        first.answer = land(host, first)
        if (first.given) drop(host, first)
      } break
      case 'answer': if (answered) { drop(host, answered); answered.end(answered.answer) } break
      case 'loseAsk': if (first && !first.given) { drop(host, first); first.end() } break
      case 'loseAnswer': if (answered) { drop(host, answered); answered.end() } break
      case 'late': if (first) give(host, first); break
      // The lane asks again on a new session what may have landed (fleet.ts laneAsk).
      case 'twice': if (answered) delete answered.answer; break
      case 'sync': sync(host); break
      case 'syncLand': {
        const [asked] = host.syncs
        if (!asked || asked.answer) break
        list(host, true)
        for (const each of host.lost) host.told.add(each)
        const { heldRows } = parseNoticePost(asked.payload, host.machineId) as NoticeSync
        const { rows, gone } = rowsOut.synced(host.machineId, needRows(), heldRows)
        asked.answer = copy({ post: { kind: 'post', machineId: B, restored: true, cards: [], rows }, gone: [], goneRows: gone })
        break
      }
      case 'syncAnswer': {
        const [asked] = host.syncs
        if (!asked?.answer) break
        host.syncs = []
        const read = parseNoticeSyncAnswer(asked.answer, B)!
        if (host.dial) host.rows.synced(B, { ...read, goneRows: read.goneRows! }, asked.at)
        break
      }
      case 'dialOut': host.dial = false; host.syncs = []; break
      case 'dialIn': if (!host.dial) { host.dial = true; sync(host) } break
      case 'list': list(host, host.dial); break
      // This computer is out of that one's reach for over a minute, then back.
      case 'away': if (!host.away) { host.away = true; host.syncs = []; host.rows.lost(B); pass(60_000) } break
      case 'back': if (host.away) { host.away = false; host.rows.back(B); sync(host) } break
      // The lane tells it, or the live list alone.
      case 'down': if (host.up) {
        host.up = false
        if (pick(2)) rowsOut.link(host.machineId, false)
        for (const each of host.asks.splice(0)) each.end()
      } break
      // Its rows are in its devices' memory alone.
      case 'restart':
        needs.clear()
        rowsOut = started()
        for (const each of machines) {
          each.since = now
          for (const asking of each.asks) give(each, asking)
          each.before = [...each.rows.heldRows(B), ...each.asks.flatMap(({ payload }) => ((payload.rows ?? []) as RemoteRow[]).map(({ id }) => id))]
        }
        break
      case 'up': if (!host.up) { host.up = true; rowsOut.link(host.machineId, true) } break
      default: throw new Error(name)
    }
    void rowsOut.changed(needRows())
    await settled()
  }

  void rowsOut.changed([])
  const bag = Object.entries(profile.steps).flatMap(([name, often]) => Array<string>(often).fill(name))
  for (let n = 4 + pick(30); n > 0; n--) {
    await step(bag[pick(bag.length)], machines[pick(machines.length)])
    pass(profile.ms)
  }

  // All that was away is back, and what is on its way lands, until nothing is. Told of no dial, this computer reads its list.
  const wrong: string[] = []
  for (const host of machines) for (const name of ['back', 'up']) await step(name, host)
  const quiet = () => timers.length === 0 && machines.every(({ asks: waiting, syncs, listed, dial }) => waiting.length + syncs.length === 0 && listed === dial)
  for (let n = 0; n < 200 && !quiet(); n++) {
    for (const host of machines) for (const name of ['list', 'land', 'answer', 'syncLand', 'syncAnswer']) await step(name, host)
    pass(1_000)
    await settled()
  }
  const sent = asks
  pass(3_600_000)
  await settled()
  if (!quiet() || asks > sent) wrong.push('posts without end')
  const want = needRows().map(({ id, text }) => `${id} ${text}`).sort().join()
  for (const host of machines.filter(({ dial }) => dial)) {
    const shown = host.rows.remoteRows().map(({ id, line }) => `${id} ${line}`).sort().join()
    if (shown !== want) wrong.push(`${host.machineId} shows [${shown}], not [${want}]`)
    for (const [asked, times] of host.rang) if (times > 1) wrong.push(`${host.machineId} rang ${asked} ${times} times`)
    // Made since that dial was known of, it rings, but where a sync told it after its post was lost (NeedsDial.greeted), or
    // the devices before these rang that row there and no word of these came between.
    for (const [id, { asked, newAt }] of needs) {
      if (newAt === undefined || newAt < host.since || host.told.has(`${asked}`) || host.before.includes(id)) continue
      if (!host.rang.has(`${asked}`)) wrong.push(`${host.machineId} never rang ${asked}`)
    }
  }
  return wrong
}

describe('rows posted to the dial hosts, in any order (#5683)', () => {
  it.each(Object.entries(PROFILES))('every host ends with this computer\'s rows, each rung once, and nothing is sent any more: %s', async (_, profile) => {
    const wrong: string[] = []
    for (let seed = 1; seed <= SEEDS; seed++) for (const what of await run(profile, seed)) wrong.push(`seed ${seed}: ${what}`)
    expect(wrong).toEqual([])
  })
})
