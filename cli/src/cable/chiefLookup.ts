import { cutText, shownOneLine } from '../lib/cleanText.js'
import { redactSecretsInText } from '../lib/redactSecrets.js'
import { maskCut } from '../lib/secretMaskCut.js'
import type { SearchHit } from '../lib/sessionSearch/store.js'
import type { DeliveryStatus, Message } from '../messages/model.js'
import { projectEvidence, type ProjectAccess } from './chiefProjects.js'
import { personalPrompt } from './chiefPrompts.js'
import { openProject, readThread, readableSession, type ChiefThreads, type Passage } from './chiefThreads.js'
import { observedAgentId } from './hosts/observed.js'
import type { PlayerSession } from './playerLibrary.js'

const LANES = 3
const HITS = 24
const READS = 6
const BYTES = 8192
const words = (s: string) => s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
const label = (s: string) => words(s.slice(0, 256)).join('')
const filler = /^(i|my|me|a|an|the|is|was|did|to|in|on|for|of|about|and|or|this|s|tab|here)$/
const purpose = /^(what|which|who|where|why|how|sessions?|project|team|owner|ask|asked|request|goal|latest|attempts?|tried|blocked|blockers?|recent|status|reports?|handoffs?)$/

// The index requires every word. In a question about a known name, search the name alone.
// Take words from the masked question, never a title or a folder supplied by another computer.
function subject(input: string[], names: Set<string>) {
  if (names.has(input.join(''))) return input
  // A word shared with an ordinary topic search is not enough to narrow its scope.
  if (!input.some(word => purpose.test(word))) return
  for (let size = input.length - 1; size > 0; size--) {
    for (let start = 0; start + size <= input.length; start++) {
      const part = input.slice(start, start + size)
      if (!names.has(part.join(''))) continue
      if (part.every(word => filler.test(word) || purpose.test(word))) continue
      return part
    }
  }
}

type Candidate = {
  agent: PlayerSession
  title: string
  project: string
  tabs: string[]
  score: number
  conversation: Passage[]
  indexed?: Passage
  reports?: string[]
  external?: boolean
  sentTo: Set<string>
  receivedFrom: Set<string>
}
type Excerpt = Passage & { earlier?: true }

// A name in an old plan must not displace a newer attempt. For a named session,
// keep the latest words of each role, the earliest request in view and a recent
// attempt if a short follow-up has displaced it. Never infer a result from a title.
function passages(rows: Passage[], scoped: boolean, relevance: (s: string) => number) {
  const selected = new Map<Passage['role'], Passage>()
  let request: Passage | undefined, attempt: Passage | undefined
  for (const p of rows) {
    const prior = selected.get(p.role)
    if (!prior || (!scoped && relevance(p.text) > relevance(prior.text))) selected.set(p.role, p)
    if (!scoped) continue
    if (p.role === 'request') request = p
    if (p.role === 'agent' && !attempt && /\b(tried|attempted|tested|blocked|waiting|stuck|failed|failing)\b/i.test(p.text)) attempt = p
  }
  const result: Excerpt[] = [...selected.values()]
  for (const p of [request, attempt]) {
    if (p && selected.get(p.role)?.text !== p.text) result.push({ ...p, earlier: true })
  }
  return result
}

// Search also finds old conversations, unregistered apps, commands and folder names.
// Join on the owning machine and stable identity before taking any words from a hit.
function addHit(hit: SearchHit, machine: string, online: Map<string, Candidate>, ids: Set<string>) {
  if (!hit || !['ask', 'answer', 'name'].includes(hit.field)) return
  const external = !hit.agentId && hit.external && typeof hit.sessionId === 'string' && hit.sessionId.length <= 200 &&
    typeof hit.engine === 'string' && hit.engine.length <= 32
  const id = external ? observedAgentId(hit.engine, hit.sessionId) : hit.agentId
  const row = online.get(id)
  if (!row || row.agent.machineId !== machine || (hit.engine && hit.engine !== row.agent.engine)) return
  if (typeof hit.sessionId === 'string') ids.add(hit.sessionId)
  row.external = !!external
  if (hit.field === 'name' || typeof hit.snippet !== 'string' || row.indexed) return
  const excerpt = hit.snippet.slice(0, 1024).replace(/[\x02\x03]/g, '')
  if (hit.field === 'ask' && !personalPrompt(excerpt)) return
  const text = maskCut(excerpt, { head: excerpt.startsWith('…'), tail: hit.snippet.length > 1024 || excerpt.endsWith('…') }).text
  row.indexed = { role: hit.field === 'ask' ? 'request' : 'agent', text }
  row.score += 12 + (Number.isFinite(hit.score) ? Math.max(0, Math.min(1, hit.score)) : 0)
}

