/**
 * The one door out of a turn of theirs. In an open talk they hear something, or one of the reasons here allows silence, and it is written. What answers
 * them only says that it has nothing for them ([Silent]), and never ends the turn by itself: about thirty places had, and on 2026-12-31 four of twelve
 * sentences met silence, each for a reason of its own. The first that was dropped counted as somebody else in the room, and so the next were too.
 */

/** Nothing is said to these words. 'heard': they were for Chief, and want no word, as "hold on" does. 'room': they were taken for somebody else's.
 *  'nothing': all there was to say was taken out, or there was none. */
export interface Silent { as: 'heard' | 'room' | 'nothing'; why: string; /** What had begun in the same clip ends the talk. */ ends?: true }

/** What is known of a turn as it ends. */
export interface Ending {
  /** Something of an answer was said: a few words that only bridge the wait are none. */
  isAnswered: boolean
  silent?: Silent
  /** They went on: their next words are answered with these. */
  isCut: boolean
  /** The talk is over, or it is quiet, as they asked. */
  isOver: boolean
  /** It is on its way to an agent, or they heard that it went: what comes of it is told. */
  isUnderway: boolean
  /** Another Chief, Chief's own voice, or a call beside the Pro. */
  isNobody: boolean
  /** They stopped in the middle of it: the microphone is open for the rest. */
  isBegun: boolean
  /** They were said to Chief ([isToChief]), or somebody made sure that they are. */
  isTheirs: boolean
  /** They were told that the answer takes a moment, and have heard none. */
  isPromised: boolean
}

/** Why it may end without a word. Undefined: they are owed one. */
export function maySaySoLittle({ isAnswered, silent, isCut, isOver, isUnderway, isNobody, isBegun, isTheirs, isPromised }: Ending): string | undefined {
  if (isAnswered) return 'they were answered'
  if (isCut) return 'they went on'
  if (isOver) return 'the talk is over, or it is quiet'
  if (isUnderway) return 'what comes of it is told'
  if (isNobody) return 'nobody spoke to Chief'
  if (isPromised && silent?.as !== 'room') return undefined
  if (isBegun) return 'they stopped in the middle, and are listened to'
  if (silent?.as === 'heard') return 'they want no word'
  return silent?.as === 'room' && !isTheirs ? 'it was for somebody else in the room' : undefined
}

/** So long after Chief's last word what they say is to that. */
const BEHIND_MS = 10_000

/** Said right into a question of Chief's, or asked for behind its last word, with nobody else heard in this talk: it is for Chief, where the judge of the room is not
 *  sure that it is somebody else's. Two people who talk to each other hear nothing: what in their words is the room's tells, and where nothing does they are asked back once, and then the judge
 *  is heard again. */
export const isToChief = ({ hasAsked, asks, ago, hasOthers, isAskedBack }: { hasAsked: boolean; /** They ask for something, or give an order: what only tells something behind an answer wants no word. */ asks: boolean; /** Since Chief's last word. */ ago: number; /** Somebody else was heard in this talk, or the words themselves say so ("Pass me the scissors, will you?"), or they came from much farther away. */ hasOthers: boolean; isAskedBack: boolean }): boolean =>
  !hasOthers && !isAskedBack && (hasAsked || (asks && ago < BEHIND_MS))
