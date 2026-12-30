/**
 * What Chief asks back where their words could be to something else: one of the options, which of them, or whether it is to this.
 */
import type { Decision } from '../../types.js'
import type { Stands } from '../brief.js'
import { endSaid } from '../ending.js'
import { content, doubts, isOrder, isQuestion, isYesOrNo, ordersIt, plain, saysNot, tongueOf, within, wrongTongue, type Choice, type Put } from '../heard.js'
import { agrees_, leaving } from '../letgo.js'
import { named } from '../names.js'
import { inWords } from '../picking.js'
import type { Way } from '../reads.js'
import { SessionFailed } from '../session.js'
import { askSaid, asksEither, backSaid, bareOption, bothSaid, heardSaid, needlessSaid, offersToAsk, offersToSend, optionsSaid, questionsIn, SAID, sayable, tellSaid } from '../speech.js'
import { BACK_LETTERS, heardFirst, inSay, type Talking, type Answering } from './talking.js'

/** In a question whether something goes to somebody, all but whom and what. */
const PASSES = /(?:^| )(?:shall|should|do|did|can|could|you|want|like|me|i|we|still|to|send|sent|pass|forward|give|hand|relay|tell|it|this|that|them|on|along|over|anyway|now|then|so|is|was|mean|meant|for|one|all|the|agent|order|message|instead|really|right|yes|ok|okay|gửi|chuyển|nhắn|báo|bảo|nói|cho|cái|đó|này|nhé|nha|không|chứ|hả|đúng|vẫn|là|có|phải)(?= |$)/gu
/** A fact that is said by itself is no longer than this. */
const FACT_LETTERS = 80

export interface AsksBack {
  /** The one option that what Chief asks names whole: a yes to it is to that. */
  putIn(d: Decision, text: string): Put | undefined
  /** [question] is the decision's own again, in a few words of it, and nothing more: "Open it for the US only?" is another. */
  isItsQuestion(d: Decision, question: string): boolean
  /** The agent that what Chief says ends in offering to ask. */
  offerIn(text: string, words: string, /** An order of theirs that has not gone: a question whether that goes to one is an offer too. */ unsent?: string): Stands['offer']
  /** That nobody has said it, and an offer to ask the agent that may know, when there is one. */
  unseen(heard: string, words?: string): { text: string; offer?: Stands['offer'] }
  /** Says one option back, short and in their language, as a question that their next yes answers. [isHeard]: as what they most
   *  likely said. */
  sayBack(turn: Answering, d: Decision, choice: Choice, isHeard?: boolean): Promise<void>
  /** What would end a whole project is said back first, with its name: it goes with their yes. */
  askEnding(turn: Answering, more: { agent: string; words: string; decision?: string }, heardBySession?: boolean): Promise<void>
  /** Asks them which: of two, one of them, as the next yes or no then says it; of more, all there is to choose from. [isAll]: whatever the model took it for. */
  askOptions(turn: Answering, d: Decision, isAll?: true): Promise<void>
  /** It sounds solved: whether it is still needed. A yes lets go of it. */
  askNeeded(turn: Answering, d: Decision): Promise<void>
  /** A second reader takes their words for [is], and not for what was to go ([goes]): that is asked, as what would go out. */
  askUnread(turn: Answering, d: Decision, goes: number | 'own' | 'over', is: number | Way): Promise<void>
  /** They answered, and named something else as well: is it to the one before them? A yes to that sends what they had said. */
  askWhether(turn: Answering, d: Decision, isBare?: boolean): Promise<void>
  /** They were asked a moment ago whether that agent is to be told something, and [words] are neither yes nor no to it, nor an order of
   *  their own: the same once more would get the same. It is the model's then, which has all of the talk: "Shall I tell Site?" came twice
   *  in a row (2026-12-29). */
  isTwice(turn: Answering, agent: string, words: string): boolean
  /** What code says when the model may not: to one in doubt a fact and an offer to wait; to a question a fact and what they were
   *  asked again; else that with its options. */
  inOwnWords(turn: Answering): Promise<void>
}

