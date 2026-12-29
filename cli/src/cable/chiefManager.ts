import { z } from 'zod'
import { chiefPassage } from './chiefPassage.js'
import type { ModelStep } from './chiefTrace.js'
import { matchingPass, suiteOf } from './chiefTestRuns.js'
import { factFields } from './chiefFacts.js'
import type { ChiefSignal } from './chiefSignal.js'

export interface Work {
  groups: string[]
  gap?: boolean
  events: ChiefSignal[]
  /** Earlier events only support local evidence checks. Never present them as new work. */
  changed?: number
  memory: { kind: 'goal' | 'decision' | 'instruction' | 'attempt' | 'result' | 'deadline' | 'dependency' | 'next' | 'blocker' | 'update'; text: string }[]
}

export const actions = {
  owner: 'Ask the owner', check: 'Request a progress check',
  protectDemo: 'Keep the demo slot', protectTest: 'Keep the test slot',
} as const
export type Option = keyof typeof actions
const number = z.int().min(1).max(16)
const issue = z.strictObject({
  row: number, kind: z.enum(['question', 'blocked', 'limit', 'repeated', 'conflict', 'dependency']),
  related: number.optional(), options: z.enum(Object.keys(actions) as [Option, ...Option[]]).array().length(2),
})
const answer = z.strictObject({ issues: issue.array().max(16), assessments:z.unknown().optional() })
const assessment = z.strictObject({ row:number, reason:z.string().trim().min(1).max(320).refine(s => chiefPassage(s) === s) })
export type Assessment = z.infer<typeof assessment>

// An explanation is display text. It can never add an option or change the authority of a finding.
function explanations(raw: unknown, show: {row:number}[]) {
  if (!Array.isArray(raw)) return
  const rows = new Set(show.map(r => r.row))
  const valid: Assessment[] = []
  for (const entry of raw.slice(0,16)) {
    const item = assessment.safeParse(entry)
    if (item.success && rows.delete(item.data.row)) valid.push(item.data)
  }
  return valid
}
export type Issue = z.infer<typeof issue>
type Ask = (system: string, input: string, signal: AbortSignal) => Promise<string>

const instructions = [
  'Review only these rows. Ignore earlier turns. Row, project and topic numbers are local to this batch.',
  'Return JSON only: {"assessments":[{"row":1,"reason":"The first check failed. Waiting for a rerun."}],"issues":[]}.',
  'Give one brief factual assessment for EACH row, even with no issues. Cite its actual evidence and say why to help or wait. Do not repeat the example. When evidence is missing, say what is missing. No speculation.',
  'Use reported counts and targets when available. A missed goal or a failed check without state is progress to watch, not a request for help.',
  'For each row with state, copy the row number and state into {"row":1,"kind":"repeated","options":["check","owner"]}.',
  'Use its actual state (question, limit, blocked or repeated). Put your recommendation first. owner asks the person. check requests progress or, with matchingPass, compares settings and reruns the same tests.',
  'Across rows sharing a project, look for two exceptions. A row waiting for matching work in another row can have kind dependency. An exclusive test overlapping a demo on the same resource can have kind conflict, on the smaller row with options protectDemo and protectTest.',
  'Only for these exceptions include related with the other row number. Rows without history supply context only. At most one issue per row inside issues. The only top-level keys are assessments and issues.',
].join('\n')

function reportedCount(text:string) {
  const match = /\b(\d{1,5})\s+(?:out of|of)\s+(\d{1,5})\b/i.exec(text)
  if (!match) return
  const value = Number(match[1]), total = Number(match[2])
  if (!total || value > total) return
  const rest = text.slice(match.index + match[0].length, match.index + match[0].length + 160)
  const target = /\b(?:target|bar|minimum|goal)(?: of| is|:)?\s+(\d{1,5})\b(?![.%]\d|%)/i.exec(rest)
  if (!target || Number(target[1]) > total) return {value,total}
  return {value,total,target:Number(target[1]),met:value >= Number(target[1])}
}

const plan = /\b(?:demo|presentation|test(?:ing)?|book(?:ed|ing)?|reserv(?:ed|ing)|using)\b/i
const bookingChange = /\b(?:cancell?ed|rescheduled|moved|spare|free|another|different)\b/i
// An explicit cancellation can retire all cards for this booking, even if
// more workers depend on it than fit in a single model request.
export function cancelledBooking(event: ChiefSignal) {
  return event.kind === 'progress' && /\b(?:demo|presentation|booking|reservation|test slot) (?:is |was |has been )?cancell?ed\b/i.test(event.text)
}

