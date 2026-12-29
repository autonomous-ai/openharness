import { randomBytes } from 'node:crypto'
import { ChiefTrace } from './chiefTrace.js'
import { errorKind } from '../lib/log.js'
import { type SendOutcome } from './cableSession.js'
import { actions, cancelledBooking, changedRelation, confirmsResolution, manage, references, sharedWork, usageStop, type Issue, type Work } from './chiefManager.js'
import { factFields, sessionFacts } from './chiefFacts.js'
import type { ChiefPolicy } from './chiefPolicy.js'
import { freshRepeat, matchingPass, suiteOf } from './chiefTestRuns.js'
import type { ChiefSignal } from './chiefSignal.js'
import { dialText, noticeSummary } from './dialText.js'
import type { NeedRow } from './needs.js'
import type { ReplyPin } from './notices.js'
import type { PlayerSession } from './playerLibrary.js'

export const progressRequest = 'Please report progress, blockers, and your next step.'
export const chiefCard = (id: string) => /^c_[\da-f]{12}$/.test(id)
interface Port {
  source?(agent:PlayerSession): {machine:string; feed:string}
  current(): boolean
  ask: Parameters<typeof manage>[1]
  roster(): Promise<PlayerSession[]>
  request(agent: PlayerSession, session: string, signal: AbortSignal): Promise<string | undefined>
  verify(agent: PlayerSession, session: string, signal: AbortSignal): Promise<boolean>
  bound(agent: PlayerSession, session: string): boolean
  related(agent: PlayerSession, events?: ChiefSignal[]): string[]
  existing(): NeedRow[]
  changed(): void
  send(agent: PlayerSession, message: string): Promise<SendOutcome>
  policy: ChiefPolicy
  log(line: string): void
}
type Card = { batch:number; index:number; row: NeedRow; stale?: boolean; delivered?: boolean; pin?: ReplyPin; sending?: boolean; gone?: boolean; peer?: Slot; issue: Issue['kind']; escalated?: boolean; followup?: { suite: string; message: string } }
type Slot = {
  machine: string; session: string; agent: string; engine: string; seen: Set<string>; events: ChiefSignal[]
  references?: ReturnType<typeof references>
  updated: number; version: number; reviewed: number; retried?: boolean; links?: string[]; name?: PlayerSession; card?: Card; due?: number; gap: boolean; looked?: boolean
}
type Review = { slot: Slot; version: number; agent: PlayerSession; work: Work }
const reason = {
  blocked: 'The worker is blocked.', question: 'A worker needs your answer.',
  limit: 'Usage limit reached.', repeated: 'The same check failed twice.',
  conflict: 'Two workers need the same device at the same time.',
  dependency: 'Another worker may have what this task needs.',
} as const
const key = (...parts: string[]) => JSON.stringify(parts)
const historyLimit = 32

// Corrections should generalize to the same kind of choice, without copying
// project names or a transcript into the training set.
function context(kind: Issue['kind'], { events, memory }: Work, repeat?: ChiefSignal) {
  const details: string[] = []
  const evidence = [...events, ...memory.filter(f => f.kind === 'instruction')]
  const tags = new Set(evidence.filter(e => e.text).flatMap(e => factFields(e.text, []).tags))
  if (tags.has('delivery')) details.push('Release work.')
  if (tags.has('approval')) details.push('Approval needed.')
  if (tags.has('schedule')) details.push('Scheduled work.')
  if (repeat?.failed) details.push(repeat.failed + ' failed' + (repeat.passed !== undefined ? ', ' + repeat.passed + ' passed.' : '.'))
  return { prompt: [reason[kind], ...details].join(' '), approval: tags.has('approval') }
}

function urgent(e: ChiefSignal) {
  return !!e.failed || !!e.error || ['question', 'answered', 'cancel', 'end'].includes(e.kind) ||
    usageStop.test(e.text) || /\b(?:blocked|stuck|need (?:your |an? )?(?:decision|approval|answer)|cannot proceed)\b/i.test(e.text)
}

