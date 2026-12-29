import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { errorKind } from '../lib/log.js'
import type { FleetEvent } from './machineFleet.js'
import { chiefPassage, chiefVisibleText } from './chiefPassage.js'
import { chiefSignal, type ChiefSignal } from './chiefSignal.js'
import { openProject } from './chiefThreads.js'

const HISTORY = 1024
const PAGE = 32
const PEERS = 16
// serviceLinks allows 30 s for a devices reply, plus up to 20 s for a cold start.
// The first request only establishes the cursor. Only renewals wait for changes.
const HOLD_MS = 20_000
const REQUEST_MS = 25_000
const BACKOFF_MS = 5 * 60_000

const position = z.int().nonnegative()
export const chiefObservation = z.strictObject({
  op: z.literal('observe'), watch: z.uuid(), after: position.optional(),
})
// Bound both event count and encoded bytes. A long answer moves the next event to the next page.
const signal = chiefSignal
const page = z.strictObject({
  requestId: z.string().max(128).optional(), ok: z.literal(true), after: position,
  events: z.array(signal).max(PAGE), gap: z.boolean().optional(),
})

const identity = (e: ChiefSignal) => JSON.stringify([e.engine, e.agent, e.session, e.id])
function remember(seen: Set<string>, key: string) {
  seen.add(key)
  if (seen.size > HISTORY) seen.delete(seen.values().next().value!)
}

type Watch = { after: number; sent: number; wake?: () => void }

// A watch id correlates retries, never identifies or authorizes a computer. The
// devices service checks the authenticated owner before dispatching every request.
export class ChiefFeed {
  private readonly watches = new Map<string, Watch>()
  private readonly seen = new Set<string>()
  private readonly rows: (ChiefSignal | undefined)[] = []
  private last = 0
  private gap = false
  private account?: string
  private idle?: NodeJS.Timeout
  private closed = false

  constructor(private readonly owner: () => string | undefined, private readonly log: (s: string) => void) {}

  private clear() {
    clearTimeout(this.idle)
    for (const watch of this.watches.values()) watch.wake?.()
    this.watches.clear()
    this.seen.clear()
    this.rows.length = this.last = 0
    this.gap = false
    this.account = undefined
  }

  private active() {
    const owner = this.closed ? undefined : this.owner()
    if (owner !== this.account) {
      this.clear()
      this.account = owner
    }
    return !!owner
  }

  publish(events: ChiefSignal[]): void {
    if (!this.active() || !this.watches.size) return
    const before = this.last
    let dropped = Math.max(0, events.length - HISTORY)
    if (dropped) this.gap = true
    for (let i = dropped; i < events.length; i++) {
      const parsed = signal.safeParse(events[i])
      if (!parsed.success) {
        dropped++
        this.gap = true
        continue
      }
      const e = parsed.data
      const key = identity(e)
      if (this.seen.has(key)) continue
      remember(this.seen, key)
      if (this.gap) e.gap = true
      this.gap = false
      if (e.kind === 'purge') {
        // Leave holes so unrelated watches keep their sequence numbers.
        for (const [index, row] of this.rows.entries()) {
          if (row?.session === e.session && row.engine === e.engine) this.rows[index] = undefined
        }
      }
      this.rows[this.last++ % HISTORY] = e
    }
    if (dropped) this.log('chief feed dropped=' + dropped)
    if (this.last !== before) for (const watch of this.watches.values()) watch.wake?.()
  }

  async observe(input: unknown): Promise<Record<string, unknown>> {
    const parsed = chiefObservation.safeParse(input)
    if (!parsed.success) return { error: 'BAD_DEVICE_SETTINGS' }
    if (!this.active()) return { error: 'CHIEF_UNAVAILABLE' }
    const { watch: id, after } = parsed.data
    const watch = this.watches.get(id)
    if (watch?.wake) return { error: 'CHIEF_BUSY' }
    if (!watch && this.watches.size >= PEERS) {
      const idle = [...this.watches].find(([, w]) => !w.wake)
      if (!idle) return { error: 'CHIEF_BUSY' }
      this.watches.delete(idle[0])
    }
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.clear(), BACKOFF_MS).unref()
    if (!watch) {
      // Never honor an unknown cursor, including one from before a restart.
      this.watches.set(id, { after: this.last, sent: this.last })
      return { ok: true, after: this.last, events: [], ...(after === undefined ? {} : { gap: true }) }
    }
    if (after === undefined) return { ok: true, after: watch.after, events: [] }
    if (after !== watch.after && after !== watch.sent) return { error: 'BAD_DEVICE_SETTINGS' }
    watch.after = after
    if (after === this.last) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, HOLD_MS).unref()
        watch.wake = () => { clearTimeout(timer); resolve() }
      })
      watch.wake = undefined
      if (!this.active() || this.watches.get(id) !== watch) return { error: 'CHIEF_UNAVAILABLE' }
    }
    const events: ChiefSignal[] = []
    let bytes = 0
    let next = Math.max(after, this.last - HISTORY)
    while (next < this.last && events.length < PAGE) {
      const row = this.rows[next % HISTORY]
      if (row) {
        bytes += Buffer.byteLength(JSON.stringify(row)) + 1
        if (bytes > 240 * 1024) break
        events.push(row)
      }
      next++
    }
    watch.sent = next
    const skipped = next - after - events.length
    if (skipped) this.log('chief feed gap=' + skipped)
    return { ok: true, after: next, events, ...(skipped ? { gap: true } : {}) }
  }

  close(): void {
    this.closed = true
    this.clear()
  }
}