export function openAsksBack(talk: Talking): AsksBack {
  /** The one option that what Chief asks names whole: a yes to it is to that. */
  const putIn = (d: Decision, text: string): Put | undefined => {
    const asked = new Set(content(questionsIn(text))), question = questionsIn(text), off = leaving(d)
    // "So no sign, then?" is the one of two that leaves it, and a yes to it is that. It had been taken for the question itself.
    if (off !== undefined && isTurned(d, question) && !offersToAsk(question) && !asksEither(question) && within(question, wordsOf(d))) return { option: off, how: 'back' }
    const all = d.options.flatMap((option, index) => { const own = content(option); return own.length && own.every((word) => asked.has(word)) ? [index] : [] })
    return all.length === 1 && !offersToAsk(questionsIn(text)) && isItsQuestion(d, questionsIn(text)) && !asksEither(questionsIn(text)) ? { option: all[0], how: 'back' } : undefined
  }
  /** [question] is the decision's own again, in a few words of it, and nothing more: "Open it for the US only?" is another. */
  const isItsQuestion = (d: Decision, question: string): boolean => content(question).length > 0 && within(question, wordsOf(d)) && !isTurned(d, question)
  const wordsOf = (d: Decision): string => `${d.spoken} ${d.question} ${d.options.join(' ')}`
  /** It asks for the contrary of what [d] asks. */
  const isTurned = (d: Decision, question: string): boolean => saysNot(question) && !saysNot(questionsIn(d.spoken) || d.question)
  /** The agent that what Chief says ends in offering to ask. */
  const offerIn = (text: string, words: string, unsent?: string): Stands['offer'] => {
    const question = questionsIn(text), asks = offersToAsk(question)
    if (!asks && !(unsent !== undefined && offersToSend(question))) return undefined
    const { one, either } = named(talk.reader.agents(), question)
    if (one.length !== 1 || either.length) return undefined
    // It says more than they had ordered: a yes to that is the model's to read.
    const its = new Set(plain(`${one[0].heard} ${one[0].agent.name} ${talk.nameOf(one[0].agent.id)} s`).split(' '))
    if (!asks && !within(plain(question).split(' ').filter((word) => !its.has(word)).join(' ').replace(PASSES, ' ').replace(PASSES, ' '), unsent!)) return undefined
    return { agent: one[0].agent.id, words: asks ? words : unsent! }
  }
  /** That nobody has said it, and an offer to ask the agent that may know, when there is one. */
  const unseen = (heard: string, words: string = SAID.unseen[talk.tongue]): { text: string; offer?: Stands['offer'] } => {
    const who = talk.brief.near(heard)
    return who ? { text: `${words} ${askSaid(talk.nameOf(who.id), talk.tongue)}`, offer: { agent: who.id, words: heard } } : { text: words }
  }

  /** A question in at most ten words of theirs, from the model when code has none in their language. Undefined: neither has. */
  const askShort = async (turn: Answering, d: Decision, title: string, what: string): Promise<string | undefined> => {
    const asking = `They were just asked: "${d.spoken}" They said: "${turn.heard}" ${what} At most ten words. Call no tool. Write it ${inSay(talk.tongue)}`
    const step = talk.trace({ kind: 'talk', title, from: [turn.step], prompt: 'talk', in: asking, decision: d.id })
    try {
      const { said = '', run } = talk.hearRun(undefined, (await talk.session.ask(asking, { timeoutMs: talk.limits.quick, signal: turn.signal, begins: heardFirst(talk.tongue, undefined, 'write only the question') })).run)
      const question = questionsIn(sayable(talk.feelings.words(said)))
      const fits = question !== '' && question.length <= 2 * BACK_LETTERS && !wrongTongue(question, talk.tongue)
      talk.trace({ id: step, ...(run && { runs: [run], ms: run.ms }), code: [fits ? 'one short question: it is said' : 'no short question in their language: code says it'] })
      return fits ? question : undefined
    } catch (error) {
      if (!(error instanceof SessionFailed)) throw error
      talk.trace({ id: step, ...(error.run && { runs: [error.run] }), code: ['the model did not answer at once: code says it'] })
      if (error.kind === 'cancelled' || error.kind === 'closed') throw error
      return undefined
    }
  }
  /** Says one option back, short and in their language, as a question that their next yes answers. [isHeard]: as what they most
   *  likely said. */
  const sayBack = async (turn: Answering, d: Decision, choice: Choice, isHeard = false): Promise<void> => {
    // They said that it is not needed: it is not offered to them again.
    if (talk.lean.has(d.id) && choice.option !== leaving(d)) return askNeeded(turn, d)
    const option = d.options[choice.option]
    const say = (of: string): string => (isHeard ? heardSaid(of, talk.tongue) : backSaid(of, talk.tongue))
    const text = tongueOf(option) === talk.tongue && bareOption(option).length <= BACK_LETTERS ? say(option)
      : await askShort(turn, d, 'Saying it back, short and in their language', `They most likely mean this choice: "${option}" Say only that choice back to them as one yes-or-no question, such as ${talk.tongue === 'vi' ? '"Phần mở đầu lên trước, đúng không?"' : '"The primer up front, yes?"'}`)
    talk.trace({ id: turn.step, code: turn.code })
    // The model may have said the other one: a yes is to what they heard.
    const near = (of: string): number => { const known = new Set(content(of)); return content(text ?? '').filter((word) => known.has(word)).length }
    const isIt = text !== undefined && d.options.every((other, index) => index === choice.option || near(other) < Math.max(1, near(option)))
    await talk.finish(turn, isIt ? text : say(bareOption(option).split(/[:;,]/)[0]), { put: { option: choice.option, how: choice.how ?? 'back' } })
  }
  const askUnread = async (turn: Answering, d: Decision, goes: number | 'own' | 'over', is: number | Way): Promise<void> => {
    if (is === 'over' || goes === 'over') return askNeeded(turn, d)
    if (is === 'later') return talk.finish(turn, SAID.wait[talk.tongue], { later: d.id, asks: d.id, heardBySession: true })
    // It is sure of none, and thinks of that one as well.
    if (is === goes && typeof goes === 'number') return sayBack(turn, d, { option: goes, sure: false })
    const isTheirs = d.options.every((one) => tongueOf(one) === talk.tongue), both = typeof is !== 'number' || !isTheirs ? undefined : d.options.length === 2 ? bothSaid(d.options, talk.tongue) : d.options.map(bareOption).join().length <= 2 * BACK_LETTERS ? optionsSaid(d.options, talk.tongue) : undefined
    return both ? talk.finish(turn, both, { asks: d.id, isBack: true, heardBySession: true }) : askWhether(turn, d)
  }
  const askNeeded = (turn: Answering, d: Decision): Promise<void> => {
    const { before, put, isBack, stands } = turn
    const isJustSaid = put !== undefined || isBack === true || [stands.leaves, stands.later, stands.offer?.decision].includes(d.id) || plain(before).includes(plain(questionsIn(d.spoken) || d.spoken))
    return talk.finish(turn, needlessSaid(isJustSaid ? undefined : d.topic, talk.tongue), { leaves: d.id, asks: d.id, heardBySession: true })
  }
  /** Asks them which. What the model meant, or the way of what they said, is said back; else all there is to choose from is put to
   *  them, and none of it put forward: of two the first one was, and it was the opposite (2026-12-29). */
  const askOptions = async (turn: Answering, d: Decision, isAll?: true): Promise<void> => {
    if (talk.lean.has(d.id)) return askNeeded(turn, d)
    if (turn.meant !== undefined && !isAll) return sayBack(turn, d, { option: turn.meant, sure: false })
    // They said not to something, and the thing itself is not offered again: what they said is.
    if (saysNot(turn.heard) && !isYesOrNo(turn.heard) && !isAll) return await askWhether(turn, d)
    const isTheirs = d.options.every((one) => tongueOf(one) === talk.tongue), all = d.options.map(bareOption).join()
    const both = !isTheirs ? undefined : d.options.length === 2 ? bothSaid(d.options, talk.tongue) : all.length <= 2 * BACK_LETTERS ? optionsSaid(d.options, talk.tongue) : undefined
    const text = both ?? (d.options.length === 2 && tongueOf(d.spoken) === talk.tongue ? undefined
      : await askShort(turn, d, 'Asking which, short and in their language', `Ask them which of these they want, as one question: ${d.options.map((option) => `"${option}"`).join(', ')}.`))
    talk.trace({ id: turn.step, code: turn.code })
    await talk.finish(turn, text ?? (questionsIn(d.spoken) || d.spoken), { asks: d.id, isBack: true })
  }

  /** What code says when the model may not: to one in doubt a fact and an offer to wait; to a question a fact and what they were
   *  asked again; else that with its options. */
  const inOwnWords = async (turn: Answering): Promise<void> => {
    const { asked, heard } = turn
    if (!asked) {
      const { text, offer } = isQuestion(heard) ? unseen(heard) : { text: SAID.unsent[talk.tongue], offer: undefined }
      return await talk.finish(turn, text, { offer, heardBySession: true })
    }
    if (turn.isAside) {
      turn.code.push('they say nothing of what was asked, so it is not put to them again')
      turn.spoken = true
      return await talk.listenOn()
    }
    if (!doubts(heard) && !isQuestion(heard)) return await askOptions(turn, asked)
    const fact = asked.facts.find((one) => tongueOf(one, talk.tongue) === talk.tongue && one.length <= FACT_LETTERS)
    const again = doubts(heard) ? SAID.wait[talk.tongue] : questionsIn(asked.spoken) || asked.spoken
    await talk.finish(turn, [fact && `${fact.replace(/[.!]+$/, '')}.`, again].filter(Boolean).join(' '), { heardBySession: true, ...(!doubts(heard) && { asks: asked.id }) })
  }

  /** Is it to the one before them? By what would go out: their own words. A yes or a no alone says nothing by itself, so the question is
   *  put once more, and it is that they answer. "Yes to the lamps?" had come of an "Okay" somewhere in it, and the "Sure" to that sent an
   *  option that nobody had said (2026-12-29). */
  const askWhether = async (turn: Answering, d: Decision, isBare = isYesOrNo(turn.heard) || agrees_(turn.heard)): Promise<void> => {
    if (!isBare) return await talk.finish(turn, tellSaid(talk.whoHas(d.id), turn.heard, talk.tongue), { offer: { agent: d.agent, words: turn.heard, decision: d.id } })
    const again = tongueOf(d.spoken) === talk.tongue ? undefined : await askShort(turn, d, 'The question once more, in their language', `Ask them this once more, as one question: "${questionsIn(d.spoken) || d.spoken}"`)
    await talk.finish(turn, again ?? d.spoken, { asks: d.id })
  }
  /** What would end a whole project is said back first, with its name: it goes with their yes. */
  const askEnding = (turn: Answering, { agent, words, decision }: { agent: string; words: string; decision?: string }, heardBySession = false): Promise<void> =>
    talk.finish(turn, endSaid(words, talk.nameOf(agent), talk.tongue, talk.namesIn(words)), { offer: { agent, words, ...(decision && { decision }) }, ...(turn.asked && { asks: turn.asked.id }), heardBySession })

  const isTwice = ({ stands: { offer: now }, refused: offer = now }: Answering, agent: string, words: string): boolean => offer?.agent === agent && (plain(offer.words) === plain(words) || !(isOrder(words) || ordersIt(words, [talk.nameOf(agent)]) || ordersIt(words, [])))

  return { isTwice, askUnread, putIn, isItsQuestion, offerIn, unseen, sayBack, askEnding, askOptions, askNeeded, askWhether, inOwnWords }
}
