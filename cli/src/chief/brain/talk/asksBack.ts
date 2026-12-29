/**
 * What Chief asks back where their words could be to something else: one of the options, which of them, or whether it is to this.
 */
import type { Decision } from '../../types.js'
import type { Stands } from '../brief.js'
import { endSaid } from '../ending.js'
import { content, doubts, isQuestion, isYes, tongueOf, understood, within, wrongTongue, type Choice, type Put } from '../heard.js'
import { named } from '../names.js'
import { yesOrNoIn } from '../other.js'
import { inWords } from '../picking.js'
import { SessionFailed } from '../session.js'
import { askSaid, asksEither, backSaid, bareOption, heardSaid, offersToAsk, optionsSaid, questionsIn, SAID, sayable, tellSaid, toSaid } from '../speech.js'
import { BACK_LETTERS, inSay, type Talking, type Answering } from './talking.js'

/** A fact that is said by itself is no longer than this. */
const FACT_LETTERS = 80

export interface AsksBack {
  /** The one option that what Chief asks names whole: a yes to it is to that. */
  putIn(d: Decision, text: string): Put | undefined
  /** [question] is the decision's own again, in a few words of it, and nothing more: "Open it for the US only?" is another. */
  isItsQuestion(d: Decision, question: string): boolean
  /** The agent that what Chief says ends in offering to ask. */
  offerIn(text: string, words: string): Stands['offer']
  /** That nobody has said it, and an offer to ask the agent that may know, when there is one. */
  unseen(heard: string, words?: string): { text: string; offer?: Stands['offer'] }
  /** Says one option back, short and in their language, as a question that their next yes answers. [isHeard]: as what they most
   *  likely said. */
  sayBack(turn: Answering, d: Decision, choice: Choice, isHeard?: boolean): Promise<void>
  /** What would end a whole project is said back first, with its name: it goes with their yes. */
  askEnding(turn: Answering, more: { agent: string; words: string; decision?: string }, heardBySession?: boolean): Promise<void>
  /** Asks them which: of two, one of them, as the next yes or no then says it; of more, all there is to choose from. */
  askOptions(turn: Answering, d: Decision): Promise<void>
  /** They answered, and named something else as well: is it to the one before them? A yes to that sends what they had said. */
  askWhether(turn: Answering, d: Decision): Promise<void>
  /** What code says when the model may not: to one in doubt a fact and an offer to wait; to a question a fact and what they were
   *  asked again; else that with its options. */
  inOwnWords(turn: Answering): Promise<void>
}