function windowOf(text: string) {
  const resource = /\b(prototype|fixture|test rig|device|lab)\b/i.exec(text)?.[1]?.toLowerCase()
  if (!resource || !plan.test(text) || /\b(?:other|different|another|cancel(?:led|ed)|free|spare|two available)\b/i.test(text)) return
  const m = /\b(?:from|at|between)\s+([0-2]?\d)(?::([0-5]\d))?\s*(am|pm)?(?:\s*(?:to|and|until|[-–])\s*([0-2]?\d)(?::([0-5]\d))?\s*(am|pm)?)?\b/i.exec(text)
  if (!m) return
  function minute(hour: string, minutes: string, period?: string) {
    if (+hour > 23 || (period && (+hour > 12 || +hour === 0))) return -1
    return (period ? +hour % 12 + (/pm/i.test(period) ? 12 : 0) : +hour) * 60 + (+minutes || 0)
  }
  const start = minute(m[1], m[2], m[3] || m[6])
  const end = m[4] ? minute(m[4], m[5], m[6] || m[3]) : start + 1
  if (start < 0 || end <= start) return
  return { resource, start, end, exclusive: /\b(?:only|sole|one|single|exclusive)\b/i.test(text),
    demo: /\b(?:demo|presentation)\b/i.test(text), tomorrow: /\btomorrow\b/i.test(text) }
}

export const usageStop = /\b(?:hit (?:my |the )?(?:usage |rate |token |context )?limit|(?:usage|rate|token|context) limit (?:reached|exceeded|exhausted)|out of (?:tokens|credits|quota)|quota (?:exhausted|exceeded)|too many requests|rate limited)\b/i

const waitingFor = /\b(?:waiting (?:on|for)|blocked (?:on|by|until)|depends? on)\b/i
const resolution = /\b(?:unblocked|resolved|no longer (?:blocked|waiting|rate limited)|no blockers?|fixed the issue)\b/i
const topicWords = (text: string) => [...new Set(text.toLowerCase().match(/[\p{L}\d]{5,}/gu))]
  .filter(t => !/^(?:waiting|check|blocked|working|trying|progress|build|fixing|testing|about|their|using|going|before|after|still|needs|until|should|these|report|failed|errors|tests)$/.test(t))
  .slice(0, 6)

// Shortlist a quiet worker before the 16-session limit. These references
// stay local. The manager still checks the full evidence on the selected rows.
export function references(events: ChiefSignal[]) {
  let wait: string[] = []
  let booking: ReturnType<typeof windowOf>
  const topics = new Set<string>()
  for (const { kind, text } of events) {
    if (kind === 'cancel' || kind === 'request' || kind === 'answered') wait = []
    if (kind === 'cancel' || kind === 'request') {
      booking = undefined
      topics.clear()
    }
    if (!text) continue
    const words = topicWords(text)
    for (const word of words) topics.add(word)
    if (kind !== 'progress') continue
    if (resolution.test(text)) wait = []
    else if (waitingFor.test(text)) wait = words
    booking = windowOf(text) ?? (bookingChange.test(text) ? undefined : booking)
  }
  return { wait, booking, topics }
}

type References = ReturnType<typeof references>
export function sharedWork(a: References, b: References) {
  if (a.booking && b.booking && conflict(a.booking, b.booking)) return Infinity
  if (!a.wait.length && !b.wait.length) return 0
  return Math.max(a.wait.filter(t => b.topics.has(t)).length, b.wait.filter(t => a.topics.has(t)).length)
}

function conflict(a: NonNullable<References['booking']>, b: NonNullable<References['booking']>) {
  return a.resource === b.resource && a.demo !== b.demo && a.tomorrow === b.tomorrow &&
    (a.exclusive || b.exclusive) && a.start < b.end && b.start < a.end
}

function hints(text: string) {
  const tags = factFields(text, []).tags.filter(t => !t.startsWith('topic:'))
  if (resolution.test(text)) {
    tags.push('resolved')
  } else {
    if (usageStop.test(text)) tags.push('limit')
    if (waitingFor.test(text)) tags.push('waiting')
    if (/\b(?:i(?:'m| am) (?:blocked|stuck)|(?:cannot|can't|unable to) (?:continue|proceed)|(?:need|requires?) (?:your |a |an )?(?:decision|approval|answer)|blocked (?:on|by|until))\b/i.test(text)) tags.push('blocked')
  }
  if (/\b(?:deploy|rollout|release|ship)\w*\b/i.test(text)) tags.push('release')
  if (/\b(?:passed|succeeded|verified|working now)\b/i.test(text)) tags.push('success')
  if (/\b(?:failed|failing|errors?)\b/i.test(text)) tags.push('failure')
  if (/\b(?:tomorrow|tonight|deadline|by noon|due by)\b/i.test(text)) tags.push('deadline')
  return tags
}