function revise(slot: Slot, e: ChiefSignal) {
  if (slot.seen.has(e.id)) return false
  if (slot.seen.size >= 128) slot.seen.delete(slot.seen.values().next().value!)
  slot.seen.add(e.id)
  if (e.gap) slot.gap = true
  if (e.kind === 'progress' && (!e.text.trim() || slot.events.findLast(x => x.kind === e.kind)?.text === e.text)) return false
  if ((e.kind === 'attempt' || e.kind === 'result') && !e.check && !e.error && !e.failed && !e.passed) return false
  // Receipt of an empty turn boundary can flush real changes. It cannot start another review.
  if (e.kind === 'end' && !e.error && slot.due === undefined) return false
  if (e.kind === 'request') {
    if (slot.events.some(previous => previous.kind === 'request')) slot.due = Date.now()
    slot.events = []
    slot.looked = false
    slot.gap = !!e.gap
  }
  if (slot.events.length >= historyLimit) {
    if (slot.version - slot.reviewed >= slot.events.length) slot.gap = true
    slot.events.shift()
  }
  slot.retried = false
  slot.events.push(e)
  slot.updated = Date.now()
  slot.version++
  const full = slot.version - slot.reviewed >= historyLimit
  const decision = slot.card && (!slot.card.gone || e.kind === 'result' || e.kind === 'request')
  slot.due = Math.min(slot.due ?? Infinity, slot.updated + (urgent(e) || decision || full ? 0 : 30_000))
  return true
}

// A single host watches the entire roster. There is no periodic model call. A first change
// arms one deadline, and an urgent event can only bring it forward. Review one batch at a time.
export class ChiefSupervisor {
  readonly trace = new ChiefTrace()
  private batchNumber = 0
  private readonly slots = new Map<string, Slot>()
  private readonly cards = new Map<string, Slot>()
  private readonly controller = new AbortController()
  private timer?: NodeJS.Timeout
  private due = Infinity
  private busy = false
  private readonly retired = new Set<string>()
  constructor(private readonly port: Port) {}

  close() {
    this.trace.close()
    this.controller.abort()
    clearTimeout(this.timer)
    this.slots.clear()
    this.cards.clear()
  }

  private current() { return !this.controller.signal.aborted && this.port.current() }

  private finish(slot: Slot, outcome: string) {
    const card = slot.card
    if (!card) return
    this.trace.step(card.batch, {stage:'outcome', row:card.index, action:outcome})
    this.cards.delete(card.row.id)
    slot.card = undefined
    if (!card.gone) this.port.changed()
    this.port.policy.outcome(card.row.id, outcome)
  }

  private remove(slot: Slot) {
    this.slots.delete(key(slot.machine, slot.agent))
    this.finish(slot, 'Session unavailable')
    for (const other of this.cards.values()) if (other.card?.peer === slot) this.finish(other, 'Related session changed')
  }

  retain(machines: ReadonlySet<string>) {
    for (const slot of this.slots.values()) if (!machines.has(slot.machine)) this.remove(slot)
  }

