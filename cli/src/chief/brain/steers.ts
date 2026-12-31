import { wantsNone } from './change.js'
import { isYesOrNo, plain, saysBye, shortOf, wantsQuiet } from './heard.js'
import { asksOfItself } from './opening.js'

/** What steers a talk with Chief: one word, a stop, a goodbye, a yes, "say that again", "can you hear me?" It is heard from however far, as they who say it may be close and
 *  speak softly: a word that short has no speech in it by the sound at half of their voice. */
export const steers = (heard: string): boolean => plain(heard).split(' ').length < 2 || wantsNone(heard) || shortOf(heard) !== undefined || saysBye(heard) || isYesOrNo(heard)
  || wantsQuiet(heard) || asksOfItself(heard) === 'hearsMe'
