import type { ChiefLearning } from './chiefLearning.js'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { atomicWriteJson, requireState } from '../lib/secureState.js'
import { maskSecrets } from '../lib/secretMask.js'

const mode = z.enum(['ask', 'recommend', 'act'])
const category = z.enum(['alerts', 'followups', 'replies', 'testHelp'])
const revision = z.number().int().nonnegative().safe()
const line = z.string().min(1).max(240)
const item = z.object({ id: z.string().uuid(), text: line }).strict()
const comparison = z.object({ prompt: line, chosen: line, rejected: line }).strict()
const prediction = z.object({
  key: z.string().regex(/^[0-9a-f]{64}$/), prompt: line, options: line.array().min(2).max(5),
  chosen: z.number().int().nonnegative(), outcome: line.optional(),
  receipt: z.object({ at: revision, worker: z.string().regex(/^[0-9a-f]{64}$/), queued: z.boolean() }).strict().optional(),
}).strict().refine(p => p.chosen < p.options.length && safeOptions(p.prompt, p.options))
const saved = z.object({
  version: z.literal(1), revision,
  training: z.object({
    active: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    attempted: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    erase: z.boolean().optional(),
  }).strict().optional(),
  modes: z.object({ alerts: mode, followups: mode, replies: mode, testHelp: mode.default('ask') }).strict(),
  preferences: item.array().max(32),
  pending: prediction.array().max(32).optional(),
  history: item.extend({ pair: comparison.optional(), prediction: prediction.optional() }).array().max(128),
}).strict()
const request = z.discriminatedUnion('op', [
  z.object({ op: z.literal('get') }).strict(),
  z.object({ op: z.literal('mode'), category, mode, revision }).strict(),
  z.object({ op: z.literal('forget'), id: z.string().uuid(), revision }).strict(),
])
type State = z.infer<typeof saved>
type Entry = State['history'][number]
const defaults: State['modes'] = { alerts: 'recommend', followups: 'ask', replies: 'ask', testHelp: 'ask' }
export type Comparison = z.infer<typeof comparison>
export const chiefFile = (root: string, owner: string) =>
  join(root, 'chief-' + createHash('sha256').update(owner).digest('hex').slice(0, 32) + '.json')

const short = (text: string) => maskSecrets(text.replace(/Lamp_[a-zA-Z0-9_-]+/g, '[private]')).text
  .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240)
