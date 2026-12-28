import { cutText, shownOneLine } from '../lib/cleanText.js'
import { redactSecretsInText } from '../lib/redactSecrets.js'
import { maskCut } from '../lib/secretMaskCut.js'
import type { SearchHit } from '../lib/sessionSearch/store.js'
import type { DeliveryStatus, Message } from '../messages/model.js'
import { projectEvidence, type ProjectAccess } from './chiefProjects.js'
import { personalPrompt } from './chiefPrompts.js'
import { openProject, readThread, type ChiefThreads, type Passage } from './chiefThreads.js'
import { observedAgentId } from './hosts/observed.js'
import type { PlayerSession } from './playerLibrary.js'

const MACHINES = 3
const HITS = 24
const READS = 6
const BYTES = 8192
const words = (s: string) => s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
const label = (s: string) => words(s.slice(0, 256)).join('')
type Candidate = {
  agent: PlayerSession
  tabs: string[]
  score: number
  conversation: Passage[]
  indexed?: Passage
  reports?: string[]
  external?: boolean
  sentTo: Set<string>
  receivedFrom: Set<string>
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
  const text = maskCut(excerpt, { head: excerpt.startsWith('…'), tail: excerpt.endsWith('…') }).text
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
async function gather<T>(items: T[], signal: AbortSignal, read: (item: T) => Promise<void>) {
  if (!items.length || signal.aborted) return signal.aborted
  let next = 0, failed = false
  async function lane() {
    while (next < items.length && !signal.aborted) {
      try { await read(items[next++]) } catch { failed = true }
    }
  }
  await Promise.race([
    new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })),
    Promise.all(Array.from({ length: Math.min(3, items.length) }, lane)),
  ])
  return failed || signal.aborted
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
    roster.set(agent.id, { agent, tabs: [], score: 0, conversation: [], sentTo: new Set(), receivedFrom: new Set() })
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
  const input = words(safe(query, 256).replace(/\[(?:secret|private|masked)\]/gi, '')).slice(0, 12)
  if (!input.length) return empty
  const terms = [...new Set(input.filter(w => !/^(what|which|who|where|the|is|in|on|for|about|status|latest|this|tab|session|sessions)$/.test(w)))]
  const search = here ? '' : (terms.length ? terms : input).join(' ')
  const phrase = input.join('')
  const phrases = new Set([phrase, terms.join('')].filter(Boolean))
  const exact = (s: string) => phrases.has(label(s))
  const named = new Set(tabs.filter(tab => here ? tab.id === selected : exact(tab.name)))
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
  const all = [...roster.values()]
  const direct = named.size ? [] : all.filter(row => exact(row.agent.name))
  const candidates = named.size ? all.filter(row => scope.has(row.agent.id)) : direct.length ? direct : all
  const relevance = (text: string) => {
    const lower = text.toLowerCase()
    return terms.reduce((n, term) => n + Number(lower.includes(term)), 0)
  }
  const offline = candidates.filter(row => row.agent.status === 'offline').length
  if (offline) partial = true
  for (const row of candidates) {
    const { agent } = row
    row.score = named.size || direct.length ? 1 : label(agent.name).includes(phrase) ? 40 :
      4 * relevance([agent.name.slice(0, 256), agent.engine, ...row.tabs].join(' '))
    if (agent.status === 'offline') continue
    row.conversation = threads?.forWorker(agent).slice(0, 48) ?? []
    row.score += Math.max(0, ...row.conversation.map(p => relevance(p.text)))
  }
  const rank = (a: Candidate, b: Candidate) => b.score - a.score || (b.agent.lastActivityAt ?? 0) - (a.agent.lastActivityAt ?? 0)
  const online = new Map(candidates.filter(row => row.agent.status !== 'offline').sort(rank).map(row => [row.agent.id, row]))
  const machines = [...new Set([...online.values()].map(row => row.agent.machineId))]
  if (machines.length > MACHINES) partial = true
  const discovery = AbortSignal.any([until, AbortSignal.timeout(750)])
  const failed = await gather(machines.slice(0, MACHINES), discovery, async machine => {
    const client = await openProject(machine)
    const close = () => client.close()
    if (discovery.aborted) return close()
    try {
      discovery.addEventListener('abort', close, { once: true })
      if (search) {
        const page = await client.request('session_search', { query: search, limit: HITS }, 600)
        if (discovery.aborted) return
        if (page.error || !Array.isArray(page.hits)) partial = true
        else {
          if (!page.ready || page.discoveryError || page.hits.length >= HITS) partial = true
          for (const hit of page.hits.slice(0, HITS)) addHit(hit, machine, online, ids)
        }
      }
      if (roster.size < 2 || discovery.aborted) return
      const tabId = named.size === 1 ? [...named][0].id : undefined
      const history = await client.request('agent_messages', { action: 'history', limit: 8, tabId }, 350)
      if (discovery.aborted) return
      if (history.error || !Array.isArray(history.messages)) { partial = true; return }
      for (const message of history.messages.slice(-8)) contacts(message, machine, roster)
    } finally {
      discovery.removeEventListener('abort', close)
      if (!discovery.aborted) close()
    }
  })
  if (signal.aborted) return empty
  const matches = candidates.filter(row => row.score > 0).sort(rank)
  const visible = matches.slice(0, READS)
  const readsFailed = await gather(visible.filter(row => row.agent.status !== 'offline'), until, async row => {
    const { agent } = row
    if (!row.external) {
      try {
        const evidence = await (access ? access.read(agent, 'reports', until) : projectEvidence(agent, 'reports', until))
        if (!evidence.reports) partial = true
        row.reports = evidence.reports?.slice(0, 2)
      } catch { partial = true }
      if (until.aborted) return
      try {
        const fresh = await readThread(agent, until, safe)
        row.conversation = [...fresh.slice(-48).reverse(), ...row.conversation]
        return
      } catch { partial = true }
    }
    // Other apps may have only a card, even when the search index has no entry for their title.
    if (!until.aborted && !row.reports?.length) {
      const recent = await access?.reports(agent.id)
      row.reports = recent?.slice(0, 2).map(r => r.text || r.recap)
      if (!recent?.length) partial = true
    }
  })
  if (signal.aborted) return empty
  if (failed || readsFailed || matches.length > READS) partial = true
  if (!named.size && matches.length > 1 && matches[0].score === matches[1].score) ambiguous = true
  const names = matches.map(row => label(row.agent.name))
  if (new Set(names).size < names.length) ambiguous = true
  const sessions = []
  let remaining = BYTES - 256
  for (const row of visible) {
    const { agent } = row
    const conversation = new Map<string, Passage>()
    for (const p of row.conversation) {
      const previous = conversation.get(p.role)
      if (!previous || relevance(p.text) > relevance(previous.text)) conversation.set(p.role, p)
    }
    const excerpt = (p: Passage) => ({ role: p.role, text: safe(p.text, 220) })
    const people = (names: Set<string>) => names.size ? [...names].slice(0, 3).map(n => safe(n, 64)) : undefined
    const session = {
      name: safe(agent.name, 64), engine: safe(agent.engine, 20), computer: computers.get(agent.machineId), status: agent.status,
      tabs: row.tabs.slice(0, 4), sentTo: people(row.sentTo), receivedFrom: people(row.receivedFrom),
      reports: row.reports?.map(s => safe(s, 320)), indexed: row.indexed && excerpt(row.indexed),
      conversation: [...conversation.values()].map(excerpt),
    }
    remaining -= Buffer.byteLength(JSON.stringify(session)) + 1
    if (remaining < 0) { partial = true; break }
    sessions.push(session)
  }
  return JSON.stringify({ partial, offline, ambiguous, matched: matches.length, sessions })
}
