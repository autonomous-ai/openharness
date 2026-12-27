import { createHash } from 'node:crypto'
import type { NeedRow } from './needs.js'
import type { PlayerSession } from './playerLibrary.js'

const WINDOW = 12 * 60 * 60 * 1000
const digest = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32)
type Receipt = { at: number; headline: string }

// Only a matching headline can date a report after reconnect. A busy terminal proves nothing about delivery.
export class ReportTimes {
  private readonly entries = new Map<string, Receipt>()

  restore(saved?: unknown) {
    this.entries.clear()
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return
    const now = Date.now()
    for (const [key, row] of Object.entries(saved)) {
      if (this.entries.size === 256) break
      if (/^[a-f0-9]{32}$/.test(key) && typeof row?.headline === 'string' && /^[a-f0-9]{32}$/.test(row.headline) &&
          Number.isSafeInteger(row.at) && now - WINDOW < row.at && row.at <= now) {
        this.entries.set(key, { at: row.at, headline: row.headline })
      }
    }
  }

  snapshot() {
    const now = Date.now()
    for (const [key, row] of this.entries) if (row.at <= now - WINDOW || row.at > now) this.entries.delete(key)
    return Object.fromEntries(this.entries)
  }

  record(id: string, headline: string) {
    const key = digest(id)
    this.entries.delete(key)
    if (this.entries.size >= 256) this.entries.delete(this.entries.keys().next().value!)
    this.entries.set(key, { at: Date.now(), headline: digest(key + headline) })
  }

  lookup(id: string, headline?: string) {
    const key = digest(id)
    const row = this.entries.get(key)
    const now = Date.now()
    if (!row || row.at <= now - WINDOW || row.at > now) return
    if (headline !== undefined && row.headline !== digest(key + headline)) return
    return row.at
  }
}

export interface ProjectAccess {
  selected(): string | undefined
  tabs(): { id: string; name: string; agentIds?: string[] }[]
  reports(id: string): Promise<Array<{ recap: string; text: string }>>
  update(id: string): Promise<string | undefined>
}

type Project = { key: string; name: string; members: PlayerSession[] }
type Clean = (value: string, max: number) => string

const terms = (s: string) => s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/** Match speech such as “Desk OS” to DeskOS. A more specific worker beats a shorter tab name. */
export function projectFor(access: ProjectAccess, agents: PlayerSession[], words: string, previous?: string) {
  if (!/^(?:hey |so |and |ok(?:ay)? |please |chief[, ]+)*(?:what|where|who|how|when|why|which|is|has|have (?:we|they|you)|are|did|does|do|can you|could you|and|any|give me|tell me|catch me up|update me|brief me|more|go on)\b/i.test(words)) return
  if (/\b(?:send|ask|tell|assign|message|instruct|have)\s+(?!me\b)/i.test(words) && !/^(?:what|how|when|where|who|why|have)\b/i.test(words)) return
  const input = terms(words).slice(0, 64)
  const phrases = new Set<string>()
  for (let i = 0; i < input.length; i++) {
    for (let j = i + 1; j <= Math.min(i + 7, input.length); j++) phrases.add(input.slice(i, j).join(''))
  }
  const candidates: Project[] = []
  let best = 0
  let last: Project | undefined
  let here: Project | undefined
  const selected = /\b(?:here|this (?:tab|project|team))\b/i.test(words) ? access.selected() : undefined
  function consider(project: Project, tab: boolean) {
    if (project.key === previous) last = project
    const full = terms(project.name).join('')
    const stem = full.replace(/v\d+$/, '')
    const match = phrases.has(full) ? full : phrases.has(stem) ? stem : ''
    if (match.length < 3 || /^(?:all|today|work|team|project|chat|code|codex|claude|chief|agent|test|new|main)$/.test(match)) return
    const score = match.length * 2 + Number(tab)
    if (score > best) candidates.length = 0
    if (score >= best) {
      candidates.push(project)
      best = score
    }
  }
  for (const project of groups(access, agents)) {
    if (project.key === 'tab:' + selected) here = project
    consider(project, true)
  }
  for (const agent of agents) consider({ key: 'agent:' + agent.id, name: agent.name, members: [agent] }, false)
  if (candidates.length > 1) return 'ambiguous'
  if (candidates.length) return candidates[0]
  if (here && (!last || /\b(?:here|this tab)\b/i.test(words))) return here
  if (/\b(projects|teams|across (?:the |my )?(?:company|tabs|board)|everything|overnight|last night|this morning|while I (?:slept|was (?:asleep|away)))\b/i.test(words)) return 'overview'
  if (last && /\b(it|they|them|there|that|this|those|next|blockers?|blocking|blocked|else|more|behind|track|stuck|changed|holding|details)\b/i.test(words)) return last
}

