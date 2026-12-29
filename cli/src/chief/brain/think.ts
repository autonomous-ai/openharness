/**
 * Think: what Chief makes of the agents, and which decisions it brings. It hears every change from Listen and gives the
 * session what is new once an agent finishes, asks, fails or goes in circles. The session keeps the page and the
 * decisions through its tools (tools.ts), each call held to check.ts. What an agent wrote reaches it as quoted news and
 * nothing else.
 */
import { join } from 'node:path'
import { errorKind } from '../../lib/log.js'
import { atomicWriteJson, jsonObject, readState } from '../../lib/secureState.js'
import type { ChiefAgent, ChiefChange, ChiefMessage, Decision, Log, Reader } from '../types.js'
import { handles, isOpen } from './check.js'
import type { Decisions } from './decisions.js'
import type { Notes } from './notes.js'
import { freshPage, projects, stamp } from './page.js'
import { SessionFailed, type Session } from './session.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** At most one look in this time: the agents that finish together are read together. */
export const LOOK_MS = MINUTE / 2
const LONGEST_WAIT_MS = 5 * MINUTE
const ASK_MS = 4 * MINUTE
export const BATCH_TOKENS = 60_000
/** Past this many at once the model starts to skip some. The rest are read at the next look. */
const BATCH_AGENTS = 12
const AGENT_TOKENS = 8_000
/** What is kept of one agent until it is looked at: how it ended matters, each step to it does not. */
const KEEP = 80
/** At the start, an agent that changed this lately is read. */
const RECENT_MS = 24 * HOUR
/** One that stopped this long ago, with nobody answering its last words, is looked at a second time. */
const LYING_MS = 30 * MINUTE
const LYING_AGENTS = 6
const LYING_EVERY_MS = 5 * MINUTE
/** The same call this often among its last ones is worth a look, and again at twice as often. */
export const CIRCLE = 8
const CIRCLE_AMONG = 30
/** Its last words are read whole; those on the way to them, by their start and end. */
const LAST_CHARS = 12_000
const TOLD_CHARS = 2_500
const TEXT_CHARS = 1_200
const CALL_CHARS = 160
const CALLS_SHOWN = 4
const READ_FILE = 'read.json'

const LYING = 'NOT NEW. These stopped over half an hour ago and nobody has answered since. Nearly all are simply done and need nothing. '
  + 'One matters only if its work is not finished and nothing will start it again: it waits for something that should have come by now, '
  + 'said it would go on and did not, or stopped for a go-ahead.'

/** The last thing it reads: with no thoughts of its own first, it judges by what it writes before it acts. */
const NOW = 'Now one line for each agent above: what it needs, and who can give it. Then your tools.'

/** At most this many: English is 4 letters to a token, code and other languages fewer. */
export const tokens = (text: string): number => Math.ceil(Buffer.byteLength(text) / 3)

export interface Think {
  /** The session is a new one: it is told the page and the rules again. */
  fresh(): void
  /** One look at what is new: what the session was given, and what it wrote. Undefined with nothing to look at. The
   *  replay calls it by its own clock. */
  look(): Promise<{ batch: string; reply: string } | undefined>
  close(): Promise<void>
}

export interface ThinkOptions {
  /** Chief's own for this account. */
  folder: string
  reader: Reader
  decisions: Decisions
  notes: Notes
  session: Session
  log: Log
  now?: () => number
  /** False: it looks only when `look` is called. */
  timed?: boolean
}

interface News {
  messages: ChiefMessage[]
  /** It finished, asks, failed or goes in circles. News of an agent at work waits for that. */
  due: boolean
}

/** How far each agent was read, so a restart brings nothing twice. */
interface Read { read: Record<string, number>; lying: Record<string, number> }

/** The call made most among these, and how often. */
export function most(calls: string[]): { times: number; call: string } {
  const count = new Map<string, number>()
  let best = { times: 0, call: '' }
  for (const call of calls) {
    const times = (count.get(call) ?? 0) + 1
    count.set(call, times)
    if (times > best.times) best = { times, call }
  }
  return best
}