export function openAsksBack(talk: Talking): AsksBack {
  /** The one option that what Chief asks names whole: a yes to it is to that. */
  const putIn = (d: Decision, text: string): Put | undefined => {
    const asked = new Set(content(questionsIn(text)))
    const all = d.options.flatMap((option, index) => { const own = content(option); return own.length && own.every((word) => asked.has(word)) ? [index] : [] })
    return all.length === 1 && !offersToAsk(questionsIn(text)) && isItsQuestion(d, questionsIn(text)) && !asksEither(questionsIn(text)) ? { option: all[0], how: 'back' } : undefined
  }
  /** [question] is the decision's own again, in a few words of it, and nothing more: "Open it for the US only?" is another. */
  const isItsQuestion = (d: Decision, question: string): boolean => content(question).length > 0 && within(question, `${d.spoken} ${d.question} ${d.options.join(' ')}`)
  /** The agent that what Chief says ends in offering to ask. */
  const offerIn = (text: string, words: string): Stands['offer'] => {
    const question = questionsIn(text)
    if (!offersToAsk(question)) return undefined
    const { one, either } = named(talk.reader.agents(), question)
    return one.length === 1 && !either.length ? { agent: one[0].agent.id, words } : undefined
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
      const { said = '', run } = talk.hearRun(undefined, (await talk.session.ask(asking, { timeoutMs: talk.limits.quick, signal: turn.signal })).run)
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
    const option = d.options[choice.option]
    const say = (of: string): string => (isHeard ? heardSaid(of) : backSaid(of, talk.tongue))
    const text = tongueOf(option) === talk.tongue && bareOption(option).length <= BACK_LETTERS ? say(option)
      : await askShort(turn, d, 'Saying it back, short and in their language', `They most likely mean this choice: "${option}" Say only that choice back to them as one yes-or-no question, such as ${talk.tongue === 'vi' ? '"Phần mở đầu lên trước, đúng không?"' : '"The primer up front, yes?"'}`)
    talk.trace({ id: turn.step, code: turn.code })
    await talk.finish(turn, text ?? say(bareOption(option).split(/[:;,]/)[0]), { put: { option: choice.option, how: choice.how ?? 'back' } })
  }
  /** Asks them which: of two, one of them, as the next yes or no then says it; of more, all there is to choose from. */
  const askOptions = async (turn: Answering, d: Decision): Promise<void> => {
    if (d.options.length === 2) return sayBack(turn, d, { option: 0, sure: false })
    const all = d.options.map(bareOption).join()
    const text = all.length <= 2 * BACK_LETTERS && tongueOf(all) === talk.tongue ? optionsSaid(d.options, talk.tongue)
      : await askShort(turn, d, 'Asking which, short and in their language', `Ask them which of these they want, as one question: ${d.options.map((option) => `"${option}"`).join(', ')}.`)
    talk.trace({ id: turn.step, code: turn.code })
    if (text) await talk.finish(turn, text, { asks: d.id, isBack: true })
    else await sayBack(turn, d, { option: 0, sure: false })
  }

  /** What code says when the model may not: to one in doubt a fact and an offer to wait; to a question a fact and what they were
   *  asked again; else that with its options. */
  const inOwnWords = async (turn: Answering): Promise<void> => {
    const { asked, heard } = turn
    if (!asked) {
      const { text, offer } = isQuestion(heard) ? unseen(heard) : { text: SAID.unsent[talk.tongue], offer: undefined }
      return await talk.finish(turn, text, { offer, heardBySession: true })
    }
    if (!doubts(heard) && !isQuestion(heard)) return await askOptions(turn, asked)
    const fact = asked.facts.find((one) => tongueOf(one, talk.tongue) === talk.tongue && one.length <= FACT_LETTERS)
    const again = doubts(heard) ? SAID.wait[talk.tongue] : questionsIn(asked.spoken) || asked.spoken
    await talk.finish(turn, [fact && `${fact.replace(/[.!]+$/, '')}.`, again].filter(Boolean).join(' '), { heardBySession: true, ...(!doubts(heard) && { asks: asked.id }) })
  }

  /** They answered, and named something else as well: is it to the one before them? A yes to that sends what they had said. */
  const askWhether = (turn: Answering, d: Decision): Promise<void> => {
    const word = yesOrNoIn(turn.heard), choice = word === undefined ? undefined : understood(d, word), topic = inWords(d.topic ?? `${talk.nameOf(d.agent)}'s question`, talk.tongue)
    const isAlone = word !== undefined && typeof choice === 'object' && choice.sure
    return talk.finish(turn, isAlone ? toSaid(isYes(word), topic, talk.tongue) : tellSaid(talk.nameOf(d.agent), turn.heard, talk.tongue), isAlone ? { put: { option: choice.option, how: 'back' }, asks: d.id } : { offer: { agent: d.agent, words: turn.heard, decision: d.id } })
  }
  /** What would end a whole project is said back first, with its name: it goes with their yes. */
  const askEnding = (turn: Answering, { agent, words, decision }: { agent: string; words: string; decision?: string }, heardBySession = false): Promise<void> =>
    talk.finish(turn, endSaid(words, talk.nameOf(agent), talk.tongue, talk.namesIn(words)), { offer: { agent, words, ...(decision && { decision }) }, ...(turn.asked && { asks: turn.asked.id }), heardBySession })

  return { putIn, isItsQuestion, offerIn, unseen, sayBack, askEnding, askOptions, askWhether, inOwnWords }
}
