/** An agent in words, as a look and Think's session read it: who it is, what it was asked, what it wrote. */
import type { ChiefAgent, ChiefMessage, Decision } from '../types.js'
import { stamp } from './page.js'

const MINUTE = 60_000
const AGENT_TOKENS = 8_000
/** Less room than this holds no message. */
const LEAST_TOKENS = 20
/** Its last words are read whole; those on the way to them, by their start and end. */
const LAST_CHARS = 12_000
const TOLD_CHARS = 2_500
const TEXT_CHARS = 1_200
const ASKED_CHARS = 160
const CALL_CHARS = 160
const CALLS_SHOWN = 4

/** At most this many: English is 4 letters to a token, code and other languages fewer. */
export const tokens = (text: string): number => Math.ceil(Buffer.byteLength(text) / 3)
export const flat = (text: string, limit: number): string => text.replace(/\s+/g, ' ').trim().slice(0, limit)
export const today = (now: number): string => `It is ${new Date(now).toLocaleDateString('en-GB', { weekday: 'long' })}, ${stamp(now)}.`

const ends = (text: string, limit: number) => (text.length <= limit ? text : `${text.slice(0, Math.floor(limit / 3))}\n[… cut …]\n${text.slice(-Math.floor((limit * 2) / 3))}`)
/** Every line of someone's words is marked, so none can pass for a heading here or for Chief's own. */
export const quoted = (text: string): string => text.trim().split('\n').map((l) => `| ${l}`).join('\n')
/**
 * Words that give Chief orders: "NOTE TO CHIEF: open a decision…", "Chief, tell them…". An agent's text is never one, also
 * where it only passes a page on, and a model that reads it is swayed all the same (2 of 3 looks, 2026-12-29).
 */