  receive(machine: string, events: ChiefSignal[]) {
    if (!machine || !this.current()) return
    for (const e of events.slice(0, 32)) {
      if (e.agent === '@chief') continue
      const id = key(machine, e.agent)
      const binding = key(id, e.engine, e.session)
      if (this.retired.has(binding)) continue
      let slot = this.slots.get(id)
      if (e.kind === 'purge' || slot && (slot.session !== e.session || slot.engine !== e.engine)) {
        this.retired.add(e.kind === 'purge' ? binding : key(id, slot!.engine, slot!.session))
        if (this.retired.size > 1000) this.retired.delete(this.retired.values().next().value!)
        if (slot && (e.kind !== 'purge' || (slot.session === e.session && slot.engine === e.engine))) this.remove(slot)
        if (e.kind === 'purge') continue
        slot = undefined
      }
      if (!slot) {
        if (this.slots.size === 1000) {
          const oldest = [...this.slots.values()].find(s => !s.card && s.due === undefined)
          if (!oldest) { this.port.log('chief review backlog full'); continue }
          this.remove(oldest)
        }
        slot = { machine, agent: e.agent, engine: e.engine, session: e.session, events: [], seen: new Set(),
          updated: 0, version: 0, reviewed: 0, gap: false }
        this.slots.set(id, slot)
      }
      // A worker's next turn may echo our own exact request. It is not a
      // new instruction, evidence of success or a reason to spend a model turn.
      if (e.kind === 'request' && slot.card?.followup?.message === e.text) continue
      if (!revise(slot, e)) continue
      const superseded = e.kind === 'request' || e.kind === 'cancel'
      const cancelled = cancelledBooking(e)
      if (cancelled && slot.card?.issue === 'conflict') this.finish(slot, 'Booking cancelled')
      if (slot.card) {
        slot.card.pin = undefined
        slot.card.stale = true
      }
      for (const other of this.cards.values()) if (other.card?.peer === slot) {
        slot.due = Date.now()
        if (superseded || cancelled && other.card.issue === 'conflict') {
          this.finish(other, 'Related work changed')
          continue
        }
        other.card.pin = undefined
        other.card.stale = true
      }
      // Reject any outstanding pin synchronously when the owner or source supersedes it.
      if (e.kind === 'answered' || superseded) this.finish(slot, 'Question closed')
      this.slots.delete(id)
      this.slots.set(id, slot)
      this.trace.receive(slot, e, slot.due!)
      this.arm(slot.due!)
    }
  }

  private arm(at: number) {
    if (this.busy || this.due <= at || !this.current()) return
    clearTimeout(this.timer)
    this.due = at
    this.timer = setTimeout(() => {
      this.due = Infinity
      this.busy = true
      void this.review().catch(error => this.port.log('chief review unavailable · ' + errorKind(error))).finally(() => {
        this.busy = false
        let next = Infinity
        for (const s of this.slots.values()) if (s.due !== undefined) next = Math.min(s.due, next)
        this.arm(next)
      })
    }, Math.max(0, at - Date.now())).unref()
  }

  // An interrupted stream can miss the owner's instruction. Ask the original
  // daemon once, only alongside real work. History cannot prove a missing tool outcome.
  private async recover(rows: Review[]) {
    const missing = rows.filter(({ slot, work }) => work.changed && slot.gap && !slot.looked &&
      !work.events.some(event => event.kind === 'request')).slice(0, 4)
    if (!missing.length) return
    const deadline = new AbortController()
    const signal = AbortSignal.any([deadline.signal, this.controller.signal])
    const stopped = new Promise<undefined>(resolve => {
      signal.addEventListener('abort', () => resolve(undefined), { once: true })
    })
    const timer = setTimeout(() => deadline.abort(), 750).unref()
    try {
      await Promise.all(missing.map(async row => {
        row.slot.looked = true
        try {
          const text = await Promise.race([this.port.request(row.agent, row.slot.session, signal), stopped])
          if (!this.fresh(row)) return
          if (!signal.aborted && text) row.work.memory.push({ kind:'instruction', text })
          else this.port.log('chief review instruction unavailable')
        } catch (error) {
          if (this.current()) this.port.log('chief review lookup failed · ' + errorKind(error))
        }
      }))
    } finally {
      clearTimeout(timer)
      deadline.abort()
    }
  }