type Notes = { recaps: Map<string, string>; progress: Map<string, string>; times: ReportTimes; overnight: boolean }

const lead = (a: PlayerSession) => /\b(pm|lead|manager)\b/i.test(a.name)

// The tab is authoritative. While the desktop has no window, a lead can also name its project with “Project // PM”.
function groups(access: ProjectAccess, agents: PlayerSession[]) {
  const roster = new Map(agents.map(a => [a.id, a]))
  const projects: Project[] = []
  const named = new Set<string>()
  for (const tab of access.tabs().slice(0, 128)) {
    const ids = new Set(tab.agentIds?.slice(0, 1000))
    const members = [...ids].map(id => roster.get(id)).filter((a): a is PlayerSession => !!a)
    if (!members.length) continue
    named.add(terms(tab.name).join(''))
    projects.push({ key: 'tab:' + tab.id, name: tab.name, members })
  }
  const families = new Map<string, Project>()
  for (const a of agents) {
    const name = a.name.split(/\s*\/\/\s*/, 2)
    if (name.length < 2 || !name[0]) continue
    const key = terms(name[0]).join('')
    if (!key || named.has(key)) continue
    const project = families.get(key) ?? { key: 'team:' + key, name: name[0], members: [] as PlayerSession[] }
    project.members.push(a)
    families.set(key, project)
  }
  for (const project of families.values()) if (project.members.some(lead)) projects.push(project)
  return projects
}

function observed(notes: Notes, id: string, headline: string) {
  const at = notes.times.lookup(id, headline)
  return at === undefined ? undefined : Math.floor((Date.now() - at) / 60000)
}

// One shared deadline and three lanes even when the user has hundreds of agents on different computers.
async function gather(size: number, signal: AbortSignal, read: (i: number, until: AbortSignal) => Promise<void>) {
  if (!size || signal.aborted) return
  const until = AbortSignal.any([signal, AbortSignal.timeout(1100)])
  let next = 0
  async function lane() {
    while (next < size && !until.aborted) {
      const i = next++
      await read(i, until).catch(() => {}) // A missing source stays unknown.
    }
  }
  await Promise.race([
    Promise.all(Array.from({ length: Math.min(3, size) }, lane)),
    new Promise<void>(resolve => until.addEventListener('abort', () => resolve(), { once: true })),
  ])
}

function latest(notes: Notes, members: PlayerSession[]) {
  return members.map(a => ({ agent: a, at: notes.times.lookup(a.id) ?? 0 }))
    .sort((a, b) => b.at - a.at || Number(lead(b.agent)) - Number(lead(a.agent)) ||
      (b.agent.lastActivityAt ?? 0) - (a.agent.lastActivityAt ?? 0))
}