// Only delivery is observed. Neither a title nor the words in a message establish a reporting line.
function contacts(message: Message & { statuses: DeliveryStatus[] }, machine: string, roster: Map<string, Candidate>) {
  const from = roster.get(message?.from?.agentId)
  if (!from || typeof message.id !== 'string' || !message.id || from.agent.machineId !== message.from.machineId ||
      message.from.accountId || message.keys ||
      !Array.isArray(message.statuses) || !Array.isArray(message.to)) return
  for (const status of message.statuses.slice(0, 8)) {
    const to = roster.get(status?.agentId)
    if (!to || status.messageId !== message.id || status.state !== 'delivered' || to.agent.machineId !== status.machineId ||
        (machine !== status.machineId && machine !== from.agent.machineId)) continue
    if (!message.to.slice(0, 8).some(peer => peer?.machineId === status.machineId && peer?.agentId === status.agentId)) continue
    from.sentTo.add(to.agent.name)
    to.receivedFrom.add(from.agent.name)
  }
}

// Opening a relay can itself stall. Stop waiting even for a reader which ignores cancellation.
async function gather<T>(signal: AbortSignal, next: () => T | undefined, read: (item: T) => Promise<void>) {
  if (signal.aborted) return true
  let failed = false
  async function lane() {
    while (!signal.aborted) {
      const item = next()
      if (item === undefined) return
      try { await read(item) } catch { failed = true }
    }
  }
  let stop!: () => void
  const stopped = new Promise<void>(resolve => { stop = resolve })
  signal.addEventListener('abort', stop, { once: true })
  try {
    await Promise.race([stopped, Promise.all(Array.from({ length: LANES }, lane))])
  } finally {
    signal.removeEventListener('abort', stop)
  }
  return failed || signal.aborted
}

/** Answer an explicit request for the recipient of an instruction from its original,
 * visible user turn. A worker paraphrasing the owner never counts as the source. */
export async function instructionSource(question: string, workers: PlayerSession[], access: ProjectAccess,
  threads: ChiefThreads | undefined, clean: (s:string,n:number)=>string, signal: AbortSignal) {
  if (!/^(?:who|which\s+(?:worker|agent|session|person|team))\b.{0,70}\b(?:did I|have I)\b.{0,26}\b(?:tell|instruct|ask|told|asked)\b/i.test(question)) return
  const keys = new Set(words(question.slice(0, 256)).filter(word => !purpose.test(word) && !filler.test(word) &&
    !/^(?:have|worker|agent|person|specifically|tell|told|asked|instruct|something|keep|below|under|over|above|less|than|more|exactly|about)$/.test(word)))
  if (keys.size < 2 || signal.aborted) return
  const numbers = [...keys].filter(word => /^\d+$/.test(word))
  const candidates = workers.filter(readableSession)
  const missing:PlayerSession[] = []
  const matches = new Map<string,string>()
  function match(a:PlayerSession, items: Passage[]) {
    for (const item of items.slice(-96).reverse()) {
      if (item.role !== 'request' || !personalPrompt(item.text)) continue
      const text = clean(item.text, 512)
      const terms = new Set(words(text))
      if (!numbers.every(n => terms.has(n)) || [...keys].filter(k => terms.has(k)).length < Math.max(2,Math.ceil(keys.size * 0.65))) continue
      matches.set(a.id, clean(a.name, 48) + '. ' + text)
      break
    }
  }
  for (const a of candidates) {
    const cached = threads?.forWorker(a)
    if (cached?.length) match(a,cached)
    else missing.push(a)
  }
  // Large fleets use the existing search index. Do not fan out to the entire roster.
  if (missing.length > 12) return
  const until = AbortSignal.any([signal,AbortSignal.timeout(1400)])
  await gather(until, () => missing.shift(), async a => {
    const rows = await readThread(a,until,clean,undefined,access.appSession,true)
    if (!until.aborted) match(a,rows)
  })
  if (signal.aborted || !matches.size) return
  return cutText([...matches.values()].slice(0, 2).join(' '), 195)
}