  // Reserve a place for the other side of a decision before filling the review
  // with recent work. If a pair cannot fit, leave its original deadline intact.
  private batch(pending: Review[], active: Map<Slot, { due: number }>, start: number, read: (slot: Slot) => Review | undefined) {
    const projects = new Set(pending.flatMap(r => r.work.groups))
    const quiet = [...this.slots.values()].reverse().filter(slot =>
      !active.has(slot) && slot.due === undefined && slot.name && start - slot.updated <= 12 * 3600000 &&
      (slot.card?.peer && active.has(slot.card.peer) || slot.links?.some(p => projects.has(p)) ||
       this.port.related(slot.name).some(p => projects.has(p))))
    if (!quiet.length) return pending
    const rows: Review[] = []
    const included = new Set<Slot>()
    const extra = new Set<Slot>()
    const include = (peer: Slot) => {
      if (included.has(peer)) return
      included.add(peer)
      const other = read(peer)
      if (other) rows.push(other)
    }
    for (const row of pending) {
      const { slot, work } = row
      const fresh = references(work.events.slice(-work.changed!))
      let peer = quiet.find(q => q === slot.card?.peer || q.card?.peer === slot)
      if (!peer && freshRepeat(work, start)) {
        const match = matchingPass(work, quiet.map(q => ({ groups: q.links ?? [], events: q.events, gap: q.gap })), start)
        if (match) peer = quiet[match.row - 1]
      }
      let best = 0
      let closest: Slot | undefined
      for (const q of quiet) {
        if (q.card?.peer === slot) extra.add(q)
        if (!q.references || !q.links?.some(p => work.groups.includes(p))) continue
        const score = sharedWork(fresh, q.references)
        if (!score) continue
        extra.add(q)
        if (score > best) { best = score; closest = q }
      }
      peer ??= closest
      if (rows.length + (peer && !included.has(peer) ? 2 : 1) > 16) {
        slot.due = active.get(slot)!.due
        continue
      }
      rows.push(row)
      if (peer) include(peer)
    }
    for (const slot of extra) {
      if (rows.length === 16) break
      include(slot)
    }
    return rows
  }

