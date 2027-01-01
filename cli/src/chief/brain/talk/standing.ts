/**
 * Their words to a question of Chief's own ("Shall I tell Docs: ...?", "Both, ...?") that code does not know. The second reader
 * (reads.ts) says what they are to just that question, before the model that talks is asked: that one made a new order of them, or spoke as if it
 * were done. Nothing goes to an agent from here. A yes has the same question put once more, unchanged, and their plain yes to that sends it.
 */
import { changesIt } from '../deliver.js'
import { isIdea } from '../check.js'
import { afterYes, isNo, isOrder, isYes, leavesAsIs, optionOf } from '../heard.js'
import { withoutOrders } from '../orderToOne.js'
import { isSame, mostly, type Way } from '../reads.js'
import { keepsPart, hasAll, isMore } from '../second.js'
import { asksHalf, halfHeard, questionsIn, SAID } from '../speech.js'
import type { Answering, Talking } from './talking.js'

export interface Standing {
  /** Answers their words by what they are to the question of Chief's own that stands. False: there is none, or they are nothing of the kind. */
  toStanding(turn: Answering): Promise<boolean>
  /** The second reader takes their words for the yes to what Chief had just read back, though they say it in part ("Right, just those two."). */
  saysYesTo(turn: Answering): Promise<boolean>
}

/** They ask, and wait for that. "Would you? That'd be lovely." and "tonight, when else" only sound like it, and what they are the second reader says. */
export const isAsking = (heard: string): boolean => /\?\s*$/u.test(heard)

/** "Send it, but leave the last line out.": the question as it stood has nothing of that, and a yes to it would forget it. */
const ADDS = /(?:^|[,.;–—] ?)(?:but|and|only|except|unless|nhưng|mà|với lại|trừ|chỉ|miễn)(?= )/iu

/** They broke off: "So the one from last…". What is written without those dots waits for its rest (stopsShort). */
const TRAILS = /(?:…|\.{3})\s*$/u
const breaksOff = (heard: string): boolean => TRAILS.test(heard) && afterYes(heard) === heard && !isYes(heard) && !isNo(heard) && !isOrder(heard)

export function openStanding(talk: Talking): Standing {
  const yesNo = (): string[] => (talk.tongue === 'vi' ? ['Có', 'Không'] : ['Yes', 'No'])
  const saysYesTo = async (turn: Answering): Promise<boolean> => {
    if (!talk.reads || turn.stands.isAgain || isAsking(turn.heard) || ADDS.test(turn.heard)) return false
    const read = await talk.reads({ d: { question: turn.before, options: yesNo(), spoken: turn.before }, since: [], heard: turn.whole ?? turn.heard }, turn.signal).catch(() => undefined)
    return read !== undefined && isSame(read, 0)
  }
  const toStanding = async (turn: Answering): Promise<boolean> => {
    const { stands, heard, before } = turn, { offer, crowd } = stands, question = questionsIn(before)
    const d = turn.asked
    // "Yes, ask Numbers.", to "Shall I ask Numbers?": a yes that says it over is a yes.
    const rest = afterYes(heard).replace(/[\s,]*(?:please|đi|nha|nhé)?[.!…\s]*$/iu, '')
    if ((offer || crowd) && rest !== '' && rest !== heard && afterYes(heard) !== heard && isYes(heard.slice(0, heard.length - afterYes(heard).length)) && hasAll(question, rest)) {
      const yes = talk.tongue === 'vi' ? 'ừ' : 'yes'
      turn.whole ??= heard
      turn.code.push('their yes says over what Chief had asked, and nothing more')
      Object.assign(turn, { heard: yes }, talk.looksLike(yes, d, undefined))
      return await talk.byCode(turn)
    }
    // To an agent's own question "wait for the euros" is what it is told.
    // "I want to keep the soups.", to "Delete the old dishes?": not all of it, and they are asked with the soups in it.
    const all = turn.whole ?? heard, isPart = d !== undefined && keepsPart(withoutOrders(all, talk.reader.agents(), d), `${question} ${d.question} ${d.options.join(' ')}`)
    if (!isPart && leavesAsIs(all, !question || (d !== undefined && !offer && !crowd), question) && !turn.forRoom && !turn.isWhose && !(d && optionOf(d.options, heard) !== undefined)) {
      turn.code.push('they want all left as it is: nothing goes, and it is not asked again')
      await talk.finish(turn, SAID.okay[talk.tongue], { ...(d && { left: d.id }) })
      return true
    }
    // Nobody can tell what they were about to say, and what stood before it is no longer what their next yes is to.
    if (breaksOff(heard) && (offer || crowd || stands.second || d || asksHalf(before)) && !turn.forRoom && !turn.isWhose) {
      const isAsked = asksHalf(before)
      turn.code.push(isAsked ? 'they broke off once more: it is let be, and nothing goes' : 'they broke off: they are asked for all of it, and no yes sends anything')
      if (isAsked) turn.wantsNone = true
      await talk.finish(turn, isAsked ? '' : halfHeard(heard.replace(TRAILS, ''), talk.tongue), { ...(d && !isIdea(d) && { asks: d.id }) })
      return true
    }
    // Once: to the same words again it would be the same question for ever.
    if (!(offer || crowd) || stands.isAgain || !question || !talk.reads || turn.forRoom || turn.isWhose || isAsking(heard)) return false
    const options = yesNo()
    const read = await talk.reads({ d: { question: before, options, spoken: before }, since: [], heard }, turn.signal).catch(() => undefined)
    if (!read || turn.signal.aborted || turn.spoken) return false
    const is: number | Way = mostly(read)
    if (typeof is === 'number' ? !isSame(read, is) : read.ways[is] < 0.5) return false
    if (is === 0 && ADDS.test(heard)) return false
    turn.code.push(`a second reader takes their words for ${typeof is === 'number' ? `"${options[is]}"` : is}, to what Chief had asked: nothing is sent by that`)
    // "Yes, twice as big.": the reader was late the first time, and they were asked for all of it again, one time in ten (2026-12-31). Read now, it goes as it does then.
    if (is === 'own' && !stands.second && !turn.readLate) {
      const how = await talk.delivery.settled(turn, crowd?.agents ?? [offer!.agent], { question: before, options })
      if (turn.signal.aborted) return true
      // They think aloud: the talk goes on.
      if (how === 'open') return false
      if (how === 'send') {
        Object.assign(turn, { readLate: read, toldNow: how })
        if (await talk.byCode(turn)) return true
      }
    }
    if (is === 1) {
      turn.whole ??= heard
      const no = talk.tongue === 'vi' ? 'không' : 'no'
      Object.assign(turn, { heard: no }, talk.looksLike(no, turn.asked, undefined))
      return await talk.byCode(turn)
    }
    if (is === 'later') await talk.finish(turn, SAID.okay[talk.tongue], { heardBySession: true })
    else if (is === 0) {
      // Where their yes to it would only get the whole of it read back, that comes now.
      const whole = stands.second || offer?.decision ? undefined : await talk.delivery.whole(turn, crowd ? { agents: crowd.agents, words: crowd.message } : { agents: [offer!.agent], words: offer!.words })
      if (whole) await talk.askSecond(turn, whole)
      else await talk.finish(turn, question, { ...stands, isAgain: true })
    } else if (is === 'own' && isMore(heard) && !changesIt(heard, before)) await talk.finish(turn, SAID.notIn[talk.tongue], { heardBySession: true })
    else return false
    return true
  }
  return { toStanding, saysYesTo }
}
