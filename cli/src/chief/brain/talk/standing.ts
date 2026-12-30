/**
 * Their words to a question of Chief's own ("Shall I tell Docs: ...?", "Both, ...?") that code does not know. The second reader
 * (reads.ts) says what they are to just that question, before the model that talks is asked: that one made a new order of them, or spoke as if it
 * were done. Nothing goes to an agent from here. A yes has the same question put once more, unchanged, and their plain yes to that sends it.
 */
import { isSame, mostly, type Way } from '../reads.js'
import { isMore } from '../second.js'
import { questionsIn, SAID } from '../speech.js'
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

export function openStanding(talk: Talking): Standing {
  const yesNo = (): string[] => (talk.tongue === 'vi' ? ['Có', 'Không'] : ['Yes', 'No'])
  const saysYesTo = async (turn: Answering): Promise<boolean> => {
    if (!talk.reads || turn.stands.isAgain || isAsking(turn.heard) || ADDS.test(turn.heard)) return false
    const read = await talk.reads({ d: { question: turn.before, options: yesNo(), spoken: turn.before }, before: '', heard: turn.whole ?? turn.heard }, turn.signal).catch(() => undefined)
    return read !== undefined && isSame(read, 0)
  }
  const toStanding = async (turn: Answering): Promise<boolean> => {
    const { stands, heard, before } = turn, { offer, crowd } = stands, question = questionsIn(before)
    // Once: to the same words again it would be the same question for ever.
    if (!(offer || crowd) || stands.isAgain || !question || !talk.reads || turn.forRoom || turn.isWhose || isAsking(heard)) return false
    const options = yesNo()
    const read = await talk.reads({ d: { question: before, options, spoken: before }, before: '', heard }, turn.signal).catch(() => undefined)
    if (!read || turn.signal.aborted || turn.spoken) return false
    const is: number | Way = mostly(read)
    if (typeof is === 'number' ? !isSame(read, is) : read.ways[is] < 0.5) return false
    if (is === 0 && ADDS.test(heard)) return false
    turn.code.push(`a second reader takes their words for ${typeof is === 'number' ? `"${options[is]}"` : is}, to what Chief had asked: nothing is sent by that`)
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
    } else if (is === 'own' && isMore(heard)) await talk.finish(turn, SAID.notIn[talk.tongue], { heardBySession: true })
    else return false
    return true
  }
  return { toStanding, saysYesTo }
}
