import { createHash } from 'node:crypto'
import { cutText } from '../lib/cleanText.js'
import { maskSecrets } from '../lib/secretMask.js'
import type { Passage } from './chiefThreads.js'

export type ChiefFact = {
  kind: 'goal' | 'instruction' | 'attempt' | 'result' | 'blocker' | 'next' | 'decision' | 'deadline' | 'dependency'
  text: string
  source: number
}

type Kind = ChiefFact['kind']
const LIMIT = 24
const deadline = /\b(?:deadline|due(?! to\b)|eod|eow|tonight|tomorrow|within \d+ (?:minutes?|hours?|days?))\b/i
const date = /\b(?:by|before|until|on|this|next) (?:(?:the )?end of|close of|today|noon|midnight|(?:next |this )?(?:mon|tues|wednes|thurs|fri|satur|sun)day|\d{4}-\d\d-\d\d)\b/i
const time = /\b(?:by|before|until|at) \d{1,2}(?::\d\d| ?[ap]m\b|[.!?]|$)/i
const withdrawn = /\b(?:(?:cancel(?:led)?|removed?|drop|no longer have) (?:the |a )?deadline|deadline (?:is |was )?(?:off|cancelled|removed|dropped))\b/i
const constraint = /\b(?:don't|do not|never|must(?:n't)?|avoid|without touching|read[- ]only|no changes?|not yet)\b|^(?:please )?(?:keep|leave|only|use|wait|hold|skip|make sure|no)\b/i
const change = /\b(?:actually|instead|scratch that|changed my mind|on second thought|never mind|go with|decided|decision(?=:)|choose|cancel|revert|stop|forget that|no longer|switch to)\b/i
const progress = /\b(?:tried|trying|attempted|tested|ran|reran|retried|checked|reproduced|investigated|experimented|testing|running|working on)\b/i
const outcome = /\b(?:passed|passing|green|succeeded|works|worked|completed|done|fixed|resolved|ready|verified|built|implemented|added|updated|shipped|deployed|merged|released|installed|found|confirmed|measured|reverted)\b/i
const blocked = /\b(?:blocked|blockers?|stuck|cannot|can't|unable|failed|fails?|failing|failures?|broken|crash(?:es|ed)?|regression|conflicts?|same file|denied|refused|missing|errors?|timeout|tim(?:ed|es|ing) out|still red)\b/i
const technical = /\b(?:EADDRINUSE|EACCES|EPERM|ENOENT|ENOSPC|ECONNREFUSED|ETIMEDOUT|TS\d{4,5}|HTTP [45]\d\d|exit(?:ed)? (?:with )?(?:code |status )?[1-9]\d*)\b/i
const waiting = /\b(?:waiting (?:for|on)|blocked (?:by|on|until)|needs? (?:your |an? )?(?:approval|decision|answer))\b/i
const negative = /(?:\b(?:not|never|no|without)|n['’]t)\b/i
const failed = /(?:\bnot|n't) (?:yet )?(?:pass(?:ed)?|work|ready|fixed|resolved|working|approved|succeed)\b/i
const cleared = /\b(?:(?:no|zero|0|without) (?:more |remaining |merge )?(?:blockers?|issues?|errors?|conflicts?|failures?|tests failed)|(?:no longer|not) (?:blocked|waiting|stuck|failing|a blocker|needs?)|unblocked)\b/i
const fixed = /\b(?:(?:fixed|resolved|cleared) (?:the )?(?:merge )?(?:conflicts?|blocker|errors?|crash|failure)|(?:conflict|blocker|issue) (?:is |was )?(?:fixed|resolved|cleared))\b/i

function request(s: string): Kind[] {
  if (/^(?:what|when|where|why|who|how|did|is|are|have|has|status|any|do we|should we|can you (?:tell me|give me) (?:an? )?(?:status )?update)\b/i.test(s)) return []
  if (withdrawn.test(s)) return ['decision']
  if (/(?:\bnot|n't) (?:decided|sure)\b|^no deadline\b/i.test(s)) return []
  if (/^(?:go ahead|do it|approved)[.!]*$/i.test(s)) return ['decision']
  if (change.test(s)) return ['decision']
  if (constraint.test(s)) {
    const first = s.split(/, | (?:and|but) /i, 1)[0]
    return constraint.test(first) ? ['instruction'] : ['goal', 'instruction']
  }
  if (/^(?:(?:the |our )?(?:deadline|due)|by |before |(?:today|tomorrow|tonight|eod)\b)/i.test(s) || !/\s/.test(s)) return []
  return ['goal']
}

function report(s: string, teammate: boolean): Kind[] {
  // Match against what remains after a resolution so a different fault
  // reported in the same sentence can still be seen.
  const active = s.replace(cleared, '').replace(fixed, '')
  const waitingOn = waiting.test(active)
  const obstacle = waitingOn || blocked.test(active) || technical.test(active) || failed.test(active)
  if (teammate) return obstacle ? ['blocker', 'dependency'] : ['dependency']
  if (s.endsWith('?')) return []
  const kinds: Kind[] = []
  const plan = /^(?:next\b|plan:)|\b(?:next step|(?:i|we)(?:'ll| will| plan to| intend to)|going to|planning to)\b/i.test(s)
  const observed = !plan && !/\b(?:should|might|would|if|will be)\b/i.test(s)
  const factual = observed && !negative.test(s)
  if (plan && !negative.test(s)) kinds.push('next')
  if (factual && progress.test(s)) kinds.push('attempt')
  if (obstacle) kinds.push('blocker')
  else if ((observed && active !== s) || (factual && outcome.test(s))) kinds.push('result')
  if (waitingOn || /\b(?:depend(?:s|ent) on|dependency|requires?)\b/i.test(active)) kinds.push('dependency')
  return kinds
}

function labels(role: Passage['role'], text: string): Kind[] {
  const s = text.replace(/’/g, "'").replace(/\s+/g, ' ').replace(/^[-*•] /, '')
  if (!/\p{L}/u.test(s) || /^(?:ok(?:ay)?|thanks?|thank you|got it|hello|hi|sounds good|(?:please )?(?:continue|keep going)|any updates?)[.!?]*$/i.test(s)) return []
  if (role !== 'request' && role !== 'agent' && role !== 'teammate') return []
  const kinds = role === 'request' ? request(s) : report(s, role === 'teammate')
  if ((deadline.test(s) || date.test(s) || time.test(s)) && !withdrawn.test(s) &&
      !/\b(?:no|not) (?:a |the )?(?:deadline|due|by)\b/i.test(s) && (kinds.length || !s.endsWith('?'))) kinds.push('deadline')
  return kinds
}

// Rows are already masked, oldest first. Keep a correction beside the history it
// corrects. Neither a report nor the absence of a later objection grants consent.
export function sessionFacts(rows: Passage[]): ChiefFact[] {
  const facts: ChiefFact[] = []
  const latest = new Map<Kind, ChiefFact>()
  function read(row: Passage, source: number) {
    if (typeof row?.text !== 'string') return
    for (const sentence of row.text.slice(0, 1024).split(/[\r\n]+|(?<=[.!?;])\s+/, 16)) {
      const text = cutText(sentence.trim(), 280)
      for (const kind of labels(row.role, text)) {
        const fact = { kind, source, text }
        facts.push(fact)
        latest.set(kind, fact)
      }
    }
  }
  // A long tool-heavy turn can put the original ask well outside the recent window.
  rows.slice(0, 8).forEach(read)
  const start = Math.max(8, rows.length - 120)
  rows.slice(start).forEach((row, i) => read(row, start + i))
  if (facts.length <= LIMIT) return facts
  const keep = new Set(latest.values())
  const first = facts.find(f => f.kind === 'goal')
  if (first) keep.add(first)
  for (let i = facts.length - 1; keep.size < LIMIT; i--) keep.add(facts[i])
  return facts.filter(f => keep.has(f))
}

type Group = { key: string; name: string }

// A quote or a path can itself look like a project, a result or a deadline.
// Leave a boundary so words on opposite sides cannot create a new match.
function fieldText(text: string) {
  return maskSecrets(cutText(text, 1024).normalize('NFKC')).text
    .replace(/^[ \t]*>.*$/gm, ' | ')
    .replace(/"[^"]*(?:"|$)|“[^”]*(?:”|$)|\x60[^\x60]*(?:\x60|$)|‘[^’]*(?:’|$)|(?<!\p{L})'[^']*(?:'|$)/gu, ' | ')
    .replace(/\b(?:[a-z\d]+[-_])*(?:bearer|password|passphrase|secret|token|api[-_ ]?key|credential|pin)(?:\s*[:=]\s*|\s+)\S+/gi, ' | ')
    .replace(/\S+/gu, word => /[\\/@_=\[\]<>]|\p{L}\.\p{L}/u.test(word) && !/^\d{1,6}\/\d{1,6}[.,;]?$/.test(word) ? '|' : word)
    .replace(/’/g, "'").replace(/\s+/g, ' ').trim()
}

const terms = (s: string) => s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+|\|/gu) ?? []

function projectKeys(text: string, groups: Group[]) {
  // Cutting off a candidate could turn a duplicate name into a unique one.
  if (!groups.length || groups.length > 128) return []
  const names = new Map<string, string | undefined>()
  for (const { key, name } of groups) {
    if (!key || key.length > 128 || !/^[\p{L}\p{N}_.:-]+$/u.test(key) || /Lamp_/i.test(key) || maskSecrets(key).count) return []
    if (groups.length === 1) return [key]
    if (name.length > 128) return []
    const phrase = terms(name).join(' ').replace(/^(?:project|team|tab) (?=.{3})/, '')
    if (phrase.length < 3 || phrase.includes('|') || /^(?:project|team|tab|work|test|tests|build|main|new|all|today)$/.test(phrase)) continue
    names.set(phrase, names.has(phrase) && names.get(phrase) !== key ? undefined : key)
  }
  // Consume the longest whole name first, including ambiguous names.
  let line = ' ' + terms(text).join(' ') + ' '
  const selected = new Set<string>()
  for (const name of [...names.keys()].sort((a, b) => b.length - a.length)) {
    const phrase = ' ' + name + ' '
    if (!line.includes(phrase)) continue
    line = line.replaceAll(phrase, ' | ')
    const key = names.get(name)
    if (key) selected.add(key)
  }
  return [...new Set(groups.map(g => g.key).filter(key => selected.has(key)))]
}

function testCounts(s: string) {
  const counts: { passed?: number; failed?: number } = {}
  if (s.endsWith('?') || negative.test(s) || /\b(?:if|whether|should|could|might|would|expect|assuming)\b/.test(s)) return counts
  // Read the fraction as one unit, even when the outcome precedes it.
  const numbers = /(?<![\p{L}\p{N}_#./+-])(?<!\d[:,])(\d{1,6})(?: *(?:\/|(?:out )?of) *(\d{1,6}))?(?![\p{L}\p{N}_/:+-]|[.,]\d)/gu
  for (const m of s.matchAll(numbers)) {
    const before = s.slice(0, m.index)
    const after = s.slice(m.index + m[0].length)
    if (/\b(?:build|version|revision|attempt|test|case|run|job|step|issue|sample|check) $/.test(before) ||
        /^ (?:seconds?|minutes?|hours?|days?|weeks?)\b/.test(after)) continue
    const label = /^ (?:(?:\p{L}{2,24} ){0,2}(?:tests?|checks?|trials?|cases?|runs?|samples?) )?(passed|failed)\b/u.exec(after)?.[1]
      ?? /\b(passed|failed)(?: |: ?)$/.exec(before)?.[1]
    if (label !== 'passed' && label !== 'failed') continue
    const n = Number(m[1]), total = Number(m[2])
    if (m[2] && (!total || n > total)) continue
    counts[label] = n
    if (total && !/\b(?:skipped|pending|cancelled|incomplete|unknown)\b/.test(s)) {
      counts[label === 'passed' ? 'failed' : 'passed'] = total - n
    }
  }
  return counts
}

function dueDate(s: string, work: boolean) {
  if (withdrawn.test(s) || /\b(?:no(?: longer)?|not|never) (?:a |the )?(?:deadline|due|by|before|until|within|tomorrow|tonight)\b/.test(s)) return
  // Keep relative dates relative. A replay may run on a different day or machine.
  const duration = /\bwithin ([1-9]\d{0,3}) (minute|hour|day)s?\b/.exec(s)
  if (duration) return (duration[2] === 'day' ? 'P' : 'PT') + duration[1] + duration[2][0].toUpperCase()
  const calendar = /\b(due|deadline|by|before|until|this|next):? (?:(?:is|moved to|on|by|for) )?((?:mon|tues|wednes|thurs|fri|satur|sun)day|today|\d{4}-\d\d-\d\d)\b/.exec(s)
  if (calendar) {
    const [, cue, value] = calendar
    if (!value.includes('-')) return cue === 'next' || cue === 'this' ? cue + '-' + value : value
    const day = new Date(value)
    if (Number.isFinite(day.getTime()) && day.toISOString().startsWith(value)) return value
    return
  }
  const relative = /\b(?:eod|eow|tomorrow|tonight)\b/.exec(s)
  if (relative && (work || !relative.index || /\b(?:due|deadline|by|before|until|will)\b/.test(s))) return relative[0]
  const clock = /\b(due|deadline|by|before|until|at):? (noon|midnight|(\d{1,2})(?::(\d\d))?(?: ?([ap]m))?)\b/.exec(s)
  if (!clock || (clock[1] === 'at' && (outcome.test(s) || blocked.test(s) || progress.test(s)))) return
  const [, , value, hour, minute, period] = clock
  if (!hour) return value
  if (!minute && !period) return
  let h = Number(hour)
  if (Number(minute) > 59 || h > 23 || (period && (h > 12 || h === 0))) return
  if (period) h = h % 12 + (period === 'pm' ? 12 : 0)
  return String(h).padStart(2, '0') + ':' + (minute ?? '00')
}

// Only these general categories have readable labels. An unfamiliar object
// can still connect two observations without copying a word from the source.
const categories: [string, RegExp][] = [
  ['correction', /\b(?:actually|instead|correction|scratch that|changed my mind|revert|no longer|switch to)\b/i],
  ['approval', /\b(?:approval|approve[ds]?|permission|sign[- ]off)\b/i],
  ['dependency', /\b(?:depends? on|dependency|waiting (?:on|for)|blocked (?:on|by)|requires?)\b/i],
  ['verification', /\b(?:tests?|tested|testing|checks?|checked|trials?|passed|failed|verif(?:y|ied|ication)|validation)\b/i],
  ['measurement', /\b(?:measur(?:e|ed|ement)|calibrat(?:e|ed|ion)|benchmark(?:ed)?|metrics?)\b/i],
  ['experiment', /\b(?:tried|trying|experiment(?:ed|s)?|attempted)\b/i],
  ['delivery', /\b(?:ship(?:ped)?|deliver(?:ed|y)?|deploy(?:ed|ment)?|releas(?:e|ed)|publish(?:ed)?|submit(?:ted)?)\b/i],
  ['review', /\b(?:review(?:ed)?|audit(?:ed)?|inspect(?:ed|ion)?|compare[ds]?)\b/i],
  ['design', /\b(?:design(?:ed)?|prototypes?|sketch(?:ed)?|draft(?:ed)?)\b/i],
  ['resource', /\b(?:reserv(?:e|ed|ation)|book(?:ed|ing)|inventory|capacity|equipment|shared?)\b/i],
]
const action = /\b(?:build|create|fix|improve|make|need|prepare|research|write|please)\b/i
const filler = new Set([
  'the', 'this', 'that', 'these', 'those', 'our', 'your', 'its', 'you', 'for', 'and', 'but', 'then', 'from', 'into',
  'with', 'without', 'before', 'after', 'until', 'within', 'out', 'only', 'also', 'any', 'all', 'still', 'not', 'now',
  'has', 'have', 'was', 'were', 'are', 'will', 'can', 'use', 'keep', 'new', 'old', 'next', 'step', 'waiting', 'working',
  'depend', 'depends', 'today', 'tomorrow', 'tonight', 'deadline', 'due', 'masked', 'private', 'secret', 'redacted',
])

function addTopics(tags: string[], text: string, groups: Group[], due?: string) {
  const excluded = new Set(groups.slice(0, 128).flatMap(group => terms(group.name.slice(0, 128))))
  const objects = new Set<string>()
  for (const word of text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
    if (tags.length + objects.size >= 6 || objects.size === 3) break
    if (!/^\p{Ll}{3,24}$/u.test(word) || excluded.has(word) || filler.has(word) || due?.endsWith(word) || action.test(word) ||
        progress.test(word) || blocked.test(word) || outcome.test(word) || categories.some(([, pattern]) => pattern.test(word))) continue
    objects.add(word.length > 4 ? word.replace(/ies$/, 'y').replace(/(?<!s)s$/, '') : word)
  }
  for (const word of objects) tags.push('topic:' + createHash('sha256').update(word).digest('hex').slice(0, 16))
}

export function factFields(text: string, groups: Group[]): {
  projects: string[]; tags: string[]; passed?: number; failed?: number; due?: string
} {
  const clean = fieldText(text)
  const lower = clean.toLowerCase()
  const tags = categories.filter(([, pattern]) => pattern.test(clean)).map(([name]) => name)
  const work = tags.length > 0 || action.test(clean) || progress.test(clean) || blocked.test(clean) || outcome.test(clean) || constraint.test(clean)
  const due = dueDate(lower, work)
  if (due) tags.push('schedule')
  if (work) addTopics(tags, clean, groups, due)
  return { projects: projectKeys(clean, groups), tags: tags.slice(0, 6), ...testCounts(lower), ...(due && { due }) }
}