export type ProgressCard = Extract<FleetEvent, { kind: 'processing' | 'summary' | 'done' | 'error' }>
type Summary = { agent:string; engine:string; text:string; end:boolean; at:number; match?:{recap:string; body:string} }

// A recap and its body belong to one stored report. Neither list order nor a generic "done"
// is a turn identifier. If the pair is ambiguous, keep the clearly labelled short version.
export function matchedAnswer(events:unknown, match:{recap:string;body:string}) {
  if (!Array.isArray(events) || events.length > 5 || !match.recap || !match.body) return
  const matches = events.filter(r => r?.kind === 'summary' && r.recap === match.recap && r.text === match.body)
  const raw = matches.length === 1 && matches[0].fullText
  if (typeof raw !== 'string' || !raw.trim()) return
  return chiefVisibleText(raw) || undefined
}
type Cards = {
  controller: AbortController
  queue: Summary[]
  seen: Map<string, Summary>
  busy: boolean
}

type Peer = {
  cards?: Cards
  machine: string
  watch: string
  after?: number
  gap?: boolean
  stalled?: boolean
  seen: Set<string>
  client?: Awaited<ReturnType<typeof openProject>>
  timer?: NodeJS.Timeout
  failures: number
  resumeAt: number
}

const RETRIES = [1000, 5000, 30_000]
const unavailable: ReadonlySet<unknown> = new Set([
  'BAD_DEVICE_SETTINGS', 'UNSUPPORTED', 'OWNER_REQUIRED',
  'MACHINE_OFFLINE', 'NOT_YOUR_MACHINE', 'NO_PEER_LINK', 'NOT_SIGNED_IN', 'E2EE_REQUIRED',
])

function inSequence({ after: next, events, gap }: z.infer<typeof page>, after: number | undefined, elapsed: number) {
  // A new watch starts at the tail. A restart also establishes a new position,
  // while an overflow skips a range before returning the rows still available.
  if (after === undefined) return !events.length && !gap
  if (gap) return !events.length || next > after + events.length
  return next === after + events.length && (events.length > 0 || elapsed >= HOLD_MS / 2)
}

function stop(peer: Peer) {
  peer.cards?.controller.abort()
  peer.cards = undefined
  clearTimeout(peer.timer)
  peer.timer = undefined
  peer.client?.close()
  peer.client = undefined
}

export class ChiefPeers {
  private readonly peers = new Map<string, Peer>()
  private closed = false
  private limited = false

  constructor(
    private readonly receive: (machineId: string, events: ChiefSignal[]) => void,
    private readonly log: (s: string) => void,
  ) {}

  // The devices service supplies only ready, owned, remote machines. In particular,
  // never pass an empty id to openProject, which would select this computer.
  sync(machineIds: string[]): void {
    if (this.closed) return
    const ids = new Set(machineIds.slice(0, 64).filter(id => typeof id === 'string' && /^[\w-]{1,64}$/.test(id)))
    const limited = ids.size > PEERS || machineIds.length > 64
    if (limited && !this.limited) this.log('chief peer limit=' + PEERS)
    this.limited = limited
    const ready = new Set([...ids].slice(0, PEERS))
    for (const [id, peer] of this.peers) {
      if (ready.has(id)) continue
      stop(peer)
      this.peers.delete(id)
    }
    for (const machine of ready) {
      let peer = this.peers.get(machine)
      if (!peer) {
        peer = { machine, watch: randomUUID(), seen: new Set(), failures: 0, resumeAt: 0 }
        this.peers.set(machine, peer)
      }
      if (!peer.timer && Date.now() >= peer.resumeAt) void this.read(peer)
    }
  }

