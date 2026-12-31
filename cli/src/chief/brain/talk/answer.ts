/**
 * What they say to a question of Chief's: an agent's, an idea, an order asked back, a second yes, "to all five?". One reader tells what it is (reads.ts), and that is
 * done. On 2026-12-31 an idea got six yeses and never went: the model had read each of them right, and behind it a rule of code said no each time.
 */
import type { Exchange } from '../brief.js'
import { isOpen } from '../check.js'
import { asksMore, breaksOff, isNo, isQuestion, isYesOrNo, optionOf, plain, takenBack } from '../heard.js'
import { bareOption, isUntold, questionsIn, sentences } from '../speech.js'
import { mentioned, NAMED } from '../names.js'
import { theirPart, whomTold } from '../other.js'
import { isSame, mostly, type Heard, type Reading, type Way } from '../reads.js'
import type { Answering, Talking } from './talking.js'

/** What stands before them, as the reader has it. [own]: a question of Chief's to send something, or not, to these. Else it is a decision's. */
export interface Standing { q: Heard['d'] & { id: string }; own?: { agents: string[] } }
/** What their words are to it. [asks]: it is sure of nothing, and they are asked once whether it is that. */
export interface Said { is: number | Way; asks?: true }

export interface Answers {
  putTo(turn: Answering): Standing | undefined
  /** What was said since that question was first put to them, in this talk. */
  since(turn: Answering, q: Heard['d'] & { id: string }): Array<Pick<Exchange, 'heard' | 'said'>>
  /** The first part of their words, where behind it they ask something or tell another agent: that is heard by itself afterwards. */
  parted(turn: Answering, it: Standing): { first: string; then: string } | undefined
  /** Their words need a reader: they are no plain answer to that. */
  isToRead(turn: Answering, it: Standing): boolean
  /** Undefined: nobody has to read it, or nobody could. */
  said(turn: Answering, it: Standing): Promise<Said | undefined>
}

export function openAnswers(talk: Talking): Answers {
  /** What they were asked back already, in the talk that is on: the same is not asked twice. */
  const asked = new WeakMap<object, Set<string>>()
  const putTo: Answers['putTo'] = (turn) => {
    const { offer, crowd, again, things, whose, leaves, later, mode, left, quote, opens, reads, picks, redo, replyTo } = turn.stands
    if (!talk.reads || turn.forRoom || turn.isWhose || turn.needsName || turn.mayBeCall || turn.signal.aborted) return undefined
    if ([things, whose, leaves, later, mode, left, quote, opens, reads, picks, redo, replyTo].some((one) => one !== undefined)) return undefined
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
    const first = here.findIndex(({ said, of }) => (!of || Date.parse(of.t) >= from) && (of?.stands?.asks === q.id || of?.began?.includes(q.id) || (q.spoken !== '' && said.includes(q.spoken))))
    return first < 0 ? [] : here.slice(first + 1).map(({ heard, said }) => ({ heard, said }))
  }
  const parted: Answers['parted'] = (turn, { q, own }) => {
    const agents = talk.reader.agents(), its = own?.agents ?? [turn.asked!.agent, ...turn.asked!.also?.map(({ agent }) => agent) ?? []], [first, ...more] = sentences(turn.heard)
    if (!first || turn.rest !== undefined) return undefined
    const at = more.findIndex((one) => isQuestion(one) || whomTold(one, agents).some((id) => !its.includes(id)))
    // What asks something about it is no second thing: "Yes. Is it tested?" waits for that.
    if (at < 0 || isQuestion(first)) return undefined
    const then = more.slice(at).join(' ')
    return asksMore(then) || q.options.length === 0 ? undefined : { first: [first, ...more.slice(0, at)].join(' '), then }
  }
  const isToRead: Answers['isToRead'] = (turn, { q, own }) => {
    const { heard, put } = turn, asker = own?.agents[0] ?? turn.asked!.agent, before = plain(turn.before)
    // They broke off, or took it back in the same breath: there is no answer to read. With an order for another agent in the same sentence the model has both.
    if (breaksOff(heard, [...q.options]) !== undefined || takenBack(heard, turn.asked, turn.before) || theirPart(heard, talk.reader.agents(), asker) !== heard) return false
    // A plain yes, no or option to that very question waits for nobody.
    const isIts = own !== undefined || put?.how === 'back' || before === '' || [questionsIn(q.spoken) || q.spoken, q.question].some((one) => before.includes(plain(one)))
    return !(isYesOrNo(heard) && isIts) && (own !== undefined || (optionOf(q.options, heard) === undefined && !q.options.some((one) => plain(bareOption(one)) === plain(heard))))
  }
  const said: Answers['said'] = async (turn, it) => {
    const { q, own } = it, { put, heard } = turn
    // "Do it. Now.": a yes in two sentences is one, and nothing of it is left over.
    if (own && isYesOrNo(heard) && /[.!?…]\s/u.test(heard)) return { is: isNo(heard) ? 1 : 0 }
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
