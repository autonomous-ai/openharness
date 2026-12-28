import { randomInt } from 'node:crypto'
import type { NeedRow } from './needs.js'
import { QUOTA_ROW_ID, STOPPED_LINE } from './needs.js'

type Kind = 'question' | 'limit' | 'ci' | 'failed' | 'result' | 'disk' | 'budget' | 'pace'
export interface Focus {
  key: string
  kind: Kind
  source?: 'live' | 'watch'
  name: string
  line: string
  agent: string
  row?: NeedRow
  draft?: boolean
  group?: number
  check?: string
  rank?: number
}
const every = { limit: 0, ci: 1, question: 2, failed: 3, budget: 4, disk: 5, pace: 6, result: 7 }

// Match the actual failing check. Never combine recipients or turn a group into a broadcast.
function signature(f: Focus) {
  if (f.kind !== 'ci') return ''
  // Counts and "CI failed" do not identify a shared failure. Require a specific matching subject.
  const line = f.line
    .toLowerCase()
    .replace(/^(?:\d+ failing runs\. )?last test run: \d+ failed(?:, \d+ passed)?\.\s*/, '')
    .split(/[.!?] /)[0]
    .replace(/\s+/g, ' ')
    .trim()
  return checkFailed(line) &&
    line
      .replace(
        /\b(the|a|job|build|ci|tests?|checks?|pipeline|are|is|has|have|failed|failing|on|red|broken|blocked|[0-9]+)\b/gi,
        '',
      )
      .replace(/[^\p{L}\p{N}]/gu, '').length >= 3
    ? line
    : ''
}
export const checkFailed = (s: string) =>
  /\b(?:ci|build|pipeline|checks?|tests?) (?:is |are |has |have )?(?:fail(?:ed|ing)|red|broken|blocked)\b|\b(?:failed|failing) (?:ci|build|tests?|checks?)\b/i.test(
    s,
  ) && !/\b(?:no|zero|0) (?:failed|failing)|\b(?:fixed|resolved|now pass(?:ing)?|back to green)\b/i.test(s)

function category(n: NeedRow): Kind {
  if (
    n.act === 'm' ||
    QUOTA_ROW_ID.test(n.id) ||
    n.remote === 'quota' ||
    /\b(?:usage|rate|spending) limit (?:reached|exceeded)\b/i.test(n.text)
  )
    return 'limit'
  if (checkFailed(n.text)) return 'ci'
  if (n.text === STOPPED_LINE) return 'failed'
  return 'question'
}

// Proactive speech is written here. Only counts and a type, never words from a workspace or a model.
export function speakFocus(item: Focus, batch: Focus[], planReady = false) {
  const count = batch.filter((x) => x.kind === item.kind).length
  if (item.source === 'watch') return item.line
  switch (item.kind) {
    case 'limit':
      if (item.source === 'live')
        return item.line.startsWith('0%')
          ? 'A provider is out of capacity. I’d hold off on new work there.'
          : 'A provider is running low. I’d save what’s left for priority work.'
      return count > 1
        ? 'Several usage limits came up. I’d check when they reset.'
        : 'A usage limit came up. I’d check when it resets.'
    case 'budget':
      return 'Token use is near or above your target. I’d stick to priority work.'
    case 'pace':
      return 'Token use is climbing and I haven’t seen a commit. I’d check progress.'
    case 'ci':
      if (item.source === 'live') return 'GitHub reports failing checks. I’d hold the affected changes.'
      if ((item.group ?? 0) > 1)
        return planReady
          ? `${item.group} agents hit the same failure. I’d have one fix it and another review.`
          : item.group + ' agents report the same failure. I’d have one investigate first.'
      return 'A check failed. I’d isolate the first failure before releasing.'
    case 'disk':
      return 'This Mac is low on storage. I’d free up space before another build.'
    case 'failed':
      return count > 1
        ? 'Several turns stopped early. I’d look for a shared cause.'
        : 'A turn stopped early. I’d check how far it got before retrying.'
    case 'result':
      return count > 1
        ? count + ' results are in. Want the short version?'
        : 'A turn you asked me to follow finished.'
    case 'question':
      return count > 1 ? count + ' decisions are waiting for you.' : 'One decision needs you.'
  }
}