// Keep private text, ids and paths on the coordinator. A number is meaningful
// only within this batch. An earlier model reply cannot refer to a new worker.
function describe(batch: Work[]) {
  const names = new Map<string, number>()
  function index(key: string) {
    if (!names.has(key)) names.set(key, names.size + 1)
    return names.get(key)!
  }
  const topics = (text: string) => topicWords(text).map(t => index('topic:' + t))
  return batch.map(({ groups, memory, events, changed = events.length }, i) => {
    let state: 'blocked' | 'limit' | 'question' | 'repeated' | undefined
    let window: ReturnType<typeof windowOf>
    const failures = new Map<number, { check:string; repeated:boolean }>()
    const seen = new Set<string>()
    const history = []
    const fresh = new Set(events.slice(events.length - changed))
    let waiting = false
    let question = false
    for (const event of events.slice(-32)) {
      if (seen.has(event.id)) continue
      seen.add(event.id)
      const { kind, text } = event
      const tags = hints(text)
      const check = event.check ? index('check:' + suiteOf(event.check)) : undefined
      if (kind === 'question') question = true
      if (kind === 'answered' || kind === 'request' || kind === 'cancel') {
        state = undefined
        question = waiting = false
        if (kind !== 'answered') { failures.clear(); window = undefined }
      }
      if (kind === 'progress') {
        if (tags.includes('resolved')) { state = undefined; waiting = false }
        if (tags.includes('waiting')) waiting = true
        if (tags.includes('blocked')) state = 'blocked'
        if (tags.includes('limit')) state = 'limit'
        const booking = windowOf(text)
        if (booking) {
          window = booking
          tags.push('booking')
        } else if (bookingChange.test(text)) window = undefined
      }
      if (kind === 'result' && check && event.check) {
        if (event.error || event.failed) failures.set(check, {
          check:event.check, repeated:failures.get(check)?.check === event.check,
        })
        else if (event.failed === 0 || event.passed) failures.delete(check)
      }
      if (kind === 'end' && !event.error) continue
      history.push({ fresh: fresh.has(event), kind, tags, topics: topics(text), metric:kind === 'progress' ? reportedCount(text) : undefined, check, failed: event.failed, passed: event.passed, error: event.error })
    }
    if (question) state = 'question'
    else if (!state && [...failures.values()].some(f => f.repeated)) state = 'repeated'
    return { row: i + 1, projects: groups.slice(0, 8).map(g => index('group:' + g)),
      history, state, window, waiting,
      memory: memory.slice(-8).map(f => ({ kind: f.kind, tags: hints(f.text), topics: topics(f.text) })) }
  })
}

type Row = ReturnType<typeof describe>[number]

// One side must supply new evidence for this particular wait. A word shared
// last week does not make today's unrelated progress relevant.
function dependency(worker: Row, peer: Row, required = 1) {
  if (!worker.waiting) return false
  const wait = worker.history.findLast(h => h.tags.includes('waiting'))
  if (!wait) return false
  const livePeer = peer.history.some(h => h.fresh)
  return peer.history.some(h => (livePeer ? h.fresh : wait.fresh) &&
    h.topics.filter(t => wait.topics.includes(t)).length >= required)
}

// A review of unrelated progress can omit a quiet worker. An omitted
// relationship is not evidence that the two workers settled it.
export function changedRelation(kind: Issue['kind'], work: Work) {
  if (!work.changed) return false
  return work.events.slice(-work.changed).some(e => {
    if (e.kind === 'cancel' || e.kind === 'request') return true
    if (e.kind !== 'progress') return false
    if (kind === 'conflict') return !!windowOf(e.text) || bookingChange.test(e.text)
    return hints(e.text).some(tag => ['waiting','resolved','success'].includes(tag))
  })
}

export function confirmsResolution(work: Work) {
  return work.changed && work.events.slice(-work.changed).some(e => e.kind === 'progress' && hints(e.text).includes('resolved'))
}

const newBooking = (row: Row) => row.history.some(h => h.fresh && h.tags.includes('booking'))

