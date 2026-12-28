import { createHash } from 'node:crypto'
import type { Daemon } from '../agentClient/daemon.js'
import { openProject, type ChiefThreads } from './chiefThreads.js'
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

type Evidence = { reports?: string[]; branch?: string }
type Read = (agent: PlayerSession, kind: 'reports' | 'branch', signal: AbortSignal) => Promise<Evidence>
type Open = (id: string) => Promise<Pick<Daemon, 'request' | 'close'>>

// Ask the owning computer for the same three published answers as the session cards.
// A running turn can have no final text for hours. Never send its tool stream or the person's prompts.
export async function projectEvidence(agent: Pick<PlayerSession, 'id' | 'machineId'>, kind: 'reports' | 'branch',
  signal: AbortSignal, open: Open = openProject): Promise<Evidence> {
  if (signal.aborted) return {}
  const client = await open(agent.machineId)
  const close = () => client.close()
  try {
    if (signal.aborted) return {}
    signal.addEventListener('abort', close, { once: true })
    if (kind === 'reports') {
      const page = await client.request('agent_recent', { agentId: agent.id, n: 3 }, 2200)
      if (signal.aborted || page.error || !Array.isArray(page.events)) return {}
      const reports: string[] = []
      for (const row of page.events.slice(0, 3)) {
        const text = [row?.fullText, row?.text, row?.recap].find(value => typeof value === 'string' && value.trim())
        if (text) reports.push(text.slice(0, 4096))
      }
      return { reports }
    }
    const page = await client.request('agents_list', {}, 2200)
    if (signal.aborted || page.error || !Array.isArray(page.agents)) return {}
    const frame = page.agents.slice(0, 1000).find(row => row?.id === agent.id)
    const current = frame?.gitContext?.current?.branch
    const branch = frame?.project?.branch ?? current
    if (current && current !== branch) return {}
    return typeof branch === 'string' && /^[\p{L}\p{N}._/-]{1,110}$/u.test(branch) ? { branch } : {}
  } finally {
    signal.removeEventListener('abort', close)
    close()
  }
}

export interface ProjectAccess {
  read: Read
  appSession?(agent: PlayerSession): string | undefined
  machines?(): Promise<{ source: string; machines: { id: string; state: string }[] }>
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
  if (!/^(?:hey |so |and |ok(?:ay)? |please |chief[, ]+)*(?:what|where|who|how|when|why|which|is|has|have (?:we|they|you)|are|did|does|do|can you|could you|and|any|give me|tell me|catch me up|update me|brief me|more|go on|progress|status|update|branch|details|explain|break down)\b/i.test(words)) return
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
    // A compound request like “Physical AI Lamp OS” names the more specific project at the end.
    const endsWithTeam = tab && project.members.some(lead) && input.join('').endsWith(match)
    const score = match.length * 2 + Number(tab) + (endsWithTeam ? 12 : 0)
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
  // Stay on the project for the conversation, including fresh noun phrases ("what went wrong
  // with voice settings?"). An unqualified request for a desk-wide report still leaves the thread.
  if (last && !/\b(?:my (?:day|team|usage)|all (?:agents|workers)|waiting on me|needs? me|decisions|my priorities|storage|disk|across|what (?:merged|shipped) today)\b/i.test(words)) return last
}

// Keep a worker's finished answers separate from its activity. A busy PM cannot evict another worker's result.
export class ProjectResults {
  private readonly rows = new Map<string, string[]>()
  add(id: string, answer: string) {
    if (!answer) return
    const previous = this.rows.get(id) ?? []
    this.rows.delete(id)
    this.rows.set(id, [answer, ...previous.filter(entry => entry !== answer).slice(0, 7)])
    if (this.rows.size > 256) this.rows.delete(this.rows.keys().next().value!)
  }
  forWorker(id: string) { return this.rows.get(id) ?? [] }
  clear() { this.rows.clear() }
}

