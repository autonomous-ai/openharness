/**
 * What Chief asks back where their words could be to something else: one of the options, which of them, or whether it is to this.
 */
import type { ChiefAgent, Decision } from '../../types.js'
import { isIdea, isOpen } from '../check.js'
import type { Stands } from '../brief.js'
import { endSaid } from '../ending.js'
import { afterYes, breaksOff, content, doubts, forbidden, isAllDoubted, isOrder, isQuestion, isYes, isYesOrNo, leavesAsIs, ordersIt, plain, saysNot, stopsShort, tongueOf, wishesForWork, within, wrongTongue, type Choice, type Put } from '../heard.js'
import { isBareYes, toldOf } from '../deliver.js'
import { giveSaid, ideaBack } from '../initiative.js'
import { lastingOf } from '../lasting.js'
import { agrees_, leaving } from '../letgo.js'
import { mentioned, named, namedIn } from '../names.js'
import { inWords } from '../picking.js'
import { saidFor, order } from '../plain.js'
import { bareWords } from '../lead.js'
import { CHANGE_MS, yesOrNoIn } from '../other.js'
import { isSame, type Way } from '../reads.js'
import { isAsking } from './standing.js'
import type { Marked } from '../offerMark.js'
import { asksNow, yesSaid, yesTo, yesWords } from '../ownOffer.js'
import { hasAll, isMore as saysMore, keyOf, limitToIdea, namesSaid, wholeSaid, type Second } from '../second.js'
import { ideaWith } from '../withChange.js'
import { SessionFailed } from '../session.js'
import { askSaid, asksEither, backSaid, bareOption, bothSaid, asksSaid, crowdSaid, few, hasThemDo, heardSaid, MOST_LETTERS, MOST_WHOLE, needlessSaid, offerSaid, notSentTo, offersToAsk, optionsSaid, passesOn, questionsIn, SAID, sayable, sentences, tapSaid, tellAsked, tellSaid, whatSaid, notSentSaid } from '../speech.js'
import { unsaidOfIdea } from '../unsaid.js'
import { BACK_LETTERS, heardFirst, inSay, standsOf, TAP_MS, type Talking, type Answering } from './talking.js'

/** More than this nobody follows by ear: they are asked for fewer words. */

/** A fact that is said by itself is no longer than this. */
const FACT_LETTERS = 80

