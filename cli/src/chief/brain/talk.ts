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
import { isOpen } from './check.js'
import type { Decisions } from './decisions.js'
import type { Delivery, Turn } from './deliver.js'
import { asksDecided, asksPicture, asksSent, asksStuck, asksView, choiceOf, isAnswer, isNoise, isOrder, isQuestion, isRetry, isYesOrNo, meant, needsThought, plain, putForward, shortOf, tongueOf, wrongTongue, type Tongue } from './heard.js'
import { handles, letters, mentioned, namesOf } from './names.js'
import type { Notes } from './notes.js'
import { freshPage, stamp } from './page.js'
import { openSecond, type Reason } from './second.js'
import { SessionFailed, type Session } from './session.js'
import { arrivedSaid, countSaid, firstSaid, outcomeSaid, questionsIn, sayable, whichSaid, withoutClaims, SAID } from './speech.js'

export interface Talk {
  line(line: ChiefLine): void
  /** What the person said, while it is being answered. */
  turn(): Turn | undefined
  /** The session is a new one: it is told everything again. */
  fresh(): void
  close(): Promise<void>
}

/** Our server reads a conversation again whole at each turn, and the person waits for that: 1.0 to 1.4 s to the first word at
 *  6,000 tokens, 1.7 s at 20,000, 3.7 s at 60,000 (measured 2026-12-29). So its session is a new one past this many. */
export const TALK_HOLDS = 10_000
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
/** What they lately decided or ordered, and what came of it. */
const DONE_SHOWN = 6
const LATELY_MS = 24 * 60 * 60_000
/** A pause this long and they are talking again, not still. */
const PAUSE_MS = 10 * 60_000
const NEWS = 8

/** [sent]: what the delivery to each agent answered. [view]: they had heard what Chief would do. */
interface Exchange { t: string; heard: string; said: string; table?: string; sent?: Array<{ agent: string; ok: boolean; held?: boolean }>; ms?: number; view?: true }
/** The agents that took their words. */
const took = (one: Exchange): string[] => [...new Set(one.sent?.filter((to) => to.ok).map((to) => to.agent))]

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

