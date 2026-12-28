import type { ChiefLearning } from './chiefLearning.js'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { atomicWriteJson, requireState } from '../lib/secureState.js'
import { maskSecrets } from '../lib/secretMask.js'

const mode = z.enum(['ask', 'recommend', 'act'])
const category = z.enum(['alerts', 'followups', 'replies'])
const revision = z.number().int().nonnegative().safe()
const item = z.object({ id: z.string().uuid(), text: z.string().min(1).max(240) }).strict()
const comparison = z.object({
  prompt: z.string().min(1).max(240), chosen: z.string().min(1).max(240), rejected: z.string().min(1).max(240),
}).strict()
const saved = z.object({
  version: z.literal(1), revision,
  training: z.object({
    active: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    attempted: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    erase: z.boolean().optional(),
  }).strict().optional(),
  modes: z.object({ alerts: mode, followups: mode, replies: mode }).strict(),
  preferences: item.array().max(32),
  history: item.extend({ pair: comparison.optional() }).array().max(128),
}).strict()
const request = z.discriminatedUnion('op', [
  z.object({ op: z.literal('get') }).strict(),
  z.object({ op: z.literal('mode'), category, mode, revision }).strict(),
  z.object({ op: z.literal('forget'), id: z.string().uuid(), revision }).strict(),
])
type State = z.infer<typeof saved>
const defaults: State['modes'] = { alerts: 'recommend', followups: 'ask', replies: 'ask' }
export type Comparison = z.infer<typeof comparison>
export const chiefFile = (root: string, owner: string) =>
  join(root, 'chief-' + createHash('sha256').update(owner).digest('hex').slice(0, 32) + '.json')

const short = (text: string) => maskSecrets(text.replace(/Lamp_[a-zA-Z0-9_-]+/g, '[private]')).text
  .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240)
const privateText = /\[(?:secret|private|redacted|masked)|\b(?:token|password|private key|credential|api key)\b/i

export class ChiefPolicy {
  private data: State
  private last?: { prompt: string; action: string; until: number }
  private learning?: ChiefLearning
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
    learning?.changed(this.examples())
  }
  close() { this.learning?.close() }
  rank(prompts: string[]) {
    // The last explicit timing correction for this exact notice wins, even
    // offline. A duplicate label cannot safely identify one decision.
    const timing = new Map<string, number>()
    for (const { pair } of this.data.history) {
      if (pair?.rejected !== 'Notify now' || timing.has(pair.prompt)) continue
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
      history: history.slice(0, 20).map(({ id, text }) => ({ id, text })) }
  }
  examples(): Comparison[] {
    return this.data.history.flatMap(h => h.pair ? [{ ...h.pair }] : []).reverse()
  }
  context() {
    return { preferences: this.data.preferences.slice(0, 12).map(p => p.text),
      corrections: this.examples().slice(-4).map(({ prompt, chosen }) => ({ situation: prompt, preferred: chosen })) }
  }
  private write(next: State) {
    const changed = next.history !== this.data.history
    const ids = changed ? new Set(next.history.map(h => h.id)) : undefined
    const erase = !!ids && this.data.history.some(h => h.pair && !ids.has(h.id))
    const state = { ...next, revision: this.data.revision + 1, training: erase ? { erase: true } : next.training }
    // A replacement throws on any failed write or flush, so publish the revision only after it returns.
    atomicWriteJson(this.file, state, 'trust')
    this.data = state
    if (changed) this.learning?.changed(this.examples(), erase)
  }
  edit(change: z.infer<typeof request>) {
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
    this.write({ ...this.data, modes: { ...defaults }, preferences: [], history: [] })
    this.last = undefined
  }
  proposed(prompt: string, action: string) {
    this.last = { prompt: short(prompt), action: short(action), until: Date.now() + 120000 }
  }
  end() { this.last = undefined }
  record(text: string, pair?: Comparison) {
    if (pair) {
      pair = { prompt: short(pair.prompt), chosen: short(pair.chosen), rejected: short(pair.rejected) }
      if (!comparison.safeParse(pair).success || Object.values(pair).some(s => privateText.test(s)) ||
        pair.chosen === pair.rejected) pair = undefined
    }
    const event = { id: randomUUID(), text: short(text), pair }
    if (!event.text) return
    this.write({ ...this.data, history: [event, ...this.data.history].slice(0, 128) })
  }
  feedback(words: string): string | undefined {
    const text = short(words).replace(/[.!?]+$/, '')
    if (/^(?:what (?:did you (?:decide|handle)|decisions did you make)(?: while I was (?:away|sleeping))?)$/i.test(text))
      return this.data.history.slice(0, 3).map(h => h.text).join('. ').slice(0, 190) || 'No decisions recorded yet.'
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
    if (/^(?:only |just )?this time(?: only)?$/i.test(text)) {
      this.end()
      return 'Just this time. No preference saved.'
    }
    // Explicit priorities have a dedicated local rank even while inference is offline.
    if (/^remember (?:that )?(?:my (?:top )?priority is |(?:to )?prioritize )/i.test(text)) return
    if (/^(?:please )?remember(?: that)?$/i.test(text)) return 'What should I remember?'
    const remember = text.match(/^(?:please )?(?:remember (?:that )?(.+)|((?:always|never) .+))$/i)
    const instead = text.match(/^(?:no[, ]+)?instead[, ]+(.+)$/i)
    if (remember || instead) {
      if (privateText.test(text) || words.length > 240) return 'Keep it short and leave out credentials.'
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
    if (!last || last.until <= Date.now()) return 'Which decision? I have no recent recommendation.'
    const chosen = instead?.[1]?.trim() || (earlier ? 'Notify earlier' : later ? 'Wait' : last.action)
    const { prompt, action: rejected } = last
    const pair = chosen !== rejected && prompt && rejected ? { prompt, chosen, rejected } : undefined
    this.record((good ? 'Agreed · ' : 'Preferred · ') + chosen + ' — ' + prompt, pair)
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
