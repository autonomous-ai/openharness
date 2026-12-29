/**
 * Chief in conversation: what the person said or touched, answered aloud in a sentence or two.
 *
 * Code answers what needs no model, in the time speech takes: a tap is told the decision's own words, one of its options
 * said back is sent, "later" and "again" are done. The model gets the rest, with what has changed since it last heard and
 * nothing twice, so a turn costs it a few hundred words to read. What became of words for an agent is said by code alone
 * (speech.ts): never by the model, which says "sent" whether it sent or not.
 */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { errorKind } from '../../lib/log.js'
import { atomicWriteFile, readState } from '../../lib/secureState.js'
import { redact } from '../listen/redact.js'
import type { ChiefAgent, ChiefLine, Decision, Devices, Log, Reader } from '../types.js'
import { handles, isOpen } from './check.js'
import { choiceOf, plain, type Decisions } from './decisions.js'
import type { Delivery, Turn } from './deliver.js'
import type { Notes } from './notes.js'
import { freshPage, stamp } from './page.js'
import { SessionFailed, type Session } from './session.js'
import { asksView, meant, outcomeSaid, sayable, shortOf, tongueOf, withoutClaims, SAID, type Tongue } from './speech.js'

export interface Talk {
  line(line: ChiefLine): void
  /** What the person said, while it is being answered. */
  turn(): Turn | undefined
  /** The session is a new one: it is told everything again. */
  fresh(): void
  close(): Promise<void>
}

/** The Pro waits 65 s for an answer, and the speech takes its share. */
const ANSWER_MS = 45_000
/** What was just asked is what a "yes" is about, for this long. */
const TABLE_MS = 10 * 60_000
/** How many exchanges a new session is told. */
const EXCHANGES = 6
const LAST_WORDS = 140
/** What each part may take, in letters: about 5,000 tokens for all of them, where each 1,000 more is a tenth of a second the
 *  person waits. What does not fit is counted, and found by the tools. */
const ROOM = { page: 6_000, waiting: 4_000, agents: 6_000 }
/** Beside the first ones, a decision that waits is told without its facts. */
const FACTS_SHOWN = 2
const KEEP_MS = 30 * 24 * 60 * 60_000
/** More agents than have room for a line. */
const READ_AT_START = 60
const DECIDED = 5

interface Exchange { t: string; heard: string; said: string; table?: string; sent?: number; ms?: number; view?: true }

/** Parts of what the model is told, each by its name: only what is new since the last turn goes in. */
class Told {
  private readonly parts = new Map<string, Map<string, string>>()
  clear(): void { this.parts.clear() }
  /** `<name>` with the entries that are new or not as they were, or nothing. */
  part(name: string, entries: Array<[key: string, text: string]>, none: string): string {
    const before = this.parts.get(name)
    const now = new Map(entries)
    this.parts.set(name, now)
    const changed = entries.filter(([key, text]) => before?.get(key) !== text).map(([, text]) => text)
    const gone = before ? [...before.keys()].filter((key) => !now.has(key)) : []
    if (before && !changed.length && !gone.length) return ''
    const lines = now.size ? [...changed, ...(gone.length ? [`Gone: ${gone.join(', ')}.`] : [])] : [none]
    return `<${name}>\n${lines.join('\n')}\n</${name}>\n\n`
  }
}