export interface AsksBack {
  /** The one option that what Chief asks names whole: a yes to it is to that. */
  putIn(d: Decision, text: string): Put | undefined
  /** [question] is the decision's own again, in a few words of it, and nothing more: "Open it for the US only?" is another. */
  isItsQuestion(d: Decision, question: string): boolean
  /** What the model says and hands over ([mark]), as they hear it: the question is code's, with the name and all that goes, and just that is kept for their yes. What
   *  it asks itself whether to tell an agent is not said. [mayAsk]: something else is asked already, or nothing may be. */
  offerOf(turn: Answering, text: string, mark: Marked | undefined, mayAsk: boolean): Promise<Pick<Stands, 'offer' | 'quote'> & { text: string; asks?: string }>
  /** That nobody has said it, and an offer to ask the agent that may know, when there is one. */
  unseen(heard: string, words?: string): { text: string; offer?: Stands['offer'] }
  /** Says one option back, short and in their language, as a question that their next yes answers. [isHeard]: as what they most
   *  likely said. */
  sayBack(turn: Answering, d: Decision, choice: Choice, isHeard?: boolean): Promise<void>
  /** Where to what was read back they said something that is no yes to it, and nobody can put it in: they are asked for all of it. */
  askWhole(turn: Answering, d?: Decision): Promise<void> | undefined
  /** What they said cannot be put to them: they are asked for all of it. */
  sayNotIn(turn: Answering, d?: Decision): Promise<void>
  askHeld(turn: Answering, order: { agents: string[]; words: string; decision?: string }, d?: Decision): Promise<void>
  /** What would end a whole project is said back first, with its name: it goes with their yes. */
  askEnding(turn: Answering, more: { agent: string; words: string; decision?: string }, heardBySession?: boolean): Promise<void>
  /** Asks them which: of two, one of them, as the next yes or no then says it; of more, all there is to choose from. */
  askSecond(turn: Answering, second: Second): Promise<void>
  /** In a place with people: that question once more, to be tapped for. */
  askTapAgain(turn: Answering, andYes: boolean): Promise<void>
  askForTapAgain(turn: Answering, first: string): Promise<boolean>
  /** The question that a read-back answers, as it stands: one that changed since is no longer what they tapped for. */
  asItStood(d: Decision): string
  /** A bare yes in words to what waits for their tap: nothing is said, unless they had tapped. */
  stillWaits(turn: Answering, agents: string[], d?: Decision): Promise<void>
  askOptions(turn: Answering, d: Decision): Promise<void>
  askUnheard(turn: Answering, d: Decision, to?: string): Promise<boolean>
  /** It sounds solved: whether it is still needed. A yes lets go of it. */
  askNeeded(turn: Answering, d: Decision): Promise<void>
  /** A second reader takes their words for [is], and not for what was to go ([goes]): that is asked, as what would go out. */
  askUnread(turn: Answering, d: Decision, goes: number | 'own' | 'over', is: number | Way, to?: string): Promise<void>
  /** They answered, and named something else as well: is it to the one before them? A yes to that sends what they had said. */
  askWhether(turn: Answering, d: Decision, isBare?: boolean): Promise<void>
  /** They were asked a moment ago whether that agent is to be told something, and [words] are neither yes nor no to it, nor an order of
   *  their own: the same once more would get the same. It is the model's then, which has all of the talk: "Shall I tell Site?" came twice
   *  in a row (2026-12-29). */
  isTwice(turn: Answering, agent: string, words: string): boolean
  askOwed(turn: Answering): Promise<boolean>
  /** What code says when the model may not: to one in doubt a fact and an offer to wait; to a question a fact and what they were
   *  asked again; else that with its options. */
  inOwnWords(turn: Answering): Promise<void>
  /** Nothing of what they said went: whose words that is said of. Right behind a sending, a remark that orders nothing is only noted. */
  notSent(turn: Answering): string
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
  /** What they had said themselves that "that" may mean: [heard], or the newest before it that says anything, and that went to nobody. */
  const ownWords = (heard: string): string | undefined => {
    for (const { heard: said, sent, t } of [{ heard, sent: undefined, t: talk.iso(talk.now()) }, ...talk.past.toReversed()]) {
      if (sent?.length || talk.now() - Date.parse(t) > CHANGE_MS) return undefined
      const one = bareWords(said)
      if (content(one).length >= 2 && !isYesOrNo(one) && afterYes(one) === one) return forbidden(one) || doubts(one) || stopsShort(one) || breaksOff(one) !== undefined ? undefined : one
    }
    return undefined
  }
  const offerOf: AsksBack['offerOf'] = async (turn, text, mark, mayAsk) => {
    const agents = talk.reader.agents().filter(({ state }) => state !== 'gone' && state !== 'stopped'), names = agents.map(({ id }) => talk.nameOf(id)), { asked } = turn
    const isLoose = (one: string): boolean => names.some((name) => passesOn(one, name)) || (offersToAsk(one) && !hasThemDo(one) && tellAsked(one, names) === undefined)
    const mine = sentences(text).filter((one) => one.endsWith('?') && (offersToAsk(one) || isLoose(one) || tellAsked(one, names) !== undefined) && !(asked && (isItsQuestion(asked, one) || putIn(asked, one))))
    const left = mine.reduce((all, one) => all.replace(one, ' '), text).replace(/\s+/gu, ' ').trim()
    if (!mayAsk || turn.sent.length > 0) return { text: left || (mine.length ? SAID.noAnswer[talk.tongue] : '') }
    const putTo = (agent: ChiefAgent, words: string, more: Partial<NonNullable<Stands['offer']>> = {}): Awaited<ReturnType<AsksBack['offerOf']>> => {
      const asks = offerSaid(talk.nameOf(agent.id), words, talk.tongue, words.endsWith('?') || (!more.isChiefs && isQuestion(words))), first = few(left, { sentences: 2, letters: MOST_LETTERS - asks.length }), room = first.length + asks.length < MOST_LETTERS + 10
      return { text: [room && first, asks].filter(Boolean).join(' '), asks, offer: { agent: agent.id, words, isSaid: true, answered: agent.answered, ...(turn.acting && asked && !isIdea(asked) && !asked.how && asked.agent === agent.id && { decision: asked.id }), ...more } }
    }
    if (mark !== undefined) {
      const same = (one: string): boolean => mark !== 'broken' && plain(one) === plain(mark.to), to = agents.filter((agent) => same(talk.nameOf(agent.id)) || same(agent.name))
      if (mark !== 'broken' && to.length === 1) return putTo(to[0]!, mark.words.replace(/^\p{Ll}/u, (first) => first.toUpperCase()), { isChiefs: true })
      turn.code.push('it offers something in a mark that is not whole, or to no agent there is: nothing is held for a yes, and they are asked')
      return { text: [left, SAID.whom[talk.tongue]].filter(Boolean).join(' ') }
    }
    if (!mine.length) return { text }
    turn.code.push('it asked in words alone whether to tell an agent: that is not said, and no yes can be to it')
    const question = mine.at(-1)!, whom = agents.filter(({ id }) => passesOn(question, talk.nameOf(id))), its = whom.length ? whom : namedIn(agents, question), to = its.length === 1 ? its[0] : undefined
    // "Shall I pass that on to Docs?": what they said themselves is what goes, and they hear it whole.
    const own = to && isLoose(question) ? ownWords(turn.heard) : undefined
    if (to && own !== undefined && own.length <= MOST_WHOLE) return putTo(to, own)
    // What an agent asks is told by code, with its name.
    const about = mentioned(agents, turn.heard).map(({ agent }) => agent), of = new Map((about.length ? about : namedIn(agents, text).filter(({ id }) => id !== to?.id)).map((agent) => [agent.id, agent]))
    const waits = (await Promise.all([...of.values()].map(async (agent) => ({ agent, asks: await asksNow(agent, talk.reader) })))).flatMap(({ agent, asks }) => (asks === undefined ? [] : [{ agent, asks }]))
    if (waits.length === 1 && !talk.decisions.open().some((d) => d.agent === waits[0]!.agent.id)) {
      const { agent, asks: asked_ } = waits[0]!, words = yesTo(question, asked_, talk.tongue), asks = asksSaid(talk.nameOf(agent.id), tongueOf(asked_) === talk.tongue || question.includes(asked_) ? asked_ : question, talk.tongue)
      if (words !== undefined) return { text: asks, asks, quote: { agent: agent.id, words } }
    }
    return { text: left || (to ? whatSaid(talk.nameOf(to.id), talk.tongue) : SAID.whom[talk.tongue]) }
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
    // "Do you mean yes?", to "the doubles are enough": a yes to that is to all of it.
    const whole = choice.option !== leaving(d) ? askWhole(turn, d) : undefined
    if (whole) return whole
    // They said that it is not needed: it is not offered to them again.
    if (talk.lean.has(d.id) && choice.option !== leaving(d)) return askNeeded(turn, d)
    const more = await talk.delivery.whole(turn, { decision: d.id, option: choice.option })
    if (more) return askSecond(turn, more)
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
  const askUnread = async (turn: Answering, d: Decision, goes: number | 'own' | 'over', is: number | Way, to?: string): Promise<void> => {
    // Whom they named stays in the question: they had said Shop, and were offered Timer again.
    if (to !== undefined) return talk.finish(turn, giveSaid(talk.nameOf(to), talk.tongue), { asks: d.id, heardBySession: true, put: { option: d.yes ?? 0, how: 'back', to } })
    if (is === 'over' || goes === 'over') return askNeeded(turn, d)
    if (is === 'later') return talk.finish(turn, SAID.wait[talk.tongue], { later: d.id, asks: d.id, heardBySession: true })
    // It is sure of none, and thinks of that one as well.
    if (is === goes && typeof goes === 'number') return sayBack(turn, d, { option: goes, sure: false })
    const isTheirs = d.options.every((one) => tongueOf(one) === talk.tongue), both = typeof is !== 'number' || !isTheirs ? undefined : d.options.length === 2 ? bothSaid(d.options, talk.tongue) : d.options.map(bareOption).join().length <= 2 * BACK_LETTERS ? optionsSaid(d.options, talk.tongue) : undefined
    return both ? talk.finish(turn, both, { asks: d.id, isBack: true, heardBySession: true }) : askWhether(turn, d)
  }
  const sayNotIn = (turn: Answering, d?: Decision): Promise<void> => {
    turn.code.push('what they said is not in what was put to them: they are asked for all of it, and no yes sends anything')
    return talk.finish(turn, SAID.notIn[talk.tongue], { ...(d && !isIdea(d) && { asks: d.id }) })
  }
  /** Their yes was to a question that does not hold what would go: it is asked with that in it. */
  const askHeld = (turn: Answering, { agents, words, decision }: { agents: string[]; words: string; decision?: string }, d?: Decision): Promise<void> => {
    turn.code.push('what would go was not in the question they said yes to: nothing goes, and it is asked with that in it')
    if (d && !words) return talk.finish(turn, d.spoken, { asks: d.id })
    return agents.length === 1 ? talk.finish(turn, tellSaid(decision ? talk.whoHas(decision) : talk.nameOf(agents[0]!), words, talk.tongue), { offer: { agent: agents[0]!, words, ...(decision && { decision }) } })
      : talk.finish(turn, crowdSaid(agents.length, words, talk.tongue), { crowd: { agents, message: words, words } })
  }
  const askWhole = (turn: Answering, d?: Decision): Promise<void> | undefined => {
    const said = turn.whole ?? turn.heard
    if (turn.second === undefined || agrees_(said) || !saysMore(said) || afterYes(said) !== said || isAllDoubted(said, turn.unsure)) return undefined
    return (async () => {
      if (await talk.saysYesTo(turn)) {
        turn.code.push('they say yes to what was read back, and a part of it: the same is asked once more, and nothing goes by that')
        if (turn.isPlace && turn.second) return forTap(turn, turn.before, { ...turn.stands, second: turn.second, ...(turn.put && { put: turn.put }), ...(d && { asks: d.id }) }, toTap(turn.before, turn.second.andYes), { agents: turn.second.agents, d, andYes: turn.second.andYes })
        return talk.finish(turn, turn.before, { ...turn.stands, second: turn.second, ...(turn.put && { put: turn.put }), ...(d && { asks: d.id }), isAgain: true, heardBySession: true })
      }
      return sayNotIn(turn, d)
    })()
  }

  const asItStood = (d: Decision): string => JSON.stringify([d.question, d.spoken, d.options, d.message, d.order])
  /** Says it with what they do for a yes. The talk ends there: while the microphone is open the Pro tells a tap on the light from no button and no other
   *  screen, and what others say meanwhile is nothing. At their tap it is before them again (talk.ts). */
  const forTap = async (turn: Answering, text: string, stands: Stands, said: string, { agents, d, andYes }: { agents: string[]; /** What it answers. */ d?: Decision; andYes?: boolean }): Promise<void> => {
    if (talk.isHushed(turn)) {
      turn.spoken = true
      return talk.listenOn(true)
    }
    talk.tap = { before: { ...stands, text, at: talk.now(), step: turn.step }, agents, ...(stands.asks !== undefined && { table: stands.asks }), ...(d && { was: asItStood(d) }), ...(andYes && { andYes: true }) }
    const was = talk.before
    await talk.finish(turn, said, { heardBySession: true, ends: true })
    // Before them is all of what they would tap for, however little of it was said.
    if (talk.before && talk.before !== was) talk.before = { ...stands, text, at: talk.before.at, step: talk.before.step }
  }
  const toTap = (said: string, andYes = false): string => `${said} ${(andYes ? SAID.tapAndSay : SAID.tap)[talk.tongue]}`
  /** What never arrived goes again at their tap too: that question is before them, and was no more than asked. */
  const askTapAgain = (turn: Answering, andYes: boolean): Promise<void> => {
    const text = questionsIn(turn.before)
    return forTap(turn, text, turn.stands, toTap(text, andYes), { agents: [...new Set((turn.stands.again ?? []).map(({ agent }) => agent))], andYes })
  }
  /** What was read back last is read back once more, behind [first], where it still waits for their tap. */
  const askForTapAgain = async (turn: Answering, first: string): Promise<boolean> => {
    const tap = talk.tap, d = tap?.table === undefined ? undefined : talk.decisions.get(tap.table), last = talk.recent()
    // While it is quiet that may not be said aloud, and a tap would send what nobody heard.
    if (!tap || !last || talk.isQuiet() || last.text !== tap.before.text || (tap.from !== undefined && talk.now() - tap.from > TAP_MS) || (tap.was !== undefined && !(d && isOpen(d) && asItStood(d) === tap.was))) return false
    const { text } = tap.before
    await forTap(turn, text, standsOf(tap.before), `${first} ${toTap([text, tap.before.second?.comes].filter(Boolean).join(' '), tap.andYes)}`, { agents: tap.agents, ...(tap.was !== undefined && { d }), andYes: tap.andYes })
    return true
  }
  /** A bare yes to what Chief had asked last, with nothing else waiting: that was heard seconds ago, and is not said once more. */
  const isJustAsked = (turn: Answering, d: Decision, option: number | undefined): boolean => {
    const asked = sentences(questionsIn(d.spoken)).at(-1)
    return asked !== undefined && !isIdea(d) && option !== undefined && option === d.yes && turn.put === undefined && isBareYes(turn.whole ?? turn.heard) && turn.asked?.id === d.id && plain(turn.before).endsWith(plain(asked)) && talk.decisions.open().length === 1
  }
  /** What was read back for their tap has got none, or no yes in time behind it. */
  const stillWaits = (turn: Answering, agents: string[], d?: Decision): Promise<void> => {
    if (turn.isTapped || turn.isTapLate) return talk.finish(turn, notSentTo(namesSaid(agents.map(talk.nameOf), talk.tongue), talk.tongue), { ...(d && { asks: d.id }), heardBySession: true })
    turn.spoken = true
    turn.code.push('it was read back to them just now: it waits, and nothing is said')
    return talk.listenOn(true)
  }
  /** What cannot be taken back, read back whole with whom it goes to. Their yes to that sends it. */
  const askSecond = (turn: Answering, { key: key_, agents, words: words_, decision, option: option_, to, andYes: andYes_ }: Second): Promise<void> => {
    // Their "Yes." was English, and what goes is not: one question is in one language, and that is the one of what goes.
    if (decision === undefined && wrongTongue(words_, 'en')) talk.tongue = 'vi'
    const d = decision === undefined ? undefined : talk.decisions.get(decision), who = namesSaid(agents.map(talk.nameOf), talk.tongue)
    const isPlace = turn.isPlace === true
    const ours = talk.reader.agents().map((agent) => agent.name), limit = d && isIdea(d) ? limitToIdea(words_, ours) : undefined, isVi = talk.tongue === 'vi'
    const idea = d && isIdea(d) ? ideaWith(d.order ?? '', limit) : undefined
    if (d && isIdea(d) && !idea) return sayNotIn(turn, d)
    const read = (heard: string, option?: number): string => wholeSaid(who, { ...(d && !isIdea(d) && { d }), ...(option !== undefined && { option }), heard: idea ? [idea.order.replace(/[.!…]+$/u, ''), idea.beside].filter(Boolean).join(', ') : heard }, talk.tongue)
    const quote = turn.stands.quote, text = quote && agents.length === 1 && agents[0] === quote.agent && words_ === yesWords(quote.words, talk.tongue) ? yesSaid(who, quote.words, talk.tongue) : read(words_, option_)
    // What goes is what was read back. An option says nothing of what stands beside it: "delete the ones from May" had gone as "Yes".
    const isMore = option_ !== undefined && (d && isIdea(d) ? limit !== undefined : read(isVi ? 'Có' : 'Yes', option_) !== text), option = isMore ? undefined : option_
    // "No, then let it wait" is read back as "wait with it, then let it wait": that goes, without its no.
    const said_ = isMore && !isYes(yesOrNoIn(words_) ?? '') && !hasAll(text, words_) && hasAll(text, afterYes(words_)) ? afterYes(words_) : words_
    const words = isMore && limit !== undefined ? `${isVi ? 'Có' : 'Yes'}, ${limit}` : said_, key = isMore ? keyOf(agents, words, decision) : key_
    const whole = plain(text) === plain(turn.before) ? askWhole(turn, d) : undefined
    if (whole) return whole
    // A change to what cannot be taken back cannot either.
    const andYes = isPlace && (andYes_ ?? (turn.second?.andYes === true || lastingOf(text, ours) !== undefined))
    turn.code.push(!isPlace ? 'that cannot be taken back: the whole of it is read back first, and goes with their next yes' : andYes ? 'others are about, and that cannot be taken back: it goes at their tap and a yes' : 'others are about: it goes at their tap, and at no word')
    if (text.length > MOST_WHOLE) return talk.finish(turn, SAID.tooLong[talk.tongue], { ...(d && { asks: d.id }), heardBySession: true })
    const stands: Stands = d && option !== undefined ? { put: { option, how: 'back', ...(to !== undefined && { to }) } } : agents.length === 1 || d ? { offer: { agent: (d && !isIdea(d) ? d.agent : undefined) ?? agents[0]!, words, ...(d && { decision: d.id }), ...(turn.isChiefs && { isChiefs: true as const }) } } : { crowd: { agents, message: words, words } }
    if (turn.currentFact && stands.offer) stands.offer.fact = turn.stands.offer?.fact
    // With a limit of theirs it may not be so.
    const comes = d?.comes && option === d.comes.option && !isMore && !wrongTongue(d.comes.said, talk.tongue) && text.length + d.comes.said.length < MOST_WHOLE ? d.comes.said : undefined
    const all: Stands = { ...stands, second: { key, agents, ...(comes && { comes }), ...(andYes && { andYes }), at: (decision !== undefined && turn.second?.key.startsWith(`${decision}|`) ? turn.second.at : undefined) ?? (decision === undefined || turn.table === decision ? turn.tableAt : turn.putAt?.(decision)) ?? turn.from }, ...((d ?? turn.asked) && { asks: (d ?? turn.asked)!.id }) }
    if (!isPlace) return talk.finish(turn, text, { ...all, heardBySession: true })
    // Tapped for already, and what came then was no plain yes to it in time: it waits on the list, and is not asked twice in a row.
    if (turn.second?.key === key) return stillWaits(turn, agents, d)
    return forTap(turn, text, all, !andYes && !comes && d && isJustAsked(turn, d, option) ? tapSaid(who, talk.tongue) : toTap(`${text}${comes ? ` ${comes}` : ''}`, andYes), { agents, d, andYes })
  }
  /** An idea with a limit of theirs: the whole order, and the limit in it. */
  const askLimited = (turn: Answering, d: Decision, limit: string, to?: string): Promise<void> => {
    const agents = [to ?? d.agent], words = `${talk.tongue === 'vi' ? 'Có' : 'Yes'}, ${limit}`
    return askSecond(turn, { key: keyOf(agents, words, d.id), agents, words, decision: d.id, ...(to !== undefined && { to }), ...(turn.isPlace && { andYes: true }) })
  }
  const askNeeded = (turn: Answering, d: Decision): Promise<void> => {
    const { before, put, isBack, stands } = turn
    const isJustSaid = put !== undefined || isBack === true || [stands.leaves, stands.later, stands.offer?.decision].includes(d.id) || plain(before).includes(plain(questionsIn(d.spoken) || d.spoken))
    return talk.finish(turn, needlessSaid(isJustSaid ? undefined : d.topic, talk.tongue), { leaves: d.id, asks: d.id, heardBySession: true })
  }
  /** What the order of an idea holds beside what they heard, in its very words, and whether there is such. [to]: whom they gave the idea to. */
  const askUnheard = async (turn: Answering, d: Decision, to?: string): Promise<boolean> => {
    const more = unsaidOfIdea(d, toldOf(d, turn))
    if (more === undefined) return false
    const limit = limitToIdea(turn.whole ?? turn.heard, talk.reader.agents().map(({ name }) => name))
    if (limit !== undefined) { await askLimited(turn, d, limit, to); return true }
    turn.code.push('its agent would be asked for more than they heard: that is said back first, and nothing is sent')
    if (more.length > 2 * BACK_LETTERS) await talk.finish(turn, SAID.moreToIt[talk.tongue], { asks: d.id, heardBySession: true })
    else await talk.finish(turn, backSaid(more, talk.tongue), { asks: d.id, heardBySession: true, put: { option: d.yes ?? 0, how: 'back', ...(to !== undefined && { to }) } })
    return true
  }
  /** An idea of Chief's own, and words that are no clear yes and no clear no to it. */
  const askIdea = async (turn: Answering, d: Decision): Promise<void> => {
    const read = isAsking(turn.heard) ? undefined : await turn.reading?.(d), [yes, no] = [d.yes ?? 0, d.no ?? 1]
    // It is not offered once more to who does not want it: the no is said back, and a yes to that leaves it.
    if (read !== undefined && isSame(read, no) && turn.put?.option !== no && !turn.spoken) return talk.finish(turn, backSaid(d.options[no]!, talk.tongue), { asks: d.id, heardBySession: true, put: { option: no, how: 'back' } })
    // The whole order is read back to who wants it, and not to who only asked something, or thought aloud.
    const isWanted = read !== undefined && isSame(read, yes)
    const { text, option, limit } = ideaBack(d, turn.whole ?? turn.heard, talk.tongue, turn.put)
    // What is asked back holds what they said beside their yes: "Do it, yes?" had lost it, and the next yes sent all.
    if (limit !== undefined) return askLimited(turn, d, limit, turn.put?.to)
    turn.code.push("it is an idea of Chief's own: what they may have meant is asked back, and nothing is sent")
    const more = !isWanted ? undefined : await talk.delivery.whole(turn, { decision: d.id, option: d.yes ?? 0, ...(turn.put?.to !== undefined && { to: turn.put.to }) })
    if (more) return askSecond(turn, more)
    await talk.finish(turn, text, { asks: d.id, heardBySession: true, ...(option !== undefined && { put: { option, how: 'back' } }) })
  }
  /** Asks them which. What the model meant, or the way of what they said, is said back; else all there is to choose from is put to
   *  them, and none of it put forward: of two the first one was, and it was the opposite (2026-12-29). */
  const askOptions = async (turn: Answering, d: Decision): Promise<void> => {
    if (isIdea(d)) return askIdea(turn, d)
    if (talk.lean.has(d.id)) return askNeeded(turn, d)
    if (turn.meant !== undefined) return sayBack(turn, d, { option: turn.meant, sure: false })
    // They said not to something, and the thing itself is not offered again: what they said is.
    if (saysNot(turn.heard) && !isYesOrNo(turn.heard)) return await askWhether(turn, d)
    const isTheirs = d.options.every((one) => tongueOf(one) === talk.tongue), all = d.options.map(bareOption).join()
    const both = !isTheirs ? undefined : d.options.length === 2 ? bothSaid(d.options, talk.tongue) : all.length <= 2 * BACK_LETTERS ? optionsSaid(d.options, talk.tongue) : undefined
    const text = both ?? (d.options.length === 2 && tongueOf(d.spoken) === talk.tongue ? undefined
      : await askShort(turn, d, 'Asking which, short and in their language', `Ask them which of these they want, as one question: ${d.options.map((option) => `"${option}"`).join(', ')}.`))
    talk.trace({ id: turn.step, code: turn.code })
    await talk.finish(turn, text ?? (questionsIn(d.spoken) || d.spoken), { asks: d.id, isBack: true })
  }

  /** An order for an agent that nothing was done with is said back in their own words, and goes with their yes. False: there is none, or that was just asked. */
  const askOwed = async (turn: Answering): Promise<boolean> => {
    const { heard } = turn, its = saidFor(heard, talk.reader.agents()), [only] = its?.agents ?? []
    if (!its || turn.mayBeCall || forbidden(heard) || stopsShort(heard) || breaksOff(heard) !== undefined || doubts(heard) || (its.agents.length === 1 && isTwice(turn, only!, its.message))) return false
    turn.code.push('nothing was done with an order of theirs: it is said back in their own words, and nothing is sent')
    const { agents, message } = its
    await talk.finish(turn, agents.length === 1 ? tellSaid(talk.nameOf(only!), message, talk.tongue) : crowdSaid(agents.length, message, talk.tongue), { ...(agents.length === 1 ? { offer: { agent: only!, words: message } } : { crowd: { agents, message, words: heard } }), heardBySession: true })
    return true
  }

  /** What code says when the model may not: to one in doubt a fact and an offer to wait; to a question a fact and what they were
   *  asked again; else that with its options. */
  const notSent = (turn: Answering): string => {
    const words = turn.whole ?? turn.heard, last = talk.past.at(-1), hasGone = last?.sent?.some((one) => one.ok) && turn.since - Date.parse(last.t) < CHANGE_MS
    const isOne = turn.acting || isOrder(words) || wishesForWork(words) || order(words, talk.reader.agents()) !== undefined
    return hasGone && !isOne ? SAID.okay[talk.tongue] : notSentSaid(words, talk.tongue)
  }
  const inOwnWords = async (turn: Answering): Promise<void> => {
    const { asked, heard } = turn
    if (await askOwed(turn)) return
    if (!asked) {
      if (leavesAsIs(turn.whole ?? heard, false, questionsIn(turn.before))) return await talk.finish(turn, SAID.okay[talk.tongue], { heardBySession: true })
      const { text, offer } = isQuestion(heard) ? unseen(heard) : { text: notSent(turn), offer: undefined }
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

  return { isTwice, askUnread, putIn, isItsQuestion, offerOf, unseen, sayBack, askWhole, sayNotIn, askHeld, askEnding, askOptions, askUnheard, askSecond, askTapAgain, askForTapAgain, asItStood, stillWaits, askNeeded, askWhether, askOwed, inOwnWords, notSent }
}