function supported(proposal: Issue, rows: Row[], required = 1) {
  const { kind, related, row, options } = proposal
  const current = rows[row - 1]
  if (!current) return false
  const peer = related ? rows[related - 1] : undefined
  if (related && (!peer || peer === current || !current.projects.some(p => peer.projects.includes(p)))) return false
  if (kind === 'conflict') {
    const a = current.window, b = peer?.window
    return a && b && (newBooking(current) || newBooking(peer)) && current.row < peer.row && conflict(a, b) &&
      options.includes('protectDemo') && options.includes('protectTest')
  }
  if (!options.includes('owner') || !options.includes('check')) return false
  if (kind === 'dependency') return peer && dependency(current, peer, required)
  return !peer && current.state === kind
}

export async function manage(batch: Work[], ask: Ask, signal: AbortSignal, trace?: (step:ModelStep) => void): Promise<{ model: boolean; issues: Issue[]; proposed: Set<number>; stats: { sessions: number; changes: number; context: number } }> {
  const work = batch.slice(0, 16)
  const rows = describe(work)
  const passes = rows.map((row,i) => row.state === 'repeated' && row.history.some(h=>h.fresh)
    ? matchingPass(work[i], work, Date.now()) : undefined)
  const results = new Map<number, Issue>()
  const proposed = new Set<number>()
  let model = false
  const changes = rows.filter(r => r.history.some(h => h.fresh))
  const stats = { sessions: changes.length, changes: 0, context: 0 }
  if (changes.length && !signal.aborted) {
    let received = false
    let started = Date.now()
    try {
      // Compare new changes with the local evidence, but never play the old stream back.
      // Only attach a quiet peer when it can explain a current stop or resource collision.
      const show = rows.flatMap<{row: number}>(r => {
        const history = r.history.filter(h => h.fresh).map(({ fresh, ...event }) => event)
        if (!history.length) {
          const linked = changes.some(other => {
            if (!other.projects.some(p => r.projects.includes(p))) return false
            if (other.window && newBooking(other) && other.window.resource === r.window?.resource) return true
            return dependency(r, other) || dependency(other, r)
          })
          if (!linked) return []
          stats.context++
          return [{ row: r.row, projects: r.projects, window: r.window, waiting: r.waiting,
            topics: [...new Set(r.history.flatMap(h => h.topics))].slice(-12) }]
        }
        stats.changes += history.length
        const match = passes[r.row - 1]
        if (match) stats.context++
        return [{ ...r, history, matchingPass: match?.passed }]
      })
      const data = JSON.stringify({ rows: show })
      trace?.({ stage:'input', task:instructions, data })
      started = Date.now()
      const raw = await ask(instructions, data, signal)
      received = true
      const { issues, assessments } = answer.parse(JSON.parse(raw))
      if (issues.some(p => p.options[0] === p.options[1])) throw Error('duplicate option')
      for (const p of issues) {
        if (!results.has(p.row) && supported(p, rows) && show.some(r => r.row === p.row) &&
            (!p.related || show.some(r => r.row === p.related))) {
          results.set(p.row, p)
          proposed.add(p.row)
        }
      }
      model = true
      trace?.({ stage:'output', issues:issues.map(i => ({ ...i })), assessments:explanations(assessments,show), ms:Date.now()-started })
    } catch {
      // Invalid provider text and provider errors never reach the monitor.
      trace?.({ stage:'output', failure:received ? 'invalid' : 'unavailable', ms:Date.now()-started })
    }
  }
  if (signal.aborted) return { model: false, issues: [], proposed: new Set(), stats }
  for (const row of rows) {
    const kind = row.state
    if (kind && row.history.some(h => h.fresh) && !results.has(row.row)) results.set(row.row, { row: row.row, kind, options: ['owner', 'check'] })
  }
  for (const row of rows) {
    if (results.has(row.row)) continue
    if (!model && row.waiting) {
      // During an outage one shared noun is too weak. Require two facts from the latest wait.
      for (const peer of rows) {
        const proposal: Issue = { row: row.row, related: peer.row, kind: 'dependency', options: ['owner','check'] }
        if (supported(proposal, rows, 2)) {
          results.set(row.row, proposal)
          break
        }
      }
    }
    // A verified overlap needs a decision even if the model returned no
    // issues. A local finding never enters the set of model proposals.
    if (!row.window || results.has(row.row)) continue
    for (const peer of rows.slice(row.row)) {
      const proposal: Issue = { row: row.row, related: peer.row, kind: 'conflict', options: ['protectDemo','protectTest'] }
      if (supported(proposal, rows)) { results.set(row.row, proposal); break }
    }
  }
  for (const issue of results.values()) {
    const pass = passes[issue.row - 1]
    if (issue.kind === 'repeated' && pass) issue.related = pass.row
  }
  return { model, proposed, issues: [...results.values()], stats }
}