const credentials = /\b(?:token|password|private key|credential|api key)\b/i
const privateText = (s: string) => /\[(?:secret|private|redacted|masked)/i.test(s) || credentials.test(s)
const once = /\b(?:this (?:time|once)|(?:only |just )(?:for )?(?:today|once)|today only|one[- ]off)\b/i
const decisionKey = (id: string) => typeof id === 'string' && id.length <= 512 && id.trim()
  ? createHash('sha256').update(id).digest('hex') : ''
type Worker = { id:string; machineId:string; name:string }
const workerKey = (worker: Worker) => createHash('sha256')
  .update(JSON.stringify([worker.machineId, worker.id, worker.name])).digest('hex')
const lower = (s: string) => s.toLowerCase()

// Never let two scopes or actions collapse into one through clipping or masking.
function safeOptions(prompt: string, options: string[]) {
  return Array.isArray(options) && options.length >= 2 && options.length <= 5 &&
    [prompt, ...options].every(s => typeof s === 'string' && s.length > 0 && s.length <= 240 &&
      short(s) === s && !privateText(s)) && new Set(options.map(lower)).size === options.length
}

// Leave room for preferences and JSON indentation under the 512 KiB read limit.
// Unseen predictions have their own budget so they cannot evict corrections.
function bounded<T>(rows: T[], count: number, kib: number) {
  let bytes = 0
  return rows.slice(0, count).filter(row => {
    bytes += Buffer.byteLength(JSON.stringify(row, null, 2))
    return bytes <= kib * 1024
  })
}

export class ChiefPolicy {
  private data: State
  private last?: { prompt: string; action: string; until: number; key?: string }
  private learning?: ChiefLearning
  private closed = false
  constructor(private readonly file: string, learning?: ChiefLearning) {
    this.data = requireState(file, text => {
      if (Buffer.byteLength(text) > 512 * 1024) throw Error('Oversize policy')
      return saved.parse(JSON.parse(text))
    }) ?? { version: 1, revision: 0, modes: { ...defaults }, history: [], preferences: [] }
    this.setLearning(learning)
  }
  // Desktop can disable training while the paired Pro still holds this policy.
  setLearning(learning?: ChiefLearning) {
    this.learning?.close()
    this.learning = learning
    learning?.restore(this.data.training ?? {}, training => this.write({ ...this.data, training }))
    this.teach()
  }
  close() {
    this.closed = true
    this.end()
    this.learning?.close()
  }
  // An index only. The caller must still check the live permission and recipient.
  async choose(prompt: string, options: string[], source?: (origin: 'correction' | 'trained') => void): Promise<number> {
    if (this.closed || !safeOptions(prompt, options)) return 0
    const { history, revision } = this.data
    const latest = history.find(h => h.pair?.prompt === prompt && (h.prediction || h.pair.rejected !== 'Notify now'))
    if (latest?.pair) {
      const index = options.map(lower).indexOf(lower(latest.pair.chosen))
      if (index >= 0) {
        source?.('correction')
        return index
      }
    }
    const learning = this.learning
    if (!learning) return 0
    const offered = [...options]
    let scored = false
    const selected = await learning.choose(prompt, offered, () => { scored = true })
    if (this.closed || learning !== this.learning || revision !== this.data.revision ||
      options.length !== offered.length || offered.some((s, i) => options[i] !== s)) return 0
    if (scored) source?.('trained')
    return selected
  }
  rank(prompts: string[]) {
    // The last explicit timing correction for this exact notice wins, even
    // offline. A duplicate label cannot safely identify one decision.
    const timing = new Map<string, number>()
    for (const { pair, prediction } of this.data.history) {
      if (prediction || pair?.rejected !== 'Notify now' || timing.has(pair.prompt)) continue
      if (pair.chosen === 'Notify earlier') timing.set(pair.prompt, -1)
      if (pair.chosen === 'Wait') timing.set(pair.prompt, 1)
    }
    if (timing.size && prompts.length > 1 && prompts.length <= 16) {
      const order = prompts.map((prompt, i) =>
        prompts.indexOf(prompt) === i && prompts.lastIndexOf(prompt) === i ? timing.get(prompt) ?? 0 : 0)
      if (order.some(Boolean)) return Promise.resolve(order.indexOf(Math.min(...order)) + 1)
    }
    return this.learning?.rank(prompts)
  }
  mode(key: z.infer<typeof category>) { return this.data.modes[key] }
  view() {
    const { revision, modes, preferences, history } = this.data
    return { revision, modes: { ...modes }, preferences: preferences.map(p => ({...p})),
      history: history.slice(0, 20).map(({ id, text, prediction }) => ({
        id, text: prediction?.outcome ? short(text.slice(0, 140) + ' · ' + prediction.outcome) : text,
      })) }
  }
  examples(): Comparison[] {
    return this.data.history.flatMap(h => h.pair ? [{ ...h.pair }] : []).reverse()
  }
  private teach(erase = false) {
    this.learning?.changed(this.data.history.flatMap(({ pair, prediction }) => {
      if (!pair) return []
      // A late alert means the owner wanted it now instead of waiting.
      // A named action can have the same words without that meaning.
      if (!prediction && pair.chosen === 'Notify earlier' && pair.rejected === 'Notify now')
        return [{ prompt: pair.prompt, chosen: 'Notify now', rejected: 'Wait' }]
      return [{ ...pair }]
    }).reverse(), erase)
  }
  context() {
    return { preferences: this.data.preferences.slice(0, 12).map(p => p.text),
      corrections: this.examples().slice(-4).map(({ prompt, chosen }) => ({ situation: prompt, preferred: chosen })) }
  }
  private write(next: State) {
    if (this.closed) return
    if (next.pending && next.pending !== this.data.pending)
      next.pending = next.pending.length ? bounded(next.pending, 32, 64) : undefined
    const changed = next.history !== this.data.history
    if (changed) next.history = bounded(next.history, 128, 384)
    const pairs = changed ? new Set(next.history.map(h => h.pair)) : undefined
    const erase = !!pairs && (this.data.history.some(h => h.pair && !pairs.has(h.pair)) ||
      (!next.history.length && !!this.data.training?.active))
    // Private bookkeeping must not invalidate a Desktop edit or cancel an alert ranking.
    const visible = changed || next.modes !== this.data.modes || next.preferences !== this.data.preferences
    const state = { ...next, revision: this.data.revision + Number(visible), training: erase ? { erase: true } : next.training }
    // A replacement throws on any failed write or flush, so publish the revision only after it returns.
    atomicWriteJson(this.file, state, 'trust')
    this.data = state
    if (changed) this.teach(erase)
  }
  edit(change: z.infer<typeof request>) {
    if (this.closed) return { error: 'CHIEF_UNAVAILABLE' }
    const state = this.data
    if (change.op !== 'get' && change.revision !== state.revision) return { error: 'CHIEF_CHANGED' }
    if (change.op === 'mode') this.write({ ...state, modes: { ...state.modes, [change.category]: change.mode } })
    if (change.op === 'forget') {
      const keep = (p: { id: string }) => p.id !== change.id
      const preferences = state.preferences.filter(keep), history = state.history.filter(keep)
      if (preferences.length === state.preferences.length && history.length === state.history.length) return { error: 'CHIEF_CHANGED' }
      this.write({ ...state, preferences, history })
      this.last = undefined
    }
    return { ok: true, chief: this.view() }
  }
  clear() {
    this.write({ ...this.data, modes: { ...defaults }, preferences: [], history: [], pending: undefined })
    this.last = undefined
  }
  private prediction(key: string) {
    return this.data.pending?.find(p => p.key === key) ??
      this.data.history.find(h => h.prediction?.key === key)?.prediction
  }
  predicted(id: string, prompt: string, options: string[], chosen: number): void {
    const key = decisionKey(id)
    if (!key || this.prediction(key) || !safeOptions(prompt, options) ||
      !Number.isInteger(chosen) || chosen < 0 || chosen >= options.length) return
    const frozen = { key, prompt, options: [...options], chosen }
    this.write({ ...this.data, pending: [frozen, ...(this.data.pending ?? [])] })
  }
  outcome(id: string, note: string): void {
    const original = this.prediction(decisionKey(id))
    if (!original) return
    const outcome = credentials.test(note) ? '[private]' : short(note)
    if (!outcome || outcome === original.outcome) return
    const prediction = { ...original, outcome }
    const { pending, history } = this.data
    if (pending?.includes(original)) {
      this.write({ ...this.data, pending: pending.map(p => p === original ? prediction : p) })
    } else {
      this.write({ ...this.data, history: history.map(h => h.prediction === original ? { ...h, prediction } : h) })
    }
  }
  // A real delivery belongs in history even if the owner slept through it.
  // Seeing a receipt is neither feedback nor an invitation to rate it.
  delivered(id: string, worker: Worker, queued: boolean) {
    const { pending, history } = this.data
    const original = pending?.find(p => p.key === decisionKey(id))
    if (!original) return
    const receipt = { at: Date.now(), worker: workerKey(worker), queued }
    const prediction = { ...original, receipt, outcome: queued ? 'Queued, awaiting result' : 'Delivered, awaiting result' }
    const action = prediction.options[prediction.chosen]
    const entry = { id: randomUUID(), text: short('Test help · ' + action + ' — ' + prediction.prompt), prediction }
    this.write({ ...this.data, pending: pending!.filter(p => p !== original), history: [entry,...history] })
  }

  activities(words: string, agents: Worker[]) {
    const request = /^(?:chief[, ]+)?(?:what (?:did you (?:do|handle|send)|actions did you take)|who did you help)(?: (overnight|last night|while i (?:slept|was asleep)))?[?.!]*$/i.exec(words.trim())
    if (!request) return
    const now = Date.now()
    const recent = this.data.history.flatMap(({prediction}) => {
      const receipt = prediction?.receipt
      if (!prediction || !receipt || receipt.at > now || (request[1] && now - receipt.at > 12*3600000)) return []
      return [{receipt, prediction}]
    }).sort((a,b) => b.receipt.at - a.receipt.at)
    if (!recent.length) return request[1] ? 'No automatic test help recorded in the last 12 hours.' : 'No automatic test help recorded.'
    const { receipt, prediction } = recent[0]
    const matches = agents.slice(0,1000).filter(a => workerKey(a) === receipt.worker)
    const name = matches.length === 1 ? short(matches[0].name) : ''
    const label = name && !privateText(name) && /^[\p{L}\d ._-]{1,40}$/u.test(name) ? name : 'the worker'
    const comparison = prediction.options[prediction.chosen] === 'Compare settings and rerun'
    const result = prediction.outcome ?? 'Result unverified.'
    const count = recent.length > 1 ? 'I recorded ' + recent.length + ' follow-ups. Most recently, ' : ''
    const what = comparison ? 'compare settings and rerun' : 'report progress'
    const action = receipt.queued ? 'I queued a request for ' : 'I asked '
    return short(count + action + label + ' to ' + what + '. ' + result)
  }

  // Only a shown prediction opens a feedback window.
  review(id: string): boolean {
    this.end()
    const key = decisionKey(id)
    const prediction = this.prediction(key)
    if (!prediction || this.closed) return false
    const { prompt, options, chosen } = prediction
    const action = options[chosen]
    const { pending, history } = this.data
    if (pending?.includes(prediction)) {
      const entry = { id: randomUUID(), text: short('Predicted · ' + action + ' — ' + prompt), prediction }
      this.write({ ...this.data, pending: pending.filter(p => p !== prediction), history: [entry, ...history] })
    }
    this.last = { prompt, action, key, until: Date.now() + 120000 }
    return true
  }
  proposed(prompt: string, action: string) {
    this.last = { prompt: short(prompt), action: short(action), until: Date.now() + 120000 }
  }
  end() { this.last = undefined }
  record(text: string, pair?: Comparison) {
    if (pair) {
      pair = { prompt: short(pair.prompt), chosen: short(pair.chosen), rejected: short(pair.rejected) }
      if (!comparison.safeParse(pair).success || Object.values(pair).some(privateText) || once.test(pair.chosen) ||
        pair.chosen === pair.rejected) pair = undefined
    }
    const event = { id: randomUUID(), text: short(text), pair }
    if (!event.text) return
    this.write({ ...this.data, history: [event, ...this.data.history] })
  }
  feedback(words: string): string | undefined {
    const text = short(words).replace(/[.!?]+$/, '')
    if (/^(?:what (?:did you (?:decide|handle)|decisions did you make)(?: while I was (?:away|sleeping))?)$/i.test(text))
      return this.view().history.slice(0, 3).map(h => h.text).join('. ').slice(0, 190) || 'No decisions recorded yet.'
    if (/^(?:forget (?:that|the last (?:preference|rule)))$/i.test(text)) {
      const first = this.data.preferences[0]
      if (!first) return 'No saved preference.'
      this.edit({ op: 'forget', id: first.id, revision: this.data.revision })
      return 'I removed that preference.'
    }
    if (/^never ?mind$/i.test(text)) {
      this.end()
      return 'Cancelled. Nothing sent.'
    }
    if (once.test(text) && /^(?:(?:no[, ]+)?instead|(?:please )?remember|always|never|this|only|just|today|one[- ]off)\b/i.test(text)) {
      this.end()
      return 'Just this time. No preference saved.'
    }
    // Explicit priorities have a dedicated local rank even while inference is offline.
    if (/^remember (?:that )?(?:my (?:top )?priority is |(?:to )?prioritize )/i.test(text)) return
    if (/^(?:please )?remember(?: that)?$/i.test(text)) return 'What should I remember?'
    const remember = text.match(/^(?:please )?(?:remember (?:that )?(.+)|((?:always|never) .+))$/i)
    const instead = text.match(/^(?:no[, ]+)?instead[, ]+(.+)$/i)
    if (remember || instead) {
      if (privateText(text) || words.length > 240) return 'Keep it short and leave out credentials.'
      if (/\b(?:approve|grant|allow|send|publish|deploy|spend|permissions?)\b/i.test(text) && remember)
        return 'Change permissions in Chief on Desktop.'
    }
    if (remember) {
      const value = (remember[1] ?? remember[2]).trim()
      const other = this.data.preferences.filter(p => p.text.toLowerCase() !== value.toLowerCase())
      if (other.length === 32) return 'Memory is full. Remove a preference on Desktop first.'
      this.write({ ...this.data, preferences: [{ id: randomUUID(), text: value }, ...other] })
      this.end()
      return 'I’ll remember that preference.'
    }
    const earlier = /^(?:you should have (?:told|asked|alerted) me earlier|too late)$/i.test(text)
    const later = /^(?:this can wait|too early|don.t interrupt me for this)$/i.test(text)
    const good = /^(?:good (?:call|decision)|that was right|well done)$/i.test(text)
    if (!instead && !good && !earlier && !later) return
    const last = this.last
    const entry = last?.key ? this.data.history.find(h => h.prediction?.key === last.key) : undefined
    if (!last || last.until <= Date.now() || (last.key && !entry)) return 'Which decision? I have no recent recommendation.'
    const answer = instead?.[1]?.trim() || (earlier ? 'Notify earlier' : later ? 'Wait' : last.action)
    const chosen = entry?.prediction?.options.find(option => lower(option) === lower(answer)) ?? answer
    const { prompt, action: rejected } = last
    const pair = chosen !== rejected && prompt && rejected ? { prompt, chosen, rejected } : undefined
    const summary = (good ? 'Agreed · ' : 'Preferred · ') + chosen + ' — ' + prompt
    if (!entry) this.record(summary, pair)
    else if (entry.text !== short(summary) || entry.pair?.chosen !== pair?.chosen) {
      const updated: Entry = { ...entry, text: short(summary), pair }
      this.write({ ...this.data, history: [updated, ...this.data.history.filter(h => h !== entry)] })
    }
    this.end()
    return good ? 'I recorded your feedback.' : 'I recorded the correction. Nothing sent.'
  }
}

export async function policyRequest(open: () => Promise<ChiefPolicy | undefined>, input: unknown) {
  const change = request.safeParse(input)
  if (!change.success) return { error: 'BAD_DEVICE_SETTINGS' }
  try {
    const policy = await open()
    return policy ? policy.edit(change.data) : { error: 'CHIEF_UNAVAILABLE' }
  } catch {
    return { error: 'CHIEF_UNAVAILABLE' }
  }
}