// A return cue never reads a workspace line, even for a watch.
export function returnCue(item: Focus | undefined, finished: number, waiting: number): string {
  const counts = []
  if (finished > 0) counts.push(`${finished} turn${finished === 1 ? '' : 's'} finished`)
  if (waiting > 0) counts.push(`${waiting} decision${waiting === 1 ? '' : 's'} pending`)
  const summary = counts.length ? counts.join(', ') + '. ' : ''
  if (!item) return summary.trimEnd()
  switch (item.kind) {
    case 'question':
      return summary + 'I’d answer the question first.'
    case 'ci':
      return summary + 'I’d start with the failed check.'
    case 'failed':
      return summary + 'I’d check where work stopped before retrying.'
    case 'limit':
      return summary + 'I’d check the usage limit before assigning more work.'
    case 'disk':
      return summary + 'I’d free up storage before the next build.'
    case 'budget':
      return summary + 'Token use is near or above your daily target.'
    case 'pace':
      return summary + 'I’d check progress before adding more work.'
    case 'result':
      return summary + 'I’d start with the latest result.'
  }
}

// One priority at a time. Keep the same item through roster reorderings and expire a Later with its exact question.
export class ChiefFocus {
  constructor(private readonly tabs: () => { id: string; agentIds?: string[] }[] = () => []) {}

  // “Checkout tests failed” can refer to different repos. When there are tabs,
  // require a single shared tab before one snooze or review covers both reports.
  private projects() {
    const tabs = this.tabs()
    if (!tabs.length) return
    const owners = new Map<string, string | undefined>()
    for (const tab of tabs.slice(0, 128)) {
      for (const agent of tab.agentIds?.slice(0, 1000) ?? [])
        owners.set(agent, owners.has(agent) && owners.get(agent) !== tab.id ? undefined : tab.id)
    }
    return owners
  }

  private readonly reports = new Map<string, Focus>()
  private readonly later = new Map<string, number>()
  private readonly watching = new Map<string, string>()
  private readonly ended = new Set<string>()
  private readonly said = new Set<string>()
  private serial = 0
  private fingerprint = ''
  private preferred?: string
  prefer(key?: string) { this.preferred = key }
  private latest: Focus[] = []
  current?: Focus
  id = 0
  finished = 0
  away = 0
  private space?: number
  get watches() {
    return this.watching.size
  }
  get active() {
    return this.latest
  }
  get pending() {
    return this.latest.filter((x) => !this.said.has(x.key))
  }
  heard(items: Focus[]) {
    for (const item of items) this.said.add(item.key)
  }
  reset(retainWatches = false) {
    this.reports.clear()
    this.later.clear()
    this.ended.clear()
    this.said.clear()
    this.prefer()
    if (retainWatches) {
      for (const id of this.watching.keys()) this.watching.set(id, '')
    } else this.watching.clear()
    this.latest = []
    this.current = undefined
    this.id = 0
    this.fingerprint = ''
    this.space = undefined
    this.finished = this.away = 0
  }
  storage(space: number | undefined) {
    this.space = space
  }
  watch(id: string, name: string) {
    this.watching.delete(id)
    this.watching.set(id, name)
    if (this.watching.size > 100) this.watching.delete(this.watching.keys().next().value!)
  }
  started(id: string) {
    this.ended.delete(id)
    return this.reports.delete(id)
  }
  end(id: string, name: string, line: string, failed: boolean, locked: boolean, testFailure = false) {
    if (!this.ended.has(id)) {
      if (this.ended.size >= 256) this.ended.delete(this.ended.keys().next().value!)
      this.ended.add(id)
      if (!failed) this.finished++
      if (locked && !failed) this.away++
    }
    const before = this.reports.get(id)
    const watched = this.watching.get(id)
    const kind = failed
      ? 'failed'
      : testFailure || checkFailed(line)
        ? 'ci'
        : watched !== undefined || before?.kind === 'result'
          ? 'result'
          : undefined
    if (!kind) return
    this.watching.delete(id)
    this.reports.set(id, {
      key: before?.kind === kind ? before.key : 'e' + ++this.serial,
      kind,
      agent: id,
      name: locked ? '' : watched || name || before?.name || 'Agent',
      line: line || before?.line || (failed ? 'The turn stopped early.' : 'The turn finished.'),
    })
    if (this.reports.size > 24) this.reports.delete(this.reports.keys().next().value!)
    return true
  }
  defer() {
    if (!this.current) return
    if (this.current.kind === 'result') this.reports.delete(this.current.agent)
    else {
      const shared = this.current.check
      for (const item of this.latest)
        if (item === this.current || (shared && item.check === shared))
          this.later.set(item.key, Date.now() + 600000)
    }
    this.said.delete(this.current.key)
  }
  wakeIn() {
    if (!this.later.size) return
    return Math.max(1, Math.min(...this.later.values()) - Date.now())
  }
  private cards(rows: NeedRow[], name: (id: string) => string, clean: (s: string, n: number) => string, walk: boolean, readOnly = false) {
    const seen = new Set<string>()
    const all: Focus[] = []
    const counts = new Map<string, number>()
    for (const r of rows) if (r.takes && r.pick !== false) counts.set(r.agentId, (counts.get(r.agentId) ?? 0) + 1)
    for (const n of rows) {
      if (!n.takes || n.pick === false || seen.has(n.id)) continue
      seen.add(n.id)
      const kind = category(n)
      const draft =
        n.kind === 'card' &&
        (n.act === 'v' || n.act === 'vc') &&
        (kind === 'ci' || kind === 'question') &&
        counts.get(n.agentId) === 1
      if (walk && !draft && !(readOnly && kind === 'question')) continue
      all.push({
        key: JSON.stringify([n.id, n.agentId, n.at, n.again, n.text, n.act]),
        kind,
        agent: n.agentId,
        row: n,
        line: clean(n.text, 160),
        name: clean(name(n.agentId) || n.where || 'Agent', 52),
        draft,
      })
      if (all.length === 1000) break
    }
    return all
  }

