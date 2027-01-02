/**
 * The only way any of Chief's sessions reads, writes or sends: an MCP server on 127.0.0.1, with a token for each session that
 * opens that session's own tools and no other. What code decides and never the model is decided behind them: deliver.ts
 * (what is sent), check.ts (what is opened and closed), decisions.ts (what waits).
 *
 * One JSON answer to each POST, as MCP's Streamable HTTP transport allows: nothing is pushed, so there is no stream.
 */
import { asksIn, OTHERS_LETTERS, outward } from './outward.js'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { errorKind } from '../../lib/log.js'
import type { ChiefAgent, ChiefMessage, Log, Reader, Trace } from '../types.js'
import { oneByOne } from './bring.js'
import type { Round } from './think.js'
import { checkClose, checkOpen, isOpen, type CloseInput, type OpenInput } from './check.js'
import { LATER_MS, type Decisions } from './decisions.js'
import { looksNoMore, type Delivery, type Turn } from './deliver.js'
import { content, isShaky, plain, takenBack, takesBack, theirWords, saysEach } from './heard.js'
import { redact } from '../listen/redact.js'
import { WRITERS } from '../listen/search.js'
import { backSaid, daySaid, dayOf, followsPast, namesPast } from './back.js'
import { around } from './outward.js'
import { withoutOrders } from './describe.js'
import { withoutTags } from './offerMark.js'
import { findAgent, handles, madeBy } from './names.js'
import { foundWithoutKept, veiled, veiledFound, VEILED_BY, withoutKept } from './notAloud.js'
import type { Notes } from './notes.js'
import { isLong, LINE_CHARS, linesOf, nameIn, noMoreIn, partsNoMoreIn, SECTION_LINES, sectionsOf, stamp, standsIn, tells, type Wait, withLine, withoutLong, writeSection, type Section } from './page.js'
import { readRule } from './rules.js'
import { untraced } from './steps.js'
import type { Mind } from './session.js'
import { asksOnly } from './deadline.js'
import { setsTime } from './opening.js'
import { whomTold } from './other.js'
import { maySayQuiet } from './quiet.js'
import { againAt } from './time.js'
import { putsOff, timeIn } from './when.js'
import { tellsUndone } from './undone.js'

export interface ToolAccess { url: string; token: string }

export interface ToolServer {
  access(session: Mind): ToolAccess
  /** So often may a round of ideas look something up from now on: not at all while it thinks freely. */
  looks(most: number): void
  close(): Promise<void>
}

type Input = Record<string, unknown>
type Property = { type: 'string' | 'integer' | 'boolean' | 'array' | 'object'; description?: string; items?: Property; properties?: Record<string, Property>; required?: string[]; enum?: string[] }
interface Tool {
  name: string
  description: string
  properties: Record<string, Property>
  required: string[]
  /** The model is told to give these too, and what it leaves out is done without. */
  wanted?: string[]
  run(input: Input): Promise<string>
  /** What it looks at, the same for the same look: for the tools that only read. */
  looksAt?(input: Input): string
}

/** What a tool will not do, in words the model can act on. */
class Refused extends Error {}

const BODY_BYTES = 1024 * 1024
/** One answer to `read_agent` or `search`: Talk waits for it with the person, so it reads less. */
const LETTERS: Record<Mind, number> = { think: 14_000, talk: 6_000, ideas: 6_000 }
const MESSAGE_LETTERS = 1_800
/** A message of the model's that is not whole by then is taken as it is. */
const WHOLE_MS = 2_000
const ANSWER_NOW = 'Answer now with what you have, in one sentence. If you did not find it, say so and offer to ask the agent that would know, with the mark; where none would, ask which one they mean.'
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '')
const count = (value: unknown, least: number, most: number, otherwise: number): number => {
  const n = Math.floor(Number(value))
  return value === undefined || value === null || value === '' || !Number.isFinite(n) ? otherwise : Math.min(Math.max(n, least), most)
}

const short = (words: string, most: number): string => {
  const one = words.trim()
  return one.length <= most ? one : `${one.slice(0, Math.floor(most * 0.65))} … ${one.slice(-Math.floor(most * 0.3))}`
}

/** One message as either session reads it: its number, when, who wrote it. */
export function messageLine(message: ChiefMessage, agent: string, isOthers = false): string {
  const who = { person: 'THE PERSON', agent, other: 'another agent or a program', harness: 'notice' }[message.from]
  // As a look reads it (describe.ts): no order to Chief in it, and no line of it can pass for another message.
  const said = message.from === 'person' ? message.text : withoutOrders(message.text)
  // A model of others reads no code, and a few sentences of a message, the question of one that asks whole (outward.ts).
  const shown = !isOthers ? short(said, MESSAGE_LETTERS) : outward(said, { asks: message.from === 'agent' && asksIn(said) })
  return `#${message.n} ${stamp(message.at)} ${who}: ${shown.replace(/\r\n?|[\n\u2028\u2029]/g, '\n  | ')}`
}

/** So many found lines are one answer. */
const FOUND: Record<Mind, number> = { think: 12, talk: 8, ideas: 8 }
/** And so many of what left the page: a line is 240 letters at most. */
const LEFT = 16
/** Beside so many that have every word, what has only some of them is not shown. */
const ENOUGH = 3