  summaryOnly(machine: string) { return !!this.peers.get(machine)?.cards }

  coverage() {
    let live = 0, cards = 0
    for (const peer of this.peers.values()) {
      if (peer.cards) cards++
      else if (peer.client && peer.after !== undefined) live++
    }
    return { live, cards, unavailable: this.peers.size - live - cards }
  }

  // Prior versions already send progress and summaries over their device lane.
  // Only use those cards for an explicit version mismatch, never for an auth failure.
  card(event: ProgressCard, engineOf: () => string | undefined) {
    const peer = this.peers.get(event.machineId)
    if (!peer?.cards || event.subagent || event.undelivered) return
    const cards = peer.cards
    const end = event.kind !== 'processing'
    // Older hosts emit "done" before the real summary. It has no turn ID,
    // so never attach an arbitrary recent reply or let it resolve a blocker.
    if (event.kind === 'done' && !event.recap && /^done[.!]?$/i.test(event.text.trim())) return
    const headline = chiefPassage((end ? event.recap : event.update ?? '').slice(0, 2048))
    const body = end && !/^(?:busy|done|working)[.!]?$/i.test(event.text.trim()) ? chiefPassage(event.text.slice(0, 2048)) : ''
    const text = !headline || body.startsWith(headline) ? body
      : !body || headline.includes(body) ? headline : chiefPassage(headline + ' ' + body) || headline
    const agent = event.agentId
    // A lookup can fail while a peer restarts. Coalesce its pending work,
    // but only a verified handoff can suppress a later retry.
    const before = cards.queue.findLast(s => s.agent === agent) ?? cards.seen.get(agent)
    if (!text || (before?.text === text && before.end === end)) return
    const engine = engineOf()
    if (!engine || !/^[\w.:-]{1,128}$/.test(agent)) return
    if (cards.queue.length >= 64) { this.log('chief summary backlog full'); return }
    const match = event.kind === 'summary' && event.recap && body && event.text.length <= 2048 && event.recap.length <= 2048
      ? {recap:event.recap, body:event.text} : undefined
    cards.queue.push({ agent, engine, text, end, at:Date.now(), match })
    if (!cards.busy) void this.summaries(peer, cards)
  }

  private async summaries(peer: Peer, cards: Cards) {
    cards.busy = true
    let connection: Peer['client']
    try {
      const signal = AbortSignal.any([cards.controller.signal, AbortSignal.timeout(4000)])
      connection = await openProject(peer.machine, signal)
      if (signal.aborted || connection.machineId !== peer.machine) return
      while (cards.queue.length && !signal.aborted) {
        const {agent,engine} = cards.queue[0]
        const reply = await connection.request('sessions_list', {agentId:agent}, 1500)
        if (signal.aborted || cards !== peer.cards) return
        const batch = cards.queue.filter(s => s.agent === agent && s.engine === engine)
        cards.queue = cards.queue.filter(s => s.agent !== agent || s.engine !== engine)
        if (reply.error || !Array.isArray(reply.sessions) || reply.sessions.length !== 1) continue
        const source = reply.sessions[0]
        if ((source?.engine !== undefined && source.engine !== engine) ||
            (source?.agentId !== undefined && source.agentId !== agent) || source?.active === false) continue
        let recent:unknown
        if (batch.some(item => item.match)) {
          try {
            const page = await connection.request('agent_recent',{agentId:agent,n:5},1200)
            if (signal.aborted || cards !== peer.cards) return
            if (!page.error && (!page.agentId || page.agentId === agent)) recent = page.events
          } catch { this.log('chief complete answer unavailable') }
          if (signal.aborted || cards !== peer.cards) return
          if (Array.isArray(recent)) {
            const check = await connection.request('sessions_list', {agentId:agent}, 1200)
            const current = Array.isArray(check.sessions) && check.sessions.length === 1 && check.sessions[0]
            if (signal.aborted || cards !== peer.cards) return
            if (check.error || !current || current.id !== source?.id || current.active === false ||
              (current.engine !== undefined && current.engine !== engine) ||
              (current.agentId !== undefined && current.agentId !== agent)) continue
          }
        }
        for (const item of batch) {
          const {at,end} = item
          const full = item.match && matchedAnswer(recent,item.match)
          const sourceKind = full ? (full.endsWith('…') && Buffer.byteLength(full) >= 8189 ? 'partial' : 'answer') : 'summary'
          const row = chiefSignal.safeParse({agent,engine,session:source?.id,text:full || item.text,at,kind:'progress',
            source:sourceKind,id:randomUUID(),gap:true})
          if (!row.success || cards !== peer.cards) continue
          const events = [row.data]
          if (end) events.push({...row.data,id:randomUUID(),kind:'end',text:'',source:undefined})
          this.receive(peer.machine,events)
          cards.seen.delete(agent)
          if (cards.seen.size >= 256) cards.seen.delete(cards.seen.keys().next().value!)
          cards.seen.set(agent,item)
        }
      }
    } catch (error) {
      if (cards === peer.cards) this.log('chief summary unavailable · ' + errorKind(error))
    } finally {
      connection?.close()
      if (cards === peer.cards && cards.queue.length) {
        this.log('chief summaries missed=' + cards.queue.length)
        cards.queue.length = 0
      }
      cards.busy = false
    }
  }