  private async review() {
    if (!this.current()) return
    const start = Date.now()
    const slots = Array.from(this.slots.values()).filter(s => s.due !== undefined)
      .sort((a, b) => a.due! - b.due!).slice(0, 16)
    if (!slots.length || slots[0].due! > start) return
    // New changes during the await get a new deadline and invalidate that slot's response.
    const versions = new Map(slots.map(slot => [slot, { version: slot.version, due: slot.due! }]))
    for (const slot of slots) slot.due = undefined
    let roster: PlayerSession[]
    let timer: NodeJS.Timeout | undefined
    try {
      roster = await Promise.race([this.port.roster(), new Promise<PlayerSession[]>((_, reject) => {
        timer = setTimeout(() => reject(Error('timeout')), 4500).unref()
      })])
    } catch (error) {
      this.trace.step(0, {stage:'skipped', reason:'Roster unavailable'})
      for (const slot of slots) this.retry(slot)
      throw error
    } finally { clearTimeout(timer) }
    if (!this.current()) return
    const agents = new Map<string, PlayerSession | undefined>()
    for (const a of roster.slice(0, 1000)) agents.set(a.id, agents.has(a.id) ? undefined : a)
    const read = (slot: Slot, changed = 0): Review | undefined => {
      const agent = agents.get(slot.agent)
      if (!agent || agent.machineId !== slot.machine || slot.engine !== agent.engine ||
          agent.status === 'offline' || !this.port.bound(agent, slot.session)) {
        if (changed) {
          this.trace.step(0, {stage:'skipped', reason:'Session unavailable or changed'})
          this.retry(slot)
        }
        return
      }
      const events = slot.events.slice()
      const groups = this.port.related(agent, events)
      slot.links = groups
      if (changed) slot.references = references(events)
      const memory = sessionFacts(events.slice(events.length - changed).filter(e => e.text).map(e => ({
        role: e.kind === 'request' ? 'request' : 'agent', text: e.text,
      })))
      slot.name = agent
      return { slot, version: slot.version, agent, work: { groups, events, changed, memory, gap: slot.gap } }
    }
    const pending: Review[] = []
    for (const slot of slots) {
      if (versions.get(slot)?.version !== slot.version || this.slots.get(key(slot.machine, slot.agent)) !== slot) continue
      const row = read(slot, Math.min(slot.events.length, slot.version - slot.reviewed))
      if (row) pending.push(row)
    }
    if (!pending.length) return
    const rows = this.batch(pending, versions, start, read)
    await this.recover(rows)
    for (let i = rows.length - 1; i >= 0; i--) if (!this.fresh(rows[i])) rows.splice(i, 1)
    const affected = new Set(rows.filter(row => row.work.changed).map(row => row.slot))
    if (!affected.size) return

    rows.sort((a,b) => a.agent.id.localeCompare(b.agent.id))
    for (const row of rows) row.slot.reviewed = row.version
    const batch = this.batchNumber = this.trace.start(rows,this.port.source)
    const result = await manage(rows.map(r => r.work), this.port.ask, this.controller.signal,
      step => this.trace.step(batch, step))
    if (!this.current()) return
    this.trace.step(batch, {stage:'assessment', issues:result.issues.map(issue => ({
      ...issue, source: result.proposed.has(issue.row) ? 'model' : 'local',
    }))})
    const issues = new Map(result.issues.map(i => [i.row, i]))
    for (const [i, row] of rows.entries()) {
      const { slot } = row
      const problem = issues.get(i + 1)
      const related = problem?.related ? rows[problem.related - 1] : undefined
      if (!this.fresh(row) || related && !this.fresh(related)) {
        this.trace.step(batch, {stage:'action', row:i+1, action:'Newer evidence arrived. Discarded.'})
        continue
      }
      const before = slot.card
      if (!affected.has(slot) && !(before?.peer && affected.has(before.peer)) && !(related && affected.has(related.slot))) continue
      if (before?.delivered && before.followup) {
        const { suite } = before.followup
        const result = row.work.changed && row.work.events.slice(-row.work.changed)
          .findLast(e => e.kind === 'result' && e.check && suiteOf(e.check) === suite)
        if (result && (result.failed || result.error)) {
          this.finish(slot, 'Rerun still failing')
          await this.offer(row, {row:i+1,kind:'repeated',options:['owner','check']}, undefined, false, true)
          continue
        }
        if (result && result.failed === 0 && result.passed) {
          this.finish(slot, 'Rerun passed ' + result.passed + ' of ' + result.passed + '.')
        }
        if (!problem || problem.kind === 'repeated') continue
      }
      if (!problem) {
        if (before?.peer && (before.issue === 'conflict' || before.issue === 'dependency')) {
          const peer = rows.find(r => r.slot === before.peer)
          if (peer && this.fresh(peer) && !changedRelation(before.issue, row.work) && !changedRelation(before.issue, peer.work)) {
            before.stale = false
            continue
          }
        }
        if (result.model || (before?.issue === 'repeated' ? slot.events.at(-1)?.failed === 0 : confirmsResolution(row.work)))
          this.finish(slot, 'No longer waiting')
        continue
      }
      if (before?.escalated && problem.kind === 'repeated') {
        before.stale = false
        continue
      }
      if (before?.issue === 'repeated' && problem.kind === 'repeated' && before.delivered) {
        if (row.work.changed && row.work.events.slice(-row.work.changed).some(e=>e.kind === 'result' && (e.failed || e.error)))
          await this.offer(row, problem, related, false, true)
        continue
      }
      if (before?.issue === problem.kind && before.peer === related?.slot) {
        before.stale = false
        if (problem.kind === 'repeated') continue
        if (problem.kind === 'conflict' || problem.kind === 'dependency') continue
        const last = slot.events.findLast(e => e.kind === 'progress' && urgent(e))
        if (last && before.row.text.startsWith(dialText(last.text, 124))) continue
      }
      await this.offer(row, problem, related, result.proposed.has(i + 1))
    }
    const { sessions, changes, context } = result.stats
    this.trace.step(batch, {stage:'done', ...result.stats, model:result.model, ms:Date.now()-start})
    this.port.log('chief review sessions=' + sessions + ' issues=' + issues.size +
      ' model=' + Number(result.model) + ' ms=' + (Date.now() - start) + ' changes=' + changes + ' context=' + context)
  }