// Search locally across the full project before deciding which passages belong in a spoken answer.
// An older result is context, never evidence that a failure is still open.
function relevance(question: string, project: string) {
  const excluded = new Set([...terms(project), 'what', 'when', 'where', 'with', 'tell', 'about', 'there', 'that',
    'progress', 'update', 'status', 'more', 'doing', 'project', 'latest', 'team', 'going', 'working', 'this', 'give'])
  const keywords = [...new Set(terms(question).filter(w => w.length > 2 && !excluded.has(w)))].slice(0, 12)
  return (text: string) => {
    const lower = text.toLowerCase()
    const match = keywords.reduce((n, word) => n + Number(lower.includes(word)), 0)
    const risk = /\b(?:regress\w*|blocked|waiting for|failed|broke|down from|stopped|can’t|cannot|at risk|broken|needs? approval)\b/i.test(text)
    const outcome = /\b(?:merged|verified|shipped|fixed|delivered|passed|tested|released|rolled back|deployed)\b|\d+ (?:of|out of) \d+/i.test(text)
    return 16 * match + 6 * Number(risk) + 2 * Number(outcome)
  }
}

type Notes = { threads?: ChiefThreads; results: ProjectResults; recaps: Map<string, string>; progress: Map<string, string>; times: ReportTimes; overnight: boolean }

const lead = (a: PlayerSession) => /\b(pm|lead|manager)\b/i.test(a.name)

function owner(project: Project) {
  if (project.members.length === 1) return project.members[0]
  const managers = project.members.filter(lead)
  return managers.length === 1 ? managers[0] : undefined
}

export async function checkout(access: ProjectAccess, project: Project, clean: Clean, signal: AbortSignal) {
  const agent = owner(project)
  if (!agent) return 'Which worker’s checkout do you mean?'
  const name = clean(agent.name, 64)
  let branch: string | undefined
  await gather(1, signal, async (_, until) => {
    const result = await access.read(agent, 'branch', until)
    if (!until.aborted) branch = result.branch
  }, 3000)
  return branch && clean(branch, 110) === branch
    ? name + ' is on ' + branch + '.'
    : 'I couldn’t verify the current branch for ' + name + '.'
}

// Use explicit tabs first. A shared “Project // task” prefix needs no particular job title.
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
  return [...projects, ...families.values()]
}

function observed(notes: Notes, id: string, headline: string) {
  const at = notes.times.lookup(id, headline)
  return at === undefined ? undefined : Math.floor((Date.now() - at) / 60000)
}

