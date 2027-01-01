/**
 * What they say to a question of Chief's: an agent's, an idea, an order asked back, a second yes, "to all five?". One reader tells what it is (reads.ts), and that is
 * done. On 2026-12-31 an idea got six yeses and never went: the model had read each of them right, and behind it a rule of code said no each time.
 */
import type { Exchange } from '../brief.js'
import { isIdea, isOpen } from '../check.js'
import { asksMore, breaksOff, isQuestion, isShaky, isYes, isYesOrNo, optionOf, plain, takenBack } from '../heard.js'
import { yesToDrop } from '../gone.js'
import { isUntold, questionsIn, sentences } from '../speech.js'
import { mentioned, NAMED } from '../names.js'
import { isOfThem, isOfTheYes, isToOther, theirPart, whomTold, yesAnd } from '../other.js'
import { matterOf, noAhead, othersThan } from '../orderToOne.js'
import { isSame, mostly, type Heard, type Way } from '../reads.js'
import type { Answering, Talking } from './talking.js'

/** What stands before them, as the reader has it. [own]: a question of Chief's to send something, or not, to these. Else it is a decision's. */
export interface Standing { q: Heard['d'] & { id: string }; own?: { agents: string[] } }
/** What their words are to it. [asks]: it is sure of nothing, and they are asked once whether it is that. */
export interface Said { is: number | Way; asks?: true }

/** [to]: who was told something in it. */
export type Since = Pick<Exchange, 'heard' | 'said'> & { to?: string[] }
/** What [agent] may read of it: nothing that was for another alone. "Only the five oldest." for Attic had "Tell Baker to bake the loaves." beneath it (2027-01-01). */
export const sinceOwn = (since: readonly Since[], agent: string): Since[] => since.filter(({ to }) => !to || to.includes(agent))
export interface Answers {
  putTo(turn: Answering): Standing | undefined
  /** What was said since that question was first put to them, in this talk. */
  since(turn: Answering, q: Heard['d'] & { id: string }): Since[]
  /** The first part of their words, where behind it they ask something or tell another agent: that is heard by itself afterwards. */
  parted(turn: Answering, it: Standing): { first: string; then: string; order?: { agent: string; words: string } } | undefined
  /** Their words need a reader: they are no plain answer to that. */
  isToRead(turn: Answering, it: Standing): boolean
  /** Undefined: nobody has to read it, or nobody could. */
  said(turn: Answering, it: Standing): Promise<Said | undefined>
}

/** The option of what they were asked just before that they said word for word, with nothing beside it: code knows it, and no model reads it. "Tulips?" asks. */
export const optionSaid = ({ asked, before, heard, unsure }: Answering, { own }: Standing): number | undefined => (!own && asked && /\?\s*$/u.test(before) && plain(before).endsWith(plain(questionsIn(asked.spoken) || asked.spoken)) && !isIdea(asked) && !isYesOrNo(heard) && !isQuestion(heard) && !isShaky(heard, unsure) && !/(?:[?…]|\.{2,})\s*$/u.test(heard) ? optionOf(asked.options, heard) : undefined)

/** "Leave them.", to "should I ask Otter to leave them?", is no no. */
const KEEPS = /(?:^| )(?:leave|keep|để|giữ)(?= |$)/u
const keepsIt = ({ heard, before }: Answering): boolean => KEEPS.test(plain(sentences(heard)[0] ?? '').split(' ').slice(0, 2).join(' ')) && KEEPS.test(plain(before))

