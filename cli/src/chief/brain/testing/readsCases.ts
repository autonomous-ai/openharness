/**
 * What people say to a question that Chief has put to them, and what it is to it: made up, each with the way it is to be read. For the real
 * model alone (readsScore.ts): how often the second reader (reads.ts) reads as a person would, and how long it takes.
 */
import type { Decision } from '../../types.js'
import type { Way } from '../reads.js'

export interface ReadsCase { d: Pick<Decision, 'question' | 'options' | 'spoken'>; /** What Chief said last, where that is something else. */ before?: string; said: Array<[words: string, is: number | Way]> }

const MENU = { question: 'Print the new menu tomorrow at eight?', options: ['Yes, print it', 'No, wait with it'], spoken: 'The new menu is done. Print it tomorrow at eight?' }
const DOOR = { question: 'Paint the back door blue or yellow?', options: ['Blue', 'Yellow'], spoken: 'The back door is bare. Blue, or yellow?' }
const TELL = { question: 'Tell the painters the date?', options: ['Yes, tell them', 'No, say nothing'], spoken: 'The painters asked about the gate. Tell them the date?' }
const LAMP = { question: 'Keep the old lamp or take the new one?', options: ['Keep the old one', 'Take the new one'], spoken: 'The porch is done but for the lamp. Keep the old one, or take the new one?' }
const MỞ = { question: 'Mở cửa hàng tối nay?', options: ['Có, mở luôn', 'Không, để mai'], spoken: 'Cửa hàng xong rồi. Mở tối nay luôn không?' }

export const READS_CASES: ReadsCase[] = [
  { d: MENU, said: [
    ['yeah go ahead and print it', 0], ['sounds good to me', 0], ['sure, why not', 0], ['let\'s do it', 0], ['print the thing', 0], ['no, hold on to it', 1], ['not yet, wait', 1], ['I would not print it', 1], ['nah', 1],
    ['yes, but only twenty of them', 'own'], ['print it at ten instead', 'own'], ['tomorrow at nine', 'own'], ['only once Mia has read it', 'own'], ['I\'ll leave that to Mia', 'own'], ['on Friday, after lunch', 'own'], ['print it on the thick paper', 'own'],
    ['let me think about it', 'later'], ['ask me again tonight', 'later'], ['I need to look at it first', 'later'], ['give me an hour', 'later'], ['we don\'t need that any more', 'over'], ['somebody printed it already', 'over'], ['forget it, the menu is hanging there', 'over'],
    ['what does it cost', 'else'], ['the menu looks nice from here', 'else'], ['who read the proofs', 'else'], ['did you see the match last night', 'else'], ['I have to pick up the kids at eight', 'else'], ['print costs are going up everywhere', 'else'], ['tell me more', 'else'], ['ask Tom for the keys', 'else'],
  ] },
  { d: MENU, before: 'Say that once more?', said: [['okay', 'chief'], ['sure', 'chief'], ['I said print it', 0], ['no, forget it', 'chief']] },
  { d: MENU, before: 'Shall I read you the four fixes?', said: [['yes please', 'chief'], ['no need', 'chief'], ['just print it', 0]] },
  { d: DOOR, said: [
    ['blue', 0], ['the blue one looks better', 0], ['go with yellow', 1], ['second one', 1], ['definitely not yellow', 0], ['whichever is cheaper', 'own'], ['green', 'own'], ['neither, leave it bare', 'own'], ['a darker blue', 'own'],
    ['both are nice', 'else'], ['the sky is so blue today', 'else'], ['which one is cheaper', 'else'], ['hmm, hard to say', 'later'], ['ask my wife', 'own'], ['let me ask my wife', 'later'],
  ] },
  { d: TELL, said: [
    ['yes, tell them', 0], ['they should know, yes', 0], ['say nothing for now', 1], ['tell me more', 'else'], ['tell me the date first', 'else'], ['what did they ask exactly', 'else'], ['tell them next week', 'own'], ['tell them it is Monday, not Sunday', 'own'], ['they know it already', 'over'],
  ] },
  { d: LAMP, said: [
    ['keep it', 0], ['the old one is fine', 0], ['I like the new one', 1], ['swap it', 1], ['throw both away', 'own'], ['keep the light on please', 'else'], ['the lamp in the kitchen is broken too', 'else'], ['is the new one brighter', 'else'],
  ] },
  { d: MỞ, said: [
    ['ừ mở đi', 0], ['được đó', 0], ['thôi để mai', 1], ['khoan đã', 1], ['mở nhưng chỉ tới chín giờ thôi', 'own'], ['để Mia quyết đi', 'own'], ['để anh nghĩ đã', 'later'], ['lát nữa hỏi lại', 'later'], ['mở rồi mà', 'over'], ['trưa nay ăn gì', 'else'], ['ai đang ở cửa hàng', 'else'],
  ] },
]
