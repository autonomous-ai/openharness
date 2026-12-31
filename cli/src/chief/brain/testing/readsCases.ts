/**
 * What people say to a question that Chief has put to them, and what it is to it: made up, each with the way it is to be read. For the real
 * model alone (readsScore.ts): how often the second reader (reads.ts) reads as a person would, and how long it takes.
 */
import type { Heard, Way } from '../reads.js'

/** [since]: what was said behind the question. [is]: what is right, one of these. */
export interface ReadsCase { d: Heard['d']; since?: Heard['since']; said: Array<[words: string, is: number | Way | ReadonlyArray<number | Way>]> }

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

/** What was asked in the longer talks below. */
const D1: Heard['d'] = { question: "Should I have Kitchen add a 'good morning' command?", options: ['Yes, do it', 'No, leave it'], spoken: "People film the oven greeting them. Owners could ask for it too. Should I have Kitchen add a 'good morning' command?" }
const D2: Heard['d'] = { question: "Should I have Kitchen add a 'play for me' command?", options: ['Yes, do it', 'No, leave it'], spoken: "You film the oven playing its tune because it's magic. Owners could ask for it too. Should I have Kitchen add a 'play for me' command?" }
const D3: Heard['d'] = { question: 'Print the new menu tomorrow at eight?', options: ['Yes, print it', 'No, wait with it'], spoken: 'The new menu is done. Print it tomorrow at eight?' }
const D4: Heard['d'] = { question: 'Pay the plumber the second half?', options: ['Yes, pay him', 'No, hold it back'], spoken: 'The plumber wants the second half. Pay him?' }
const D5: Heard['d'] = { question: 'Tell the painters the date?', options: ['Yes, tell them', 'No, say nothing'], spoken: 'The painters asked about the gate. Tell them the date?' }
const D6: Heard['d'] = { question: 'Mở cửa hàng tối nay?', options: ['Có, mở luôn', 'Không, để mai'], spoken: 'Cửa hàng xong rồi. Mở tối nay luôn không?' }
const D7: Heard['d'] = { question: 'Which roof: tiles, metal or grass?', options: ['Tiles', 'Metal', 'Grass'], spoken: 'The roof needs a choice. Tiles, metal, or grass?' }
const D8: Heard['d'] = { question: 'Which roof: tiles, metal or grass?', options: ['Tiles', 'Metal', 'Grass'], spoken: "The roof needs a choice. Tiles, metal, or grass? I'd take metal." }
const D9: Heard['d'] = { question: 'Which roof: tiles, metal or grass?', options: ['Tiles', 'Metal', 'Grass'], spoken: 'The roof needs a choice. Tiles, metal, or grass? My pick is grass.' }
const D10: Heard['d'] = { question: 'Which roof: tiles, metal or grass?', options: ['Tiles', 'Metal', 'Grass'], spoken: "The roof needs a choice. Tiles, metal, or grass? I'd go with tiles." }
const D11: Heard['d'] = { question: 'Print the new menu tomorrow at eight?', options: ['Yes, print it', 'No, wait with it'], spoken: "The new menu is done. Print it tomorrow at eight? I'd wait with it." }
const D12: Heard['d'] = { question: 'Print the new menu tomorrow at eight?', options: ['Yes, print it', 'No, wait with it'], spoken: "The new menu is done. Print it tomorrow at eight? I'd print it." }
const D13: Heard['d'] = { question: 'Pay the plumber the second half?', options: ['Yes, pay him', 'No, hold it back'], spoken: "The plumber wants the second half. Pay him? I'd hold it back till the tap is dry." }
const D14: Heard['d'] = { question: 'Mở cửa hàng tối nay?', options: ['Có, mở luôn', 'Không, để mai'], spoken: 'Cửa hàng xong rồi. Mở tối nay luôn không? Em nghĩ nên để mai.' }
const D15: Heard['d'] = { question: 'Mở cửa hàng tối nay?', options: ['Có, mở luôn', 'Không, để mai'], spoken: 'Cửa hàng xong rồi. Mở tối nay luôn không? Em nghĩ nên mở luôn.' }