/** A lookup has no persistent state. The roster, never a search result or message, decides whom we can read. */
export async function lookupSessions(query: string, agents: PlayerSession[], access: ProjectAccess | undefined,
  threads: ChiefThreads | undefined, clean: (text: string, n: number) => string, signal: AbortSignal): Promise<string> {
  const empty = JSON.stringify({ partial: true, sessions: [] })
  if (signal.aborted || !query.slice(0, 256).trim()) return empty
  const until = AbortSignal.any([signal, AbortSignal.timeout(2200)])
  let partial = agents.length > 1000, ambiguous = false
  const roster = new Map<string, Candidate>()
  const seen = new Set<string>()
  const ids = new Set<string>()
  const computers = new Map<string, number>()
  for (const agent of agents.slice(0, 1000)) {
    ids.add(agent.id)
    ids.add(agent.machineId)
    if (seen.has(agent.id)) {
      roster.delete(agent.id)
      ambiguous = partial = true
      continue
    }
    seen.add(agent.id)
    if (!agent.id || agent.id === '@chief' || /^(terminal|shell|cmd|powershell|pwsh|bash|zsh)$/i.test(agent.engine)) continue
    if (!computers.has(agent.machineId)) computers.set(agent.machineId, computers.size + 1)
    const name = agent.name.slice(0, 256)
    const project = name.includes('//') ? label(name.split('//', 1)[0]) : ''
    roster.set(agent.id, { agent, title: label(name), project, tabs: [], score: 0, conversation: [], sentTo: new Set(), receivedFrom: new Set() })
  }
  // Mask before clipping or splitting passages. Even a title can be a folder or a fallback session id.
  function safe(value: string, n: number) {
    const text = shownOneLine(value.slice(0, 8192))
      .replace(/\S+/g, part => part !== '//' && /[\\/]/.test(part) && !/^\d+\/\d+$/.test(part) ? '[private]' : part)
      .replace(/[\w@-]+/g, part => ids.has(part) || /\b(?:[a-f\d]{16,}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})\b/i.test(part) ||
        /^m(?=.*\d)[a-z\d]{7}$/.test(part) ? '[private]' : part)
    return cutText(clean(redactSecretsInText(text), 8192), n)
  }
  let tabs: ReturnType<ProjectAccess['tabs']> = []
  const here = /\b(?:here|this (?:project|team|tab))\b/i.test(query.slice(0, 256))
  let selected: string | undefined
  try {
    tabs = access?.tabs() ?? []
    if (here) selected = access?.selected()
  } catch { partial = true }
  if (tabs.length > 128) partial = true
  tabs = tabs.slice(0, 128)
  for (const tab of tabs) ids.add(tab.id)
  // The name can come at the end of a question. Bound the words sent to the index separately.
  const input = words(safe(query, 256).replace(/\[(?:secret|private|masked)\]/gi, '')).slice(0, 32)
  if (!input.length) return empty
  const all = [...roster.values()]
  const titles = new Set(tabs.map(tab => label(tab.name)))
  for (const row of all) {
    titles.add(row.title)
    if (row.project) titles.add(row.project)
  }
  const target = here ? undefined : subject(input, titles)
  const terms = [...new Set(input.filter(w => !filler.test(w) && !purpose.test(w)))].slice(0, 12)
  const search = (target ?? (terms.length || here ? terms : input)).slice(0, 12).join(' ')
  const phrase = input.join('')
  const key = target?.join('') ?? terms.join('')
  const named = new Set(tabs.filter(tab => here ? tab.id === selected : key && label(tab.name) === key))
  if (here && !named.size) return empty
  if (named.size > 1) ambiguous = true
  const scope = new Set<string>()
  for (const tab of tabs) {
    const name = safe(tab.name, 64)
    if (named.has(tab) && !tab.agentIds) partial = true
    if ((tab.agentIds?.length ?? 0) > 1000) partial = true
    for (const id of new Set(tab.agentIds?.slice(0, 1000))) {
      const row = roster.get(id)
      if (!row) {
        if (named.has(tab)) partial = true
        continue
      }
      if (named.has(tab)) {
        scope.add(id)
        row.tabs.unshift(name)
      } else if (row.tabs.length < 4) row.tabs.push(name)
    }
  }
  let direct = named.size || !key ? [] : all.filter(row => row.title === key)
  if (!named.size && !direct.length && key) direct = all.filter(row => row.project === key)
  const scoped = named.size > 0 || direct.length > 0
  const candidates = named.size ? all.filter(row => scope.has(row.agent.id)) : direct.length ? direct : all
  const relevance = (text: string) => {
    const lower = text.toLowerCase()
    return terms.reduce((n, term) => n + Number(lower.includes(term)), 0)
  }
  const offline = candidates.filter(row => row.agent.status === 'offline').length
  if (offline) partial = true
  for (const row of candidates) {
    const { agent } = row
    row.score = scoped ? 1 : row.title.includes(phrase) ? 40 :
      4 * relevance([agent.name.slice(0, 256), agent.engine, ...row.tabs].join(' '))
    if (agent.status === 'offline') continue
    row.conversation = threads?.forWorker(agent).slice(0, 48) ?? []
    row.score += Math.max(0, ...row.conversation.map(p => relevance(p.text)))
  }
  const rank = (a: Candidate, b: Candidate) => b.score - a.score || (b.agent.lastActivityAt ?? 0) - (a.agent.lastActivityAt ?? 0)
  const online = new Map(candidates.filter(row => row.agent.status !== 'offline').sort(rank).map(row => [row.agent.id, row]))
  const machines = [...new Set([...online.values()].map(row => row.agent.machineId))]
  const ranked = () => candidates.filter(row => row.score > 0).sort(rank)
  // Keep all three lanes searching while any computer still needs a turn. Once the last
  // search starts, a free lane can check delivery for a match without waiting on a slow peer.
  const searches = search ? machines : []
  const historyDue = new Set(search ? [] : machines)
  let nextSearch = 0, searched = 0, partialSearches = 0
  function nextDiscovery() {
    if (nextSearch < searches.length) return { machine: searches[nextSearch++], index: true }
    if (roster.size < 2 || !historyDue.size) return
    const row = ranked().slice(0, READS).find(r => historyDue.has(r.agent.machineId))
    if (!row) return
    const machine = row.agent.machineId
    historyDue.delete(machine)
    return { machine, index: false }
  }
  const discovery = AbortSignal.any([until, AbortSignal.timeout(750)])
  const failed = await gather(discovery, nextDiscovery, async ({ machine, index }) => {
    const client = await openProject(machine)
    const close = () => client.close()
    if (discovery.aborted) return close()
    try {
      discovery.addEventListener('abort', close, { once: true })
      if (index) {
        const page = await client.request('session_search', { query: search, limit: HITS }, 600)
        if (discovery.aborted) return
        if (!page.error && Array.isArray(page.hits)) {
          searched++
          if (page.ready !== true || page.discoveryError || page.hits.length >= HITS) partialSearches++
          for (const hit of page.hits.slice(0, HITS)) addHit(hit, machine, online, ids)
        }
        if (nextSearch < searches.length) { historyDue.add(machine); return }
        if (!ranked().slice(0, READS).some(r => r.agent.machineId === machine)) return
      }
      if (roster.size < 2 || discovery.aborted) return
      const tabId = named.size === 1 ? [...named][0].id : undefined
      const history = await client.request('agent_messages', { action: 'history', limit: 8, tabId }, 350)
      if (discovery.aborted) return
      if (history.error || !Array.isArray(history.messages)) { partial = true; return }
      for (const message of history.messages.slice(-8).reverse()) contacts(message, machine, roster)
    } finally {
      discovery.removeEventListener('abort', close)
      if (!discovery.aborted) close()
    }
  })
  if (signal.aborted) return empty
  // Offline is a session count. Unavailable counts distinct computers, including searches
  // the deadline kept from starting. A selected tab without a topic needs no text search.
  const unavailable = new Set(candidates.map(row => row.agent.machineId)).size - (search ? searched : machines.length)
  const matches = ranked()
  const visible = matches.slice(0, READS)
  const reads = visible.filter(row => row.agent.status !== 'offline')
  const readsFailed = await gather(until, () => reads.shift(), async row => {
    const { agent } = row
    const app = access?.appSession?.(agent)
    if (app) ids.add(app)
    if (!row.external && !app) {
      try {
        const evidence = await (access ? access.read(agent, 'reports', until) : projectEvidence(agent, 'reports', until))
        if (until.aborted) return
        if (!evidence.reports) partial = true
        row.reports = evidence.reports?.slice(0, 2)
      } catch { partial = true }
      if (until.aborted) return
    }
    if (!row.external || app) {
      try {
        const fresh = await readThread(agent, until, safe, undefined, access?.appSession,
          /\b(goal|purpose|original|initial|opening|first|started|history|road ?map|why|decided|tried)\b/i.test(query))
        if (until.aborted) return
        // Preserve the earliest visible request even when a long reply fills the page.
        const request = fresh.find(p => p.role === 'request')
        const recent = fresh.slice(-48).reverse()
        if (request && !recent.includes(request)) recent.push(request)
        row.conversation = [...recent, ...row.conversation]
        return
      } catch { partial = true }
    }
    // Other apps may have only a card, even when the search index has no entry for their title.
    if (!until.aborted && !row.reports?.length) {
      const recent = await access?.reports(agent.id)
      if (until.aborted) return
      row.reports = recent?.slice(0, 2).map(r => r.text || r.recap)
      if (!recent?.length) partial = true
    }
  })
  if (signal.aborted) return empty
  if (failed || readsFailed || unavailable || partialSearches || matches.length > READS) partial = true
  if (!named.size && matches.length > 1 && matches[0].score === matches[1].score) ambiguous = true
  const names = matches.map(row => row.title)
  if (new Set(names).size < names.length) ambiguous = true
  const sessions = []
  let remaining = BYTES - 256
  for (const row of visible) {
    const { agent } = row
    const excerpt = (p: Excerpt) => ({ role: p.role, text: safe(p.text, 220), earlier: p.earlier })
    const people = (names: Set<string>) => names.size ? [...names].slice(0, 3).map(n => safe(n, 64)) : undefined
    const session = {
      name: safe(agent.name, 64), engine: safe(agent.engine, 20), computer: computers.get(agent.machineId), status: agent.status,
      tabs: row.tabs.slice(0, 4).map(name => safe(name, 64)), sentTo: people(row.sentTo), receivedFrom: people(row.receivedFrom),
      reports: row.reports?.map(s => safe(s, 320)), indexed: row.indexed && excerpt(row.indexed),
      conversation: passages(row.conversation, scoped, relevance).map(excerpt),
    }
    remaining -= Buffer.byteLength(JSON.stringify(session)) + 1
    if (remaining < 0) { partial = true; break }
    sessions.push(session)
  }
  return JSON.stringify({ partial, searched, unavailable, partialSearches, offline, ambiguous, matched: matches.length, sessions })
}
