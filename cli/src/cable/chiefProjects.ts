import type { NeedRow } from './needs.js'
import type { PlayerSession } from './playerLibrary.js'

export interface ProjectAccess {
  selected(): string | undefined
  tabs(): { id: string; name: string; agentIds?: string[] }[]
  reports(id: string): Promise<string[]>
  update(id: string): Promise<string | undefined>
}

type Project = { key: string; name: string; members: PlayerSession[] }
type Clean = (value: string, max: number) => string

const terms = (s: string) => s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/** Match speech such as “Desk OS” to DeskOS. A more specific worker beats a shorter tab name. */
export function projectFor(access: ProjectAccess, agents: PlayerSession[], words: string, previous?: string) {
  if (!/^(?:hey |so |and |ok(?:ay)? |please |chief[, ]+)*(?:what|where|who|how|when|why|which|is|has|have (?:we|they|you)|are|did|does|do|can you|could you|and|any|give me|tell me|catch me up|update me|brief me|more|go on)\b/i.test(words)) return
  if (/\b(?:send|ask|tell|assign|message|instruct|have)\s+(?!me\b)/i.test(words) && !/^(?:what|how|when|where|who|why|have)\b/i.test(words)) return
  if (/\b(?:projects|teams|across (?:the |my )?(?:company|tabs|board))\b/i.test(words)) return 'overview'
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
  const roster = new Map(agents.map(a => [a.id, a]))
  for (const tab of access.tabs().slice(0, 64)) {
    const ids = new Set(tab.agentIds?.slice(0, 1000))
    const members = [...ids].map(id => roster.get(id)).filter((a): a is PlayerSession => !!a)
    const project = { key: 'tab:' + tab.id, name: tab.name, members }
    if (selected === tab.id) here = project
    consider(project, true)
  }
  for (const agent of agents) consider({ key: 'agent:' + agent.id, name: agent.name, members: [agent] }, false)
  if (candidates.length > 1) return 'ambiguous'
  if (candidates.length) return candidates[0]
  if (here && (!last || /\b(?:here|this tab)\b/i.test(words))) return here
  if (last && /\b(it|they|them|there|that|this|those|next|blockers?|blocking|blocked|else|more|behind|track|stuck|changed|holding|details)\b/i.test(words)) return last
}

type Notes = { recaps: Map<string, string>; progress: Map<string, string> }

// The cross-project brief uses only changes already pushed by the fleet.
export function portfolio(access: ProjectAccess, agents: PlayerSession[], needs: NeedRow[], notes: Notes, clean: Clean) {
  const roster = new Map(agents.map(a => [a.id, a]))
  const pending = new Map(needs.filter(n => n.takes).map(n => [n.agentId, n.text]))
  const projects: Array<{name: string; workers: number; question?: string; current?: string; reported?: string; failed: number}> = []
  for (const tab of access.tabs().slice(0, 64)) {
    const ids = new Set(tab.agentIds?.slice(0, 1000).filter(id => roster.has(id)))
    if (!ids.size) continue
    const latest = (entries: Map<string, string>) => {
      let line: string | undefined
      for (const [id, text] of entries) if (ids.has(id)) line = clean(text, 140)
      return line
    }
    const question = latest(pending), current = latest(notes.progress)
    projects.push({
      name: clean(tab.name, 64), workers: ids.size, question, current,
      reported: !current ? latest(notes.recaps) : undefined,
      failed: [...ids].filter(id => roster.get(id)?.status === 'failed').length,
    })
  }
  const weight = (p: typeof projects[number]) => p.question ? 3 : p.failed ? 2 : p.current ? 1 : 0
  return { total: projects.length, projects: projects.sort((a, b) => weight(b) - weight(a)).slice(0, 24) }
}

/** Read current reports only for the named project. A slow computer cannot hold up the rest. */
export async function readProject(access: ProjectAccess, project: Project, needs: NeedRow[], notes: Notes,
  clean: Clean, signal: AbortSignal) {
  const ids = new Set(project.members.map(a => a.id))
  const pending = needs.filter(n => n.takes && ids.has(n.agentId))
  const waiting = new Set(pending.map(n => n.agentId))
  const rank = (a: PlayerSession) => /\b(pm|lead|manager)\b/i.test(a.name) ? 0 :
    waiting.has(a.id) ? 1 : a.status === 'working' ? 2 : 3
  const members = project.members.filter(a => a.status !== 'offline')
    .sort((a, b) => rank(a) - rank(b) || (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)).slice(0, 6)
  const work = members.map(a => ({
    worker: clean(a.name, 64), state: a.status,
    reported: notes.recaps.has(a.id) ? [clean(notes.recaps.get(a.id)!, 220)] : [],
    current: notes.progress.get(a.id) ?? '',
  }))
  const start = Date.now()
  const deadline = AbortSignal.timeout(1100)
  let next = 0
  async function read() {
    while (next < members.length && !signal.aborted && !deadline.aborted) {
      const i = next++
      const a = members[i]
      if (work[i].current || (work[i].reported.length && a.status !== 'working')) continue
      const stop = () => signal.aborted || deadline.aborted
      const reports = !work[i].reported.length && access.reports(a.id).then(rows => {
        if (!stop()) work[i].reported = [...new Set([...work[i].reported, ...rows.slice(0, 2).map(t => clean(t, 220))])].filter(Boolean).slice(0, 2)
      })
      const live = a.status === 'working' && access.update(a.id).then(text => {
        if (!stop() && text) work[i].current = clean(text, 200)
      })
      await Promise.allSettled([reports, live])
    }
  }
  const until = AbortSignal.any([signal, deadline])
  await Promise.race([
    Promise.all(Array.from({length: Math.min(3, members.length)}, read)),
    new Promise<void>(resolve => until.addEventListener('abort', () => resolve(), { once: true })),
  ])
  const sources = work.filter(w => w.reported.length || w.current).length
  return {
    sources, ms: Date.now() - start,
    data: {
      name: clean(project.name, 64), total: project.members.length, work,
      offline: project.members.filter(a => a.status === 'offline').length,
      questions: pending.slice(0, 6).map(n => ({ worker: clean(project.members.find(a => a.id === n.agentId)!.name, 64), question: clean(n.text, 192) })),
    },
  }
}