export async function portfolio(access: ProjectAccess, agents: PlayerSession[], needs: NeedRow[], notes: Notes,
  clean: Clean, signal: AbortSignal) {
  const start = Date.now()
  const pending = new Map(needs.filter(n => n.takes).map(n => [n.agentId, n.text]))
  const projects = groups(access, agents).map(({ name, members }) => {
    const ranked = latest(notes, members.filter(a => a.status !== 'offline'))
    const ids = new Set(members.map(a => a.id))
    let current: string | undefined
    let blocked = false
    for (const [id, text] of notes.progress) {
      if (!ids.has(id)) continue
      const waiting = /\b(?:blocked (?:on|by|until)|waiting (?:on|for)|needs? (?:your |an? )?(?:answer|decision|approval)|tests? failed)\b/i.test(text)
      if (blocked && !waiting) continue
      blocked = waiting
      current = clean(text, 160)
    }
    const question = members.map(a => pending.get(a.id)).find(Boolean)
    const failed = members.filter(a => a.status === 'failed').length
    const item = {
      name: clean(name, 64), workers: members.length, failed, question: question && clean(question, 160), current,
      reported: undefined as string | undefined, latestUndated: undefined as string | undefined, observedMinutesAgo: undefined as number | undefined,
    }
    const source = ranked[0]
    const accept = (headline: string) => {
      const text = clean(headline, 160)
      if (!text || !source) return
      const age = observed(notes, source.agent.id, text)
      if (notes.overnight && age === undefined) {
        item.latestUndated = text
        return
      }
      item.observedMinutesAgo = age
      item.reported = text
    }
    const cached = source && notes.recaps.get(source.agent.id)
    if (cached && (!current || notes.overnight)) accept(cached)
    const priority = question ? 4 : failed || blocked ? 3 : source?.at ? 2 : current ? 1 : 0
    return { item, priority, source, accept }
  })
  projects.sort((a, b) => b.priority - a.priority || (b.source?.at ?? 0) - (a.source?.at ?? 0))
  const visible = projects.slice(0, 24)
  const missing = visible.filter(p => p.source && !p.item.reported && !p.item.latestUndated && (!p.item.current || notes.overnight)).slice(0, 8)
  await gather(missing.length, signal, async (i, until) => {
    const { source, accept } = missing[i]
    const [row] = await access.reports(source.agent.id)
    if (row && !until.aborted) accept(row.recap)
  })
  const rows = visible.map(p => p.item)
  return {
    sources: rows.filter(p => p.reported || p.latestUndated || p.question || p.current).length, ms: Date.now() - start,
    overview: { total: projects.length, windowHours: notes.overnight ? 12 : undefined, projects: rows },
  }
}

/** Fetch evidence only for the named project. Never count a terminal wake as a result. */
export async function readProject(access: ProjectAccess, project: Project, needs: NeedRow[], notes: Notes,
  clean: Clean, signal: AbortSignal, followUp: boolean) {
  const ids = new Set(project.members.map(a => a.id))
  const pending = needs.filter(n => n.takes && ids.has(n.agentId))
  const waiting = new Set(pending.map(n => n.agentId))
  const rank = (a: PlayerSession, at: number) => lead(a) ? 0 : waiting.has(a.id) ? 1 : at ? 2 : a.status === 'working' ? 3 : 4
  const members = latest(notes, project.members.filter(a => a.status !== 'offline'))
    .sort((a, b) => rank(a.agent, a.at) - rank(b.agent, b.at)).slice(0, 6).map(row => row.agent)
  const work = members.map(a => ({
    worker: clean(a.name, 64), state: a.status, reported: [] as string[], detail: undefined as string | undefined,
    observedMinutesAgo: undefined as number | undefined, current: notes.progress.get(a.id) ?? '',
  }))
  const start = Date.now()
  await gather(members.length, signal, async (i, until) => {
    const a = members[i]
    const w = work[i]
    const cached = notes.recaps.get(a.id)
    const report = (rows: string[]) => {
      if (until.aborted || !rows.length) return
      const age = observed(notes, a.id, clean(rows[0], 160))
      if (notes.overnight && age === undefined) return
      w.observedMinutesAgo = age
      w.reported = [...new Set(rows.slice(0, notes.overnight ? 1 : 2).map(t => clean(t, 220)).filter(Boolean))]
    }
    if (cached) report([cached])
    if (!followUp && w.current && (!notes.overnight || w.reported.length)) return
    const refresh = followUp || !w.reported.length
    const reports = refresh && (!notes.overnight || notes.times.lookup(a.id)) && access.reports(a.id).then(rows => {
      if (until.aborted || !rows.length) return
      report(rows.map(row => row.recap))
      if (!w.reported.length || w.reported[0] !== clean(rows[0].recap, 220)) return
      const detail = clean(rows[0].text, 250)
      if (detail && !w.reported[0].includes(detail)) w.detail = detail
    })
    const live = !w.current && a.status === 'working' && access.update(a.id).then(text => {
      if (!until.aborted && text) w.current = clean(text, 200)
    })
    await Promise.allSettled([reports, live])
  })
  return {
    sources: work.filter(w => w.reported.length || w.current).length, ms: Date.now() - start,
    data: {
      name: clean(project.name, 64), total: project.members.length, windowHours: notes.overnight ? 12 : undefined, work,
      offline: project.members.filter(a => a.status === 'offline').length,
      questions: pending.slice(0, 6).map(n => ({ worker: clean(project.members.find(a => a.id === n.agentId)!.name, 64), question: clean(n.text, 192) })),
    },
  }
}