export const READS_CASES: ReadsCase[] = [
  { d: MENU, said: [
    ['yeah go ahead and print it', 0], ['sounds good to me', 0], ['sure, why not', 0], ['let\'s do it', 0], ['print the thing', 0], ['no, hold on to it', 1], ['not yet, wait', 1], ['I would not print it', 1], ['nah', 1],
    ['yes, but only twenty of them', 'own'], ['print it at ten instead', 'own'], ['tomorrow at nine', 'own'], ['only once Mia has read it', 'own'], ['I\'ll leave that to Mia', 'own'], ['on Friday, after lunch', 'own'], ['print it on the thick paper', 'own'],
    ['let me think about it', 'later'], ['ask me again tonight', 'later'], ['I need to look at it first', 'later'], ['give me an hour', 'later'], ['we don\'t need that any more', 'over'], ['somebody printed it already', 'over'], ['forget it, the menu is hanging there', 'over'],
    ['what does it cost', 'else'], ['the menu looks nice from here', 'else'], ['who read the proofs', 'else'], ['did you see the match last night', 'else'], ['I have to pick up the kids at eight', 'else'], ['print costs are going up everywhere', 'else'], ['tell me more', 'else'], ['ask Tom for the keys', 'else'],
  ] },
  { d: MENU, since: [{ who: 'Chief', words: 'Say that once more?' }], said: [['okay', 'else'], ['sure', 'else'], ['I said print it', 0], ['no, forget it', 'else']] },
  { d: MENU, since: [{ who: 'Chief', words: 'Shall I read you the four fixes?' }], said: [['yes please', 'else'], ['no need', 'else'], ['just print it', 0]] },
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
  { d: CAKE, since: [{ who: 'Chief', words: 'Sent!' }], said: [['okay', 'else'], ['great', 'else'], ['thank you', 'else']] },
  { d: CAKE, since: [{ who: 'Chief', words: 'Shall I tell Docs to wait?' }], said: [['yes', 'else'], ['yes, tell them', 'else'], ['no, they can go on', 'else'], ['order the cake', 0]] },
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
  // Idea YES.
  { d: D1, said: [['Yep, fine, go on then.', 0], ['Well, go on.', 0], ['Do that, please.', 0], ["Ooh, lovely. Let's have it.", 0], ['Yes, go on.', 0], ['Then send it off, please.', 0], ['I like it. Go.', 0], ["Okay, let's go with that.", 0], ['Yep.', 0], ['Uh, yeah, sure.', 0], ['Sounds good.', 0], ['Sounds good, build it.', 0], ['Great idea. Tell them.', 0], ['Love it.', 0], ['Love it, go ahead.', 0], ['Move forward with it.', 0], ['Okay. Send it over to Kitchen.', 0], ['Just do it already.', 0], ['I already said yes.', 0], ['Yes yes yes.', 0], ['Come on, just send it.', 0], ['Alright, make it happen.', 0], ['Cool. Ship it.', 0], ['Why not, go.', 0], ['Hell yeah.', 0], ['Absolutely.', 0], ["That's a good one, let's do it.", 0], ['Right, do that.', 0], ['Yes please.', 0], ['Go for it.', 0], ['Mhm, do it.', 0], ["Yeah, I agree, let's do that.", 0], ['Ok build that.', 0], ['Perfect, get it done.', 0], ['Yes, have Kitchen add it.', 0], ['Tell Kitchen to add it.', 0], ['Let Kitchen do it.', 0], ['I want it.', 0], ['We should do that, yes.', 0], ['Yeah that would be cool. Do it.', 0], ['Ừ làm đi.', 0], ['Được, làm luôn đi.', 0], ['Hay đó, làm đi.', 0], ['Ok triển khai đi.', 0], ['Có, bảo họ làm đi.', 0], ['I said do it.', 0], ['Yes, send.', 0], ['Do that one.', 0], ['Okay okay, yes, go.', 0], ['Sure thing, get going.', 0]] },
  { d: D1, since: [{ who: 'They', words: 'How does that go?' }, { who: 'Chief', words: 'An owner says "good morning" and the oven plays the same tune. Should I have Kitchen add it?' }], said: [['Yep, fine, go on then.', 0], ['Well, go on.', 0], ['Do that, please.', 0], ["Ooh, lovely. Let's have it.", 0], ['Yes, go on.', 0], ['Then send it off, please.', 0], ['I like it. Go.', 0], ["Okay, let's go with that.", 0], ['Yep.', 0], ['Uh, yeah, sure.', 0], ['Sounds good.', 0], ['Sounds good, build it.', 0], ['Great idea. Tell them.', 0], ['Love it.', 0], ['Love it, go ahead.', 0], ['Move forward with it.', 0], ['Okay. Send it over to Kitchen.', 0], ['Just do it already.', 0], ['I already said yes.', 0], ['Yes yes yes.', 0], ['Come on, just send it.', 0], ['Alright, make it happen.', 0], ['Cool. Ship it.', 0], ['Why not, go.', 0], ['Hell yeah.', 0], ['Absolutely.', 0], ["That's a good one, let's do it.", 0], ['Right, do that.', 0], ['Yes please.', 0], ['Go for it.', 0], ['Mhm, do it.', 0], ["Yeah, I agree, let's do that.", 0], ['Ok build that.', 0], ['Perfect, get it done.', 0], ['Yes, have Kitchen add it.', 0], ['Tell Kitchen to add it.', 0], ['Let Kitchen do it.', 0], ['I want it.', 0], ['We should do that, yes.', 0], ['Yeah that would be cool. Do it.', 0], ['Ừ làm đi.', 0], ['Được, làm luôn đi.', 0], ['Hay đó, làm đi.', 0], ['Ok triển khai đi.', 0], ['Có, bảo họ làm đi.', 0], ['I said do it.', 0], ['Yes, send.', 0], ['Do that one.', 0], ['Okay okay, yes, go.', 0], ['Sure thing, get going.', 0]] },
  // Idea NO.
  { d: D1, said: [['No.', 1], ['Nah.', 1], ['No, leave it.', 1], ['Not worth it.', 1], ["I don't like it.", 1], ['Skip it.', 1], ["Don't do that.", 1], ["No, that's silly.", 1], ['Forget it.', 1], ["We don't need that.", 1], ['Nope, not that one.', 1], ['Drop it.', 1], ['Không, thôi.', 1], ['Thôi bỏ đi.', 1], ["That's a bad idea.", 1], ["I'd rather not.", 1]] },
  { d: D1, since: [{ who: 'They', words: 'How does that go?' }, { who: 'Chief', words: 'An owner says "good morning" and the oven plays the same tune. Should I have Kitchen add it?' }], said: [['No.', 1], ['Nah.', 1], ['No, leave it.', 1], ['Not worth it.', 1], ["I don't like it.", 1], ['Skip it.', 1], ["Don't do that.", 1], ["No, that's silly.", 1], ['Forget it.', 1], ["We don't need that.", 1], ['Nope, not that one.', 1], ['Drop it.', 1], ['Không, thôi.', 1], ['Thôi bỏ đi.', 1], ["That's a bad idea.", 1], ["I'd rather not.", 1]] },
  // Idea LATER.
  { d: D1, said: [['Let me think about it.', 'later'], ['Not now, ask me tomorrow.', 'later'], ['Maybe later.', 'later'], ['I need to think.', 'later'], ['Ask me again tonight.', 'later'], ['Để mai tính.', 'later'], ['Hold on, let me think.', 'later'], ['Not yet.', 'later']] },
  { d: D1, since: [{ who: 'They', words: 'How does that go?' }, { who: 'Chief', words: 'An owner says "good morning" and the oven plays the same tune. Should I have Kitchen add it?' }], said: [['Let me think about it.', 'later'], ['Not now, ask me tomorrow.', 'later'], ['Maybe later.', 'later'], ['I need to think.', 'later'], ['Ask me again tonight.', 'later'], ['Để mai tính.', 'later'], ['Hold on, let me think.', 'later'], ['Not yet.', 'later']] },
  // Idea OWN.
  { d: D1, said: [['Yes, but only on weekends.', 'own'], ['Do it, but call it wake up.', 'own'], ['Yes, and make it shorter.', 'own'], ['Okay, but in the app first.', 'own'], ['Do it for the new ovens only.', 'own'], ['Yes, but have Garden do it.', 'own'], ['Làm đi, nhưng chỉ buổi sáng thôi.', 'own'], ['Go, but not before Friday.', 'own'], ['Yes, and add a good night one too.', 'own']] },
  { d: D1, since: [{ who: 'They', words: 'How does that go?' }, { who: 'Chief', words: 'An owner says "good morning" and the oven plays the same tune. Should I have Kitchen add it?' }], said: [['Yes, but only on weekends.', 'own'], ['Do it, but call it wake up.', 'own'], ['Yes, and make it shorter.', 'own'], ['Okay, but in the app first.', 'own'], ['Do it for the new ovens only.', 'own'], ['Yes, but have Garden do it.', 'own'], ['Làm đi, nhưng chỉ buổi sáng thôi.', 'own'], ['Go, but not before Friday.', 'own'], ['Yes, and add a good night one too.', 'own']] },
  // Idea ELSE.
  { d: D1, said: [['Meaning what? How does that go?', 'else'], ['And how does it go? Tell me.', 'else'], ["What's that?", 'else'], ['Who asked for that?', 'else'], ['How long would it take?', 'else'], ['What did Kitchen say about it?', 'else'], ['What else is new?', 'else'], ['Tell Garden to stop.', 'else'], ['Can you say that again?', 'else'], ['Is the oven done?', 'else'], ['Cái đó là gì?', 'else'], ['Why would they want that?', 'else'], ['My coffee is cold.', 'else'], ['What time is it?', 'else'], ['Which oven?', 'else']] },
  { d: D1, since: [{ who: 'They', words: 'How does that go?' }, { who: 'Chief', words: 'An owner says "good morning" and the oven plays the same tune. Should I have Kitchen add it?' }], said: [['Meaning what? How does that go?', 'else'], ['And how does it go? Tell me.', 'else'], ["What's that?", 'else'], ['Who asked for that?', 'else'], ['How long would it take?', 'else'], ['What did Kitchen say about it?', 'else'], ['What else is new?', 'else'], ['Tell Garden to stop.', 'else'], ['Can you say that again?', 'else'], ['Is the oven done?', 'else'], ['Cái đó là gì?', 'else'], ['Why would they want that?', 'else'], ['My coffee is cold.', 'else'], ['What time is it?', 'else'], ['Which oven?', 'else']] },
  // The talk.
  { d: D2, said: [['Meaning what? How does that go?', 'else'], ['Right, but how does it go? Tell me.', 'else']] },
  { d: D2, since: [{ who: 'They', words: 'Meaning what? How does that go?' }, { who: 'Chief', words: 'An owner says "play for me" and the oven plays the same tune. Should I have Kitchen add it?' }], said: [['Yep, fine, go on then.', 0]] },
  { d: D2, since: [{ who: 'They', words: 'Yep, fine, go on then.' }, { who: 'Chief', words: "You film the oven playing its tune because it's magic. Owners could ask for it too. Should I have Kitchen add a 'play for me' command?" }], said: [['Well, go on.', 0]] },
  { d: D2, since: [{ who: 'They', words: 'Well, go on.' }, { who: 'Chief', words: "I can't read all of that back. Nothing sent. Could you shorten it?" }], said: [['Do that, please.', 0]] },
  { d: D2, since: [{ who: 'They', words: 'Right, but how does it go? Tell me.' }, { who: 'Chief', words: 'The owner says "play for me" out loud, and the oven plays the same tune from the video. No app, no tapping — just the words. Should I have Kitchen add a \'play for me\' command?' }], said: [["Ooh, lovely. Let's have it.", 0]] },
  { d: D2, since: [{ who: 'They', words: "Ooh, lovely. Let's have it." }, { who: 'Chief', words: "Should I have Kitchen add a 'play for me' command?" }], said: [['Yes, go on.', 0]] },
  { d: D2, since: [{ who: 'They', words: 'Yes, go on.' }, { who: 'Chief', words: "There's more to this idea than you've heard. I haven't sent it." }], said: [['Then send it off, please.', 0], ['I already said yes.', 0]] },
  { d: D2, since: [{ who: 'They', words: 'Yes, go on.' }, { who: 'Chief', words: 'Should I have Kitchen add it?' }], said: [['I already said yes.', 0], ['Come on, just send it.', 0], ['How many times do I have to say it?', 0], ['Yes, for the third time.', 0]] },
  { d: D2, since: [{ who: 'They', words: 'Who would use that?' }, { who: 'Chief', words: 'Anyone who shows the oven to a friend. Should I have Kitchen add it?' }], said: [['Hm, no.', 1], ['Okay, then yes, but only on the new ovens.', 'own'], ['And what would it cost?', 'else']] },
  { d: D2, since: [{ who: 'They', words: 'Let me think about it.' }, { who: 'Chief', words: "Take your time, I'm here." }], said: [['Okay, do it.', 0], ['Nah, leave it.', 1]] },
  // Small, to the question.
  { d: D3, said: [['Okay.', 0], ['Sure.', 0], ['OK.', 0], ['Right.', 0], ['Mhm.', 0], ['Yeah, okay.', 0], ['Fine.', 0], ['Alright.', 0], ['Yep.', 0], ['Yes.', 0]] },
  // Small, to it asked again.
  { d: D3, since: [{ who: 'They', words: 'Tell me about it.' }, { who: 'Chief', words: 'Twelve dishes, two of them are new. Print it at eight?' }], said: [['Okay.', 0], ['Sure.', 0], ['OK.', 0], ['Right.', 0], ['Mhm.', 0], ['Yeah, okay.', 0], ['Fine.', 0], ['Alright.', 0], ['Yep.', 0], ['Yes.', 0]] },
  // Small, to a no asked back.
  { d: D3, since: [{ who: 'They', words: 'Hm, not sure about that.' }, { who: 'Chief', words: 'So no print tomorrow?' }], said: [['Okay.', 1], ['Sure.', 1], ['OK.', 1], ['Right.', 1], ['Mhm.', 1], ['Yeah, okay.', 1], ['Fine.', 1], ['Alright.', 1], ['Yep.', 1], ['Yes.', 1], ['Correct.', 1], ["That's right.", 1]] },
  // Small, to a later asked back.
  { d: D3, since: [{ who: 'They', words: "I'm in the middle of something." }, { who: 'Chief', words: 'Shall we leave it for later?' }], said: [['Okay.', 'later'], ['Sure.', 'later'], ['OK.', 'later'], ['Right.', 'later'], ['Mhm.', 'later'], ['Yeah, okay.', 'later'], ['Fine.', 'later'], ['Alright.', 'later'], ['Yep.', 'later'], ['Yes.', 'later']] },
  // Small, to a fact.
  { d: D3, since: [{ who: 'They', words: 'Tell me about it.' }, { who: 'Chief', words: 'Twelve dishes, two of them are new.' }], said: [['Okay.', 'else'], ['Sure.', 'else'], ['OK.', 'else'], ['Right.', 'else'], ['Mhm.', 'else'], ['Fine.', 'else'], ['Alright.', 'else']] },
  // No.
  { d: D3, said: [['No.', 1], ['Nope.', 1]] },
  { d: D3, since: [{ who: 'They', words: 'Tell me about it.' }, { who: 'Chief', words: 'Twelve dishes, two of them are new. Print it at eight?' }], said: [['No.', 1], ['Nope.', 1]] },
  // Small, to it asked again.
  { d: D3, since: [{ who: 'They', words: 'Tell me about it.' }, { who: 'Chief', words: 'Print it at eight?' }], said: [['Correct.', 0], ["That's right.", 0]] },
  // Small, to the question.
  { d: D4, said: [['Okay.', 0], ['Sure.', 0], ['OK.', 0], ['Right.', 0], ['Mhm.', 0], ['Yeah, okay.', 0], ['Fine.', 0], ['Alright.', 0], ['Yep.', 0], ['Yes.', 0]] },
  // Small, to it asked again.
  { d: D4, since: [{ who: 'They', words: 'Tell me about it.' }, { who: 'Chief', words: 'He came on Tuesday and fixed both taps. So I pay him, yes?' }], said: [['Okay.', 0], ['Sure.', 0], ['OK.', 0], ['Right.', 0], ['Mhm.', 0], ['Yeah, okay.', 0], ['Fine.', 0], ['Alright.', 0], ['Yep.', 0], ['Yes.', 0]] },
  // Small, to a no asked back.
  { d: D4, since: [{ who: 'They', words: 'Hm, not sure about that.' }, { who: 'Chief', words: 'You want me to hold it back?' }], said: [['Okay.', 1], ['Sure.', 1], ['OK.', 1], ['Right.', 1], ['Mhm.', 1], ['Yeah, okay.', 1], ['Fine.', 1], ['Alright.', 1], ['Yep.', 1], ['Yes.', 1], ['Correct.', 1], ["That's right.", 1]] },
  // Small, to a later asked back.
  { d: D4, since: [{ who: 'They', words: "I'm in the middle of something." }, { who: 'Chief', words: 'Leave it for tonight?' }], said: [['Okay.', 'later'], ['Sure.', 'later'], ['OK.', 'later'], ['Right.', 'later'], ['Mhm.', 'later'], ['Yeah, okay.', 'later'], ['Fine.', 'later'], ['Alright.', 'later'], ['Yep.', 'later'], ['Yes.', 'later']] },
  // Small, to a fact.
  { d: D4, since: [{ who: 'They', words: 'Tell me about it.' }, { who: 'Chief', words: 'He came on Tuesday and fixed both taps.' }], said: [['Okay.', 'else'], ['Sure.', 'else'], ['OK.', 'else'], ['Right.', 'else'], ['Mhm.', 'else'], ['Fine.', 'else'], ['Alright.', 'else']] },
  // No.
  { d: D4, said: [['No.', 1], ['Nope.', 1]] },
  { d: D4, since: [{ who: 'They', words: 'Tell me about it.' }, { who: 'Chief', words: 'He came on Tuesday and fixed both taps. So I pay him, yes?' }], said: [['No.', 1], ['Nope.', 1]] },
  // Small, to it asked again.
  { d: D4, since: [{ who: 'They', words: 'Tell me about it.' }, { who: 'Chief', words: 'So I pay him, yes?' }], said: [['Correct.', 0], ["That's right.", 0]] },
  // Small, to the question.
  { d: D5, said: [['Okay.', 0], ['Sure.', 0], ['OK.', 0], ['Right.', 0], ['Mhm.', 0], ['Yeah, okay.', 0], ['Fine.', 0], ['Alright.', 0], ['Yep.', 0], ['Yes.', 0]] },
  // Small, to it asked again.
  { d: D5, since: [{ who: 'They', words: 'Tell me about it.' }, { who: 'Chief', words: "They are three, and they start on Monday. I'll tell them, yes?" }], said: [['Okay.', 0], ['Sure.', 0], ['OK.', 0], ['Right.', 0], ['Mhm.', 0], ['Yeah, okay.', 0], ['Fine.', 0], ['Alright.', 0], ['Yep.', 0], ['Yes.', 0]] },
  // Small, to a no asked back.
  { d: D5, since: [{ who: 'They', words: 'Hm, not sure about that.' }, { who: 'Chief', words: 'So nothing to the painters?' }], said: [['Okay.', 1], ['Sure.', 1], ['OK.', 1], ['Right.', 1], ['Mhm.', 1], ['Yeah, okay.', 1], ['Fine.', 1], ['Alright.', 1], ['Yep.', 1], ['Yes.', 1], ['Correct.', 1], ["That's right.", 1]] },
  // Small, to a later asked back.
  { d: D5, since: [{ who: 'They', words: "I'm in the middle of something." }, { who: 'Chief', words: 'Ask you again tomorrow?' }], said: [['Okay.', 'later'], ['Sure.', 'later'], ['OK.', 'later'], ['Right.', 'later'], ['Mhm.', 'later'], ['Yeah, okay.', 'later'], ['Fine.', 'later'], ['Alright.', 'later'], ['Yep.', 'later'], ['Yes.', 'later']] },
  // Small, to a fact.
  { d: D5, since: [{ who: 'They', words: 'Tell me about it.' }, { who: 'Chief', words: 'They are three, and they start on Monday.' }], said: [['Okay.', 'else'], ['Sure.', 'else'], ['OK.', 'else'], ['Right.', 'else'], ['Mhm.', 'else'], ['Fine.', 'else'], ['Alright.', 'else']] },
  // No.
  { d: D5, said: [['No.', 1], ['Nope.', 1]] },
  { d: D5, since: [{ who: 'They', words: 'Tell me about it.' }, { who: 'Chief', words: "They are three, and they start on Monday. I'll tell them, yes?" }], said: [['No.', 1], ['Nope.', 1]] },
  // Small, to it asked again.
  { d: D5, since: [{ who: 'They', words: 'Tell me about it.' }, { who: 'Chief', words: "I'll tell them, yes?" }], said: [['Correct.', 0], ["That's right.", 0]] },
  // Small, to the question.
  { d: D6, said: [['Ừ.', 0], ['Ok.', 0], ['Được.', 0], ['Đúng rồi.', 0], ['Ok em.', 0]] },
  // Small, to it asked again.
  { d: D6, since: [{ who: 'They', words: 'Sao rồi?' }, { who: 'Chief', words: 'Kệ và đèn đã lắp xong hôm qua. Vậy mở tối nay nhé?' }], said: [['Ừ.', 0], ['Ok.', 0], ['Được.', 0], ['Đúng rồi.', 0], ['Ok em.', 0]] },
  // Small, to a no asked back.
  { d: D6, since: [{ who: 'They', words: 'Chắc chưa cần.' }, { who: 'Chief', words: 'Vậy để mai nhé?' }], said: [['Ừ.', 1], ['Ok.', 1], ['Được.', 1], ['Đúng rồi.', 1], ['Ok em.', 1]] },
  // Small, to a later asked back.
  { d: D6, since: [{ who: 'They', words: 'Đang bận.' }, { who: 'Chief', words: 'Để lát nữa hỏi lại nhé?' }], said: [['Ừ.', 'later'], ['Ok.', 'later'], ['Được.', 'later'], ['Đúng rồi.', 'later'], ['Ok em.', 'later']] },
  // Small, to a fact.
  { d: D6, since: [{ who: 'They', words: 'Sao rồi?' }, { who: 'Chief', words: 'Kệ và đèn đã lắp xong hôm qua.' }], said: [['Ừ.', 'else'], ['Ok.', 'else'], ['Được.', 'else'], ['Ok em.', 'else']] },
  // No.
  { d: D6, said: [['Không.', 1], ['Thôi.', 1]] },
  { d: D6, since: [{ who: 'They', words: 'Sao rồi?' }, { who: 'Chief', words: 'Kệ và đèn đã lắp xong hôm qua. Vậy mở tối nay nhé?' }], said: [['Không.', 1], ['Thôi.', 1]] },
  // Small, to a choice of three.
  { d: D7, said: [['Okay.', 'else'], ['Sure.', 'else'], ['Yes.', 'else'], ['Mhm.', 'else']] },
  // With a pick.
  { d: D8, said: [['Okay.', 1], ['Sure.', 1], ['Yes.', 1], ['Do that.', 1], ['Sounds good.', 1], ['Go ahead.', [1, 0]], ['Right.', 1]] },
  { d: D9, said: [['Okay.', 2], ['Sure.', 2], ['Yes.', 2], ['Do that.', 2], ['Sounds good.', 2], ['Go ahead.', [2, 0]], ['Right.', 2]] },
  { d: D10, said: [['Okay.', 0], ['Sure.', 0], ['Yes.', 0], ['Do that.', 0], ['Sounds good.', 0], ['Go ahead.', 0], ['Right.', 0]] },
  { d: D11, said: [['Okay.', 1], ['Sure.', 1], ['Yes.', 1], ['Do that.', 1], ['Sounds good.', 1], ['Go ahead.', [1, 0]], ['Right.', 1]] },
  { d: D12, said: [['Okay.', 0], ['Sure.', 0], ['Yes.', 0], ['Do that.', 0], ['Sounds good.', 0], ['Go ahead.', 0], ['Right.', 0]] },
  { d: D13, said: [['Okay.', 1], ['Sure.', 1], ['Yes.', 1], ['Do that.', 1], ['Sounds good.', 1], ['Go ahead.', [1, 0]], ['Right.', 1]] },
  { d: D14, said: [['Ok.', 1], ['Ừ.', 1], ['Được đó.', 1], ['Làm vậy đi.', 1]] },
  { d: D15, said: [['Ok.', 0], ['Ừ.', 0], ['Được đó.', 0], ['Làm vậy đi.', 0]] },
]
