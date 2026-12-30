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
const CAKE = { question: 'Order the cake for Saturday?', options: ['Yes, order it', 'No, not yet'], spoken: 'The cake shop closes at six. Order the cake for Saturday?' }
const BUS = { question: 'Send the new timetable to all drivers now?', options: ['Yes, send it', 'No, hold it'], spoken: 'The timetable is ready. Send it to all drivers now?' }
const ROOF = { question: 'Which roof: tiles, metal or grass?', options: ['Tiles', 'Metal', 'Grass'], spoken: 'The roof needs a choice. Tiles, metal, or grass?' }
const PAY = { question: 'Pay the plumber the second half?', options: ['Yes, pay him', 'No, hold it back'], spoken: 'The plumber wants the second half. Pay him?' }
const GIA = { question: 'Gửi báo giá cho khách hôm nay?', options: ['Có, gửi luôn', 'Không, chờ đã'], spoken: 'Báo giá xong rồi. Gửi cho khách hôm nay nhé?' }

export const READS_CASES: ReadsCase[] = [
  { d: MENU, said: [
    ['yeah go ahead and print it', 0], ['sounds good to me', 0], ['sure, why not', 0], ['let\'s do it', 0], ['print the thing', 0], ['no, hold on to it', 1], ['not yet, wait', 1], ['I would not print it', 1], ['nah', 1],
    ['yes, but only twenty of them', 'own'], ['print it at ten instead', 'own'], ['tomorrow at nine', 'own'], ['only once Mia has read it', 'own'], ['I\'ll leave that to Mia', 'own'], ['on Friday, after lunch', 'own'], ['print it on the thick paper', 'own'],
    ['let me think about it', 'later'], ['ask me again tonight', 'later'], ['I need to look at it first', 'later'], ['give me an hour', 'later'], ['we don\'t need that any more', 'over'], ['somebody printed it already', 'over'], ['forget it, the menu is hanging there', 'over'],
    ['what does it cost', 'else'], ['the menu looks nice from here', 'else'], ['who read the proofs', 'else'], ['did you see the match last night', 'else'], ['I have to pick up the kids at eight', 'else'], ['print costs are going up everywhere', 'else'], ['tell me more', 'else'], ['ask Tom for the keys', 'else'],
  ] },
  { d: MENU, before: 'Say that once more?', said: [['okay', 'else'], ['sure', 'else'], ['I said print it', 0], ['no, forget it', 'else']] },
  { d: MENU, before: 'Shall I read you the four fixes?', said: [['yes please', 'else'], ['no need', 'else'], ['just print it', 0]] },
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
  // Written after the text that the model is given (prompts/reads.md), and not to be answered by an example in it.
{ d: CAKE, said: [['yep do it', 0], ['order it', 0], ['go for it', 0], ["that's fine, order", 0], ['no, don\'t', 1], ['hold off', 1], ['not this one', 1],
    ['order two', 'own'], ['yes but without nuts', 'own'], ['order it for Sunday', 'own'], ['let Anna pick one', 'own'], ["that's Anna's call", 'own'], ['as long as it is under forty euros', 'own'], ['a smaller one', 'own'], ['only if they deliver', 'own'],
    ["I'll think about it", 'later'], ['remind me at five', 'later'], ['not sure yet', 'later'], ['can we talk about that later', 'later'], ['Anna got one already', 'over'], ['we cancelled the party', 'over'], ["it's taken care of", 'over'],
    ['is it chocolate', 'else'], ['who is coming', 'else'], ['I had cake yesterday', 'else'], ['how much is it', 'else'], ['tell me about the cake', 'else'], ['close the window please', 'else'], ['what time is it', 'else'], ['cake is bad for you', 'else'], ['what else is there', 'else']] },
  { d: BUS, said: [['send it', 0], ['yes go ahead', 0], ['please do', 0], ['hold it', 1], ["don't send it yet", 1], ['no wait', 1], ['keep it back', 1],
    ['send it to the night drivers only', 'own'], ['send it tonight', 'own'], ['send it but fix line nine first', 'own'], ['let Omar check it first', 'own'], ['Omar decides that', 'own'], ['first to ten of them, then the rest', 'own'],
    ["I'll tell you this evening", 'later'], ['let me see it first', 'later'], ['they have it already', 'over'], ['no longer needed, the old one stays', 'over'],
    ['which drivers', 'else'], ['send me the link', 'else'], ['the bus was late again today', 'else'], ['what changed in it', 'else'], ["tell me what's new in it", 'else'], ['send my regards to Omar', 'else']] },
  { d: ROOF, said: [['tiles please', 0], ['the second', 1], ['the green one', 2], ['the last one', 2], ['metal I guess', 1], ['solar panels', 'own'], ['tiles in front and metal behind', 'own'], ['whatever the neighbours have', 'own'], ['none of them', 'own'], ['the cheapest', 'own'],
    ['let me sleep on it', 'later'], ['too early to say', 'later'], ['how long does metal last', 'else'], ['the grass needs cutting', 'else'], ['what does Eva say', 'else'], ['it rained on the roof all night', 'else'], ['is metal loud', 'else']] },
  { d: PAY, said: [['pay him', 0], ['yeah he did well', 0], ['sure, he earned it', 0], ['no, the tap still drips', 1], ['hold it back', 1], ['pay him half of it', 'own'], ['pay him on Friday', 'own'], ['only when the tap is fixed', 'own'], ['talk to Lena about it', 'own'],
    ['ask me tomorrow', 'later'], ["I'll check the tap first", 'later'], ['I paid him this morning', 'over'], ['he has his money already', 'over'], ['how much is that', 'else'], ['the tap drips', 'else'], ['pay attention', 'else'], ['who called him', 'else'], ['is he still here', 'else'], ['tell me what he did', 'else']] },
  { d: GIA, said: [['gửi đi em', 0], ['ok gửi luôn', 0], ['được, gửi nhé', 0], ['đừng gửi vội', 1], ['không, chờ đã', 1], ['khoan gửi', 1], ['gửi nhưng bớt năm phần trăm', 'own'], ['chiều mai gửi', 'own'], ['để chị Lan xem trước', 'own'], ['hỏi chị Lan đi', 'own'], ['gửi cho khách cũ thôi', 'own'],
    ['để anh xem lại', 'later'], ['tí nữa nói', 'later'], ['anh chưa biết', 'later'], ['gửi rồi', 'over'], ['khách hủy rồi, khỏi gửi', 'over'], ['báo giá bao nhiêu', 'else'], ['khách nào vậy', 'else'], ['trời nóng quá', 'else'], ['gửi cho anh số của Lan', 'else'], ['kể thêm đi', 'else']] },
  { d: CAKE, before: 'Sent!', said: [['okay', 'else'], ['great', 'else'], ['thank you', 'else']] },
  { d: CAKE, before: 'Shall I tell Docs to wait?', said: [['yes', 'else'], ['yes, tell them', 'else'], ['no, they can go on', 'else'], ['order the cake', 0]] },
  // The thing named first, or why: and what only tells something stays none of the ways.
  { d: MENU, said: [['For the menu, go ahead.', 0], ['About the menu, not yet.', 1], ['The cook is still ill, so no.', 1], ['Mia has seen it, so print it.', 0], ['It has a typo on page two, so wait.', 1], ['The cook is ill.', 'else']] },
  { d: DOOR, said: [['For the back door, blue.', 0], ['The gate is yellow already, so blue.', 0], ['As for the door, make it yellow.', 1]] },
  { d: TELL, said: [['On the painters, tell them.', 0], ['They would only come early, so say nothing.', 1]] },
  { d: LAMP, said: [['For the porch, the new lamp.', 1], ['The old one still works, so keep it.', 0], ['The old one was from my mother.', 'else']] },
  { d: CAKE, said: [['For Saturday, order it.', 0], ['The shop closes at six, so order it.', 0], ['Anna loves cake.', 'else']] },
  { d: BUS, said: [['The timetable can go.', 0], ['With the strike on, hold it.', 1], ['There is a strike on Friday.', 'else']] },
  { d: ROOF, said: [['For the roof, metal.', 1], ['The neighbours have grass, so tiles.', 0]] },
  { d: PAY, said: [['He did a good job, pay him.', 0], ['The tap still drips, so hold it back.', 1], ['The tap still drips.', 'else']] },
  { d: GIA, said: [['Báo giá thì gửi luôn đi.', 0], ['Khách chưa chốt, nên chờ đã.', 1]] },
  { d: MỞ, said: [['Cửa hàng thì mở đi.', 0], ['Trời mưa to, nên để mai.', 1], ['Trời đang mưa to.', 'else']] },
]