export function openTalk({ folder, reader, decisions, notes, delivery, devices, session, reason, log, now = Date.now }: {
  folder: string
  reader: Reader
  decisions: Decisions
  notes: Notes
  delivery: Delivery
  devices: Devices
  session: Session
  /** A call with room to think, for the second thought behind an answer (second.ts). Left out, there is none. */
  reason?: Reason
  log: Log
  now?: () => number
}): Talk {
  const file = join(folder, 'talk.jsonl')
  const told = new Told()
  /** The newest thing each agent said, in a line, and when. */
  const lastWords = new Map<string, { text: string; at: string }>()
  let past = readPast(file, now(), log)
  /** Those the session has not been told of: a new one, or what code answered by itself. */
  let unheard: Exchange[] = past.slice(-EXCHANGES)
  let tongue: Tongue = past.reduce<Tongue>((before, one) => tongueOf(one.heard, before), 'en')
  let table: { id: string; at: number } | undefined
  /** What Chief said last. [forward]: the option of the decision on the table that it put forward with that. */
  let before: { text: string; at: number; listen: boolean; forward?: number } | undefined
  let current: (Turn & { abort: AbortController; spoken: boolean }) | undefined
  let clip = Math.floor(Date.now() / 1000) % 2_000_000_000
  let closed = false

  const oneLine = (text: string, most: number): string => {
    const flat = text.replace(/```[^]*?(?:```|$)/g, ' ').replace(/\s+/g, ' ').trim()
    return flat.length > most ? `${flat.slice(0, most).replace(/\s+\S*$/, '')}…` : flat
  }
  const keepWords = (agent: string, messages: Array<{ from: string; text: string; at: string }>): void => {
    const last = messages.findLast((message) => message.from === 'agent' && message.text.trim())
    // What was written before Chief ran comes in behind what is new.
    if (last && last.at >= (lastWords.get(agent)?.at ?? '')) lastWords.set(agent, { text: oneLine(last.text, LAST_WORDS), at: last.at })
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

  const send = async (text: string, listen: boolean, answers?: string): Promise<number | undefined> => {
    clip = (clip % 2_147_483_647) + 1
    const id = clip
    return await devices.say({ id, text, listen, ...(answers !== undefined && { answers }) }) ? id : undefined
  }
  /** The clip it was said in, once the Pro took it. */
  const speak = async (text: string, listen: boolean, answers?: string, forward?: number): Promise<number | undefined> => {
    before = { text, at: now(), listen, ...(forward !== undefined && { forward }) }
    const taken = await send(text, listen, answers)
    if (taken !== undefined) return taken
    log(`talk: the Pro did not take what Chief had to say (${text.length} letters)`)
    // They never heard it: a "yes" that comes next is not about this.
    before = undefined
    table = undefined
    return undefined
  }
  const second = reason && openSecond({
    reader, notes, reason, log, now,
    async say(text, listen) {
      if (await send(text, listen) === undefined) return false
      // What was put forward before it still is.
      before = { ...before, text, at: now(), listen }
      keep({ t: new Date(now()).toISOString(), heard: '', said: text }, false)
      return true
    },
  })

  /** When they last talked, before this conversation. */
  const lastTalked = (): number => {
    let from = now()
    for (const one of past.toReversed()) {
      const at = Date.parse(one.t)
      if (from - at > PAUSE_MS) return at
      from = at
    }
    return now() - LATELY_MS
  }

  /** What the model reads this turn. */
  const compose = (turn: Turn): { text: string; view?: true } => {
    const at = now()
    const names = namesOf(reader.agents())
    const nameOf = (id: string): string => names.get(id)?.say ?? 'an agent that is gone'
    const asked = onTable()
    const waiting = decisions.open()
    const sides = (d: Decision): string[] => [d.agent, ...d.also?.map((side) => side.agent) ?? []]
    const line = (d: Decision): string => `${d.id} · ${sides(d).map(nameOf).join(' and ')}: ${d.question} Options: ${d.options.map((option) => `"${option}"`).join(' or ')}.${d.facts.length ? ` Facts: ${d.facts.slice(0, FACTS_SHOWN).join('; ')}.` : ''}${d.sent ? ` They answered "${oneLine(d.words ?? '', 80)}", and it did not reach the agent.` : ''} To put it to them, say: "${d.spoken}"`
    const agents = listed()

    /** An agent that was told something has done nothing until it says so. */
    const since = (ids: string[], from: string): string => ids.map((id) => {
      const words = lastWords.get(id)
      return words && words.at > from ? `Since then ${nameOf(id)} said: "${words.text}"` : `${nameOf(id)} has it and has said nothing since.`
    }).join(' ')
    const made = decisions.all().filter((d) => d.called !== undefined && d.how !== undefined && d.how !== 'moved_on' && at - Date.parse(d.called) < LATELY_MS).map((d): [string, string, string] => {
      const call = `they ${d.how === 'said' ? 'told you' : 'typed'} ${typeof d.call === 'number' ? `"${d.options[d.call]}"` : `"${oneLine(d.words ?? '', 120)}"`} at ${stamp(d.called!)}.`
      const held = d.sent?.some((one) => one.held)
      const came = d.outcome ? `What came of it: ${oneLine(d.outcome, 160)}` : held ? 'It gets this when its turn ends.' : since(sides(d), d.called!)
      return [d.called!, d.id, `${d.id} · ${sides(d).map(nameOf).join(' and ')}: ${d.question} ${d.how === 'later' ? `Put off until ${stamp(d.until ?? at)}.` : `${call} ${came}`}`]
    })
    const orders = past.filter((one) => took(one).length && !one.table && at - Date.parse(one.t) < LATELY_MS)
      .map((one): [string, string, string] => [one.t, `the order of ${stamp(one.t)}`, `${stamp(one.t)} · they told ${took(one).map(nameOf).join(' and ')}: "${oneLine(one.heard, 160)}" ${since(took(one), one.t)}`])
    const done = [...made, ...orders].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-DONE_SHOWN)

    const agentLine = (agent: ChiefAgent): string => {
      const asks = agent.state === 'asking' && agent.question ? ` · asks: "${oneLine(agent.question.text, 200)}"` : ''
      const words = lastWords.get(agent.id)
      const { say, full } = names.get(agent.id)!
      return `${say}${full.length > say.length ? ` (whole title: ${full})` : ''} · ${agent.engine} on ${agent.machineName} · ${agent.state} since ${stamp(agent.at)}${agent.startedBy ? ` · works for ${agent.startedBy}` : ''}${asks || (words ? ` · said: "${words.text}"` : '')}`
    }
    const brought = new Set(waiting.flatMap(sides))
    const asking = agents.filter((agent) => agent.state === 'asking' && !brought.has(agent.id)).slice(0, NEWS)
    const failed = agents.filter((agent) => agent.state === 'failed' && !brought.has(agent.id)).slice(0, NEWS)
    const stuck: Array<[string, string]> = [
      ...(waiting.length ? [['those that wait for them', `Wait for the person: ${waiting.slice(0, NEWS).map((d) => `${sides(d).map(nameOf).join(' and ')} (${d.id})`).join(', ')}.`] as [string, string]] : []),
      ...asking.map((agent): [string, string] => [`${nameOf(agent.id)}'s question`, `${nameOf(agent.id)} waits with a question on its screen: "${oneLine(agent.question?.text ?? '', 160)}"`]),
      ...failed.map((agent): [string, string] => [`${nameOf(agent.id)}'s failure`, `${nameOf(agent.id)} stopped on a failure at ${stamp(agent.at)}: "${lastWords.get(agent.id)?.text ?? 'it did not say why'}"`]),
    ]

    let text = `It is ${new Date(at).toLocaleDateString('en-GB', { weekday: 'long' })}, ${stamp(at)}.\n\n`
    text += told.part('page', within(ROOM.page, freshPage(notes.page(), at).split(/^(?=## )/m).filter((part) => part.trim()).map((part) => [/^## (.*)/.exec(part)?.[1] ?? '', part.trim()]), (n) => `And ${n} projects that moved longer ago.`), 'Nothing yet.')
    text += told.part('rules', notes.rules().map((rule, index) => [`rule ${index + 1}`, `${index + 1}. ${rule}`]), 'None yet.')
    text += told.part('waiting', within(ROOM.waiting, waiting.map((d) => [d.id, line(d)]), (n) => `And ${n} more after these.`), 'Nothing waits for them.')
    text += told.part('done', done.map(([, key, words]) => [key, words]), 'Nothing yet.')
    text += told.part('stuck', stuck, 'No agent is stuck.')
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
    if (asksPicture(turn.heard)) {
      const from = lastTalked()
      const order = { failed: 0, asking: 1, idle: 2 } as Record<string, number>
      const news = agents.filter((agent) => Date.parse(agent.at) > from && agent.state in order).sort((a, b) => order[a.state] - order[b.state]).slice(0, NEWS)
      text += `They ask for the whole picture, not about one agent. They are told by someone else how many decisions wait, so do not count them. In one sentence, say the one thing that matters most of what is new since you last talked, ${stamp(from)}:\n${news.map((agent) => `- ${nameOf(agent.id)} ${{ failed: 'failed', asking: 'asks', idle: 'finished' }[agent.state as 'failed']} at ${stamp(agent.at)}: "${lastWords.get(agent.id)?.text ?? ''}"`).join('\n') || '- No agent has finished or failed since.'}\n`
    } else if (asksDecided(turn.heard)) text += `They ask what they decided or ordered themselves: it is in <done>. The last: ${done.at(-1)?.[2] ?? 'nothing in the last day'}\n`
    else if (asksStuck(turn.heard)) text += 'They ask which agents cannot go on: only those in <stuck>, each by name, and on what. Work that is slow, or a test or a pull request that fails, is not an agent that is stuck.\n'
    // A transcriber knows no names: "chip cable" is what it made of "chief cable".
    const wrong = mentioned(reader.agents(), turn.heard).filter((one) => !letters(names.get(one.agent.id)!.full).includes(letters(one.heard)) && !letters(names.get(one.agent.id)!.say).includes(letters(one.heard)))
    if (wrong.length) text += `${wrong.map((one) => `"${one.heard}" is how ${nameOf(one.agent.id)} was heard.`).join(' ')}\n`
    return { text: `${text}They said: "${turn.heard}"\nAnswer in ${tongue === 'vi' ? 'Vietnamese' : 'English'}.`, ...(viewed.length && { view: true as const }) }
  }

  /** What became of the last words that went to an agent, or to [of]. */
  const arrived = (of?: string): string => {
    const names = handles(reader.agents())
    const last = past.findLast((one) => one.sent?.some((to) => !of || to.agent === of) && now() - Date.parse(one.t) < LATELY_MS)
    if (!last) return arrivedSaid(undefined, tongue)
    const to = last.sent!.filter((one) => !of || one.agent === of)
    // Held then, it may have been taken since: the person's words are in the agent's conversation.
    const how = (one: { agent: string; ok: boolean; held?: boolean }): 'has' | 'held' | 'not' => !one.ok ? 'not' : one.held && !((reader.agent(one.agent)?.personAt ?? '') > last.t) ? 'held' : 'has'
    const worst = (['not', 'held', 'has'] as const).find((state) => to.some((one) => how(one) === state))!
    return arrivedSaid({ how: worst, who: [...new Set(to.filter((one) => how(one) === worst).map((one) => names.get(one.agent) ?? 'it'))] }, tongue)
  }

  const answer = async (id: string, heard: string): Promise<void> => {
    const since = now()
    const abort = new AbortController()
    const asked = onTable()
    const turn: Turn & { abort: AbortController; spoken: boolean } = {
      heard, before: recent(), ...(asked && { table: asked.id }), ...(asked && recent() && before?.forward !== undefined && { forward: before.forward }),
      signal: abort.signal, abort, sent: [], done: new Map(), spoken: false,
    }
    current = turn
    tongue = tongueOf(heard, tongue)
    const picture = asksPicture(heard)
    let view: true | undefined

    const outcome = (): string => { const names = handles(reader.agents()); return outcomeSaid(turn.sent.map((one) => ({ ...one, who: names.get(one.agent) ?? 'it' })), tongue) }
    const named = mentioned(reader.agents(), heard)
    const sent = (): Pick<Exchange, 'sent'> => turn.sent.length ? { sent: turn.sent.map(({ agent, ok, held }) => ({ agent, ok, ...(held && { held }) })) } : {}
    const finish = async (words: string, heardBySession: boolean, forward?: number): Promise<void> => {
      if (turn.spoken || abort.signal.aborted) return
      turn.spoken = true
      const text = sayable([outcome(), words].filter(Boolean).join(' '))
      // What was put to them is what they answer next.
      const put = decisions.open().find((d) => plain(text).includes(plain(d.spoken)))
      if (put) lay(put)
      keep({ t: new Date(since).toISOString(), heard, said: text, ...(asked && { table: asked.id }), ...sent(), ms: now() - since, ...(view && { view }) }, heardBySession)
      // After its own view the choice is still theirs.
      if (!text) return await devices.end()
      const listen = text.endsWith('?') || forward !== undefined
      const said = await speak(text, listen, id, forward)
      // Apart from the answer, which is given: whatever comes of this changes nothing about it.
      if (said !== undefined && heardBySession && !turn.sent.length && !turn.did && needsThought(heard) && !abort.signal.aborted) {
        second?.after({ heard, answer: text, clip: said, listen, tongue, ...(asked && { asked }), view: view === true })
      }
    }

    try {
      // One of the options, or a plain yes or no to it: it is sent before a model could have read it.
      if (asked && (choiceOf(asked, heard, turn.forward) !== undefined || (asked.sent && isRetry(heard))) && (await delivery.decide(turn, { decision: asked.id, words: heard })).ok) return await finish('', false)
      // A yes to "this, or that?" says neither.
      if (asked && !turn.sent.length && isYesOrNo(heard)) return await finish(whichSaid(asked.options, tongue), false)
      const about = asksSent(heard, named.map((one) => one.heard))
      if (about) return await finish(arrived(about.of === undefined ? undefined : named.find((one) => one.heard === about.of)!.agent.id), false)
      const short = shortOf(heard)
      if (short === 'next' || short === 'needs') {
        turn.spoken = true
        const open = decisions.open()
        if (short === 'needs' && open.length) return await bring(open[0], '', id, `${firstSaid(open.length, tongue)} `)
        return await next(id)
      }
      if (short === 'later' && asked) {
        decisions.close(asked.id, 'later')
        return await finish(SAID.later[tongue], false)
      }
      if (short === 'again' && before) {
        turn.spoken = true
        await speak(before.text, before.listen, id)
        return
      }
      if (short === 'nothing') {
        turn.spoken = true
        return await devices.end()
      }

      // Said as soon as it is known, when that was all they said: what the model would add is only that it was sent.
      turn.onSent = (words) => {
        const left = new Set(meant(words))
        const more = meant(heard).filter((word) => !left.has(word))
        if (!isQuestion(heard) && (more.length <= 1 || more.length <= meant(heard).length / 5)) void finish('', true)
      }
      // They answered what they were asked, or gave an order. With no tool called for it, nothing was done.
      const acting = (asked !== undefined && isAnswer(asked, heard)) || isOrder(heard)
      const sentBefore = isQuestion(heard) && past.some((one) => took(one).length && since - Date.parse(one.t) < LATELY_MS)
      const own = (text: string): { text: string; claimed: boolean } => {
        const said = withoutClaims(sayable(text, 1_000), { acting: acting || turn.sent.length > 0, sentBefore })
        return { ...said, text: /^[\s.–—-]*$/.test(said.text) ? '' : said.text }
      }
      const did = (): boolean => turn.sent.length > 0 || turn.did === true
      const again = async (words: string): Promise<{ text: string; claimed: boolean }> => own((await session.ask(words, { timeoutMs: ANSWER_MS, signal: abort.signal })).text)
      const ask = async (): Promise<{ text: string; claimed: boolean }> => {
        const said = compose(turn)
        view = said.view
        return again(said.text)
      }
      let reply: { text: string; claimed: boolean }
      try {
        reply = await ask()
      } catch (error) {
        // It died in the middle: a new one is told everything and asked again, but nothing is sent twice (Turn.done).
        if (!(error instanceof SessionFailed) || error.kind !== 'crashed' || abort.signal.aborted) throw error
        reply = await ask()
      }
      if (!did() && (reply.claimed || acting) && !turn.spoken) {
        // Nothing but a question is said to an answer or an order that nothing was done with.
        reply.text = acting ? questionsIn(reply.text) : reply.text
        if (!reply.text) {
          log('talk: the model did nothing with an answer or an order, or said it had done what it had not')
          reply = await again('You sent nothing: you called no tool. If they decided or gave an order, call decide or tell now. If you cannot tell what they want, ask them one short question. If it was neither, answer it, and say nothing of sending or doing.')
          if (!did()) reply.text = (acting ? questionsIn(reply.text) : reply.text) || SAID.unsent[tongue]
        }
      }
      if (reply.text && !turn.spoken && wrongTongue(reply.text, tongue)) {
        log('talk: the answer was in the other language')
        reply = await again(tongue === 'vi' ? 'Nói lại đúng câu đó bằng tiếng Việt.' : 'Say exactly that again, in English.')
      }
      // Its own view is what a "do that" is to: no question comes after it that a "yes" could be to instead.
      const forward = view && asked && !turn.sent.length ? putForward(asked.options, reply.text) ?? asked.pick : undefined
      if (forward !== undefined) reply.text = reply.text.replace(questionsIn(reply.text), '').trim() || reply.text
      // How many wait for them comes first, and from what is there: the model spoke of other things with five waiting.
      if (picture && !turn.sent.length) reply.text = [countSaid(decisions.open().length, tongue), reply.text].filter(Boolean).join(' ')
      await finish(reply.text || (turn.sent.length ? '' : turn.did ? SAID.okay[tongue] : SAID.sorry[tongue]), true, reply.text ? forward : undefined)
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
        void Promise.allSettled(turn.done.values()).then(() => { if (!turn.spoken && turn.sent.length) keep({ t: new Date(since).toISOString(), heard, said: outcome(), ...(asked && { table: asked.id }), ...sent() }, false) })
      }
      if (current === turn) current = undefined
    }
  }

  /** They have heard this one: a "yes" is about it. */
  const lay = (d: Decision): void => {
    table = { id: d.id, at: now() }
    decisions.put(d.id)
  }
  /** Puts a decision to them: the one at that light, the one of that agent, or the one after the last. */
  const bring = async (d: Decision | undefined, none: string, answers?: string, first = ''): Promise<void> => {
    if (d) lay(d)
    const text = d ? `${first}${d.spoken}` : none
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
    second?.drop()
    current?.abort.abort()
    current = undefined
  }
  const go = (doing: Promise<unknown>): void => {
    void doing.catch(async (error) => {
      log(`talk: a turn failed: ${errorKind(error)}`)
      await devices.end().catch(() => { /* no Pro */ })
    })
  }

  return {
    line(line) {
      if (closed) return
      if ('said' in line) second?.played(line.said.id, line.said.ok)
      else if ('pro' in line) {
        if (!line.pro || line.quiet) second?.drop()
      } else if ('heard' in line) {
        const heard = redact(line.heard.text.trim())
        // Nothing made out of it: the devices have told the Pro so. A microphone that closed on silence is no new talk.
        if (!heard) return
        cut()
        go(isNoise(heard) ? devices.end(true) : answer(line.heard.id, heard))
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