  private retry(peer: Peer, refused = false) {
    stop(peer)
    const ms = refused ? undefined : RETRIES[peer.failures++]
    if (ms === undefined) {
      // After a bounded burst, only a fresh ready list may authorize another try.
      peer.failures = 0
      peer.resumeAt = Date.now() + BACKOFF_MS
      this.log(refused ? 'chief peer refused' : 'chief peer unavailable')
    } else {
      this.log('chief peer retry ms=' + ms)
      peer.timer = setTimeout(() => void this.read(peer), ms).unref()
    }
  }

  private async read(peer: Peer) {
    // Selection can outlive removal or a timeout. The timer belongs to this
    // attempt alone, so a late client cannot take over from its replacement.
    const deadline = peer.timer = setTimeout(() => this.retry(peer), 30_000).unref()
    try {
      const client = peer.client ?? await openProject(peer.machine)
      if (peer.timer !== deadline) { client.close(); return }
      peer.client = client
      if (client.machineId !== peer.machine) return this.retry(peer, true)
      deadline.refresh()
      const { watch, after } = peer
      const chief = { op: 'observe', watch, after }
      const started = Date.now()
      const reply = await client.request('harness_device_settings', { id: 'chief', patch: { chief } }, REQUEST_MS)
      if (peer.timer !== deadline) return
      // A known source can stop during an update without its computer ever
      // leaving the ready list. Give that watch its normal reconnect attempts.
      if (reply.error === 'CHIEF_UNAVAILABLE') return this.retry(peer, after === undefined)
      if (typeof reply.error === 'string') {
        this.retry(peer, unavailable.has(reply.error))
        if (reply.error === 'BAD_DEVICE_SETTINGS' || reply.error === 'UNSUPPORTED') {
          peer.cards = {controller:new AbortController(),queue:[],seen:new Map(),busy:false}
          this.log('chief peer summaries only')
        }
        return
      }
      if (Array.isArray(reply.events) && reply.events.length > PAGE) return this.retry(peer)
      const parsed = page.safeParse(reply)
      if (!parsed.success || !inSequence(parsed.data, after, Date.now() - started)) return this.retry(peer)
      peer.cards?.controller.abort()
      peer.cards = undefined
      const { after: next, events, gap } = parsed.data
      if (gap) {
        peer.gap = true
        this.log('chief peer gap')
      }
      const fresh = new Map<string, ChiefSignal>()
      for (const event of events) {
        const key = identity(event)
        if (!peer.seen.has(key)) fresh.set(key, event)
      }
      if (fresh.size) {
        const batch = [...fresh.values()]
        if (peer.gap) batch[0].gap = true
        this.receive(peer.machine, batch)
        if (peer.timer !== deadline) return
        for (const key of fresh.keys()) remember(peer.seen, key)
        peer.gap = false
      }
      peer.after = next
      // A restart can repeat a page. A peer returning only duplicates or resets
      // immediately, over and over, must not turn this into a busy loop.
      const stalled = !fresh.size && (events.length > 0 || gap === true)
      if (stalled && peer.stalled) return this.retry(peer)
      peer.stalled = stalled
      peer.failures = 0
      clearTimeout(deadline)
      peer.timer = setTimeout(() => void this.read(peer), 1).unref()
    } catch (error) {
      if (peer.timer === deadline) this.retry(peer, unavailable.has((error as { code?: unknown } | null)?.code))
    }
  }

  close(): void {
    this.closed = true
    for (const peer of this.peers.values()) stop(peer)
    this.peers.clear()
  }
}