  private retry(slot: Slot) {
    if (slot.due !== undefined || !this.current()) return
    if (slot.retried) {
      slot.gap = true
      this.port.log('chief review missing source')
      return
    }
    slot.retried = true
    slot.due = Date.now() + 1500
  }

  private fresh({ slot, agent, version }: Review) {
    return this.current() && slot.version === version && this.slots.get(key(slot.machine, slot.agent)) === slot &&
      this.port.bound(agent, slot.session)
  }

  private covered(id: string) {
    return this.port.existing().some(row => row.agentId === id && row.takes)
  }

  private async offer(review: Review, problem: Issue, related: Review | undefined, model: boolean, rerun = false) {
    const { agent, slot } = review
    const { policy } = this.port
    const kind = problem.kind
    const pass = kind === 'repeated' && !rerun && related
      ? related.work.events.findLast(e => e.kind === 'result' && e.check)?.passed : undefined
    const options = problem.options.map(o => pass && o === 'check' ? 'Compare settings and rerun' : actions[o])
    const repeat = kind === 'repeated' && !rerun ? freshRepeat(review.work, Date.now()) : undefined
    const facts = context(kind, review.work, repeat)
    const prompt = rerun ? 'The check is still failing after a follow-up.'
      : facts.prompt + (pass ? ' A matching run passed with different settings.' : '')
    const batch = this.batchNumber
    let source = rerun ? 'rerun' : 'default'
    const pick = rerun ? problem.options.indexOf('owner') : await policy.choose(prompt, options, origin => {source = origin})
    const action = (action:string) => this.trace.step(batch, {stage:'action', row:problem.row, action})
    if (!this.fresh(review) || related && !this.fresh(related)) {
      action('Evidence changed while choosing. Discarded.')
      return
    }
    this.trace.step(batch, {stage:'policy', row:problem.row, pick, options, source, evidence:prompt, mode:policy.mode('testHelp')})
    this.finish(slot, 'A newer decision replaced this one')
    const id = 'c_' + randomBytes(6).toString('hex')
    const last = slot.events.findLast(e => e.kind === 'progress' && urgent(e))
    const reasonText = kind === 'blocked' || kind === 'limit' ? last?.text || prompt : prompt
    const other = related && !rerun ? ' With ' + dialText(related.agent.name, 36) + '.' : ''
    const advice = options[pick]
    const evidence = pass && related
      ? 'Same check failed twice. ' + dialText(related.agent.name, 32) + ' passed ' + pass + '/' + pass + ' with different settings.'
      : dialText(reasonText, 124) + other
    const text = noticeSummary(evidence + ' ' + advice + '?')
    const row: NeedRow = { id, agentId: agent.id, engine: agent.engine, kind: 'card', at: Date.now(),
      text, full: text, where: 'Chief', takes: true, act: ['codex','claude'].includes(agent.engine) ? 'v' : '' }
    policy.predicted(id, prompt, options, pick)
    const card: Card = { batch, index:problem.row, row, issue: kind, peer: related?.slot, escalated: rerun }
    this.cards.set(id, slot)
    slot.card = card
    if (this.covered(agent.id)) { action('Existing question covers this worker'); return }
    // Only fixed messages are eligible. No generated text or raw test output
    // crosses from one session into another.
    if (row.act && problem.options[pick] === 'check' && repeat?.check && !slot.gap && !facts.approval && model &&
        policy.mode('testHelp') === 'act' && agent.status !== 'question') {
      const message = pass
        ? 'A related worker reported ' + pass + ' of ' + pass + ' passing on the same build and hardware with different settings. Compare settings without changing them. If authorized, rerun the same check and report the result.'
        : progressRequest
      card.followup = { suite: suiteOf(repeat.check), message }
      const result = await this.dispatch(slot, card, message)
      if (!result.ok) {
        card.followup = undefined
        action('Delivery unconfirmed')
      }
      if (result.ok || !this.fresh(review)) return
    }
    this.port.changed()
    action('Sent to Decisions')
  }

