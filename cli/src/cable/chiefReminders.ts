import { createHash } from 'node:crypto'
import type { Focus } from './chiefFocus.js'

type When = 'quiet' | 'tests' | 'pass' | 'done' | number
type Rule = { when: When; due?: 'tests' | 'pass' | 'done' }
const key = (item: Focus) => createHash('sha256')
  .update(JSON.stringify([item.agent, item.kind, item.row?.theirs ?? item.row?.id, item.row?.full || item.line]))
  .digest('hex').slice(0, 32)
const valid = (value: unknown): value is When =>
  value === 'quiet' || value === 'tests' || value === 'pass' || value === 'done' ||
  (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= Date.now() + 7 * 86400000)

// A reminder belongs to one open question. Timestamps and delivery retries aren't new questions.
// Only a matching work event or an explicit clock request can make an unchanged item audible again.
export class ChiefReminders {
  private readonly rules = new Map<string, Rule>()
  constructor(private readonly changed: () => void) {}

  restore(saved?: unknown) {
    this.rules.clear()
    if (!saved || typeof saved !== 'object') return
    for (const [digest, rule] of Object.entries(saved).slice(-64)) {
      if (/^[a-f0-9]{32}$/.test(digest) && valid(rule?.when)) {
        const due = rule.due === rule.when && typeof rule.when === 'string' && rule.when !== 'quiet' ? rule.when : undefined
        this.rules.set(digest, { when: rule.when, due })
      }
    }
  }

  snapshot() { return Object.fromEntries(this.rules) }
  private put(item: Focus, when: When) {
    const digest = key(item)
    this.rules.delete(digest)
    if (this.rules.size >= 64) this.rules.delete(this.rules.keys().next().value!)
    this.rules.set(digest, { when })
    this.changed()
  }
  heard(items: Focus[]) {
    for (const item of items) {
      if ((item.row && !this.rules.has(key(item))) || this.due(item)) this.put(item, 'quiet')
    }
  }
  due(item: Focus) {
    const rule = this.rules.get(key(item))
    if (rule?.due) return rule.due
    if (typeof rule?.when === 'number' && rule.when <= Date.now()) return 'clock'
  }
  pending(items: Focus[], fresh: Focus[]) {
    const newItems = new Set(fresh)
    return items.filter(item => this.due(item) || (newItems.has(item) && !this.rules.has(key(item))))
  }
  next() {
    let at = Infinity
    const now = Date.now()
    for (const { when } of this.rules.values()) if (typeof when === 'number' && when > now) at = Math.min(at, when)
    return at === Infinity ? undefined : Math.min(at - now, 2147483647)
  }
  completed(items: Focus[], id: string, tests: boolean, passed: boolean) {
    for (const item of items) {
      if (item.agent !== id) continue
      const rule = this.rules.get(key(item))
      if (!rule || rule.due) continue
      if (rule.when === 'done' || (rule.when === 'tests' && tests) || (rule.when === 'pass' && passed)) {
        rule.due = rule.when
        this.changed()
      }
    }
  }
  plan(item: Focus, when: When) {
    this.put(item, when)
    if (typeof when === 'number') {
      const time = new Date(when).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
      return 'I’ll remind you at ' + time + ' if it’s still open.'
    }
    if (when === 'tests') return 'I’ll bring this back when they report test results.'
    if (when === 'pass') return 'I’ll bring this back when their tests pass.'
    if (when === 'done') return 'I’ll bring this back when their turn finishes.'
    return item.row?.takes ? 'I’ll leave it in Decisions.' : 'I’ll leave that one alone.'
  }
}

// Constrain the language model to the active item and events the host can actually observe.
// Times are computed on the computer, never supplied as a timestamp by a model.
export function reminderPlan(input: string, suggestion?: unknown): When | undefined {
  const words = input.toLowerCase().replace(/’/g, "'").replace(/[.!?,]+$/g, '').trim()
  if (/^(?:reply|tell (?:them|him|her)|say|send)\b/.test(words)) return
  const direct = /^(?:please )?(?:remind me|ping me|bring (?:this|that|it) (?:up |back)|check back|let me know)\b/.test(words)
  if (direct || suggestion === 'time') {
    const minutes = /\bin (\d{1,3}) (minutes?|mins?|hours?)\b/.exec(words)
    if (minutes && Number(minutes[1])) {
      const at = Date.now() + Number(minutes[1]) * (minutes[2].startsWith('h') ? 3600000 : 60000)
      if (valid(at)) return at
    }
    const time = /\bat (\d{1,2})(?::(\d\d))?\s*(a\.?m|p\.?m)?\b/.exec(words)
    if (time && Number(time[1]) < (time[3] ? 13 : 24) && Number(time[2] || 0) < 60) {
      const at = new Date()
      let hour = Number(time[1])
      if (time[3]) hour = hour % 12 + (time[3][0] === 'p' ? 12 : 0)
      else if (hour < 12 && at.getHours() >= hour && at.getHours() < hour + 12) hour += 12
      at.setHours(hour, Number(time[2] || 0), 0, 0)
      if (at.getTime() <= Date.now() || /\btomorrow\b/.test(words)) at.setDate(at.getDate() + 1)
      return at.getTime()
    }
  }
  if ((direct && /\b(?:after|when|once|until)\b/.test(words) && /\btests?\b/.test(words)) ||
      suggestion === 'tests' || suggestion === 'pass')
    return suggestion === 'pass' || /\b(?:pass|passes|green)\b/.test(words) ? 'pass' : 'tests'
  if (suggestion === 'done' || (direct && /\b(?:when|once|after) (?:they|the agent|it) (?:finish|finishes|is done|are done)\b/.test(words))) return 'done'
  if (suggestion === 'quiet' ||
      /^(?:please )?(?:later|not (?:right )?now|leave (?:it|this|that)(?: alone| for now)?|(?:i'll|i will|let me|we'll) (?:revisit|handle|take care of|come back to|look at|deal with) (?:it|that|this)(?: later| myself)?|stop reminding me(?: about (?:this|that|it))?)$/.test(words))
    return 'quiet'
}