export function openAnswers(talk: Talking): Answers {
  /** What they were asked back already, in the talk that is on: the same is not asked twice. */
  const asked = new WeakMap<object, Set<string>>()
  const putTo: Answers['putTo'] = (turn) => {
    const { offer, crowd, again, things, whose, leaves, later, left, quote, opens, picks, redo, replyTo, place } = turn.stands
    if (!talk.reads || turn.forRoom || turn.isWhose || turn.mayBeCall || turn.signal.aborted) return undefined
    if ([things, whose, leaves, later, left, quote, opens, picks, redo, replyTo, place].some((one) => one !== undefined)) return undefined
    const agents = offer ? [offer.agent] : crowd?.agents ?? again?.map(({ agent }) => agent) ?? (turn.second ? turn.second.agents : undefined)
    if (agents) {
      const question = questionsIn(turn.before) || turn.before, isVi = talk.tongue === 'vi'
      // An agent's warning, and a fact for an agent, have a way of their own.
      if (!question || offer?.warning || offer?.fact !== undefined) return undefined
      return { q: { id: `own ${plain(question)}`, question: turn.before, options: isVi ? ['Có, gửi đi', 'Không, đừng gửi'] : ['Yes, send it', "No, don't"], spoken: turn.before }, own: { agents } }
    }
    const d = turn.asked
    return d && turn.table === d.id && isOpen(d) && !isUntold(d) ? { q: d } : undefined
  }
  const since: Answers['since'] = (turn, q) => {
    const here = (turn.talk ?? []).map(({ heard, said }, at) => ({ heard, said, of: talk.past.at(at - (turn.talk?.length ?? 0)) })), from = talk.talking?.at ?? 0
    const isHere = ({ of }: (typeof here)[number]): boolean => !of || Date.parse(of.t) >= from
    // From when it was put in its own words: "Got a minute?" had begun with it before that.
    const put = here.findIndex((one) => isHere(one) && q.spoken !== '' && one.said.includes(q.spoken)), first = put >= 0 ? put : here.findIndex((one) => isHere(one) && (one.of?.stands?.asks === q.id || one.of?.began?.includes(q.id) === true))
    return first < 0 ? [] : here.slice(first + 1).map(({ heard, said, of }) => { const to = of?.sent?.filter(({ ok }) => ok).map(({ agent }) => agent); return { heard, said, ...(to?.length && { to }) } })
  }
  const parted: Answers['parted'] = (turn, { q, own }) => {
    const agents = talk.reader.agents(), its = own?.agents ?? [turn.asked!.agent, ...turn.asked!.also?.map(({ agent }) => agent) ?? []], isBack = takenBack(turn.heard, turn.asked, turn.before), both = isBack ? undefined : yesAnd(turn.heard, agents, its, own ? questionsIn(turn.before) || turn.before : `${q.question} ${q.options.join(' ')}`), two = both?.isMixed ? undefined : both
    // "Yes, and tell Garden to write it up. Keep it short.", to an everyday question: the yes goes, with what is of it, and the rest is the order's. Only the order went, and nobody heard of the yes (2027-01-01).
    if (both?.isMixed && !both.isDoubted && turn.rest === undefined) {
      const before = `${q.question} ${q.options.join(' ')}`, isOthers = (one: string): boolean => isToOther(one, agents, its)
      const ofIt = both.besides.filter((one) => both.ahead.includes(one) || isOfTheYes(one, { before, isOver: both.isOver, isOthers }))
      return { first: [both.first, ...ofIt].map((one) => one.replace(/[\s.!,;…]*$/u, '.')).join(' '), then: [...both.orders, ...both.besides.filter((one) => !both.ahead.includes(one) && !isOfThem(one, before) && !(both.isOver && ofIt.includes(one)) && !both.orders.some((order) => order.includes(one)))].join(' ') }
    }
    const no = both || isBack || turn.rest !== undefined ? undefined : own ? keepsIt(turn) ? undefined : noAhead(turn.heard, agents.filter(({ id }) => !its.includes(id)), turn.before) : noAhead(turn.heard, othersThan(agents, turn.asked!), matterOf(turn.asked!))
    if (no) return no
    const [first, ...more] = two ? [two.first, two.then] : sentences(turn.heard)
    // "Yes. Tell Garden to stop, scratch that.": the first of it is no yes by itself.
    if (!first || turn.rest !== undefined || (isBack && isYes(first))) return undefined
    const at = two ? 0 : more.findIndex((one) => isQuestion(one) || whomTold(one, agents).some((id) => !its.includes(id)))
    // What asks something about it is no second thing: "Yes. Is it tested?" waits for that.
    if (at < 0 || isQuestion(first)) return undefined
    const then = more.slice(at).join(' ')
    return asksMore(then) || q.options.length === 0 ? undefined : { first: [first, ...more.slice(0, at)].join(' '), then }
  }
  const isToRead: Answers['isToRead'] = (turn, { q, own }) => {
    const { heard } = turn, asker = own?.agents[0] ?? turn.asked!.agent
    if (optionSaid(turn, { q, own }) !== undefined) return false
    // They broke off, or took it back in the same breath: there is no answer to read. With an order for another agent in the same sentence the model has both.
    if (breaksOff(heard, [...q.options]) !== undefined || (takenBack(heard, turn.asked, turn.before) && yesToDrop(heard, q.question) !== 'yes') || theirPart(heard, talk.reader.agents(), asker) !== heard) return false
    return true
  }
  const said: Answers['said'] = async (turn, it) => {
    const { q } = it, { put } = turn
    if (!isToRead(turn, it)) return undefined
    const reading = await talk.readingOf(turn, q)
    if (!reading || turn.signal.aborted) return undefined
    const is = mostly(reading), isSure = typeof is === 'number' || is === 'own' ? isSame(reading, is) : reading.ways[is] >= 0.5
    if (isSure || (typeof is !== 'number' && is !== 'own')) return { is }
    const talking = talk.talking ?? talk, were = asked.get(talking) ?? new Set<string>()
    asked.set(talking, were)
    // They were asked that already, and said this to it: the likeliest it is.
    if (were.has(q.id) || put?.how === 'back') return { is }
    were.add(q.id)
    return { is, asks: true }
  }
  return { putTo, since, parted, isToRead, said }
}

/** They name an agent that it would not go to. */
export const namesAnother = (talk: Talking, heard: string, its: readonly string[]): boolean => mentioned(talk.reader.agents(), heard).some(({ agent, score }) => score >= NAMED && !its.includes(agent.id))