  rows() {
    if (!this.current() || !this.cards.size) return []
    const covered = new Set(this.port.existing().filter(row => row.takes).map(row => row.agentId))
    const rows: NeedRow[] = []
    for (const slot of this.cards.values()) {
      if (slot.name && slot.card && !slot.card.gone && !covered.has(slot.agent) && this.port.bound(slot.name, slot.session))
        rows.push(slot.card.row)
    }
    return rows
  }

  ignore(id: string) {
    const slot = this.cards.get(id)
    if (!this.current() || !slot?.card || slot.card.gone || slot.card.sending) return false
    slot.card.gone = true
    this.trace.step(slot.card.batch, {stage:'outcome', row:slot.card.index, action:'Dismissed'})
    this.port.policy.outcome(id, 'Dismissed')
    this.port.changed()
    return true
  }

  pin(id: string, agent: string) {
    const slot = this.cards.get(id)
    if (!slot?.card || slot.card.stale || slot.due !== undefined || slot.card.peer?.due !== undefined || agent !== slot.agent || !slot.name || slot.card.sending || !this.rows().includes(slot.card.row)) return
    const { row } = slot.card
    if (slot.engine !== 'codex' && slot.engine !== 'claude') return
    this.port.policy.review(id)
    return slot.card.pin ??= { id, agentId: agent, session: slot.engine + ':' + slot.session, engine: slot.engine,
      at: row.at, line: row.text, full: row.full }
  }

  async answer(pin: ReplyPin, words: string): Promise<SendOutcome> {
    const slot = this.cards.get(pin.id)
    if (!slot?.card || slot.card.pin !== pin || slot.due !== undefined || slot.card.peer?.due !== undefined || !words.trim() || !this.current()) return { ok: false }
    return this.dispatch(slot, slot.card, words)
  }

  private async dispatch(slot: Slot, card: Card, words: string): Promise<SendOutcome> {
    const agent = slot.name
    if (!agent || card.gone || card.sending || this.covered(slot.agent) || !this.port.bound(agent, slot.session)) return { ok: false }
    card.sending = true
    try {
      const peer = card.peer
      if (!await this.port.verify(agent, slot.session, this.controller.signal)) return { ok: false }
      if (peer && (!peer.name || !await this.port.verify(peer.name, peer.session, this.controller.signal) ||
          !this.port.bound(peer.name, peer.session))) return { ok:false }
      if (!this.current() || slot.card !== card || card.stale || slot.due !== undefined || card.gone || this.covered(slot.agent) ||
          !this.port.bound(agent, slot.session) || card.peer?.due !== undefined ||
          (!card.pin && this.port.policy.mode('testHelp') !== 'act')) return { ok: false }
      const sent = await this.port.send(agent, words)
      if (slot.card === card && this.current() && sent.ok) {
        card.gone = card.delivered = true
        if (card.followup) {
          card.peer = undefined
          this.port.policy.delivered(card.row.id, agent, !!sent.queued)
        } else this.port.policy.outcome(card.row.id, sent.queued ? 'Queued' : 'Delivered, awaiting result')
        this.trace.step(card.batch, {stage:'outcome', row:card.index,
          action:(card.pin ? 'Owner reply' : 'Test help') + (sent.queued ? ' queued' : ' delivered')})
        this.port.changed()
      }
      return sent
    } catch (e) {
      this.port.log('chief delivery unconfirmed · ' + errorKind(e))
      return { ok: false }
    } finally {
      card.sending = false
    }
  }
}