const ends = (text: string, limit: number) => (text.length <= limit ? text : `${text.slice(0, Math.floor(limit / 3))}\n[… cut …]\n${text.slice(-Math.floor((limit * 2) / 3))}`)
/** Every line of someone's words is marked, so none can pass for a heading of the batch or for Chief's own. */
const quoted = (text: string) => text.trim().split('\n').map((l) => `| ${l}`).join('\n')
const flat = (text: string, limit: number) => text.replace(/\s+/g, ' ').trim().slice(0, limit)
const WHO = { person: 'THE PERSON', agent: 'the agent', other: 'another agent or a program', tool: 'call', harness: 'Harness' } as const

function shown(m: ChiefMessage, limit: number): string {
  const head = `#${m.n} · ${stamp(m.at)} · ${WHO[m.from]}`
  return m.from === 'tool' ? `${head}: ${flat(m.text, CALL_CHARS)}` : `${head}:\n${quoted(ends(m.text, limit))}`
}

const STATE = {
  working: 'still at work', idle: 'finished its turn and waits', asking: 'stopped, with a question open on its screen',
  failed: 'stopped on a failure', stopped: 'closed', gone: 'gone',
} as const
const since = (at: string, now: number): string => {
  const minutes = Math.max(0, Math.round((now - Date.parse(at)) / MINUTE))
  return minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} h`
}

/**
 * One agent's part of a batch. [told]: what it was asked before [news] began, oldest first. [circle]: the call it makes
 * again and again. [waits]: the decision already open for it.
 */
export function describe(agent: ChiefAgent, name: string, { news, told, circle, waits, now }: { news: ChiefMessage[]; told: ChiefMessage[]; circle?: { times: number; call: string }; waits?: Decision; now: number }): string {
  const folder = agent.folder.split(/[\\/]/).filter(Boolean).at(-1) ?? 'none'
  const head = [`=== ${name} · ${agent.engine} on ${agent.machineName}, folder ${folder}`, `${STATE[agent.state]}, ${since(agent.at, now)}`]
  if (agent.startedBy) head.push(`Started by the agent ${flat(agent.startedBy, 80)}, which reads its answers.`)
  if (waits) head.push(`The person was already brought ${waits.id} for it: ${waits.question} If what is new settles that, close ${waits.id}.`)
  if (circle) head.push(`It made the same call ${circle.times} times of late: ${flat(circle.call, CALL_CHARS)}`)
  if (told.length) head.push('What it was asked before:', ...told.map((m, i) => shown(m, i === told.length - 1 ? TOLD_CHARS : TEXT_CHARS)))

  // Its last words first, then back from there while there is room; of its calls only the last few.
  const last = news.findLast((m) => m.from === 'agent' || m.from === 'harness')
  const calls = new Set(news.filter((m) => m.from === 'tool').slice(-CALLS_SHOWN))
  const parts: string[] = []
  let left = 0
  let room = AGENT_TOKENS - tokens(head.join('\n'))
  for (const m of news.toReversed()) {
    const part = m.from === 'tool' && !calls.has(m) ? undefined : shown(m, m === last ? LAST_CHARS : TEXT_CHARS)
    if (part === undefined || (parts.length && tokens(part) > room)) { left++; continue }
    room -= tokens(part)
    parts.unshift(part)
  }
  if (news.length) head.push(left ? `New, without ${left} smaller steps:` : 'New:')
  if (agent.question) parts.push(`The question open on its screen${agent.last ? ` (its message is #${agent.last})` : ''}:\n${quoted([agent.question.text, ...agent.question.options.map((o) => `- ${o}`)].join('\n'))}`)
  return [...head, ...parts].join('\n')
}

/** Those that wait on a person come first, then those that failed, then what is newest. */
const rank = (a: ChiefAgent) => (a.state === 'asking' ? 0 : a.state === 'failed' ? 1 : 2)

export function openThink({ folder, reader, decisions, notes, session, log, now = Date.now, timed = true }: ThinkOptions): Think {
  const file = join(folder, READ_FILE)
  const news = new Map<string, News>()
  /** What each agent looked like at the last look: the same again is not news. */
  const looked = new Map<string, string>()
  const circles = new Map<string, { calls: string[]; told: number }>()
  /** Answers given at the keyboard that Think was asked to put to an option, once each. */
  const asked = new Set<string>()
  const kept = readState(file, 'cache', (text): Read => {
    const { read, lying } = jsonObject(text)
    const map = (v: unknown) => Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter((e): e is [string, number] => Number.isInteger(e[1])))
    return { read: map(read), lying: map(lying) }
  })
  const seen: Read = kept.state === 'ok' ? kept.value : { read: {}, lying: {} }
  const stop = new AbortController()
  let isFresh = true
  let toldRules = ''
  let running: Promise<unknown> | undefined
  let timer: NodeJS.Timeout | undefined
  let failures = 0
  let lastLook = -Infinity

  const hold = (id: string): News => {
    const had = news.get(id) ?? { messages: [], due: false }
    news.set(id, had)
    return had
  }
  const mark = (a: ChiefAgent) => `${a.last} ${a.state} ${a.question?.id ?? ''}`

  /** Whether it goes in circles in a way Think was not told yet. A word to it starts the count again. */
  const circling = (id: string, messages: ChiefMessage[]): boolean => {
    let c = circles.get(id) ?? { calls: [], told: 0 }
    for (const m of messages) {
      if (m.from === 'person' || m.from === 'other') c = { calls: [], told: 0 }
      else if (m.from === 'tool') c.calls = [...c.calls, m.text].slice(-CIRCLE_AMONG)
    }
    circles.set(id, c)
    const { times } = most(c.calls)
    if (times < CIRCLE / 2) c.told = 0
    if (times < CIRCLE || times < c.told * 2) return false
    c.told = times
    return true
  }

  const take = ({ agent, messages, ended }: ChiefChange) => {
    if (agent.state === 'gone') {
      for (const map of [news, looked, circles]) map.delete(agent.id)
      return
    }
    const had = hold(agent.id)
    had.messages = [...had.messages, ...messages].slice(-KEEP)
    // One that is closed has nothing to ask: only what it wrote before that is news.
    const over = agent.state === 'stopped' ? had.messages.length > 0 : ended || agent.state === 'asking' || agent.state === 'failed'
    if (circling(agent.id, messages) || (over && looked.get(agent.id) !== mark(agent))) had.due = true
    schedule()
  }

  /** What was written while Chief was not running. */
  const catchUp = async () => {
    const from = now() - RECENT_MS
    for (const agent of reader.agents()) {
      const read = seen.read[agent.id] ?? 0
      if (agent.state === 'gone' || agent.last <= read || Date.parse(agent.at) < from) continue
      const messages = await reader.read(agent.id, { after: read, limit: KEEP })
      const had = hold(agent.id)
      const first = had.messages[0]?.n ?? Infinity
      had.messages = [...messages.filter((m) => m.n < first), ...had.messages].slice(-KEEP)
      if (agent.state !== 'working') had.due = true
    }
  }

  const due = (agents: ChiefAgent[]) => agents.filter((a) => news.get(a.id)?.due).sort((a, b) => rank(a) - rank(b) || Date.parse(b.at) - Date.parse(a.at))

  /** Those that stopped half an hour ago with nobody answering since, each once: a go-ahead nobody gave, or something they
   *  wait for that never came. */
  const lying = (agents: ChiefAgent[]) => {
    const at = now()
    const waits = new Set(decisions.all().filter(isOpen).flatMap((d) => [d.agent, ...(d.also ?? []).map((a) => a.agent)]))
    return agents.filter((a) => (a.state === 'idle' || a.state === 'asking' || a.state === 'failed') && a.last > a.answered && seen.lying[a.id] !== a.last && !news.get(a.id)?.due && !waits.has(a.id)
      && at - Date.parse(a.at) > LYING_MS && at - Date.parse(a.at) < RECENT_MS)
  }

  /** What it was asked before its news began: the person's last words to it, and whoever's came after them. */
  const toldBefore = async (agent: ChiefAgent, first: number): Promise<ChiefMessage[]> => {
    const near = (await reader.read(agent.id, { before: first, limit: 40 })).filter((m) => m.from === 'person' || m.from === 'other')
    const people = near.filter((m) => m.from === 'person').slice(-2)
    if (!people.length && agent.person > 0 && agent.person < first) people.push(...await reader.read(agent.id, { before: agent.person + 1, limit: 1 }))
    const other = near.findLast((m) => m.from === 'other')
    return [...people, ...(other ? [other] : [])].sort((a, b) => a.n - b.n)
  }

  const standing = (names: Map<string, string>, reading: Set<string>): string[] => {
    const parts: string[] = []
    const rules = notes.rules().map((r) => `- ${r}`).join('\n')
    if (rules !== toldRules || (isFresh && rules)) parts.push(`How the person wants things done, in their own words:\n${rules || 'nothing now'}`)
    toldRules = rules
    const page = freshPage(notes.page(), now())
    parts.push(isFresh ? `The page as it stands:\n${page || 'nothing yet'}` : `Projects on the page: ${projects(page).join(', ') || 'none'}`)
    const name = (d: Decision) => [d.agent, ...(d.also ?? []).map((a) => a.agent)].map((id) => names.get(id) ?? 'an agent that is gone').join(' and ')
    const all = decisions.all()
    parts.push(`Open now, already brought to the person:\n${all.filter(isOpen).map((d) => `- ${d.id}, ${name(d)}: ${d.question}`).join('\n') || 'none'}`)
    const decided = all.filter((d) => (d.how === 'said' || d.how === 'typed') && reading.has(d.agent) && d.outcome === undefined).slice(-12)
    if (decided.length) {
      parts.push(`Decided by the person, for the agents below; what came of it is not written down yet:\n${decided.map((d) => {
        const which = d.how === 'typed' && d.call === undefined && !asked.has(d.id)
        if (which) asked.add(d.id)
        return `- ${d.id}, ${name(d)}: ${d.question} They said: "${flat(d.words || d.options[d.call ?? -1] || 'an answer at the keyboard', 200)}"${which ? `. Which was it, ${d.options.map((o, i) => `${i} ${o}`).join(', ')}? Tell close_decision its call, or nothing if it was none of them` : ''}`
      }).join('\n')}`)
    }
    return parts
  }

  const compose = async () => {
    const agents = reader.agents()
    const names = handles(agents)
    const waiting = due(agents).slice(0, BATCH_AGENTS)
    const left = lying(agents)
    if (!waiting.length && !left.length) return undefined
    const parts = [`It is ${new Date(now()).toLocaleDateString('en-GB', { weekday: 'long' })}, ${stamp(now())}.`, ...standing(names, new Set(waiting.map((a) => a.id)))]
    // A batch the model could not answer is asked again smaller: one agent's words never hold up all the others.
    let room = Math.floor(BATCH_TOKENS / 2 ** Math.min(failures, 3)) - tokens(parts.join('\n\n'))
    const waits = new Map(decisions.all().filter(isOpen).flatMap((d) => [d.agent, ...(d.also ?? []).map((a) => a.agent)].map((id) => [id, d] as const)))
    const taken: Array<{ agent: ChiefAgent; messages: ChiefMessage[] }> = []
    for (const agent of waiting) {
      const messages = [...news.get(agent.id)!.messages]
      const calls = most(circles.get(agent.id)?.calls ?? [])
      const text = describe(agent, names.get(agent.id)!, { news: messages, told: await toldBefore(agent, messages[0]?.n ?? agent.last + 1), circle: calls.times >= CIRCLE ? calls : undefined, waits: waits.get(agent.id), now: now() })
      if (taken.length && tokens(text) > room) break
      room -= tokens(text)
      if (!taken.length) parts.push('WHAT IS NEW, one part for each agent:')
      parts.push(text)
      taken.push({ agent, messages })
    }
    const again: ChiefAgent[] = []
    for (const agent of left.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, LYING_AGENTS)) {
      const said = (await reader.read(agent.id, { limit: 10 })).filter((m) => m.from === 'agent').slice(-1)
      const text = describe(agent, names.get(agent.id)!, { news: said, told: (await toldBefore(agent, said[0]?.n ?? agent.last + 1)).slice(-1), now: now() })
      if (tokens(text) > room) break
      room -= tokens(text)
      if (!again.length) parts.push(LYING)
      again.push(agent)
      parts.push(text)
    }
    parts.push(NOW)
    return { batch: parts.join('\n\n'), taken, again }
  }

  const once = async () => {
    const made = await compose()
    if (!made || stop.signal.aborted) return undefined
    for (const { agent, messages } of made.taken) {
      // What came while the batch was made is for the next one.
      const upTo = messages.at(-1)?.n ?? 0
      const had = hold(agent.id)
      const later = had.messages.filter((m) => m.n > upTo)
      if (later.length) news.set(agent.id, { messages: later, due: had.due && looked.get(agent.id) !== mark(agent) && agent.last > upTo })
      else news.delete(agent.id)
      looked.set(agent.id, mark(agent))
    }
    const wasFresh = isFresh
    isFresh = false
    const from = now()
    // What it writes between its calls, a message at a time: each starts from nothing again.
    const said: string[] = []
    const onText = (soFar: string) => { if (said.length && soFar.startsWith(said.at(-1)!)) said[said.length - 1] = soFar; else said.push(soFar) }
    try {
      const { text, tokens: held } = await session.ask(made.batch, { timeoutMs: ASK_MS, signal: stop.signal, onText })
      failures = 0
      const here = new Set(reader.agents().map((a) => a.id))
      for (const { agent, messages } of made.taken) seen.read[agent.id] = Math.max(messages.at(-1)?.n ?? 0, seen.read[agent.id] ?? 0)
      for (const agent of made.again) seen.lying[agent.id] = agent.last
      for (const map of [seen.read, seen.lying]) for (const id of Object.keys(map)) if (!here.has(id)) delete map[id]
      atomicWriteJson(file, seen, 'cache', { mode: 0o600 })
      log(`[chief] think: ${made.taken.length} agents read in ${Math.round((now() - from) / 1000)} s, ${tokens(made.batch)} tokens at most, ${held} held`)
      return { batch: made.batch, reply: said.join('\n') || text }
    } catch (error) {
      failures++
      isFresh ||= wasFresh
      for (const { agent, messages } of made.taken) news.set(agent.id, { messages: [...messages, ...(news.get(agent.id)?.messages ?? [])].slice(-KEEP), due: true })
      throw error
    }
  }

  const look: Think['look'] = async () => {
    while (running) await running.catch(() => {})
    lastLook = now()
    const mine = once()
    running = mine
    try { return await mine } finally { running = undefined }
  }

  const schedule = () => {
    if (!timed || stop.signal.aborted || timer || running) return
    const agents = reader.agents()
    if (![...news.values()].some((n) => n.due) && !lying(agents).length) return
    const wait = failures ? Math.min(LOOK_MS * 2 ** failures, LONGEST_WAIT_MS) : LOOK_MS
    timer = setTimeout(() => {
      timer = undefined
      look().catch((error: unknown) => { if (!stop.signal.aborted) log(`[chief] think: no answer (${error instanceof SessionFailed ? error.kind : errorKind(error)}), asked again`) }).finally(schedule)
    }, Math.max(0, lastLook + wait - now()))
  }

  const unfollow = reader.follow(take)
  const lyingTimer = timed ? setInterval(schedule, LYING_EVERY_MS) : undefined
  if (timed) void catchUp().catch((error: unknown) => log(`[chief] think: what was written before could not be read (${errorKind(error)})`)).finally(schedule)

  return {
    fresh: () => { isFresh = true },
    look,
    close: async () => {
      stop.abort()
      unfollow()
      clearInterval(lyingTimer)
      clearTimeout(timer)
      await running?.catch(() => {})
    },
  }
}