export function openTalk({ folder, reader, decisions, notes, delivery, devices, session, log, now = Date.now }: {
  folder: string
  reader: Reader
  decisions: Decisions
  notes: Notes
  delivery: Delivery
  devices: Devices
  session: Session
  log: Log
  now?: () => number
}): Talk {
  const file = join(folder, 'talk.jsonl')
  const told = new Told()
  /** The newest thing each agent said, in a line. */
  const lastWords = new Map<string, string>()
  let past = readPast(file, now(), log)
  /** Those the session has not been told of: a new one, or what code answered by itself. */
  let unheard: Exchange[] = past.slice(-EXCHANGES)
  let tongue: Tongue = past.reduce<Tongue>((before, one) => tongueOf(one.heard, before), 'en')
  let table: { id: string; at: number } | undefined
  let before: { text: string; at: number; listen: boolean } | undefined
  let current: (Turn & { abort: AbortController; spoken: boolean }) | undefined
  let clip = Math.floor(Date.now() / 1000) % 2_000_000_000
  let closed = false

  const oneLine = (text: string, most: number): string => {
    const flat = text.replace(/```[^]*?(?:```|$)/g, ' ').replace(/\s+/g, ' ').trim()
    return flat.length > most ? `${flat.slice(0, most).replace(/\s+\S*$/, '')}…` : flat
  }
  const keepWords = (agent: string, messages: Array<{ from: string; text: string }>): void => {
    const last = messages.findLast((message) => message.from === 'agent' && message.text.trim())
    if (last) lastWords.set(agent, oneLine(last.text, LAST_WORDS))
  }
  const listed = (): ChiefAgent[] => reader.agents().filter((agent) => agent.state !== 'gone' && agent.state !== 'stopped').sort((a, b) => (a.at < b.at ? 1 : -1))
  const unfollow = reader.follow(({ agent, messages }) => keepWords(agent.id, messages))
  void (async () => {
    for (const agent of listed().slice(0, READ_AT_START)) if (!lastWords.has(agent.id)) keepWords(agent.id, await reader.read(agent.id, { limit: 8 }))
  })().catch((error) => log(`talk: the agents' last words were not all read: ${errorKind(error)}`))

  /** The decision they were just asked, while it still waits. */
  const onTable = (): Decision | undefined => {
    const d = table && now() - table.at < TABLE_MS ? decisions.get(table.id) : undefined
    return d && isOpen(d) && d.how !== 'later' ? d : undefined
  }
  const recent = (): string => (before && now() - before.at < TABLE_MS ? before.text : '')

  const keep = (exchange: Exchange, heardBySession: boolean): void => {
    past = [...past, exchange].slice(-50)
    if (!heardBySession) unheard.push(exchange)
    try {
      appendFileSync(file, `${JSON.stringify({ ...exchange, heard: redact(exchange.heard), said: redact(exchange.said) })}\n`, { mode: 0o600 })
    } catch (error) { log(`talk: an exchange was not kept: ${errorKind(error)}`) }
  }

  const speak = async (text: string, listen: boolean, answers?: string): Promise<void> => {
    before = { text, at: now(), listen }
    clip = (clip % 2_147_483_647) + 1
    const taken = await devices.say({ id: clip, text, listen, ...(answers !== undefined && { answers }) })
    if (taken) return
    log(`talk: the Pro did not take what Chief had to say (${text.length} letters)`)
    // They never heard it: a "yes" that comes next is not about this.
    before = undefined
    table = undefined
  }

  /** What the model reads this turn. */
  const compose = (turn: Turn): { text: string; view?: true } => {
    const at = now()
    const names = handles(reader.agents())
    const nameOf = (id: string): string => names.get(id) ?? 'an agent that is gone'
    const day = new Date(at).toLocaleDateString('en-GB', { weekday: 'long' })
    const asked = onTable()
    const waiting = decisions.open()
    const waits = (d: Decision): string => [d.agent, ...d.also?.map((side) => side.agent) ?? []].map(nameOf).join(' and ')
    const line = (d: Decision): string => `${d.id} · ${waits(d)}: ${d.question} Options: ${d.options.map((option) => `"${option}"`).join(' or ')}.${d.facts.length ? ` Facts: ${d.facts.slice(0, FACTS_SHOWN).join('; ')}.` : ''} To put it to them, say: "${d.spoken}"`
    const made = decisions.all().filter((d) => d.how === 'said' || d.how === 'typed' || d.how === 'later').sort((a, b) => ((a.called ?? '') < (b.called ?? '') ? 1 : -1)).slice(0, DECIDED).reverse()
    const call = (d: Decision): string => d.how === 'later' ? `put off until ${stamp(d.until ?? at)}`
      : `they ${d.how === 'said' ? 'told you' : 'typed'} ${typeof d.call === 'number' ? `"${d.options[d.call]}"` : `"${oneLine(d.words ?? '', 120)}"`} at ${stamp(d.called ?? at)}${d.sent ? (d.sent.every((one) => one.ok && !one.held) ? ', and the agent has it' : ', and the agent has not taken it yet') : ''}${d.outcome ? `. Since then: ${oneLine(d.outcome, 160)}` : ''}`
    const agents = listed()
    const agentLine = (agent: ChiefAgent): string => {
      const asks = agent.state === 'asking' && agent.question ? ` · asks: "${oneLine(agent.question.text, 200)}"` : ''
      const words = lastWords.get(agent.id)
      return `${nameOf(agent.id)} · ${agent.engine} on ${agent.machineName} · ${agent.state} since ${stamp(agent.at)}${agent.startedBy ? ` · works for ${agent.startedBy}` : ''}${asks || (words ? ` · said: "${words}"` : '')}`
    }
    let text = `It is ${day}, ${stamp(at)}.\n\n`
    text += told.part('page', within(ROOM.page, freshPage(notes.page(), at).split(/^(?=## )/m).filter((part) => part.trim()).map((part) => [/^## (.*)/.exec(part)?.[1] ?? '', part.trim()]), (n) => `And ${n} projects that moved longer ago.`), 'Nothing yet.')
    text += told.part('rules', notes.rules().map((rule, index) => [`rule ${index + 1}`, `${index + 1}. ${rule}`]), 'None yet.')
    text += told.part('waiting', within(ROOM.waiting, waiting.map((d) => [d.id, line(d)]), (n) => `And ${n} more after these.`), 'Nothing waits for them.')
    text += told.part('decided', made.map((d) => [d.id, `${d.id} · ${nameOf(d.agent)}: ${d.question} ${call(d)}.`]), 'Nothing yet.')
    text += told.part('agents', [
      ...within(ROOM.agents, agents.map((agent) => [nameOf(agent.id), agentLine(agent)]), (n) => `And ${n} more that were quiet for longer: search finds them.`),
      ...reader.machines().filter((machine) => !machine.reachable).map(({ name }): [string, string] => [name, `${name} cannot be reached now: its agents are as they last were.`]),
    ], 'No agent is running.')
    if (unheard.length) {
      text += `<before>\n${unheard.slice(-EXCHANGES).map((one) => `${stamp(one.t)} ${one.heard ? `They: "${oneLine(one.heard, 300)}" ` : ''}You: "${one.said}"`).join('\n')}\n</before>\n\n`
      unheard = []
    }
    if (asked) text += `They were just asked ${asked.id}: "${asked.spoken}"\n${asked.facts.length ? `What is known about it: ${asked.facts.join('; ')}.\n` : ''}`
    // Its own pick is in nothing the model reads until they ask for it.
    const viewed = asksView(turn.heard) ? (asked ? [asked] : waiting.slice(0, 3)) : []
    if (viewed.length) text += `They ask what you would do. ${viewed.map((d) => `On ${d.id} your own view is "${d.options[d.pick]}": ${d.why}`).join(' ')}\n`
    return { text: `${text}They said: "${turn.heard}"`, ...(viewed.length && { view: true as const }) }
  }

  /** What the model wrote, as it is said: no word of its own on what was sent. */
  const own = (text: string): { text: string; claimed: boolean } => {
    const said = withoutClaims(sayable(text, 1_000))
    return { ...said, text: /^[\s.–—-]*$/.test(said.text) ? '' : said.text }
  }

  const answer = async (id: string, heard: string): Promise<void> => {
    const since = now()
    const abort = new AbortController()
    const asked = onTable()
    const turn: Turn & { abort: AbortController; spoken: boolean } = {
      heard, before: recent(), ...(asked && { table: asked.id }), signal: abort.signal, abort, sent: [], done: new Map(), spoken: false,
    }
    current = turn
    tongue = tongueOf(heard, tongue)
    let view: true | undefined

    const outcome = (): string => outcomeSaid(turn.sent.map((one) => ({ ...one, who: handles(reader.agents()).get(one.agent) ?? 'it' })), tongue)
    const finish = async (words: string, heardBySession: boolean): Promise<void> => {
      if (turn.spoken || abort.signal.aborted) return
      turn.spoken = true
      const text = sayable([outcome(), words].filter(Boolean).join(' '))
      // What was put to them is what they answer next.
      const put = decisions.open().find((d) => plain(text).includes(plain(d.spoken)))
      if (put) table = { id: put.id, at: now() }
      keep({ t: new Date(since).toISOString(), heard, said: text, ...(asked && { table: asked.id }), ...(turn.sent.length && { sent: turn.sent.filter((one) => one.ok).length }), ms: now() - since, ...(view && { view }) }, heardBySession)
      if (text) await speak(text, text.endsWith('?'), id)
      else await devices.end()
    }

    try {
      // One of the options, word for word: it is sent before a model could have read it.
      if (asked && choiceOf(asked, heard) !== undefined && (await delivery.decide(turn, { decision: asked.id, words: heard })).ok) return await finish('', false)
      const short = shortOf(heard)
      if (short === 'next') {
        turn.spoken = true
        return await next(id)
      }
      if (short === 'later' && asked) {
        decisions.close(asked.id, 'later')
        return await finish(SAID.later[tongue], false)
      }
      if (short === 'again' && before) {
        turn.spoken = true
        return await speak(before.text, before.listen, id)
      }
      if (short === 'nothing') {
        turn.spoken = true
        return await devices.end()
      }

      // Said as soon as it is known, when that was all they said: what the model would add is only that it was sent.
      turn.onSent = (words) => {
        const left = new Set(meant(words))
        const more = meant(heard).filter((word) => !left.has(word))
        if (more.length <= 1 || more.length <= meant(heard).length / 5) void finish('', true)
      }
      const ask = async (): Promise<string> => {
        const said = compose(turn)
        view = said.view
        return (await session.ask(said.text, { timeoutMs: ANSWER_MS, signal: abort.signal })).text
      }
      let reply: { text: string; claimed: boolean }
      try {
        reply = own(await ask())
      } catch (error) {
        // It died in the middle: a new one is told everything and asked again, but nothing is sent twice (Turn.done).
        if (!(error instanceof SessionFailed) || error.kind !== 'crashed' || abort.signal.aborted) throw error
        reply = own(await ask())
      }
      if (reply.claimed && !turn.sent.length && !turn.spoken) {
        log('talk: the model said it sent something and had not')
        reply = own((await session.ask('You sent nothing: you called no tool. If they decided or gave an order, call decide or tell now. If not, answer again without saying anything was or will be sent.', { timeoutMs: ANSWER_MS, signal: abort.signal })).text)
        if (reply.claimed && !turn.sent.length && !reply.text) reply.text = SAID.unsent[tongue]
      }
      await finish(reply.text || (turn.sent.length ? '' : turn.did ? SAID.okay[tongue] : SAID.sorry[tongue]), true)
    } catch (error) {
      if (!(error instanceof SessionFailed)) throw error
      // Cut off before it was read: what it would have told the session is told again.
      if (!error.given) told.clear()
      if (error.kind === 'cancelled' || error.kind === 'closed') return
      // What was sent is told, whatever became of the rest.
      await finish(turn.sent.length ? '' : error.kind === 'missing' ? SAID.missing[tongue] : SAID.down[tongue], false)
    } finally {
      if (!turn.spoken && turn.done.size) {
        // Cut off while it was on its way: the next turn knows what became of it.
        void Promise.allSettled(turn.done.values()).then(() => { if (!turn.spoken && turn.sent.length) keep({ t: new Date(since).toISOString(), heard, said: outcome(), sent: turn.sent.filter((one) => one.ok).length }, false) })
      }
      if (current === turn) current = undefined
    }
  }

  /** Puts a decision to them: the one at that light, the one of that agent, or the one after the last. */
  const bring = async (d: Decision | undefined, none: string, answers?: string): Promise<void> => {
    if (d) table = { id: d.id, at: now() }
    const text = d?.spoken ?? none
    keep({ t: new Date(now()).toISOString(), heard: '', said: text, ...(d && { table: d.id }) }, false)
    await speak(text, d !== undefined, answers)
  }
  const next = async (answers: string): Promise<void> => {
    const open = decisions.open()
    const at = open.findIndex((d) => d.id === onTable()?.id)
    const d = open[at + 1]
    await bring(d, at >= 0 ? SAID.noMore[tongue] : SAID.nothing[tongue], answers)
  }
  const touched = async (light: number, agent?: string): Promise<void> => {
    const open = decisions.open()
    if (agent === undefined) return bring(open[light] ?? open[0], SAID.nothing[tongue])
    const its = open.find((d) => d.agent === agent || d.also?.some((side) => side.agent === agent))
    const waits = reader.agent(agent)
    if (its || waits?.state !== 'asking' || !waits.question) return bring(its, SAID.nothing[tongue])
    // No decision was made of it: they hear its own question.
    const text = sayable(`${handles(reader.agents()).get(agent)}: ${waits.question.text}`)
    keep({ t: new Date(now()).toISOString(), heard: '', said: text }, false)
    await speak(text, true)
  }

  const cut = (): void => {
    current?.abort.abort()
    current = undefined
  }
  const go = (doing: Promise<void>): void => {
    void doing.catch(async (error) => {
      log(`talk: a turn failed: ${errorKind(error)}`)
      await devices.end().catch(() => { /* no Pro */ })
    })
  }

  return {
    line(line) {
      if (closed) return
      if ('heard' in line) {
        cut()
        // Nothing made out of it: the devices have told the Pro so.
        const heard = redact(line.heard.text.trim())
        if (heard) go(answer(line.heard.id, heard))
      } else if ('touch' in line) {
        cut()
        if (line.touch === 'next') go(touched(line.light, line.agent))
        else if (line.touch === 'later') {
          const d = onTable() ?? decisions.open()[0]
          if (d) decisions.close(d.id, 'later')
        }
      }
    },
    turn: () => current,
    fresh() {
      told.clear()
      unheard = past.slice(-EXCHANGES)
    },
    async close() {
      closed = true
      cut()
      unfollow()
    },
  }
}

/** As many entries as there is room for, in their order, and how many are left. The first is always there. */
function within(letters: number, entries: Array<[string, string]>, more: (left: number) => string): Array<[string, string]> {
  let room = letters
  const fits = entries.findIndex(([, text], index) => (room -= text.length + 1) < 0 && index > 0)
  return fits < 0 ? entries : [...entries.slice(0, fits), ['the rest', more(entries.length - fits)]]
}

/** The last month of talk; what is older is taken out of the file. */
function readPast(file: string, now: number, log: Log): Exchange[] {
  const read = readState(file, 'cache', (text) => text.split('\n').filter(Boolean))
  if (read.state !== 'ok') return []
  const all = read.value.flatMap((line) => {
    try {
      const one = JSON.parse(line) as Exchange
      return typeof one.t === 'string' && typeof one.heard === 'string' && typeof one.said === 'string' ? [one] : []
    } catch { return [] }
  })
  const kept = all.filter((one) => now - Date.parse(one.t) < KEEP_MS)
  if (kept.length < read.value.length) {
    try {
      atomicWriteFile(file, kept.map((one) => `${JSON.stringify(one)}\n`).join(''), 'cache')
    } catch (error) { log(`talk: old exchanges are still there: ${errorKind(error)}`) }
  }
  return kept.slice(-50)
}