export async function openTools({ reader, decisions, notes, talk, log, now = Date.now, trace = untraced, round = () => undefined }: {
  reader: Reader
  decisions: Decisions
  notes: Notes
  /** Left out by the replay, which only thinks: Talk's tools then answer that nobody is talking. */
  talk?: { delivery: Delivery; turn: () => Turn | undefined }
  log: Log
  now?: () => number
  trace?: Trace
  /** The round of Think that runs. */
  round?: () => Round | undefined
}): Promise<ToolServer> {
  const agentOf = (said: unknown): ChiefAgent => {
    const found = findAgent(reader.agents(), said)
    if (!found.ok) throw new Refused(found.why)
    return found.agent
  }
  const nameOf = (agent: ChiefAgent): string => handles(reader.agents()).get(agent.id) ?? agent.name
  const world = () => ({ reader, decisions: decisions.all(), now: now() })

  const reading = (session: Mind): Tool[] => [
    {
      name: 'read_agent',
      description: 'What was said in one agent\'s conversation, oldest first: the newest messages, or those before a number. Use it before you answer about an agent beyond its one line.',
      properties: {
        agent: { type: 'string', description: 'The agent\'s name as it is listed.' },
        before: { type: 'integer', description: 'Only messages before this number, to read further back.' },
        limit: { type: 'integer', description: `How many messages, ${session === 'talk' ? 12 : 20} when left out, at most 60.` },
      },
      required: ['agent'],
      looksAt: (input) => `${findAgent(reader.agents(), input.agent).ok ? agentOf(input.agent).id : plain(text(input.agent))} ${count(input.before, 1, Number.MAX_SAFE_INTEGER, 0)} ${count(input.limit, 1, 60, 12)}`,
      async run(input) {
        const agent = agentOf(input.agent)
        const limit = count(input.limit, 1, 60, session === 'talk' ? 12 : 20)
        const before = count(input.before, 1, Number.MAX_SAFE_INTEGER, 0)
        // With what stood before them: that tells what of its words is never said aloud.
        const read = await reader.read(agent.id, { limit: limit + VEILED_BY, ...(before && { before }) }), lines = (session === 'think' ? withoutKept(read) : veiled(read)).slice(-limit).map((message) => messageLine(message, nameOf(agent), session !== 'think'))
        let letters = 0
        let from = lines.length
        while (from > 0 && letters + lines[from - 1].length <= LETTERS[session]) letters += lines[--from].length
        // The newest is shown however long it is.
        const kept = lines.slice(Math.min(from, Math.max(0, lines.length - 1)))
        const state = `${nameOf(agent)}: ${madeBy(agent, reader.agents())}, ${agent.state}, last changed ${stamp(agent.at)}.`
        return kept.length ? `${state}\n${kept.join('\n')}` : `${state} Nothing was written${before ? ` before #${before}` : ''}.`
      },
    },
    {
      name: 'search',
      description: 'Find what was written of something, in every agent\'s conversation, the closest first. Give the one to three words that matter most, not a sentence.',
      properties: {
        words: { type: 'string', description: 'One to three words.' },
        agent: { type: 'string', description: 'Only in this agent\'s conversation.' },
        hours: { type: 'integer', description: 'Only in the last so many hours.' },
      },
      required: ['words'],
      looksAt: (input) => `${content(text(input.words)).sort().join(' ') || plain(text(input.words))} in ${plain(text(input.agent))} of ${count(input.hours, 1, 24 * 30, 0)}`,
      async run(input) {
        const given = text(input.words), words = content(given).join(' ') || given
        const hours = count(input.hours, 1, 24 * 30, 0), most = FOUND[session]
        const where = { limit: most * 3, ...(text(input.agent) && { agents: [agentOf(input.agent).id] }), ...(hours && { since: new Date(now() - hours * 3_600_000).toISOString() }) }
        const said = await reader.search(words, { ...where, by: WRITERS }), seen = new Set<string>()
        // What was written twice is told once.
        const hits = said.length ? said : await reader.search(words, where)
        const found = (await (session === 'think' ? foundWithoutKept : veiledFound)(reader, hits)).flatMap(({ agent, message, part }) => {
          // Masked before it is cut: half a key is no key to the mask. For a model of others the code goes too, before the cut (outward.ts).
          const said = message.from === 'person' ? message.text : withoutOrders(message.text)
          const shown = session === 'think' ? around(redact(said), words) : outward(said, { near: words })
          return seen.has(shown) ? [] : [{ part, line: messageLine({ ...message, text: (seen.add(shown), shown) }, nameOf(agent), session !== 'think') }]
        }).slice(0, most)
        const its = found.length ? undefined : findAgent(reader.agents(), given)
        // "No agent here goes by that name" was said of one that had only written nothing yet.
        if (its?.ok) return `${nameOf(its.agent)} is one of their agents${its.agent.last ? '' : ', and has written nothing yet'}. Nobody has written of it by that name.`
        if (!found.length) return `Nobody has written of: ${given}. Try other words, or say so and offer to ask the agent that would know, with the mark.`
        const all = found.filter(({ part }) => part === 1), some = all.length < ENOUGH ? found.filter(({ part }) => part < 1) : []
        return [...all, ...(some.length ? [{ line: `${all.length ? 'And what has' : `No message has all of: ${given}. What has`} some of it, which may be of something else:` }] : []), ...some].map(({ line }) => line).join('\n')
      },
    },
  ]

  const lookBack = (session: Mind): Tool => ({
    name: 'look_back',
    description: 'What was on the page in the last year and is no more, the newest first, each with its day. Only for a question about the past: it never tells how anything is now.',
    properties: {
      words: { type: 'string', description: 'One to three words, such as the project. Left out: something of each project.' },
      from: { type: 'string', description: 'Only from this day on, such as 1 Nov.' },
      to: { type: 'string', description: 'Only until this day, such as 30 Nov.' },
    },
    required: [],
    looksAt: (input) => `${content(text(input.words)).sort().join(' ') || plain(text(input.words))} from ${dayOf(text(input.from), now()) ?? 0} to ${dayOf(text(input.to), now()) ?? 0}`,
    async run(input) {
      const turn = session === 'talk' ? talk?.turn() : undefined, given = text(input.words)
      if (turn && !namesPast(turn.whole ?? turn.heard) && !turn.followsPast && !followsPast(turn.heard, turn.wish)) throw new Refused('They ask how it is now, and this only tells what was. Answer from the page and the agents.')
      const from = dayOf(text(input.from), now()), last = dayOf(text(input.to), now()), to = last === undefined ? undefined : new Date(last).setHours(24, 0, 0, 0)
      const asked = { words: given, most: LEFT, now: now() }, isWithin = from !== undefined || to !== undefined
      let found = await notes.lookBack({ ...asked, ...(from !== undefined && { from }), ...(to !== undefined && to > (from ?? 0) && { to }) })
      const isOther = !found.length && isWithin && given !== ''
      if (isOther) found = await notes.lookBack(asked)
      if (!found.length) return `Nothing was kept of ${given || 'those days'}. Say so.`
      if (turn) turn.past = [...turn.past ?? [], ...found]
      const names = new Set(found.map(({ project }) => project.toLowerCase())), page = sectionsOf(notes.page(), now()).filter(({ project }) => names.has(project.toLowerCase()))
      return [
        ...(page.length ? ['How it is now, from the page:', ...page.flatMap(({ project, lines }) => lines.map((line) => `- ${project}: ${line.replace(/^[-*•]\s*/, '')}`))] : []),
        `${isOther ? 'Nothing was kept of those days. Of other days' : 'What was'}, the newest first. None of it tells how anything is now: say the day with each thing, such as "On ${daySaid(found[0]!.at)}". Of two on the same thing the newer counts.`,
        backSaid(found),
      ].join('\n')
    },
  })

  /** What of a project came too long in this round of Think, by its name: the other lines are written, and it waits to come shorter. */
  let waits = { of: undefined as Round | undefined, by: new Map<string, Wait[]>() }

  const think: Tool[] = [
    {
      name: 'write_page',
      description: 'Replace one project\'s lines on the page. Give all of its lines each time; none takes the project off.',
      properties: {
        project: { type: 'string', description: 'The project\'s name.' },
        text: { type: 'string', description: 'Its lines, at most 6, one fact each in at most 200 letters, ending with the time of the message it is from, such as (29 Dec 14:05).' },
        line: { type: 'integer', description: 'Only for a line that came back too long: its number. The text is then that line alone.' },
      },
      required: ['project', 'text'],
      async run(input) {
        const all = [...new Set(linesOf(Array.isArray(input.text) ? input.text.map(text) : text(input.text)))], said = all.filter((line) => !tellsUndone(line)), isCut = said.length < all.length
        const cut = 'What the person ordered and nobody did is no news, and no fault of an agent\'s: the part of you that talks to them sees to it.'
        if (isCut && !said.length) return `Not written. ${cut}`
        const its = (one: Section): boolean => one.project.toLowerCase() === nameIn(text(input.project)).toLowerCase(), other = notes.unread().find(its)
        // It came from another computer since this session was given the page: written over, that computer's lines were gone and Think knew nothing of them.
        if (other) { notes.give([other]); return `Not written: another computer wrote it too. There it says:\n${other.lines.join('\n')}\nWrite it again with what holds of both.` }
        const stands = sectionsOf(notes.page(), now()), had = stands.find(its), stood = (had?.lines ?? []).map((line) => line.slice(2)), twice = had ? undefined : standsIn(stands, said)
        // Named by the agent that told of it, a project got a second place with all its lines, and the first stood still (2027-01-01).
        if (twice) throw new Refused(`Not written: "${twice.line}" stands under ${twice.project}. Where this is the same work, write all of it there. Where it is another, leave out what stands there. To give it another name, take ${twice.project} off first.`)
        const run = round(), { over, named } = run ?? { over: [], named: new Set<string>() }, key = nameIn(text(input.project)).toLowerCase(), isOver = (line: string): boolean => over.some((one) => one.line === `- ${line}`)
        if (waits.of !== run) waits = { of: run, by: new Map() }
        const waiting = waits.by.get(key) ?? [], it = waiting.find(({ at }) => at === Number(input.line))
        if (input.line && !it) throw new Refused('Not written: no line of this project waits under that number. Leave line out, and give all of its lines.')
        if (it && said.length !== 1) throw new Refused('Not written: with line goes that one line alone. Leave line out to give all of them.')
        const isStill = it && isLong(said[0]!, stood), next = !it ? withoutLong(stood.filter((line) => !isOver(line)), said)
          : { lines: isStill ? stood : withLine(stood, it, said[0]!), waits: waiting.flatMap((one) => (one !== it ? one : isStill ? { ...one, text: said[0]! } : [])) }
        // Nothing of it can stay: it is refused for what it is.
        const page = writeSection(notes.page(), text(input.project), (said.length <= SECTION_LINES && (next.lines.length || !next.waits.length) ? next.lines : said).join('\n'), now())
        if (!page.ok) throw new Refused(page.why)
        notes.writePage(page.page)
        // As it stands there: masked.
        notes.give(sectionsOf(notes.page(), now()).filter(its))
        // It keeps nothing of the rounds before but the page: what it leaves out by writing of other news is known to nobody any more. Once a round, or it would
        // give now these and now those.
        // Of a line that is told in part, what went of it, and not the whole of it. One that came shorter may have lost again what was put back into it.
        const whole = it ? [] : noMoreIn(stood, said), told = it ? next.lines : said, mark = (line: string): string => (it ? `${line} #` : line)
        const gone = said.length ? stood.filter((line) => !next.lines.includes(line) && !isOver(line)).flatMap((line) => { const parts = partsNoMoreIn([line], told); return parts.length || !whole.includes(line) ? parts : line })
          // Named before, and put back into the one that was too long alone.
          .concat(it && !isStill ? [...named].filter((line) => tells([it.text], line) && !tells(next.lines, line)) : []).filter((line, i, all) => !named.has(mark(line)) && all.indexOf(line) === i) : []
        for (const line of gone) named.add(mark(line))
        // Numbered as it was given, with the lines that were left out of it.
        if (!it) next.waits = next.waits.map((one) => ({ ...one, at: all.indexOf(one.text) + 1 }))
        waits.by.set(key, next.waits)
        const done = isCut ? `Written, but for ${all.length - said.length} of its lines. ${cut}` : 'Written.', left = gone.map((line) => `\n- ${line}`).join('')
        if (!next.waits.length) return gone.length ? `${done} This stood there and is given no more:${left}\nWhere it still holds, write the project again with it beside the others or in the line it was of, at most ${SECTION_LINES} in all.` : done
        const long = `${done} Only what is longer than ${LINE_CHARS} letters is not: ${next.waits.map(({ at, text: line }) => `line ${at} of ${line.length} letters, "${line.slice(0, 60)}…"`).join(', ')}.${next.waits.some(({ was }) => was) ? ' What stood in its place stands there still.' : ''}`
        // One thing to do, not two.
        if (gone.length) return `${long} This stood there too and is given no more:${left}\nWrite the project again: the others as they are, what was too long in fewer words, and that where it still holds, at most ${SECTION_LINES} in all.`
        return `${long} Give ${next.waits.length === 1 ? 'it' : 'each'} alone, in fewer words, with its number as line: the others stay as they are.`
      },
    },
    {
      name: 'open_decision',
      description: 'Bring the person a choice that lies between two agents, which only they can make: the two undo each other\'s work, or do the same twice.',
      properties: {
        agent: { type: 'string', description: 'The agent that waits, by name.' },
        message: { type: 'integer', description: 'The number of its message that needs the person.' },
        kind: { type: 'string', enum: ['ship', 'design', 'scope', 'order', 'access', 'spend', 'delete', 'fix', 'other'] },
        question: { type: 'string', description: 'The choice, in one question.' },
        options: { type: 'array', items: { type: 'string' }, description: '2 to 4 answers, each a few words the agent can act on.' },
        facts: { type: 'array', items: { type: 'string' }, description: 'Up to 5 facts from the messages that bear on the choice.' },
        spoken: { type: 'string', description: 'What the person hears: which work, the choice, the one fact that decides it. Under 180 letters, a question, never your own view.' },
        pick: { type: 'integer', description: 'The option you would choose: 0 for the first.' },
        why: { type: 'string', description: 'Why, in one sentence. Kept from the person unless they ask.' },
        also: { type: 'array', items: { type: 'object', properties: { agent: { type: 'string' }, message: { type: 'integer' } }, required: ['agent', 'message'] }, description: 'The other agent it lies between, or that the same answer settles it for, with its own message about this choice.' },
        despite: { type: 'array', items: { type: 'string' }, description: 'Only after a refusal that names decisions in the way: their ids.' },
      },
      required: ['agent', 'message', 'kind', 'question', 'options', 'facts', 'spoken', 'pick', 'why'],
      wanted: ['also'],
      async run(input) {
        return oneByOne(decisions, async () => {
          const checked = await checkOpen(input as unknown as OpenInput, { ...world(), between: true })
          if (!checked.ok) throw new Refused(checked.why)
          const { decision, replaces } = checked
          // The answer may have come while the messages were read.
          for (const side of [decision, ...decision.also ?? []]) {
            const agent = reader.agent(side.agent)
            if (!agent || agent.answered > side.message) throw new Refused(`${agent ? nameOf(agent) : 'It'} has had an answer since. Nothing is left to decide there.`)
          }
          if (replaces.some((id) => talk?.turn()?.table === id)) throw new Refused('The person is answering it now. Try again at the next look.')
          for (const id of replaces) decisions.close(id, 'moved_on')
          return `Opened as ${decisions.add({ ...decision, brought: 'think' }).id}.`
        })
      },
    },
    {
      name: 'close_decision',
      description: 'A decision that needs the person no longer, or which option they chose at the keyboard. Name the message that settled it.',
      properties: {
        id: { type: 'string', description: 'The decision, such as d12.' },
        agent: { type: 'string', description: 'The agent that waits on it, whose conversation has the message that settled it.' },
        message: { type: 'integer', description: 'That message\'s number.' },
        call: { type: 'integer', description: 'The option the person chose, 0 for the first, when their words say so.' },
      },
      required: ['id'],
      async run(input) {
        const checked = await checkClose(input as unknown as CloseInput, { ...world(), sentByUs: decisions.sentByUs })
        if (!checked.ok) throw new Refused(checked.why)
        // Of two that asked the same only this one has its answer: the other is asked on.
        if (checked.agent) decisions.settled(checked.id, checked.agent, checked.how, checked.settled)
        else decisions.close(checked.id, checked.how, checked.settled)
        return 'Closed.'
      },
    },
    {
      name: 'set_outcome',
      description: 'What came of a decision the person made, once an agent\'s message says so.',
      properties: { id: { type: 'string', description: 'The decision, such as d12.' }, outcome: { type: 'string', description: 'In one sentence.' } },
      required: ['id', 'outcome'],
      async run(input) {
        const d = decisions.get(text(input.id))
        if (!d) throw new Refused(`No decision is called "${text(input.id).slice(0, 20)}".`)
        if (isOpen(d)) throw new Refused(`${d.id} is still open: nothing has come of it.`)
        decisions.setOutcome(d.id, text(input.outcome))
        return 'Kept.'
      },
    },
  ]

  /** The turn of talk that is open, for what only the person may ask for. */
  const spokenTurn = (): Turn => {
    const turn = talk?.turn()
    if (!turn || turn.signal.aborted) throw new Refused('Nobody is talking to you now. Nothing was done.')
    if (turn.isGuess) throw new Refused('They have not finished speaking. Nothing was done.')
    return turn
  }
  /** For what Chief does by itself from then on: a voice from much farther away than theirs changes none of it, whatever the model makes of the words. */
  const nearTurn = (): Turn => {
    const turn = spokenTurn()
    if (!turn.fromAfar && !turn.isFarVoice) return turn
    turn.wouldSet = true
    throw new Refused('That came from much farther away than they are, and may be somebody else. Nothing was changed, and code tells them so: write nothing of it.')
  }
  const orderOf = (input: Input): Parameters<Delivery['tell']>[1] => ({
    agents: (Array.isArray(input.agents) ? input.agents : [input.agents ?? input.agent]).map(text).filter(Boolean), message: text(input.message), who: text(input.who), readBack: text(input.read_back), ...(notes.rules().some((rule) => theirWords(rule, text(input.read_back)) !== undefined) && { isRule: true as const }), words: text(input.words),
  })
  /** All orders of the message that the model writes now. */
  const ordersOf = (turn: Turn | undefined): Array<ReturnType<typeof orderOf>> => { const tell = talking.find(({ name }) => name === 'tell')!; return (turn?.calls?.all ?? []).flatMap((one) => (one.name === 'tell' ? orderOf(asMeant(tell, one.input)) : [])) }
  /** One call for each of them is one order for all of them: it goes to all at once, and is asked first where that is many. */
  const inOne = (turn: Turn | undefined, input: Input): ReturnType<typeof orderOf> => {
    const its = orderOf(input)
    return { ...its, agents: [...new Set([...its.agents, ...ordersOf(turn).flatMap(({ message, agents }) => (plain(message) === plain(its.message) ? agents : []))])] }
  }
  const asksAhead = (turn: Turn | undefined): void => { for (const its of ordersOf(turn)) talk?.delivery.ahead(turn, inOne(turn, { ...its })) }
  const delivered = async (doing: ReturnType<Delivery['decide']> | undefined, isTold = (_name: string): boolean => false): Promise<string> => {
    const answer = await (doing ?? Promise.resolve({ ok: false as const, why: 'Nobody is talking to you now, so nothing was sent.' }))
    if (!answer.ok) throw new Refused(answer.why)
    // Whom they named too, and who got nothing: only the model can tell whether they want something of it.
    const left = ('left' in answer ? answer.left ?? [] : []).filter((name) => !isTold(name)), isOne = left.length === 1
    const who = 'leftAs' in answer && answer.leftAs ? `By "${answer.leftAs}" they mean ${left[0]}, which got nothing: do not ask who that is.` : `${left.join(' and ')} ${isOne ? 'was' : 'were'} named too, and got nothing.`
    const also = left.length ? ` ${who} Only if they want something of ${isOne ? 'it' : 'them'} as well, be it no more than to go on, call tell for that now.` : ''
    return `Done. They hear what became of it without you: say nothing about sending.${also} Answer what else they asked, or write <say></say>.`
  }
  const talking: Tool[] = [
    {
      name: 'decide',
      description: 'The person has just decided one of the waiting decisions. This records it and sends it to the agent. Only when they clearly answered; if it could mean two things, ask.',
      properties: {
        decision: { type: 'string', description: 'Its id, such as d12.' },
        option: { type: 'string', description: 'The option they chose, word for word. Leave it out when they want something that is none of them.' },
        words: { type: 'string', description: 'Their own words that decide it, copied from what they just said.' },
        clear: { type: 'boolean', description: 'true when their words plainly answer the question. false when they may have been heard wrong: then nothing is sent, and they are asked.' },
        reason: { type: 'string', description: 'Why, when they said why, copied from what they just said.' },
      },
      required: ['decision', 'words'],
      wanted: ['clear'],
      run: (input) => delivered(talk?.delivery.decide(talk.turn(), { clear: input.clear !== false && input.clear !== 'false', decision: text(input.decision), option: input.option as string | number | undefined, words: text(input.words), reason: text(input.reason) })),
    },
    {
      name: 'tell',
      description: 'Pass on an order or an answer the person just gave for one or more agents, when it is not one of the waiting decisions.',
      properties: {
        agents: { type: 'array', items: { type: 'string' }, description: 'Who gets it, by the names their lines begin with. ["everyone"] is all of them. Several only where all of them are told the same thing; where each has something of its own to do, call this once for each.' },
        message: { type: 'string', description: 'What the agent should read: their order, in the language they spoke, with "it" and "that" spelled out. Add nothing they did not say. It is said to that agent: "Ask Kite for the bill" is "Give me the bill.", "Ask Kite whether the door is dry" is "Is the door dry?", "Hỏi Kite xin số liệu" is "Cho tôi số liệu."' },
        who: { type: 'string', description: 'Their own words for whom it is for, copied: "the PM", "it". They are left out of the message. Leave it out when they named nobody.' },
        read_back: { type: 'string', description: 'Only where they want to hear the order, or say yes to it, before you send it: their own words for that, copied, such as "read it back before you send it", "check with me first", "let me hear it", "don\'t send it until I say yes", "đọc lại đã". That is for you and never for the agent: leave it out of the message. It is read back to them, so call tell at once all the same. Where a rule of theirs has you ask first each time, the words of that rule. Leave it out where the agent is to ask them, or to read or show them what it makes: "tell Kite to write it and read it to me first".' },
        words: { type: 'string', description: 'Their own words that order it, copied from what they just said.' },
      },
      required: ['agents', 'message', 'words'],
      run(input) {
        const turn = talk?.turn()
        // One that another call of the same message is for is not left out.
        return delivered(talk?.delivery.tell(turn, inOne(turn, input)), (name) => ordersOf(turn).some(({ agents }) => agents.some((one) => plain(one) === plain(name))))
      },
    },
    {
      name: 'later',
      description: 'They want a waiting decision brought back later.',
      properties: {
        decision: { type: 'string', description: 'Its id. Left out: the one they were just asked.' },
        until: { type: 'string', description: 'When, as 2026-12-30T09:00, if they named a time. Left out: in an hour.' },
      },
      required: [],
      async run(input) {
        const turn = nearTurn()
        // The one it names, else the one they were just asked: a model once refused itself with an id that was none.
        const named = decisions.get(text(input.decision)), d = named && isOpen(named) ? named : decisions.get(turn.table ?? '')
        if (!d || !isOpen(d)) throw new Refused('That is not a waiting decision. Give the id of one that is.')
        if (!putsOff(turn.heard, now())) throw new Refused(`They said nothing of putting it off: "${turn.heard}". Nothing was changed. Answer what they said.`)
        if (asksOnly(turn.heard, turn.before)) throw new Refused(`They only ask something, and put nothing off: "${turn.heard}". Nothing was changed. Answer that.`)
        const ahead = (time: number | undefined): time is number => time !== undefined && time > now() && time < now() + 60 * 24 * 3_600_000
        // Their own time first: what code can read of it is what they said.
        const theirs = timeIn(turn.heard, now()), { until, due } = againAt(d, [theirs, timeIn(text(input.until), now())].find(ahead), now(), LATER_MS)
        decisions.close(d.id, 'later', { until: new Date(until).toISOString(), ...(due === undefined && ahead(theirs) && setsTime(turn.heard, now()) && { isSet: true as const }) })
        turn.did = true
        return `You ask them again at ${stamp(until)}.${due === undefined ? '' : ` That is before ${stamp(due)}, when its agent needs the answer: say that you ask before that.`} Say so in a few words.`
      },
    },
    {
      name: 'quiet',
      description: 'They want you quiet, or say that somebody is with them who should not hear. Call it before anything else, and write nothing after it: they are told how long.',
      properties: { minutes: { type: 'integer', description: 'For how long, if they said. Left out: an hour.' } },
      required: [],
      async run(input) {
        const turn = nearTurn(), minutes = typeof input.minutes === 'number' && input.minutes > 0 ? Math.min(input.minutes, 24 * 60) : 60
        const said = turn.whole ?? turn.heard
        if (!maySayQuiet(said, now(), (one) => whomTold(one, reader.agents()).length > 0)) throw new Refused(`Nothing in "${said}" asks you to be quiet. Nothing was changed. Answer what they said.`)
        turn.hush ??= now() + minutes * 60_000
        return 'It is quiet from here on. Write nothing.'
      },
    },
    {
      name: 'remember',
      description: 'Keep a lasting or timed rule only when they say so. Say back what was kept, including its end. Or drop a rule they take back.',
      properties: {
        words: { type: 'string', description: 'The rule in their own words, copied from what they just said.' },
        asks_each: { type: 'string', description: 'Only where the rule is that you ask them, or read it to them, before you tell an agent something, each time: the word of theirs that says each time, copied: "always", "every time", "from now on", "lần nào cũng". Without such a word it is one order, and no rule: call tell, with read_back.' },
        drop: { type: 'integer', description: 'The number of the rule this takes back or replaces.' },
      },
      required: [],
      async run(input) {
        const turn = nearTurn()
        const drop = count(input.drop, 1, 1_000, 0)
        const heard = turn.whole ?? turn.heard
        const words = text(input.words) ? theirWords(heard, text(input.words)) : undefined
        if (text(input.words) && words === undefined) throw new Refused(`They did not say that. words is a part of what they just said: "${turn.heard}"`)
        if (!drop && words === undefined) throw new Refused('Give the rule in words, or the number of one to drop.')
        const old = drop ? notes.rules()[drop - 1] : undefined
        if (old !== undefined && (takenBack(heard) || isShaky(heard, turn.unsure) || !takesBack(heard, old, notes.rules().length))) throw new Refused('They did not clearly take that rule back. Nothing was changed.')
        // A quote can miss a limit, or the words that take the whole thing back.
        const dropping = drop && words && /(?:^| )(?:forget|drop|remove|delete|cancel|stop|bỏ|xóa|xoá|quên|thôi)(?: |$)/u.test(plain(words))
        const isEach = saysEach(heard, text(input.asks_each))
        if (words && !dropping && !isEach && text(input.asks_each)) throw new Refused('Nothing was kept: they did not say "each time". It is one order: call tell now, with their wish to be asked in read_back.')
        const rule = words && !dropping ? readRule(heard, turn.since ?? now(), reader.agents(), turn.unsure, isEach) : undefined
        if (words && !dropping && (!rule || 'question' in rule)) throw new Refused('Nothing was kept. If it is what one of their agents or all of them are to do, it is an order and needs no duration: call tell now, with "everyone" for all. Only a rule for you is kept, with a clear duration in their own words.')
        const gone = drop ? notes.dropRule(drop) : undefined
        if (drop && gone === undefined) throw new Refused(`There is no rule ${drop}.`)
        const kept = rule && 'words' in rule && notes.addRule(rule.words, rule.until)
        if (!drop && !kept) throw new Refused('That rule is there already, or the rules are full: then one has to be dropped first.')
        turn.did = true
        if (gone !== undefined) trace({ kind: 'rule', title: `Dropped the rule "${gone}"`, from: [turn.step], code: [kept ? 'their new words take its place' : 'they took it back'] })
        if (kept && rule && 'words' in rule) {
          trace({ kind: 'rule', title: `Keeps the rule "${rule.words}"`, from: [turn.step], code: [rule.said] })
          return rule.said
        }
        return 'Dropped. Say so in a few words.'
      },
    },
  ]

  /** A look for an answer that the person waits for: two of them, none twice, and none once it is late. */
  const forAnswer = (tool: Tool): Tool => ({
    ...tool,
    async run(input) {
      const turn = talk?.turn()
      if (!turn) return tool.run(input)
      const looks = turn.looks ??= []
      if (looksNoMore(turn)) throw new Refused(ANSWER_NOW)
      const look = `${tool.name} ${tool.looksAt!(input)}`
      if (looks.includes(look)) throw new Refused(`You have that already. ${ANSWER_NOW}`)
      looks.push(look)
      const end = looksNoMore(turn) ? `\n\n${ANSWER_NOW}` : ''
      try {
        const found = await tool.run(input)
        if (!/^Nobody has written of|^Nothing was kept|Nothing was written/.test(found)) {
          turn.hasFound = true
          // The journal goes in turn.past. Only the other tools supply evidence for the present.
          if (tool.name !== 'look_back') (turn.found ??= []).push(found)
        }
        return `${found}${end}`
      } catch (error) { throw error instanceof Refused ? new Refused(`${error.message}${end}`) : error }
    },
  })

  const sets: Record<Mind, Tool[]> = { think: [...reading('think'), ...think], talk: [...[...reading('talk'), lookBack('talk')].map(forAnswer), ...talking], ideas: [...reading('ideas'), lookBack('ideas')] }
  const digest = (token: string): Buffer => createHash('sha256').update(token).digest()
  const keys = (['think', 'talk', 'ideas'] as const).map((session) => ({ session, token: randomBytes(32).toString('base64url') }))
  const digests = keys.map(({ session, token }) => ({ session, digest: digest(token) }))
  const sessionOf = (request: IncomingMessage): Mind | undefined => {
    const given = digest(/^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? '')
    return digests.find((one) => timingSafeEqual(one.digest, given))?.session
  }

  /** What the round of ideas has left. */
  let looks = 0, isFree = true
  const call = async (session: Mind, params: Input): Promise<unknown> => {
    const calls = session === 'talk' ? talk?.turn()?.calls : undefined
    try { return await answerTo(session, params, calls) } finally { if (calls) { calls.over = (calls.over ?? 0) + 1; calls.onOver?.() } }
  }
  const answerTo = async (session: Mind, params: Input, calls: Turn['calls']): Promise<unknown> => {
    const tool = sets[session].find((one) => one.name === params.name)
    const since = Date.now()
    if (calls) calls.begun++
    const say = (words: string, isError = false) => {
      log(`tools: ${session} ${tool?.name ?? 'none'} ${isError ? 'refused' : 'ok'} in ${Date.now() - since} ms`)
      return { content: [{ type: 'text', text: words }], ...(isError && { isError }) }
    }
    // The model has none for a question (door.ts). Of one that calls one all the same, or a server between that does not hold to it, nothing comes.
    if (session === 'talk' && talk?.turn()?.isPlain) return say(`They only asked something, and nothing is done for that. ${ANSWER_NOW}`, true)
    const mayAct = tool && talking.includes(tool) ? talk?.turn()?.mayAct : undefined
    // Each order of this message, also one that it still writes: they wait for the slowest check alone, and most of that while their microphone is open.
    if (tool?.name === 'tell' && mayAct) { const turn = talk?.turn(); asksAhead(turn); void turn?.calls?.whole.then(() => asksAhead(turn)) }
    if (mayAct && !await mayAct) return say('Not done: they went on speaking, or had their answer already. Do nothing more for it.', true)
    if (session === 'ideas' && looks-- < 1) return say(isFree ? 'Not yet. Write down your ten ideas first, from the notes alone: nothing is looked up in step one.' : 'That was the last look. Write down what stands by what you have seen.', true)
    if (!tool) return say(`No tool is called that. There are: ${sets[session].map((one) => one.name).join(', ')}.`, true)
    const input = asMeant(tool, params.arguments)
    // A project with no lines is one taken off the page: there, and only there, nothing is something.
    const lacking = tool.required.filter((name) => input[name] === undefined || input[name] === null || (input[name] === '' && tool.name !== 'write_page'))
    if (lacking.length) return say(`${lacking.join(', ')} ${lacking.length === 1 ? 'is' : 'are'} missing. Nothing was done.`, true)
    try {
      // What it calls beside it may be the same order for another, and stands there a moment later.
      if (calls && talking.includes(tool)) await Promise.race([calls.whole, new Promise((done) => setTimeout(done, WHOLE_MS).unref())])
      // What was kept before the mask knew a key's form still has it, and not every mind's model is on our own servers.
      // Nor is any mark of an offer in it: only the model itself makes one (offerMark.ts).
      return say(withoutTags(redact(await tool.run(input))))
    } catch (error) {
      if (error instanceof Refused) return say(error.message, true)
      log(`tools: ${tool.name} failed: ${errorKind(error)}`)
      return say('That did not work here. Go on without it.', true)
    }
  }

  const answer = async (session: Mind, message: Input): Promise<unknown> => {
    const params = (message.params ?? {}) as Input
    if (message.method === 'initialize') return { result: { protocolVersion: text(params.protocolVersion) || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'chief', version: '1' } } }
    if (message.method === 'ping') return { result: {} }
    if (message.method === 'tools/list') {
      return { result: { tools: sets[session].map(({ name, description, properties, required, wanted = [] }) => ({ name, description, inputSchema: { type: 'object', properties, required: [...required, ...wanted], additionalProperties: false } })) } }
    }
    if (message.method === 'tools/call') return { result: await call(session, params) }
    // Claude Code first asks a server what it is with a method of its own (`server/discover`), and waits 5 s for a word.
    return { error: { code: -32601, message: 'no such method' } }
  }

  const serve = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const end = (status: number, body?: unknown): void => {
      response.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' }).end(body === undefined ? undefined : JSON.stringify(body))
    }
    // A page in a browser may reach 127.0.0.1 under a name of its own: only this address is answered.
    if (request.headers.host !== host) return end(403)
    const session = sessionOf(request)
    if (!session) return end(401)
    if (request.method !== 'POST') return end(405)
    const parts: Buffer[] = []
    let size = 0
    for await (const part of request as AsyncIterable<Buffer>) {
      size += part.length
      if (size > BODY_BYTES) return end(413)
      parts.push(part)
    }
    let message: Input
    try { message = JSON.parse(Buffer.concat(parts).toString('utf8')) as Input } catch { return end(400) }
    if (message === null || typeof message !== 'object' || Array.isArray(message)) return end(400)
    // A notice: nothing to answer.
    if (message.id === undefined || message.id === null) return end(202)
    end(200, { jsonrpc: '2.0', id: message.id, ...await answer(session, message) as object })
  }

  const server = createServer((request, response) => {
    void serve(request, response).catch((error) => {
      log(`tools: a request failed: ${errorKind(error)}`)
      response.destroy()
    })
  })
  // An answer may wait on a delivery, and a delivery on an agent.
  server.requestTimeout = 0
  // Node closes a quiet connection after 5 s. A call sent on it at that moment is lost, and Claude Code does not send it again.
  server.keepAliveTimeout = 0
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`

  return {
    looks: (most) => { looks = most; isFree = most === 0 },
    access: (session) => ({ url: `http://${host}/`, token: keys.find((one) => one.session === session)!.token }),
    close: () => new Promise<void>((done) => {
      server.close(() => done())
      server.closeAllConnections()
    }),
  }
}

/** The arguments as the model meant them: a small one writes a list or a number as a string now and then. */
function asMeant({ properties }: Tool, given: unknown): Input {
  let input: unknown = given
  if (typeof input === 'string') { try { input = JSON.parse(input) } catch { /* no arguments, then */ } }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return {}
  return Object.fromEntries(Object.entries(input as Input).map(([key, given]) => {
    const value = typeof given === 'string' ? withoutTags(given) : given
    const type = properties[key]?.type
    if (typeof value !== 'string') return [key, value]
    if (type === 'array' || type === 'object') {
      try {
        const read: unknown = JSON.parse(value)
        if (typeof read === 'object' && read !== null) return [key, read]
      } catch { /* one item, written alone */ }
      return [key, type === 'array' && value.trim() ? [value] : value]
    }
    return [key, type === 'integer' && /^\s*#?-?\d+\s*$/.test(value) ? Number(value.replace('#', '')) : value]
  }))
}