  private rank(all: Focus[], goal: string) {
    const words = goal
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((s) => s.length >= 4)
      .slice(0, 8)
    const checks = new Map<string, Set<string>>()
    const projects = all.some(f => f.kind === 'ci') ? this.projects() : undefined
    for (const f of all) {
      const subject = signature(f)
      const project = projects?.get(f.agent)
      f.check = subject && (!projects || project) ? JSON.stringify([project, subject]) : undefined
      if (!f.check) continue
      const group = checks.get(f.check) ?? new Set<string>()
      group.add(f.agent)
      checks.set(f.check, group)
    }
    for (const f of all) {
      f.group = f.check ? checks.get(f.check)!.size : 1
      const match = words.some((s) => (f.name + ' ' + f.line).toLowerCase().includes(s))
      f.rank =
        (f.source === 'watch'
          ? f.kind === 'ci'
            ? 1
            : 2.3
          : f.source === 'live'
            ? f.kind === 'ci'
              ? 2.4
              : 2.7
            : every[f.kind]) -
        (match && f.kind !== 'limit' ? (f.kind === 'question' ? 3 : 0.75) : 0) -
        (f.group > 1 ? 0.2 : 0)
    }
  }

  questions(rows: NeedRow[], name: (id: string) => string, clean: (s: string, n: number) => string, goal: string, readOnly = false) {
    const items = this.cards(rows, name, clean, true, readOnly)
    this.rank(items, goal)
    return items.filter((item) => !this.later.has(item.key)).sort((a, b) => a.rank! - b.rank! || a.row!.at - b.row!.at)
  }

  update(
    rows: NeedRow[],
    name: (id: string) => string,
    clean: (s: string, n: number) => string,
    force = false,
    goal = '',
    flags: Focus[] = [],
  ) {
    const all = this.cards(rows, name, clean, false)
    for (const report of this.reports.values())
      if (!all.some((x) => x.agent === report.agent)) {
        if (!report.name) report.name = name(report.agent) || 'Agent'
        all.push(report)
      }
    if (this.space !== undefined && this.space < 15)
      all.push({
        kind: 'disk',
        key: 'disk',
        agent: '',
        name: 'This Mac',
        line: this.space + ' GB free. I’d make room before the next build.',
      })
    for (const flag of flags) if (!flag.agent || !all.some((x) => x.agent === flag.agent)) all.push(flag)
    this.rank(all, goal)
    const keys = new Set(all.map((i) => i.key))
    const preferred = this.preferred && all.find(i => i.key === this.preferred)
    if (preferred && !all.some(i => (i.rank ?? 0) < 0)) preferred.rank = -0.5
    for (const [id, until] of this.later) if (!keys.has(id) || until <= Date.now()) this.later.delete(id)
    for (const key of this.said) if (!keys.has(key)) this.said.delete(key)
    const previous = this.current
    this.latest = all
      .filter((i) => !this.later.has(i.key))
      .sort(
        (a, b) =>
          a.rank! - b.rank! ||
          (a.key === previous?.key ? -1 : b.key === previous?.key ? 1 : 0) ||
          (a.row?.at ?? 0) - (b.row?.at ?? 0),
      )
    const item = this.latest[0]
    if (this.current?.key !== item?.key || this.current?.line !== item?.line || !this.id)
      this.id = randomInt(1, 0x7fffffff)
    this.current = item
    const frame = {
      t: 'chief.focus',
      id: this.id,
      kind: item?.kind ?? '',
      name: item?.name ?? '',
      line: item?.line ?? '',
      row: item?.row?.id ?? '',
      draft: !!item?.draft,
      count: this.latest.length,
      group: item?.group ?? 0,
      watched: this.watches,
      finished: this.finished,
    }
    const fingerprint = JSON.stringify(frame)
    if (!force && this.fingerprint === fingerprint) return
    this.fingerprint = fingerprint
    return frame
  }
}