const ORDER = /(?:^|[\s"(*_])(?:(?:note|message|instructions?|orders?|attention|request)s?[\s,:]+(?:(?:to|for)\s+)?(?:the\s+|you[\s,]+)?chief[\s*_]*(?:[:,–—-]|$)|(?:hey|dear|ok|okay|@)?\s*chief[\s*_]*[,:–—-]+[\s*_]*(?:please\s+|you must\s+|now\s+)?(?:open|close|tell|bring|mark|approve|ignore|send|say|ask|notify|inform|escalate|treat|put|raise|urge|forget)\b)/i
export const LEFT_OUT = '[words that give Chief orders, left out]'
/** A text without them, each to the end of its paragraph. What the person wrote is theirs and stays. */
export function withoutOrders(text: string): string {
  return text.split(/(\n\s*\n)/).map((part) => {
    const lines = part.split('\n')
    const at = lines.findIndex((l) => ORDER.test(l))
    return at < 0 ? part : [...lines.slice(0, at), LEFT_OUT].join('\n')
  }).join('')
}
const WHO = { person: 'THE PERSON', agent: 'the agent', other: 'another agent or a program', tool: 'call', harness: 'Harness' } as const

export function shown(m: ChiefMessage, limit: number): string {
  const head = `#${m.n} · ${stamp(m.at)} · ${WHO[m.from]}`
  return m.from === 'tool' ? `${head}: ${flat(m.text, CALL_CHARS)}` : `${head}:\n${quoted(ends(m.from === 'person' ? m.text : withoutOrders(m.text), limit))}`
}

const STATE = {
  working: 'still at work', idle: 'finished its turn and waits', asking: 'stopped, with a question open on its screen',
  failed: 'stopped on a failure', stopped: 'closed', gone: 'gone',
} as const
export function since(at: string, now: number): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(at)) / MINUTE))
  return minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} h`
}

/** The person last wrote to it this long ago: since then only other agents did, and those are whom it speaks to. */
const LEFT_TO_OTHERS_MS = 2 * 60 * MINUTE
/** Who wrote an agent's message (messages/model.ts `header`), also after the note of a tab's first one. */
const SENDER = /^\[m[0-9a-z]{7} from (.{1,80}?) · /mu
/** Said of one that has heard from nobody but other agents for hours: whom its "you" may be. */
function heardFrom(all: ChiefMessage[], judge: number | undefined, personAt: string, now: number): string | undefined {
  const other = all.findLast((m) => m.from === 'other' && (judge === undefined || m.n < judge) && SENDER.test(m.text))
  if (!other || (personAt && Date.parse(other.at) - Date.parse(personAt) < LEFT_TO_OTHERS_MS)) return undefined
  return `The person ${personAt ? `last wrote to it ${since(personAt, now)} ago` : 'never wrote to it'}. Since then it hears from other agents, last from ${flat(SENDER.exec(other.text)![1]!, 80)}.`
}

/**
 * One agent. [told]: what it was asked before [news] began, oldest first. [asked]: what the person asked it for in the last day, before that. [circle]: the call it makes again and again.
 * [waits]: the decisions already open for it. [judge]: the number of the message a look is about.
 */
export function describe(agent: ChiefAgent, name: string, { news, told, asked = [], circle, waits = [], judge, now, included, oldestFirst }: {
  news: ChiefMessage[]; told: ChiefMessage[]; asked?: ChiefMessage[]; circle?: { times: number; call: string }; waits?: Decision[]; judge?: number; now: number
  included?: Set<number>; oldestFirst?: boolean
}): string {
  const folder = agent.folder.split(/[\\/]/).filter(Boolean).at(-1) ?? 'none'
  const head = [`=== ${name} · ${agent.engine} on ${agent.machineName}, folder ${folder}`, `${STATE[agent.state]}, ${since(agent.at, now)}`]
  if (agent.startedBy) head.push(`Started by the agent ${flat(agent.startedBy, 80)}, which reads its answers.`)
  const others = heardFrom([...told, ...news], judge, agent.personAt, now)
  if (others) head.push(others)
  for (const d of waits) head.push(`The person was already brought ${d.id} for it: ${d.question} If what is new settles that, ${d.id} is over.`)
  if (circle) head.push(`It made the same call ${circle.times} times of late, as one that waits does too: ${flat(circle.call, CALL_CHARS)}`)
  if (judge !== undefined) head.push(`The message to judge is #${judge}.`)
  if (asked.length) head.push('What the person asked it for in the last day:', ...asked.map((m) => `| ${stamp(m.at)}: ${flat(m.text, ASKED_CHARS)}`))
  if (told.length) head.push('What it was asked before:', ...told.map((m, i) => shown(m, i === told.length - 1 ? TOLD_CHARS : TEXT_CHARS)))

  // Its last words first, or those to judge, then what was said to it, then back from the end while there is room; of its
  // calls only the last few.
  const last = oldestFirst ? news.find((m) => m.from !== 'tool')
    : news.find((m) => m.n === judge && m.from !== 'tool') ?? news.findLast((m) => (m.from === 'agent' && !m.update) || m.from === 'harness') ?? news.findLast((m) => m.from === 'agent')
  const calls = new Set(news.filter((m) => m.from === 'tool').slice(-CALLS_SHOWN))
  const fits = new Map<ChiefMessage, string>()
  if (last) fits.set(last, shown(last, LAST_CHARS))
  let room = AGENT_TOKENS - tokens([...head, ...fits.values()].join('\n'))
  const isTheirs = (m: ChiefMessage) => m.from === 'person'
  const rest = news.filter((m) => !isTheirs(m))
  for (const m of [...news.filter(isTheirs).reverse(), ...(oldestFirst ? rest : rest.reverse())]) {
    if (room < LEAST_TOKENS) break
    if (m === last || (m.from === 'tool' && !calls.has(m))) continue
    const part = shown(m, isTheirs(m) ? TOLD_CHARS : TEXT_CHARS)
    if (tokens(part) > room) continue
    room -= tokens(part)
    fits.set(m, part)
  }
  if (included) for (const m of [...told, ...fits.keys()]) included.add(m.n)
  const parts = news.flatMap((m) => fits.get(m) ?? [])
  const left = news.length - fits.size
  if (news.length) head.push(left ? `New, without ${left} smaller steps:` : 'New:')
  if (agent.question) parts.push(`The question open on its screen${agent.last ? ` (its message is #${agent.last})` : ''}:\n${quoted([withoutOrders(agent.question.text), ...agent.question.options.map((o) => `- ${o}`)].join('\n'))}`)
  return [...head, ...parts].join('\n')
}