// One shared deadline and three lanes even when the user has hundreds of agents on different computers.
async function gather(size: number, signal: AbortSignal, read: (i: number, until: AbortSignal) => Promise<void>, timeout = 1100) {
  if (!size || signal.aborted) return
  const until = AbortSignal.any([signal, AbortSignal.timeout(timeout)])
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

const blocker = /\b(?:blocked (?:on|by|until)|waiting (?:on|for)|needs? (?:your |an? )?(?:answer|decision|approval)|tests? failed)\b/i

export async function portfolio(access: ProjectAccess, agents: PlayerSession[], needs: NeedRow[], notes: Notes,
  clean: Clean, signal: AbortSignal) {
  const start = Date.now()
  const pending = new Map(needs.filter(n => n.takes).map(n => [n.agentId, n.text]))
  const progress = new Map([...notes.progress].map(([id, text], order) => [id, { text, order, waiting: blocker.test(text) }]))
  const grouped = groups(access, agents)
  const assigned = new Set(grouped.flatMap(p => p.members.map(a => a.id)))
  const standalone = agents.filter(a => !assigned.has(a.id) && a.status !== 'offline' &&
    (!grouped.length || pending.has(a.id) || a.status === 'failed' || progress.get(a.id)?.waiting))
  const projects = [...grouped, ...standalone.map(a => ({ name: a.name, members: [a] }))].map(({ name, members }) => {
    const ranked = latest(notes, members.filter(a => a.status !== 'offline'))
    let current: string | undefined
    let blocked = false
    let order = -1
    for (const member of members) {
      const update = progress.get(member.id)
      if (!update || (blocked && !update.waiting) || (blocked === update.waiting && order > update.order)) continue
      blocked = update.waiting
      order = update.order
      current = clean(update.text, 160)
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

// A working test unit or invitation is often summarized as a completed rollout.
// Require the same audience in a report. A question, test plan or progress event cannot confirm delivery.
export function groundRollout(answer: string, reports: string[]) {
  const claim = /\b(?:is|was|has been) (?:now |already )?(?:live|deployed|released|rolled out|shipped) (?:for|to|across) (?:the |our |your )?(?:whole |entire )?team\b/i
  if (!claim.test(answer)) return answer
  const sentences = reports.flatMap(row => row.split(/[.!?\n]+/))
  if (sentences.some(s => claim.test(s) && !/\b(?:if|once|when|whether|before|until|not|never)\b/i.test(s))) return answer
  const testing = reports.some(r => /\btest(?:s|ed|ing)?\b/i.test(r) &&
    /\b(?:team can (?:start|test|try)|ready for (?:the |our )?team (?:testing|to test)|ready for testing)\b/i.test(r))
  return answer.replace(claim, testing ? 'is ready for team testing' : 'has no confirmed team rollout')
}

/** Fetch evidence only for the named project. Never count a terminal wake as a result. */
export async function readProject(access: ProjectAccess, project: Project, needs: NeedRow[], notes: Notes,
  clean: Clean, signal: AbortSignal, followUp: boolean, question: string) {
  const ids = new Set(project.members.map(a => a.id))
  const pending = needs.filter(n => n.takes && ids.has(n.agentId))
  const waiting = new Set(pending.map(n => n.agentId))
  const rank = (a: PlayerSession, at: number) => lead(a) ? 0 : waiting.has(a.id) ? 1 : at ? 2 : a.status === 'working' ? 3 : 4
  const members = latest(notes, project.members.filter(a => a.status !== 'offline'))
    .sort((a, b) => rank(a.agent, a.at) - rank(b.agent, b.at)).map(row => row.agent)
  const score = relevance(question, project.name)
  const work = members.map(a => ({
    worker: clean(a.name, 64), state: a.status, reported: [] as string[], detail: undefined as string | undefined,
    observedMinutesAgo: undefined as number | undefined, current: notes.progress.get(a.id) ?? '',
  }))
  const start = Date.now()
  // Live observations are available even for workers beyond the bounded cold read or on timeout.
  for (let i = 0; i < members.length; i++) {
    const cached = notes.recaps.get(members[i].id)
    if (!cached) continue
    const age = observed(notes, members[i].id, clean(cached, 160))
    if (notes.overnight && age === undefined) continue
    work[i].observedMinutesAgo = age
    work[i].reported = [clean(cached, 220)]
  }
  const primary = owner(project)
  const readOwner = primary && !notes.overnight && primary.status !== 'offline'
  let manager: { worker: string; reports: string[] } | undefined
  await gather(Math.min(100, members.length) + Number(!!readOwner), signal, async (index, until) => {
    if (readOwner && !index) {
      const { reports } = await access.read(primary, 'reports', until)
      if (!until.aborted && reports?.length) {
        const text = reports.slice(0, 3).map(row => clean(row.replace(/\[([^\]]{1,96})\]\(https?:\/\/\S+\)/g, '$1')
          .replace(/https?:\/\/\S+/g, '').replace(/\*\*|`/g, ''), 1800)).filter(Boolean)
        if (text.length) manager = { worker: clean(primary.name, 64), reports: [...new Set(text)] }
      }
      return
    }
    const i = readOwner ? index - 1 : index
    const a = members[i]
    const w = work[i]
    const report = (rows: string[]) => {
      if (until.aborted || !rows.length) return
      const age = observed(notes, a.id, clean(rows[0], 160))
      if (notes.overnight && age === undefined) return
      w.observedMinutesAgo = age
      w.reported = [...new Set(rows.slice(0, notes.overnight ? 1 : 2).map(t => clean(t, 220)).filter(Boolean))]
    }
    if (!followUp && w.current && (!notes.overnight || w.reported.length)) return
    const refresh = (followUp && i < 6) || !w.reported.length
    const reports = refresh && (!notes.overnight || notes.times.lookup(a.id)) && access.reports(a.id).then(rows => {
      if (until.aborted || !rows.length) return
      report(rows.map(row => row.recap))
      if (!w.reported.length || w.reported[0] !== clean(rows[0].recap, 220)) return
      const detail = clean(rows[0].text, 250)
      if (detail && !w.reported[0].includes(detail)) w.detail = detail
    })
    const live = i < 6 && !w.current && a.status === 'working' && access.update(a.id).then(text => {
      if (!until.aborted && text) w.current = clean(text, 200)
    })
    await Promise.allSettled([reports, live])
  }, readOwner ? 3000 : 1100)
  const ranked = work.map((w, i) => {
    const agent = members[i]
    const prior = notes.overnight ? [] : notes.results.forWorker(agent.id)
    const passages = prior.map((text, index) => ({ text, index, weight: score(text) }))
      .sort((a, b) => b.weight - a.weight || a.index - b.index)
    const match = passages[0]
    const rows = notes.overnight ? [] : notes.threads?.forWorker(agent) ?? []
    const hits = rows.map(entry => ({ entry, weight: score(entry.text) }))
      .filter(hit => hit.weight > 0)
      .sort((a, b) => b.weight - a.weight)
    // Keyword-only retrieval misses the goal in “How is this project doing?”.
    // Rows are newest first. Keep the user's directions separate from reports.
    const evidence = new Set(hits.slice(0, 2).map(h => h.entry))
    const first = rows.findLast(p => p.role === 'request')
    const recent = rows.find(p => p.role === 'request')
    const observation = rows.find(p => p.role === 'agent')
    if (first) evidence.add(first)
    if (recent) evidence.add(recent)
    if (observation) evidence.add(observation)
    const conversation = rows.filter(p => evidence.has(p))
    const weight = Math.max(score([w.worker, w.current, ...w.reported, w.detail].join(' ')), match?.weight ?? 0, hits[0]?.weight ?? 0)
    const relevant = match?.text && match.text !== w.reported[0] ? clean(match.text, 480) : undefined
    const item = { ...w, ...(conversation.length ? { conversation } : {}), ...(relevant ? match.index ? { earlierReport: relevant } : { detail: relevant } : {}) }
    const reported = !!w.reported.length || !!match || (!!manager && agent.id === primary?.id)
    return { item, reported, hasThread: !!rows.length, weight: weight + (waiting.has(agent.id) ? 5 : 0) + Number(reported) }
  }).sort((a,b) => b.weight - a.weight)
  const coverage = { reported: ranked.filter(r => r.reported).length,
    conversations: ranked.filter(r => r.hasThread).length,
    active: work.filter(w => w.state === 'working').length, failed: work.filter(w => w.state === 'failed').length,
    decisions: pending.length }
  let budget = 6800
  const selected = []
  for (const { item } of ranked.slice(0, 14)) {
    const size = JSON.stringify(item).length
    if (size > budget) continue
    selected.push(item)
    budget -= size
  }
  return {
    sources: ranked.filter(r => r.reported || r.item.current || r.item.conversation?.length).length, ms: Date.now() - start,
    data: {
      manager, coverage,
      name: clean(project.name, 64), total: project.members.length, windowHours: notes.overnight ? 12 : undefined, work: selected,
      offline: project.members.filter(a => a.status === 'offline').length,
      questions: pending.sort((a,b) => score(b.text) - score(a.text)).slice(0, 6).map(n => ({ worker: clean(project.members.find(a => a.id === n.agentId)!.name, 64), question: clean(n.text, 192) })),
    },
  }
}
