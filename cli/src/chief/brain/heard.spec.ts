import { describe, expect, it } from 'vitest'
import type { Decision } from '../types.js'
import { choiceOf } from './choice.js'
import { bareWords } from './lead.js'
import { against, isOtherPart, agrees, answersIt, askedBehindYes, asksAFact, asksWhyNot, asksAgain, asksAPerson, asksBackground, asksByNo, asksDecided, asksMore, asksOfIt, asksOptions, asksPicture, asksSent, asksStatus, asksStuck, asksTold, asksWhatEach, asksView, asksWhatFor, beforeDoubt, buildersWords, chooses, chosenOf, doubts, echoes, forbidden, isAbout, isAnswer, isHum, isNoise, isOrder, isOwnAnswer, isQuestion, isTold, isYesOrNo, leavesIt, letsItBe, misheard, onlyAnswers, optionOf, ordersIt, passesOn, readsAsAnswer, saysBye, saysWhat, shortOf, stopsShort, takenBack, theirWords, tongueOf, type Put, understood, lastTongues, type Tongue, viewOf, wantsAnswer, wantsForMe, within, wrongTongue, asksOpenly, isLimitAlone, takesUp } from './heard.js'

const beta = { options: ['Yes', 'Keep it closed'], spoken: 'The beta is ready. Open it to everyone tonight?' }
/** The option code is sure of, or undefined. */
const sure = (d: Parameters<typeof understood>[0], words: string, put?: Put): number | undefined => { const one = understood(d, words, put); return typeof one === 'object' && one.sure ? one.option : undefined }
const all = (test: (text: string) => boolean, yes: string[], no: string[]): void => {
  for (const text of yes) expect(test(text), text).toBe(true)
  for (const text of no) expect(test(text), text).toBe(false)
}

it('tells the language of an answer of a few words, and a name in it says nothing', () => {
  for (const one of ['Yes, send it', 'Keep it', 'No, wait until Monday', 'Leave them all']) expect([isOtherPart(one, 'vi'), isOtherPart(one, 'en')], one).toEqual([true, false])
  for (const one of ['Có, sơn lại', 'Giữ nguyên', 'Không, đợi đến thứ Hai']) expect([isOtherPart(one, 'vi'), isOtherPart(one, 'en')], one).toEqual([false, true])
  for (const one of ['Night Owl', 'Blue']) expect([isOtherPart(one, 'vi'), isOtherPart(one, 'en')], one).toEqual([false, false])
  expect(isOtherPart('Keep Hương', 'en')).toBe(false)
})
describe('of two, in the fewest words', () => {
  it.each([['Keep them after all.', 0], ['Give them away instead.', 1], ['Give them away after all.', 1], ['Keep them instead, please.', 0], ['Tell them to keep them after all.', 0], ['Actually, give the old ones away after all.', 1], ['Actually, give them away.', 1]] as const)('"%s" is that option', (words, option) => {
    expect(understood({ options: ['Keep them', 'Give them away'], spoken: 'Should the old books be kept or given away?' }, words)).toEqual({ option, sure: true })
  })
  it.each(['Tell them to keep the red ones after all.', 'Actually, give the old ones away tomorrow.', 'Tell them not to keep them after all.', 'Do not give the old ones away after all.'])('"%s" is not that option, for sure', (words) => {
    const its = understood({ options: ['Keep them', 'Give them away'], spoken: 'Should the old books be kept or given away?' }, words)
    expect(typeof its === 'object' && its.sure).toBe(false)
  })
  const beds = { options: ['In the shady bed', 'Sunny at the gate'], spoken: 'Should the ferns go in the shady bed or in the sunny one at the gate?' }
  const views = { advice: { ...beds, advice: { option: 0, said: "I'd go with shady." } }, view: beds }, put = { view: { option: 0, how: 'view' as const }, advice: undefined }
  describe.each(['advice', 'view'] as const)('Chief had named the first (%s)', (as) => {
    it.each(['The other one.', 'Not that, the other.', 'Not that one, the other one.', 'I meant the other one.', "Let's go with the other one.", 'I like the other one better.', 'Actually, the other one.', 'Not that one.', 'Cái kia đi.', 'Không phải cái đó, cái kia.', 'Cái còn lại nha.'])('"%s" is the second', (words) => {
      expect(understood(views[as], words, put[as])).toMatchObject({ option: 1, how: 'other' })
    })
    it.each(['That one.', 'Yes, that one.', 'Cái đó đi.', 'The first one.'])('"%s" is the first', (words) => { expect(understood(views[as], words, put[as])).toMatchObject({ option: 0, sure: true }) })
  })
  it.each([['The first.', 0], ['Go with the first one.', 0], ['The former.', 0], ['The second one, please.', 1], ["I'd take the second one.", 1], ['The last one.', 1], ['The latter.', 1], ['Cái đầu tiên.', 0], ['Cái thứ hai nha.', 1], ['Cái sau.', 1]] as const)('"%s" goes by the order they were said in', (words, option) => {
    expect(understood(beds, words)).toEqual({ option, sure: true })
    expect(understood({ ...beds, options: [...beds.options].reverse() }, words)).toEqual({ option: 1 - option, sure: true })
  })
  it('names none where Chief had named none, or where one was not said', () => {
    for (const words of ['The other one.', 'That one.', 'Not that one.']) expect(understood(beds, words), words).toBeUndefined()
    expect(understood({ ...beds, spoken: 'Where should the ferns go?' }, 'The second one.')).toBeUndefined()
  })
  it('and asks nothing of them where they ask', () => { for (const words of ['What about the other one?', 'Why not the other one?', 'And the second one?']) expect(understood(beds, words, put.view), words).toBeUndefined() })
})

describe('the language', () => {
  it('is that of what was just said, and goes on when the words are of both', () => {
    expect([tongueOf('mở bản beta đi'), tongueOf("who's stuck?", 'vi'), tongueOf('OK', 'vi'), tongueOf('ok'), tongueOf('uh', 'vi'), tongueOf('yes', 'vi')]).toEqual(['vi', 'en', 'vi', 'en', 'vi', 'en'])
  })
  it.each([
    'lam tiep phan bang gia di', 'cai nay sua lai cho minh nha', 'Trang gia xong chua?', 'khong can dau, de mai lam', 'Ban kiem tra lai file nay giup minh voi', 'nen de mau xanh hay mau vang?',
    'gui cho khach truoc 5 gio duoc khong', 'Site bi loi roi, sua gap di', 'ok lam di', 'Khong.', 'tao thu muc moi ten la photos roi copy het vao', 'thoi bo cai do di',
  ])('Vietnamese written without its marks is Vietnamese: %s', (words) => {
    expect([tongueOf(words), tongueOf(words, 'vi'), wrongTongue(words, 'en') || words.split(' ').length < 2]).toEqual(['vi', 'vi', true])
  })
  it.each([
    'yeah, in ten minutes', 'ten to nine', 'in ten', 'mind the gap', 'Can you ban him from the site?', 'The ban on the van is a no.', 'Go to the bay and hang the sign.', 'Do you want it to go in the den?', 'Hang on, can the man do it?', 'Our ROI is up, so go on.', 'Minh and Lan are in Da Nang.',
    'Tell Minh the page is done.', 'Tell Khong to go on.', 'Nha Trang, then Hoi An.', 'La la la.', 'Hai, how are you?', 'So the cho file is in lib/di.ts', 'Long tong and thin pan, or a hot bun?', 'Go on.', 'Yes.', 'Chua is a place in the list.',
  ])('English is not taken for it: %s', (words) => {
    expect([tongueOf(words), tongueOf(words, 'vi'), wrongTongue(words, 'en')]).toEqual(['en', 'en', false])
  })
  it('what is to be said in Vietnamese has its marks', () => {
    expect(wrongTongue('Trang gia da xong roi nha.', 'vi')).toBe(true)
  })
  it('of an answer is told from its words, not from a name in it', () => {
    expect(wrongTongue('Đã dừng việc dọn dẹp đến mai.', 'en')).toBe(true)
    expect(wrongTongue('The page "Giới thiệu" is done and live.', 'en')).toBe(false)
    expect(wrongTongue('Site has finished the page.', 'vi')).toBe(true)
    expect(wrongTongue('Site xong trang giá rồi.', 'vi')).toBe(false)
    expect(wrongTongue('Site.', 'vi')).toBe(false)
    expect(wrongTongue('Site đang chạy.', 'en')).toBe(true)
    expect(wrongTongue('Đà Nẵng is next.', 'en')).toBe(true)
    expect(wrongTongue('Site xong.', 'vi')).toBe(false)
  })
})

it('a sound is no turn', () => all(isNoise, ['uh', 'Um...', 'hmm', 'Ờm', 'à', 'uh, um', 'Uh, uh.', 'Mm.'], ['uh huh', 'mm-hmm', 'yes', 'ừ', 'uh yes', 'no', 'uh-uh']))
it('a hum says yes or no with no word', () => all(isHum, ['Mhmm.', 'mhm', 'Mm-hmm', 'mm hm', 'M-hm', 'Uh-huh.', 'uh huh', 'Um-hmm', 'ừ', 'Ừm', 'ừa', 'Dạ', 'Ờ.', 'ờ', 'Uh-uh', 'Nuh-uh.'], ['hmm', 'mm', 'uh', 'yes', 'ừ làm đi', 'hum', 'ah', 'human']))

it('an echo is what was heard and nothing more, whoever it was about', () => {
  for (const [said, heard] of [['A ladder. No.', 'And a ladder. No.'], ['Your name is Peter.', 'My name is Peter.'], ['Someone tried to jump.', 'Someone tried to jumps.'], ['The blue teapot. Cut the lid, new lid.', 'the blue teapot. Cut the lid, new lid, the blue teapot.'], ['Cái thang. Không.', 'Cái thang, không']]) expect(echoes(said, heard), said).toBe(true)
  for (const [said, heard] of [['A ladder costs forty.', 'And a ladder. No.'], ['Okay.', 'okay, the ladder'], ['Got it.', 'the ladder'], ['Your name is Peter. Mine is Chief.', 'My name is Peter.'], ['The ladder at nine.', 'the ladder']]) expect(echoes(said, heard), said).toBe(false)
})

it('the latest answered words on this Pro come first, then the latest anywhere', () => {
  const said = (...all: string[]) => all.map((heard) => ({ heard, said: 'Sure.' }))
  const usualTongue = (lines: Array<{ heard: string; said: string; device?: string }>, otherwise: Tongue, device?: string) => {
    const last = lastTongues()
    lines.forEach((one, i) => last.remember({ ...one, t: String(i) }))
    return last.of(device, otherwise)
  }
  expect(usualTongue(said('how is Site', 'and Docs', 'open it', 'ừ cái đó để mai nhé'), 'en')).toBe('vi')
  expect(usualTongue(said('mọi thứ sao rồi', 'mở đi', 'okay', 'thanks'), 'vi')).toBe('en')
  const past = [{ ...said('How is Hạ doing?')[0]!, device: 'desk' }, { ...said('Mở đi')[0]!, device: 'other' }]
  expect(usualTongue(past, 'vi', 'desk')).toBe('en')
  expect(usualTongue(past, 'en', 'new')).toBe('vi')
  expect(usualTongue(said('Mở đi', 'What about Hương?'), 'vi')).toBe('en')
  // What Chief gave no answer to was not said to it; and words of both languages tell nothing.
  expect(usualTongue([...said('how is Site'), { heard: 'ừ', said: '' }, { heard: 'đúng rồi', said: '' }], 'vi')).toBe('en')
  expect([usualTongue(said('okay', 'Chief'), 'vi'), usualTongue([], 'vi'), usualTongue(said('how is Site', 'mở đi'), 'vi')]).toEqual(['vi', 'vi', 'vi'])
})

describe('words that a transcriber got wrong', () => {
  const label = ['Keep the label in', 'Drop the label']
  it('are the option they sound like, when each word of it is there', () => {
    for (const [words, option] of [['Trouble label on rock.', 1], ['Drug the label', 1], ['drop the labour', 1], ['Keeper label in', 0]] as const) expect(misheard(label, words), words).toBe(option)
    for (const words of ['drop the label', 'only play it in the evening', 'the label at half the volume', 'turn the label down', 'is the label too loud', 'Purple monkey dishwasher', 'wait until Monday']) expect(misheard(label, words), words).toBeUndefined()
    expect(misheard(['Hold the four and merge the rest', 'Merge all of them'], 'hold two of them')).toBeUndefined()
    // With a "not" before it they are none of it.
    for (const words of ["don't trop the label", 'do not drob the label', 'never drug the label']) expect(misheard(label, words), words).toBeUndefined()
  })
  it('are plain when they begin as an answer does, whatever limit comes with it', () => {
    for (const words of ['open it but not in Europe', 'mở đi nhưng đừng mở cho châu Âu', 'yes but only for the US', "don't, wait for the euros"]) expect(readsAsAnswer(words, ''), words).toBe('plain')
    for (const words of ['the launch moved to spring, so no', 'Dana is sick, so no', 'they are away until Monday, so yes', 'the van is full so that is a no', 'bên kia nghỉ rồi nên thôi']) expect(readsAsAnswer(words, ''), words).toBe('plain')
    for (const words of ['the van is full', 'is that so', 'I told them no', 'so no idea']) expect(readsAsAnswer(words, ''), words).toBeUndefined()
    expect(readsAsAnswer('the label of the neighbours', 'Drop the label?')).toBe('maybe')
  })
  it('read as no answer when they share nothing with the question and do not begin as one', () => {
    const about = 'Did you mean for the label to go? Keep the label in Drop the label The print shows short names'
    for (const words of ['only play it in the evening', 'wait until Monday', 'use the birds', 'nine euros', 'on Friday', 'chỉ buổi tối thôi', 'để mai', 'the label at half volume', "don't touch it"]) expect(readsAsAnswer(words, about), words).toBeDefined()
    for (const words of ['Purple monkey dishwasher', 'chuckle on the table', 'bầu trời xanh ngắt', '']) expect(readsAsAnswer(words, about), words).toBeUndefined()
  })
})

describe('a choice', () => {
  it('is known without a model when the words are exactly one', () => {
    expect(optionOf(['Yes', 'Keep it closed'], 'keep it closed.')).toBe(1)
    expect(optionOf(['Yes', 'Keep it closed'], 'yes but later')).toBeUndefined()
    expect(optionOf(['Bản xanh', 'Bản trắng'], 'bản xanh')).toBe(0)
    expect(optionOf(['Yes', 'yes'], 'yes')).toBeUndefined()
    expect(optionOf(['Yes', '…'], '…')).toBeUndefined()
  })
  it('is a plain yes or no only where one option begins so', () => {
    const open = { options: ['Yes, open it', 'No, keep it closed'], spoken: beta.spoken }
    for (const words of ['Yes.', 'Yeah let us do that one then.', "let's do it", 'yeah go ahead', 'uh huh', 'okay do it', 'ừ', 'được', 'Có, làm đi']) expect(sure(open, words), words).toBe(0)
    for (const words of ['No.', 'nope', "don't", 'chưa', 'không']) expect(sure(open, words), words).toBe(1)
    for (const words of ['yes but not Europe', 'is it ready', 'yes?', 'no idea', 'okay so what is it', 'maybe']) expect(understood(open, words), words).toBeUndefined()
    expect(sure({ options: ['Blue', 'White'], spoken: 'Blue or white?' }, 'yes')).toBeUndefined()
  })
  it('is "the second one" by the order they heard the options in', () => {
    expect(sure({ options: ['Blue', 'White'], spoken: 'Shall the logo be blue or white?' }, 'the second one')).toBe(1)
    expect(sure({ options: ['Blue', 'White'], spoken: 'Shall the logo be white or blue?' }, 'the second one')).toBe(0)
    expect(sure({ options: ['Bản xanh', 'Bản trắng'], spoken: 'Dùng bản xanh hay bản trắng?' }, 'cái đầu tiên')).toBe(0)
    expect(sure(beta, 'the second one')).toBeUndefined()
  })
  it('is in words that say yes, no, which, or name it, and in no others', () => {
    for (const words of ['yes', 'yes but only in the US', 'let us do it', 'open it to everyone', 'sure thing']) expect(chooses(beta, 0, words), words).toBe(true)
    for (const words of ['how many pages are there?', 'how many pages are there', 'well I think the', 'the beta page looks broken', 'hmm maybe', 'could you check the prices']) expect(chooses(beta, 0, words), words).toBe(false)
    expect(chooses(beta, 1, 'keep it shut, closed for now')).toBe(true)
    expect(chooses(beta, null, 'only for the US')).toBe(true)
    expect(chooses(beta, null, 'well I think the')).toBe(false)
  })
  it('is never the opposite of what they said', () => {
    expect(against('Yes, open it', 'no not yet')).toBe(true)
    expect(against('Yes, open it', 'no problem, open it')).toBe(false)
    expect(against('No', 'yes please')).toBe(true)
    expect(against('Có', 'không nhé')).toBe(true)
    expect(against('Yes', 'yes but not in Europe')).toBe(false)
  })
})

it('an answer begins as one or names an option', () => all((text) => isAnswer(beta, text), ['yes', 'okay', 'no, not yet', 'keep it closed for a week', 'go ahead and do it', 'không'],
  ['okay the site page looks broken', 'no idea', "I'm not sure", 'how many checks', 'the prices are wrong in euros']))

it('an order is one for an agent', () => all(isOrder, ['tell Docs to wait', 'okay ask Site for the numbers', 'can you tell docs to stop', 'have Site fix it', 'bảo Site dừng lại', 'nhắn cho Docs là chờ'],
  ['tell me about Site', 'let me think', "what's Site doing", 'get me the news', 'yes', 'nói cho tôi nghe', 'send us the bill']))

it('a question is one with its mark or without', () => all(isQuestion, ["what's going on", 'who is stuck', 'Is it done', 'do you know why', 'Site xong chưa', 'có gì mới không', 'open it?', 'bao nhiêu test đã qua',
  'cái này để làm gì vậy', 'cái này là gì vậy', 'nó chạy chưa vậy', 'xong chưa', 'xong chưa vậy', 'được không', 'cái đó có đắt không ạ', 'còn cái nào nữa'],
  ['open it', 'do it', 'do the second one', 'yes', 'không', 'keep it closed', 'chưa', 'mở đi', 'vẫn chưa', 'sao cũng được', 'ai cũng được', 'cái nào cũng được', 'không có gì', 'không sao đâu', 'tôi nghĩ là không', 'khi nào xong thì báo tôi',
  // What they say, put off, leave to somebody or want on a condition has the same words in it.
  'mở đi chứ sao', 'mở luôn chứ còn gì nữa', 'mở luôn đi chứ gì nữa', 'được chứ sao không', 'để hôm nào đó', 'hôm nào đó đi', 'để lúc nào khác', 'khi nào xong hãy mở', 'khi nào có người thì mở', 'bao giờ xong thì gửi', 'Mia quyết thế nào thì vậy', 'tuỳ Mia thế nào', 'sao thì sao', 'sao cũng ok',
  'tôi chưa', 'anh chưa', 'giờ thì chưa', 'hình như không', 'có gì đâu', 'có sao đâu', 'khỏi cần đâu', 'thôi khỏi đâu', 'không cần đâu em', 'có cần gì đâu', 'cần gì đâu', 'đừng làm đâu nhé']))
it('and one with such words in it stays one', () => all(isQuestion, ['khi nào xong', 'bao giờ thì xong', 'Docs chưa', 'gửi chưa', 'tối nay được không', 'cái gì đó?', 'Mia quyết thế nào', 'sao vậy', 'có sao không', 'mở lúc nào', 'chắc chưa', 'vậy thì làm gì'], ['mở lúc chín giờ']))

describe('what they ask for', () => {
  it('is Chief\'s own view only when they ask for one', () => all(asksView,
    ['what would you do', 'what would you say?', 'What do you say?', 'What do you think?', "what's your pick", 'which one would you choose', 'should we open it', 'any advice?', 'what do you recommend', 'theo em thì sao', 'em nghĩ sao', 'nên chọn cái nào', 'có nên mở không?', 'cho xin ý kiến'],
    ['yes', 'open it', "what's Site doing", 'What did you say?', 'what did you just say', 'what do you need from me', 'what do you know about the site', 'how many checks passed', 'mở đi', 'Site tới đâu rồi', 'tell Docs to wait']))
  it('is the whole picture when it is about no one', () => all(asksPicture,
    ["what's going on?", "what's new", 'how is it going', "so, how's everything going", 'catch me up', 'anything new?', 'give me an update', 'what did I miss', 'có gì mới không', 'tình hình sao rồi', 'mọi thứ thế nào rồi', 'chief ơi, có gì mới không'],
    ["what's going on with Docs", "what's new on the beta", 'how is the site going', 'yes', 'tình hình bản beta sao rồi', "who's stuck"]))
  it('is who cannot go on', () => all(asksStuck, ["who's stuck?", 'is anyone blocked', 'which agents are waiting', 'có ai bị kẹt không', 'anybody having trouble?'], ['is the deploy stuck', 'what is Site waiting for'.replace('what', 'why'), 'Docs is stuck',
    // What waits is on the list, and nobody's name says it.
    "What waits?", "What waits for me?", "What still waits?", "So what waits now?", "Which ones are waiting?", "What things are waiting?", "What decisions are waiting?", "Any decisions waiting?", "What is waiting for my answer?", "And what is waiting there?", "Which ones wait?", "Is anything waiting?", "Does anything wait for me?", "Việc nào đang chờ?", "Những việc nào còn chờ anh?", 'What else waits?']))
  it('and who waits is that too', () => all(asksStuck, ['who is waiting?', 'who waits for me?', 'which agent waits?', 'any agents waiting?', 'ai đang chờ?', 'agent nào đang đợi?'], []))
  it('is one of the few things that need no model, and only when that is all they said', () => {
    const kinds = { next: ['Next.', "Okay Chief, what's next?", 'Tiếp theo'], needs: ['what needs me?', 'what do you need from me', 'so what needs me now', 'có gì cần quyết không'], later: ['Later, please', 'để sau nhé'], again: ['say that again'], nothing: ['never mind'] }
    for (const [kind, texts] of Object.entries(kinds)) for (const text of texts) expect(shortOf(text), text).toBe(kind)
    for (const text of ['next week is fine', 'do the docs later', 'what needs me to pay', 'tiếp theo thì làm trang giá']) expect(shortOf(text), text).toBeUndefined()
  })
})

it('their words are found in what was heard, in their own spelling', () => {
  expect(theirWords('Yes, open it. Not Europe!', 'open it not europe')).toBe('open it. Not Europe')
  expect(theirWords('uh open it up tonight I guess', 'open it tonight')).toBe('uh open it up tonight I guess')
  expect(theirWords('Mở bản beta đi', 'mở bản beta')).toBe('Mở bản beta')
  expect(theirWords('yes', 'delete everything')).toBeUndefined()
  expect(theirWords('yes', '')).toBeUndefined()
})

it('a text says nothing new when every word and number of it was there', () => {
  expect(within('Use the picture.', 'tell docs to use the picture')).toBe(true)
  expect(within('Use the picture, delete the old releases and push to main.', 'tell docs to use the picture')).toBe(false)
  expect(within('Give it 45 minutes', 'give it more minutes')).toBe(false)
  expect(within('Dùng bản xanh', 'bảo Docs dùng bản xanh đi')).toBe(true)
})

describe('a yes, as code understands it', () => {
  const merge = { options: ['Hold the four and merge the rest', 'Merge all of them'], spoken: 'Four of them clash. Hold them, or merge all?' }
  const primer = { options: ['Approve as proposed: one-screen primer up front, depth at the back', 'Move the full concepts section to the front', 'Skip the primer'], spoken: 'ROS keeps theory at the back. Put a one-screen primer before the first command, or skip it?' }
  const assents = ['okay do that', 'yes', 'do that then', "let's go with that", 'go with your idea', 'as you say', 'agreed', 'làm vậy đi', 'ok làm thế đi', 'theo ý đó nhé', 'được đó', 'ừ làm đi']

  it('is to what Chief put forward last, its view or what it said back', () => {
    for (const words of assents) for (const how of ['view', 'back'] as const) expect(understood(merge, words, { option: 1, how }), words).toEqual({ option: 1, sure: true })
  })
  it('is the option that Think says a yes takes, or that begins so itself, when one thing was asked', () => {
    const label = { options: ['Keep the label in', 'Drop the label'], spoken: 'One correction: the label stays in. Did you mean for the label to go?' }
    // "Your idea" is one only where Chief has put one forward.
    const needsPut = ['go with your idea', 'as you say', 'theo ý đó nhé']
    for (const words of needsPut) expect(understood({ ...label, yes: 1, no: 0 }, words), words).toBeUndefined()
    for (const words of [...assents.filter((one) => !needsPut.includes(one)), 'Mhmm.', 'mm-hmm', 'Uh-huh', 'yup', 'ừ', 'ừm', 'ừa', 'dạ']) expect(understood({ ...label, yes: 1, no: 0 }, words), words).toEqual({ option: 1, sure: true })
    for (const words of ['no', 'nah', 'Uh-uh.', 'nuh-uh', 'không', 'dạ không']) expect(understood({ ...label, yes: 1, no: 0 }, words), words).toEqual({ option: 0, sure: true, not: true })
    const beta = { options: ['Yes, open it', 'Keep it closed'], spoken: 'Open it tonight?' }
    expect(understood(beta, 'mhm')).toEqual({ option: 0, sure: true })
    expect(understood(beta, 'nope')).toEqual({ option: 1, sure: true, not: true })
  })
  it('is to neither where an "or" was in the question, and none of them is put forward (the lead, 2026-12-29)', () => {
    for (const d of [{ ...merge, yes: 0, no: 1 }, merge, { options: ['Bản xanh', 'Bản trắng'], spoken: 'Logo xong rồi. Dùng bản xanh hay bản trắng?', yes: 0, no: 1 }]) {
      for (const words of ['yes', 'mhmm', 'ừ', 'agreed', 'okay do that', 'go ahead', 'làm vậy đi']) expect(understood(d, words), `${d.spoken} ${words}`).toBe('either')
      for (const words of ['no', 'không']) expect(understood(d, words), `${d.spoken} ${words}`).toBe('neither')
      expect(understood(d, 'no', undefined, '', true)).toBe('neither')
    }
  })
  // "Fix it, or leave it?", "Yes." had the first put forward for it, which nobody had said (the product owner, 2027-01-01).
  it('is to the one thing that was asked where that is not known otherwise, and is said back; of two ways it picks none', () => {
    const open = { options: ['Open it', 'Keep it closed'], spoken: 'Open it tonight?' }, fix = { options: ['Fix it', 'Leave it'], spoken: 'The import is broken. Fix it, or leave it?' }
    for (const words of ['yes', 'mhmm', 'agreed']) expect([understood(open, words), understood(fix, words), understood(primer, words)], words).toEqual([{ option: 0, sure: false }, 'either', 'either'])
    expect([understood(open, 'no'), understood(fix, 'no')]).toEqual(['neither', { option: 1, sure: false }])
  })
  it('that says to do it, to "do this, or not?", is to do it (the owner, this morning)', () => {
    for (const words of ['okay do that', 'do it', 'go ahead', 'ừ làm đi', 'làm vậy đi', 'ok làm luôn đi']) expect(understood(primer, words), words).toEqual({ option: 0, sure: true })
  })
  it('a no to what was said back leaves the other where the question is whether to do it, and of two things neither', () => {
    const open = { options: ['Yes, open it', 'Keep it closed'], spoken: 'Open it tonight?', yes: 0, no: 1 }
    expect(understood(open, 'no', { option: 0, how: 'back' })).toEqual({ option: 1, sure: false, how: 'other' })
    expect(understood(open, 'no', { option: 0, how: 'view' })).toEqual({ option: 1, sure: false, how: 'other' })
    expect(understood(open, 'no', { option: 1, how: 'other' })).toBe('neither')
    for (const how of ['back', 'view'] as const) expect(understood(merge, 'no', { option: 0, how })).toBe('neither')
    expect(understood(primer, 'no', { option: 0, how: 'back' })).toBe('neither')
  })
  it('more than that is for the model', () => {
    for (const words of ['do that for the US only', 'yes but hold two', 'do you think that is right', 'maybe', 'what are you talking about']) {
      expect(understood(merge, words), words).toBeUndefined()
      expect(isYesOrNo(words), words).toBe(false)
    }
  })
  it('says nothing by itself, where an order does', () => {
    for (const words of ['only for the US', 'wait until Monday', 'hold two of them', 'mở cho nước Mỹ thôi']) expect(saysWhat(words), words).toBe(true)
    for (const words of ['okay do that', 'the other one', 'go with your idea', 'something else', 'yes', 'làm vậy đi']) expect(saysWhat(words), words).toBe(false)
  })
})

it('its view is its pick, whatever other words that shares', () => {
  const key = (pick: number) => ({ options: ['You add the key', 'Hardware team adds it', 'Skip it tonight'], pick, spoken: "The pump needs its key before tonight's build. You, the hardware team, or not tonight?" })
  expect(viewOf(key(1), "I'd have the hardware team add it - they hold the pump's password, and there's still time before tonight's build.")).toBe(1)
  expect(viewOf(key(1), 'Add it, there is time tonight.')).toBe(1)
  // It said another one outright.
  expect(viewOf(key(0), 'I would skip it tonight.')).toBe(2)
})

it('they know what they say yes to: what cannot be taken back is done only when they heard it, by its kind and by its words', () => {
  const of = (kind: 'ship' | 'fix', options: string[]) => ({ kind, options }), yes = { option: 0, sure: true } as const, no = { option: 1, sure: true, not: true } as const
  expect(isTold(of('ship', ['Yes, open it', 'No']), yes, 'Open the beta tonight?')).toBe(true)
  expect(isTold(of('ship', ['Yes, to all customers', 'No']), yes, 'Open the beta tonight?')).toBe(false)
  expect(isTold(of('ship', ['Yes, open it', 'No, keep it closed']), no, 'Open the beta tonight?')).toBe(true)
  expect(isTold(of('fix', ['Yes, and drop the old tables', 'No']), yes, 'Run the cleanup?')).toBe(false)
  expect(isTold(of('fix', ['Yes, and drop the old tables', 'No']), yes, 'Run the cleanup, and drop the old tables?')).toBe(true)
  expect(isTold(of('fix', ['Blue', 'No, delete both']), no, 'Blue?')).toBe(false)
  expect(isTold(of('fix', ['Yes, in all three places', 'No']), yes, 'Fix the title?')).toBe(true)
})

it('what is not to be is never sent as what is', () => {
  for (const [option, words] of [['Open the beta tonight', "don't open the beta tonight"], ['Yes, open it', 'never open it'], ['Deploy.', "tell Docs not to deploy"], ['Do not deploy.', 'tell Docs to deploy'], ['Mở luôn', 'đừng mở'], ['Mở luôn', 'không mở']]) expect(agrees(option, words), `${option} / ${words}`).toBe(false)
  for (const [option, words] of [['Keep it closed', 'no, keep it closed'], ['No, leave it', "don't run it"], ['No, keep it closed', 'keep it closed'], ['Yes, open it', 'yes, open it'], ['Do not deploy.', "tell Docs they shouldn't deploy"]]) expect(agrees(option, words), `${option} / ${words}`).toBe(true)
  expect(forbidden("don't tell Docs to deploy")).toEqual({ not: "don't tell Docs to deploy", rest: '' })
  expect(forbidden("don't tell Docs, tell Site to wait")).toEqual({ not: "don't tell Docs", rest: 'tell Site to wait' })
  for (const words of ["tell Docs: don't send the letters", "don't open it", "don't tell me", 'tell Docs to wait', 'đừng mở']) expect(forbidden(words), words).toBeUndefined()
})

it('they speak of what is asked by the things they name, and not by a verb alone', () => {
  const asks = 'Open the beta to everyone tonight? Yes, open it Keep it closed'
  for (const words of ['open it', 'open the beta', 'keep it closed', 'not tonight', 'the beta on Friday']) expect(isAbout(words, asks), words).toBe(true)
  for (const words of ['Keep an eye on Site.', 'open the window', 'put it on the shelf', 'I need the scissors', 'close Site', 'yes']) expect(isAbout(words, asks), words).toBe(false)
})

it('a verb of the question with a thing of its own is not of it: "hold that door", right after "Send it now, or hold it?"', () => {
  const letter = { question: 'Send the letter now, or hold it?', spoken: 'The letter is ready. Send it now, or hold it?', options: ['Send it now', 'Hold it'], topic: 'The letter', facts: [], yes: 0, no: 1 }
  for (const words of ['hold that door', 'hold the lift', 'just leave the cups there', 'yeah hold the lift please', 'hold that door open']) expect(answersIt(words, letter), words).toBe(false)
  for (const words of ['hold it', 'hold that', 'hold the letter', 'hold it until Monday', 'just hold it']) expect(answersIt(words, letter), words).toBe(true)
  // With a limit it says more of what was asked.
  expect(answersIt('yes, but check the links first', { ...letter, spoken: 'The letter is ready. Send it?', options: ['Yes, send it', 'No, hold it'] })).toBe(true)
})

it('they answer and say nothing beside it, or there is more in it, as a colleague may say it too', () => {
  const asks = 'Open the beta to everyone tonight? Yes, open it Keep it closed'
  for (const words of ['yes', 'no', 'yes, open it', 'open it tomorrow', 'keep the beta closed', 'not tonight', 'wait until Monday', 'on Friday', 'the first one', 'okay, go ahead', 'có', 'tối nay']) expect(onlyAnswers(words, asks), words).toBe(true)
  for (const words of ['no, she told me yesterday', 'yes we had that last week', 'open the window please', 'the second floor is locked', 'wait for me downstairs', 'I will bring it down later']) expect(onlyAnswers(words, asks), words).toBe(false)
})

it('they want what is before them left, or the last thing said again', () => {
  for (const words of ["Hm, hard to say. Skip that one for now.", 'skip this one', "let's leave it for now", 'just leave that', 'not this one now', 'bỏ qua cái này đi']) expect(letsItBe(words), words).toBe(true)
  for (const words of ['should I skip this?', 'leave the video in', 'skip the primer', 'tell Docs to leave it', 'open it']) expect(letsItBe(words), words).toBe(false)
  for (const words of ['Come again? What was that?', 'say that again', 'sorry, what was that?', "I didn't hear you", 'nói gì vậy']) expect(asksAgain(words), words).toBe(true)
  // With one sound, where it asks. "Huh" and "Hm" alone are a sound.
  for (const words of ['Huh?', 'Hm?', 'What?', 'Sorry?', 'Eh?', 'Hả?', 'Gì?']) expect([asksAgain(words), isNoise(words)], words).toEqual([true, false])
  for (const words of ['Huh.', 'Hm', 'eh']) expect([asksAgain(words), isNoise(words)], words).toEqual([false, true])
  for (const words of ['what did Site say', 'what', 'sorry', 'say it to Docs again', 'try again', 'what was said about the beta']) expect(asksAgain(words), words).toBe(false)
  expect([asksAPerson('did you see the match last night?'), asksAPerson('did you send it'), asksAPerson('did the bank call back?')]).toEqual([true, false, false])
})

it('what they say stops in the middle, as a pause cut it', () => {
  for (const words of ['What is the state of', 'tell Docs to', 'how about the', 'I want', 'I want to', 'can you ask', 'yes, but', 'open it and', 'hỏi thằng', 'cái vụ', 'what is the state of']) expect(stopsShort(words), words).toBe(true)
  for (const words of ['who is it for', 'what are you waiting for', 'what is it about', "what's going on", 'go on', 'tell the lamps one to go on', 'turn it on', 'what is Chief for', 'how is the page coming on', 'what are they up to', 'yes', 'no', 'how is Site', 'open it', 'What is the state of?', 'tell Docs to wait', 'I think so', 'to', 'sao vậy', 'mở đi', 'what is that', 'where was I', 'so where was I']) expect(stopsShort(words), words).toBe(false)
})

it('they take it back in the same breath', () => {
  for (const words of ['tell Docs to stop, just kidding', 'tell Docs to stop just kidding', 'open it, no wait', 'open it tonight. never mind', 'tell Docs to wait, no, forget it', 'bảo Docs dừng, à thôi', 'bảo Docs dừng à không']) expect(takenBack(words), words).toBe(true)
  for (const words of ['tell Docs to cancel that', 'tell Docs to forget it', 'tell Docs never mind', 'have Docs cancel that', 'bảo Docs thôi bỏ đi', 'just kidding', 'never mind', 'tell Docs to stop', 'forget the old video', "tell Docs I'm not kidding about it", 'open it']) expect(takenBack(words), words).toBe(false)
  // Asked whether to cancel it, or to forget it, that is the answer.
  const late = { question: 'Cancel the phone order?', spoken: 'The phone order is late. Should I cancel it?', options: ['Cancel it', 'Keep it'] }, old = { question: 'Sửa bản nhập cũ?', spoken: 'Bản nhập cũ bị hỏng. Sửa hay bỏ đi?', options: ['Sửa', 'Bỏ đi'] }
  for (const words of ['yes, cancel it', 'okay, cancel that', 'too late, cancel it']) expect(takenBack(words, late), words).toBe(false)
  expect(takenBack('ừ, bỏ đi', old)).toBe(false)
  for (const words of ['yes, never mind', 'yes, no wait', 'cancel it, no wait', 'yes, forget it', 'yes, just kidding']) expect(takenBack(words, late), words).toBe(true)
  expect(isQuestion('have Docs run yet')).toBe(true)
  // "Right" at the end asks only where it stands beside the sentence.
  for (const words of ['it is ready to go, right', 'you sent it, correct']) expect(isQuestion(words), words).toBe(true)
  for (const words of ['Van is right', 'yeah, Van is right', "I don't have time right now", 'that sounds right', "that's quite right"]) expect(isQuestion(words), words).toBe(false)
})

it('one that is named and was not asked just now is chosen of by its own words alone', () => {
  const video = { question: 'Keep the old video on the start page, or use pictures only?', options: ['Keep the old video', 'Use pictures only'], spoken: 'The new docs page is written. Keep the old video, or use pictures only?' }
  for (const words of ['for the docs page, use the pictures', 'use pictures only for Docs', 'Docs: use the pictures']) expect(chosenOf(video, words, 'Old video Docs'), words).toBe(1)
  // How it stands chooses nothing, though it has the option's own verb in it: "No, wait" was sent for "that one still waits".
  const wait = { question: 'Open it to everyone tonight?', spoken: 'It is ready. Open it to everyone tonight?', options: ['Yes, open it', 'No, wait'] }
  for (const words of ['that one still waits', 'it waits for you', 'it opens at nine', 'Site waits with it', 'nothing waits', 'it still waits']) expect([chosenOf(wait, words, 'Site'), understood(wait, words), choiceOf(wait, words)], words).toEqual([undefined, undefined, undefined])
  expect([understood(wait, 'no, wait'), choiceOf(wait, 'wait'), understood({ ...wait, options: ['It opens', 'It waits'] }, 'it waits')]).toMatchObject([{ option: 1, sure: true }, { option: 1, sure: true }, { option: 1, sure: true }])
  for (const words of ['wait with it', 'that one can wait']) expect(chosenOf(wait, words, 'Site'), words).toBe(1)
  expect(chosenOf(video, 'keep the video in Docs', 'Docs')).toBe(0)
  for (const words of ['for the docs page, what about the video', 'how are the pictures in Docs', "don't use the pictures in Docs", 'use the pictures in Docs and publish it', 'the Docs video is old', 'not sure about the pictures']) expect(chosenOf(video, words, 'Old video Docs'), words).toBeUndefined()
})

it('they say in their own words what they want of it', () => all((words) => isOwnAnswer(words, 'Open the beta to everyone tonight?'),
  ['yes, but not in Europe', 'open it, but not in Europe', "don't open it tonight", 'mở cho mọi người, trừ châu Âu', 'only for the US, Europe next week', 'only for the US', 'wait until Monday', 'hold it until the euros are tested', 'keep the old one for a week', 'use the blue one but darker', 'except Europe', 'chỉ mở cho Mỹ thôi', 'đợi thứ hai đi'],
  ['yes', 'no', "don't worry about it", 'say that again, but slower', 'skip it until tomorrow', 'only if you tell me why', 'show me first', 'hold on', 'wait', 'not sure', 'not now', 'what about the euros', 'how is Site', 'tell Docs to wait', 'the page looks broken', 'only me']))

it('they are in doubt, or need a moment', () => all(doubts,
  ["hmm I don't know", 'not sure yet', 'maybe', 'let me think', 'hold on', 'wait', 'wait a second', 'I guess so', 'it depends', 'hard to say', 'what do you think', 'chưa biết', 'để coi', 'không chắc', 'khoan đã', 'đợi chút', 'có lẽ', 'chắc vậy'],
  ['yes', 'no', 'not yet', 'wait until Monday', 'hold it until Friday', 'hold the four', 'let me see the page', 'không', 'chưa', 'đợi test xong đã', 'để thứ hai', 'mở đi', 'depend on Docs for that']))

it('they leave it to Chief', () => all(leavesIt,
  ['you decide', 'you decide for me', 'up to you', "it's up to you", "I'll leave it to you", 'I trust you', 'not sure, you tell me', "I don't know, you decide", "I don't care", "I don't mind", 'either is fine', 'both are fine with me', 'any of them works', 'whichever you prefer', 'which one is better', 'tùy em', 'tuỳ em thôi', 'em quyết đi', 'em chọn giúp anh đi', 'sao cũng được', 'cái nào cũng được', 'không biết nữa, em chọn đi', 'cái nào tốt hơn'],
  ["I don't know", 'no idea', "I'm not sure", 'không biết nữa', 'yes', 'no', 'both', 'you decide on Monday what Docs does', "I don't know what that is", 'not now', "I don't want that", 'which one', 'whatever Docs says', 'được', 'không', 'chọn cái đầu']))

it('they want more of it', () => all(asksMore,
  ['tell me more', 'more', 'more details please', 'go on', 'what else', 'and then?', 'can you say more about that', 'chi tiết hơn', 'nói thêm đi', 'còn gì nữa không', 'kể thêm đi'],
  ['one more', 'no more', 'tell Docs more', 'give me an update', 'yes', 'more pictures on the page', 'what do you think']))

it('how a piece of work stands', () => all(asksStatus,
  ['Give me an update on the harness pro design that we are doing', 'how is the shop', "how's the new site coming along", 'where are we with the beta', "what's new with Docs", 'status of the launch', 'how far is Cleaner', 'bản beta tới đâu rồi', 'tình hình bản beta', 'cập nhật về trang giá'],
  ["what's going on", 'how is it going', 'how are you', 'give me an update', 'why is the shop stuck', 'yes', 'tell Docs to update the page', "what's Site doing"]))

it('words of those who build it, but for those they say themselves', () => {
  expect(buildersWords('Three specs fail on the branch, and the PR is not merged.', 'how is the beta')).toEqual(['specs', 'branch', 'PR', 'merged'])
  expect(buildersWords('The new API answers in half the time.', 'how is the API')).toEqual([])
  // What they said themselves they know in its other forms too.
  expect(buildersWords('The branches are merged, and all of it is committed.', 'merge the branch and commit it')).toEqual([])
  expect(buildersWords('Merging is done, one commit is pushed.', 'push what is committed')).toEqual([])
  expect(buildersWords('The repository is rebased.', 'merge it')).toEqual(['repository', 'rebased'])
  expect(buildersWords('You can try the new price page now. Payments come on Thursday.', 'how is the shop')).toEqual([])
})

it('they do not know what it is about', () => all(asksBackground,
  ['What are you talking about?', "what's this about", 'what is this for', 'sorry, what is this?', 'what do you mean', "who's asking?", 'why are you asking me', "I don't know what that is", "I'm lost", 'which project is this', 'give me some context', 'cái này là gì', 'đang nói về cái gì vậy', 'là sao', 'chuyện gì vậy', 'không hiểu', 'ai hỏi vậy'],
  ['what do you think', 'what are my options', 'yes', "what's going on", 'say that again', 'why is the shop stuck', 'what is Site doing', 'I do not want that', 'có gì mới không', 'what was that']))

it('they do not know what a thing in it is, or is for', () => all(asksWhatFor,
  ["I still don't get it, what is it for?", 'Sorry, what is it for? I do not understand.', 'What is the issue here?', "What's what's a Mazda ski for?", 'what is the test key for', 'what do you mean by the Mac desk?', 'what do you need the test key for', "what's this about", 'what is it', 'chìa khoá này để làm gì vậy', 'để làm gì', 'có chuyện gì vậy'],
  ['Yes, please.', 'Sure, go ahead.', 'No, thanks.', 'Okay, yes.', 'Yes. Thanks.', 'No. Leave it.', 'Ừ, làm đi.', 'Yes. What is it for?', 'what is Docs waiting for', 'what are you looking for', 'yes', 'what do you think', 'what is the weather', 'go for it', 'what is new', 'why do we need it', 'how is the shop']))

it('they ask what they can choose from', () => all(asksOptions, ['what are my options', 'what can I choose?', 'read me the options', 'có những lựa chọn nào', 'phương án nào'], ['what do you think', 'which one', 'yes', 'what are you talking about', 'chọn cái đầu']))

it('hears them ask what each of them got', () => {
  for (const text of ['What exactly went to each of them?', 'So what did you tell each of them?', 'What did each of them get?', 'Who got what?', 'What went to both of them?', 'Gửi gì cho từng bên vậy?', 'Từng bên nhận được gì rồi?']) expect(asksWhatEach(text), text).toBe(true)
  for (const text of ['What went wrong with each of them?', 'What did you tell them?', 'What does each of them need?', 'Tell each of them what went out.', 'Who got the prize?']) expect(asksWhatEach(text), text).toBe(false)
})
it('knows a question about what an agent was told, and takes no order or other question for one', () => {
  const names = ['Site']
  for (const text of ['what did you tell Site?', 'So what exactly did you send to Site just now?', 'what did I ask Site to do?', 'what did you say to Site', 'em nói gì với Site rồi?', 'nhắn gì cho Site rồi', 'bảo Site làm gì rồi?', 'đã nhắn Site những gì vậy?']) expect(asksTold(text, names), text).toEqual({ of: 'Site' })
  for (const text of ['What was my last message to Site?', 'so what was the last thing you told Site', 'What did I last ask Site to do?', 'Lời nhắn cuối cùng cho Site là gì vậy?']) expect(asksTold(text, names), text).toEqual({ of: 'Site', isLast: true })
  for (const text of ['What was the last message from Site?', 'What was the last thing Site told me?', 'What was my last message?']) expect(asksTold(text, names), text).toBeUndefined()
  for (const text of ['what did you tell them?', 'what did you send it', 'em nói gì với nó vậy?']) expect(asksTold(text, names), text).toEqual({})
  for (const text of ['what did Site tell you?', 'what did Site say?', 'what did you do?', 'tell Site what you think', 'what should I tell Site?', 'what did you tell the client', 'bảo Site làm gì đó đi', 'Site nói gì?', 'bảo Site dừng lại', 'did you send it to Site?']) expect(asksTold(text, names), text).toBeUndefined()
})
it('whether their word arrived is one question, however they ask it', () => {
  const names = ['Site', 'Price page']
  for (const text of ['did you send it?', 'did you send it yet', 'did it get it', 'did they get my answer', 'has it been sent', 'was it delivered', 'is it sent', 'did it go through', 'have you told them', 'đã gửi chưa', 'gửi chưa', 'gửi rồi chưa', 'nó nhận được chưa', 'em gửi chưa']) expect(asksSent(text, names), text).toEqual({})
  for (const text of ['did Site get it', 'has Site got my answer', 'Site nhận được chưa', 'gửi cho Site chưa']) expect(asksSent(text, names), text).toEqual({ of: 'Site' })
  for (const text of ['did the invoices go out', 'did you see the news', 'did Site finish the page', 'send it', 'is it done', 'Site xong chưa', 'did it work', 'did you send the invoices to the client']) expect(asksSent(text, names), text).toBeUndefined()
  for (const text of ['what did I decide', 'what have I decided so far', 'what did we say on the beta', 'mình quyết gì rồi', 'tôi đã chọn gì']) expect(asksDecided(text), text).toBe(true)
  for (const text of ['what did Site decide', 'what should I decide']) expect(asksDecided(text), text).toBe(false)
})

it('a whole sentence that ends in a small word is no half of one, as the recognizer often writes no full stop', () => {
  for (const words of ['keep the label in', 'leave the red label on', 'turn the light on', 'let us keep the light on', 'ask Docs how far it is', 'could you ask Docs how far it is', 'leave it as it is', 'keep the old ones as they are', 'that is how it is', 'I think it is', 'I guess they are', 'tell me where they were', 'let them do what they want to', 'only if you want to', "I don't want to", 'thôi đừng hỏi', 'để anh hỏi', 'đi với', 'thôi về', 'ừ cho', 'cái đó là của con']) expect(stopsShort(words), words).toBe(false)
  for (const words of ['tell Docs to', 'I want to', 'what is the state of', 'the question is', 'it is', 'open it but', 'can you ask', 'how about the', 'hỏi thằng', 'cái vụ', 'nói với', 'anh muốn hỏi về', 'cho con']) expect(stopsShort(words), words).toBe(true)
})

it('its view is what it said, the way it said it, whatever its pick was; where nobody can tell it is none', () => {
  const sign = (pick: number) => ({ options: ['Yes, put it up', 'No, leave it off'], pick, spoken: 'The door sticks. Put the warning sign up?' }), beta = (pick: number) => ({ options: ['Open it tonight', 'Keep it closed'], pick, spoken: 'Open the beta tonight, or keep it closed?' })
  for (const pick of [0, 1]) {
    for (const view of ['I would leave it off: the door works again.', "I wouldn't put it up: the door works.", 'I would not put the sign up.', 'The door works again. I would leave it off.', 'I would leave it off, not put it up.', "I don't think you should put it up."]) expect(viewOf(sign(pick), view), view).toBe(1)
    for (const view of ['I would put it up: it does not cost anything.', "I'd put it up, because nobody knows of the door.", 'Put it up. The door still sticks.', 'No question, put it up.']) expect(viewOf(sign(pick), view), view).toBe(0)
    for (const view of ["I'd keep it closed. Euros are untested.", 'I would not open it tonight: the euros are not tested.', 'Euros are untested, so keep it closed.']) expect(viewOf(beta(pick), view), view).toBe(1)
    // Which of them that is, nobody can tell: its pick would be a guess, and may be the other way round.
    for (const view of ['I would wait.', 'Hard to say.', 'It depends on the euros.', 'It does not matter.', 'You could open it tonight, but I would keep it closed.', 'I would open it tonight because it does not cost anything.']) expect(viewOf(beta(pick), view), view).toBeUndefined()
  }
  // Options that say only yes and no: what they are asked is what the yes does.
  const bare = { options: ['Yes', 'No'], pick: 0, spoken: 'The door sticks. Put the warning sign up?' }
  expect(viewOf(bare, "I'd put it up.")).toBe(0)
  expect(viewOf(bare, "I wouldn't put it up.")).toBe(1)
  expect(viewOf({ options: ['Có, dán lên ngay', 'Không, để vậy'], pick: 0, spoken: 'Cửa bị kẹt. Dán biển lên không?' }, 'Em sẽ không dán lên đâu, cửa chạy rồi.')).toBe(1)
  // Of three, what it would not take is none of the others.
  expect(viewOf({ options: ['Blue', 'Yellow', 'Green'], pick: 0, spoken: 'Blue, yellow or green?' }, 'I would not take blue.')).toBeUndefined()
  expect(viewOf({ options: ['Blue', 'Yellow', 'Green'], pick: 0, spoken: 'Blue, yellow or green?' }, 'Green, it stands out.')).toBe(2)
})

it('a yes or a no to a view that nobody can place chooses nothing by code', () => {
  const sign = { options: ['Yes, put it up', 'No, leave it off'], spoken: 'The door sticks. Put the warning sign up?', yes: 0, no: 1 }
  for (const words of ['yes', 'okay, do that', 'sure', 'no']) expect(understood(sign, words, { how: 'view' }), words).toBeUndefined()
  // What names one is that one all the same.
  expect(understood(sign, 'leave it off', { how: 'view' })).toEqual({ option: 1, sure: true })
})

it('the question\'s own verb is about it, with a time, a "not" or a limit of theirs as well', () => {
  const beta = { question: 'Open the beta tonight?', options: ['Yes, open it', 'Keep it closed'], spoken: 'The beta is ready. Open it tonight?', yes: 0, no: 1, topic: 'Beta', facts: [] }
  for (const words of ['open it tomorrow', "don't open it", 'open it on Monday', 'open it tomorrow morning', 'open it but not in Europe', 'open it to everyone', 'move the beta launch to Friday', 'hold the beta launch until Friday', 'keep it closed for now', 'keep it closed until the euros are tested', 'do not open it before Friday', "don't, wait for the euros", 'only for the US', 'wait until Monday', 'not before nine', 'yes, but not in Europe', 'wait with that', 'hold it for now', "I'd wait", 'not just yet', "don't do it yet"])
    expect(answersIt(words, beta), words).toBe(true)
  for (const words of ['let me ask my wife first', 'let me finish this first', "don't tell me", 'open the window', 'keep the change', 'keep the thin one', 'keep an eye on Site', 'close the door', 'the meeting moved to Tuesday', 'use the birds', 'not blue', 'go to the shop', "don't touch that", 'hold the door for me', 'leave the video in', 'change it to yellow', 'put them online tomorrow'])
    expect(answersIt(words, beta), words).toBe(false)
  const vi = { ...beta, question: 'Mở bản thử tối nay?', options: ['Có, mở đi', 'Chưa mở'], spoken: 'Bản thử xong rồi. Mở tối nay không?' }
  for (const words of ['mở đi', 'đừng mở', 'mai mở', 'mở đi nhưng đừng mở cho châu Âu']) expect(answersIt(words, vi), words).toBe(true)
  for (const words of ['mở cửa đi', 'để anh hỏi vợ đã']) expect(answersIt(words, vi), words).toBe(false)
})

it('"give me" before one of them is that choice, and what they want told, shown or left to them is none', () => {
  const green = { options: ['Dark green', 'Light green'], spoken: 'The box needs a colour. Dark green, or light green?' }, boxes = { options: ['Ten boxes', 'Twenty boxes'], spoken: 'The shelf is empty. Ten boxes, or twenty?' }
  for (const [d, words, option] of [[green, 'give me the dark green one', 0], [green, "I'd say give me light green", 1], [green, 'let me have the light green', 1], [boxes, 'get me twenty boxes', 1], [boxes, 'send me ten', 0], [boxes, 'give me twenty', 1]] as const) expect([understood(d, words), wantsForMe(words, [...d.options])], words).toEqual([{ option, sure: true }, false])
  for (const [d, words] of [[green, 'show me the dark green one'], [green, 'let me see the light green first'], [boxes, 'give me a day'], [boxes, 'send me the list first'], [boxes, 'give me the numbers'], [green, 'read me the options']] as const) expect([understood(d, words), wantsForMe(words, [...d.options])], words).toEqual([undefined, true])
  // What is there word for word was not misheard as the other.
  expect(misheard(boxes.options, 'get me twenty boxes')).toBeUndefined()
})

it('what is to be passed on is told from what is said to whoever is near', () => {
  for (const words of ['tell them to go', 'can you ask it to wait', 'send that to the shop', 'bảo nó đợi đi']) expect(passesOn(words), words).toBe(true)
  for (const words of ['get the door', 'make your light green, please', 'let the cat in', 'tell me more', 'the shop is open']) expect(passesOn(words), words).toBe(false)
})

describe('what they say last', () => {
  it.each([["Open it, but I'm not sure", 'Open it'], ['Open it and let me think about it', 'Open it'], ["Tell Docs to stop, but I'm not sure.", 'Tell Docs to stop'], ['Open it, maybe', 'Open it'], ['Mở đi, mà chưa chắc', 'Mở đi'], ['Open it. Wait.', 'Open it']])('is a doubt of what they said before it: "%s"', (words, sure) => { expect(beforeDoubt(words)).toBe(sure) })
  it.each(["I'm not sure. Open it.", "I'm not sure", 'No, wait', 'No, wait please', 'Open it', "Open it, but not if you're not sure of the price", 'Không, khoan đã', "If you're not sure, ask Docs"])('and is none in "%s"', (words) => { expect(beforeDoubt(words)).toBeUndefined() })
  it.each(['Open it, wait, no', 'Open it. Wait. No.', 'Open it but never mind', 'Open it and never mind', 'Open it, but never mind', 'Tell Docs to stop, no, wait', 'Open it, no wait'])('takes back what they said before it: "%s"', (words) => { expect(takenBack(words)).toBe(true) })
  it.each(['Sure, delete them. Actually, keep them.', 'Yeah, send the menu. Actually, forget I said that.', 'Yes, publish it. No, just leave it alone.', 'Go ahead and pay it. Wait, no, don\'t pay that.', 'Mm-hm, delete those. No, no, leave them be.',
    "Yes, send them out. Oh, hang on, don't.", 'Yes, go on, open it. On second thought, leave it.', 'Send it, no, don\'t, it is not ready.', 'Yes. No, leave it.', 'Tell Docs to send the letter. Actually, don\'t send it.', 'Okay, print them, hold on, don\'t print anything',
    'Sure. Hmm, scrap that, I said it too fast.', 'Go with, actually no, hold on, don\'t pass that on yet.', 'Yes. Oh, forget that, I spoke too soon.', 'Ừ. À khoan, đừng gửi vội.', 'Ừ. Ấy bỏ đi, anh nói vội quá.',
    'Ừ, gửi đi. À thôi, đừng gửi.', 'Được, đăng cả mười hai. À, khỏi đăng nữa.', 'Ừ xoá đi. Khoan, giữ lại.', 'Gửi đi, ấy đừng', 'Xoá đi. À mà thôi, để đó đi.'])('a yes or an order that they turn round in the same breath: "%s"', (words) => { expect(takenBack(words)).toBe(true) })
  it.each(['Yes, write it, but don\'t send it yet.', 'Yes. Oh, scrap that, use the old one.', 'Yes. Hold on, don\'t pass that on to Shop, only to Docs.', 'Yes, but don\'t send the pictures.', 'Delete the old ones. Actually, keep the ones from May.', 'Send it to all. No, don\'t send it to Shop.', 'No, leave it alone.', 'No, no, leave them be.', 'Wait, no, don\'t.', 'Yes, leave it alone.', 'Yes, keep them.', 'Tell Docs to keep them.', 'Open it, don\'t wait.',
    'Open it. No, open the other one.', 'Make it blue. Actually, make it green.', 'Yes, publish it, and don\'t forget the cover.', 'Actually, yes, send it.', 'Don\'t send it. Actually, send it.', 'Yes, actually, keep it.', 'Delete it, no need to keep it.', 'Ừ, gửi đi, đừng gửi kèm ảnh.', 'Ừ, để đó đi.', 'Thôi, để đó.', 'Xoá đi, đừng giữ lại.', 'Gửi đi, đừng ngại.',
    'Tell Docs to stop, and tell Shop not to stop.'])('and what only limits it, changes it, or is a no from the first word is none: "%s"', (words) => { expect(takenBack(words)).toBe(false) })
  it.each(['No, wait', 'Wait, no', 'Tell Docs to never mind that', 'Tell Docs to cancel that', 'I can wait, no problem', 'Open it, no rush', 'never mind'])('and nothing in "%s"', (words) => { expect(takenBack(words)).toBe(false) })
})

it('they ask about what is before them, and propose nothing', () => {
  const beta = { question: 'Open the beta tonight?', options: ['Yes, open it', 'No, leave it closed'], spoken: 'The beta is ready. Open it tonight?', topic: 'Beta', facts: ['31 of 31 checks passed'] }
  for (const words of ['what does it cost', 'What does it cost?', 'is it ready', 'is it tested', 'who asked for it', 'how long does it take', 'why', 'why?', 'what is it', 'what is it about', 'tell me more', 'how much', 'how much is it', 'does it work', 'is that safe', 'is it urgent', 'who is it for',
    'is the beta ready', 'what does the beta do', 'can you tell me more about it', 'and who are they', 'okay and what is it', 'could you explain that', 'so what is it about', 'nó tốn bao nhiêu', 'xong chưa', 'sao vậy', 'cái này là gì', 'did the checks pass', 'Được chưa?', 'Đúng không?']) expect(asksOfIt(words, beta), words).toBe(true)
  // "Is that okay?" and "are you off yet?": what they say after that has the question again.
  for (const words of ['Được không?', 'Vậy được không?', 'Mai mở được không?', 'Đi không?', 'Đi chưa?']) expect(asksOfIt(words, beta), words).toBe(false)
  for (const words of ["I'm eating", 'my boss has to say', 'hold it until the euros are tested', 'that is too expensive', 'no idea', 'thanks', 'one second', 'the button', // no question
    'can you wait with it until Monday', 'should we wait with it', 'can we open it on Monday', 'could it go out on Friday instead', 'what if we wait', 'how about Monday', 'why not Monday', "why don't we wait", 'is it better to wait', 'would it hurt to wait', 'is it okay if we skip it', 'does it have to be tonight', 'để mai được không', 'hay là để mai',
    'is anything wrong with it', "isn't it too early", 'is it too early', 'did you watch the game last night', 'what is the weather', 'what time is it', 'is it raining', 'did they get my answer', 'did Site get it', 'has the shelf agent got it', 'have you told them', 'did you send it', 'are you there', 'can you hear me', 'what did I decide', 'did everyone stop', 'what else is there', 'is dinner done', 'did peter call', 'how is Porch', 'is Site up', 'cơm xong chưa', 'mẹ gọi chưa', 'trưa nay ăn gì', 'who is there',
    // What another Chief asks its own person, beside this one: their "Yes." after it was sent to the agent of this one.
    'The poster is ready. Print it?', 'Print it?', 'The label is done. Send it to the shop?', 'The shop is ready. Open it tonight?', 'And then delete the old ones?', 'Poster xong rồi. In luôn không?', 'Mở luôn không?',
  ]) expect(asksOfIt(words, beta), words).toBe(false)
  for (const words of ['It is tested?', 'The checks passed?', 'It is green. What does it cost?', 'So it is ready?', 'Is that it?', 'That one is tested?']) expect(asksOfIt(words, beta), words).toBe(true)
})

describe('a question by the order of its words', () => {
  it.each(['how many boats are in the harbor', 'When does the ferry leave?', 'what did the painter say about the boats', 'is the harbor open', 'who made it', 'which page is that', 'how long does it take', 'did it pass', 'has anybody tested it', 'do you know the price', "what's the price", 'how good is the cover', 'what happened', 'When is Mia back?', 'when?', 'Docs xong chưa', 'có mấy chiếc thuyền?'])('"%s" asks', (words) => { expect(asksAFact(words)).toBe(true) })
  // As answers they begin with the same word: none of these may be met with "that is a question of theirs".
  it.each(["When it's ready.", 'When the tests pass.', 'What you think is best.', 'What Mia says.', 'How it was before.', 'Where it was before.', 'Who knows.', 'Is fine by me.', 'Why not?', 'Do the blue one.', 'Have them wait.', 'Did that already.', 'Was thinking blue.', 'Are you kidding, open it.', 'How about Friday?', 'What if we wait?', 'Can we open it tomorrow?', 'Khi nào xong thì mở.', 'Sao cũng được.', 'Không cần đâu.'])('"%s" does not', (words) => { expect(asksAFact(words)).toBe(false) })
  it.each([['Yes, but is it tested?', 'is it tested?'], ['Yes but what does it cost', 'what does it cost'], ['Okay, but how long does it take?', 'how long does it take?'], ['Yes, is that a problem?', 'is that a problem?'], ['Sure, when?', 'when?'], ['Có, nhưng test chưa?', 'test chưa?']])('"%s" wants an answer first', (words, then) => { expect(askedBehindYes(words)).toBe(then) })
  it.each(['Yes, but when the tests pass.', 'Yes, when it is ready.', 'Yes, what Mia says.', 'Yes, do the blue one.', 'Yes, and can you change the title?', 'Yes, how about Friday?', 'Yes, why not?', 'Sure, who knows.', 'Yes, open it.'])('"%s" does not', (words) => { expect(askedBehindYes(words)).toBeUndefined() })
})

// "Have" begins both: whoever asked "Have the tests passed?" heard "That is not sent yet. Say it once more?" (2026-12-30).
describe('"have", of an order and of a question', () => {
  it.each(['have Docs run yet', 'Have Docs run yet?', 'Have the tests passed?', 'have the tests passed', 'Have Docs finished?', 'Have the painters called?', 'Have you seen Docs?', 'Have we paid?', 'have they answered yet', 'have all of them stopped', 'Have the prices gone out?', 'Have Docs written the page?', 'Have the orders come in?', 'Have the lights been fixed?', 'So, have the tests passed?'])('"%s" asks', (words) => { expect([isQuestion(words), isOrder(words)]).toEqual([true, false]) })
  it.each(['have Docs stop', 'Have Docs run the tests.', 'have the shop agent wait', 'have them do it again', 'Have Docs write the page, please.', 'have Docs finish the page', 'have Docs run it once more', 'have Docs set the price to five', 'have Docs read the guide', 'have the letters sent', 'have it done by Friday', 'have the page printed'])('"%s" is an order', (words) => { expect([isQuestion(words), isOrder(words)]).toEqual([false, true]) })
})

// "I'm good, thanks. Bye." got "I have not seen anything about that.": only a few words were allowed to stand beside a goodbye (2026-12-30).
describe('a goodbye, with what people say around it', () => {
  it.each(["I'm good, thanks. Bye.", "Thanks, I'll be back later.", "Thanks, Chief. I'll check back later.", "Okay, I'll be back in a bit.", 'Cảm ơn, lát quay lại nhé.', 'Thanks, talk to you later.', "Okay, that's all, thank you.", 'Cool, see you.', 'Got it, bye.', 'Nice. Bye bye.', 'Okay Chief, good night.', "That's it for now, thanks.", 'Bye for now.', "We're good, thanks. Bye.", 'Nothing else, thanks. Bye.', 'All right then, bye.', "That's all I need, thanks.", "That's everything, thank you.", 'Okay, bye for today.', 'Thanks for your help, bye.', 'Thank you very much, goodbye.', 'See you at lunch.', 'See you on Monday.', 'Have a nice evening.', 'Cảm ơn, chào nhé.', 'Ok em, thế thôi nhé.', 'Anh đi đây, chào.', 'Thôi nhé, chào Chief.'])('"%s" is one', (words) => { expect(saysBye(words)).toBe(true) })
  it.each(['Tell them bye from me', 'Will it be back later?', 'It will be back tomorrow.', 'Tell Shop to check back later.', 'say goodbye to the old page', 'The goodbye letter is ready', "I'm good with that", 'that is all wrong', 'see you later is the title', 'nothing else works', 'Nothing else.', "I'm done with the page", "I'm good, thanks.", 'Thanks for the help.', 'Okay, good.', 'chào em', 'All of it, thanks.'])('"%s" is none', (words) => { expect(saysBye(words)).toBe(false) })
})

// "Say it." after "Shall I tell Van …?" had the offer again: it was read as "say it again" (2026-12-30).
describe('they want it said again, or said', () => {
  it.each(['Say it again.', 'Say that once more please.', 'Can you say that again slowly?', 'Could you say it slower for me?', 'Say it for me one more time.', 'Repeat that for me please.', 'Repeat it.', 'Once more please.', 'Pardon me?', 'Nói lại xem nào.', 'Nhắc lại đi em.'])('"%s": again', (words) => { expect(asksAgain(words)).toBe(true) })
  it.each(['Say it.', 'Say that.', 'Say it, please.', 'Say it for me.', 'Please say that.', 'Nói đi.', 'Say it word for word.', 'What did Docs write, word for word?', 'Could you repeat it word for word?'])('"%s" does not ask for it again', (words) => { expect(asksAgain(words)).toBe(false) })
})

describe('what wants an answer, and nothing done', () => {
  it.each([
    'how is the shop doing', 'tell me about the shop', 'tell me more', "what's going on", 'can you tell me about the shop?', 'could you please explain that to me?', 'give me an update on the new site', 'what did Docs say?',
    'did you fix the label?', 'so what can you do?', 'what would you do?', 'why?', 'what is it about?', 'who is stuck', 'explain it', 'can we open it tonight?', 'show me what Docs did', 'how do I turn you off?',
    'Docs làm tới đâu rồi?', 'kể cho anh nghe về trang mới', 'em làm được gì?',
  ])('"%s"', (words) => { expect(wantsAnswer(words)).toBe(true) })
  it.each([
    'can you stop it?', 'could you remind me at four?', 'will you tell Docs to wait?', 'remind me in ten minutes', 'okay chief can you ask Docs for the plan?', 'tell me when it is done', 'let me know once Docs is through', 'check on Docs',
    'yes', 'open it', 'put that off until tomorrow', 'remember that I like short answers', 'tell Docs to stop', 'wake me at six', 'hello', 'bảo Docs dừng được không?', 'nói với Docs dừng lại', 'nhắc anh lúc bốn giờ', 'báo anh khi nào xong nhé',
  ])('but not "%s"', (words) => { expect(wantsAnswer(words)).toBe(false) })

  // "How many pages are there? Yes, print it." got "Two of them.", and nobody heard that nothing was printed (2026-12-30).
  const BEHIND = [
    'How many pages are there? Yes, print it.', 'What does it cost? No, wait with it.', 'Is it tested? Yes, print it.', 'Who asked for it? Tell docs to use title 7.', 'How is docs? Tell docs to stop.', 'When is it due? Print it tomorrow.',
    'Is docs done? Then tell shop to start.', 'Why is it red? Make it green.', 'Yes, print it. How many pages are there?', 'Is it tested? Do it.', 'Is it tested? Go ahead.', 'How long is it? Okay, do it.', 'Is it ready? Send it.',
    'What is left? Later.', 'Who did that? Never mind.', 'What does it cost? The first one.', 'How is the shop? Remind me at four.', 'Is it tested, yes, print it', 'What does it cost, and tell docs to wait', 'I want it green. How long does that take?',
    'Print it. When is it done?', 'Not yet. How is the shop?', 'Is Docs done? If so, print it.', 'Is it cheap? Buy two.', 'Is it tested, if so print it?', 'What is that? Skip it.', 'Mấy trang vậy? Ừ, in đi.', 'Xong chưa? Bảo Docs dừng lại.', 'Bao nhiêu tiền? Thôi, để sau.',
  ]
  it.each(BEHIND)('nor where something else stands beside the question: "%s"', (words) => { expect([wantsAnswer(words), wantsAnswer(words, true)]).toEqual([false, false]) })
  // A transcriber sets no mark at all: about one in six of these was answered, and what stood behind the question was lost (chief-brain.md, 2026-12-30).
  it.each([
    'how many pages are there print it', 'is it tested open it', 'what does it cost buy two', 'what did docs say delete the old ones', 'how long does it take do it', 'has anybody looked at it go ahead', 'is that the last one move it to friday',
    'how is docs stop docs', 'is it done and print it', 'is it ready then open it', 'how is it going let docs do it', 'is it raining take it down', 'what did shop write reply to them', 'is it tested wait for monday', 'why are they late ask docs to hurry',
    'mấy trang vậy in nó', 'xong chưa mở lên', 'docs sao rồi gửi cho shop', 'có gấp không làm cái đó', 'test chưa xoá cái cũ', 'sao đỏ vậy đổi sang thứ hai',
  ])('nor with no mark between the two: "%s"', (words) => { expect([wantsAnswer(words), wantsAnswer(words, true)]).toEqual([false, false]) })
  // "Không" before a verb is its no as often as the end of a question: an order nobody gave would go.
  it.each([
    'anh sẽ không gửi cho shop', 'anh không gửi cho shop', 'anh chưa gửi cho shop', 'vậy sẽ không gửi cho shop', 'mình không nhờ shop', 'có gấp không gửi cho shop', 'did shop tell docs to stop', 'who told shop to stop', 'did you ask shop to stop', 'can you see who asked shop to stop',
    'what do the people who buy there get out of the shop', 'how do i ask shop to stop', 'why did docs ask shop to stop',
  ])('and no order for an agent is heard in "%s"', (words) => { expect(ordersIt(words, ['shop'])).toBe(false) })
  it.each(['hỏi shop đi', 'hỏi shop nhé', 'hỏi vợ khi nào về', 'để anh hỏi shop khi nào xong'])('nor where nobody of theirs is asked, or nothing: "%s"', (words) => { expect(ordersIt(words, ['shop'])).toBe(false) })
  it.each(['is docs done tell shop to stop', 'is docs done ask shop to stop', 'how is it going let shop do it', 'docs sao rồi bảo shop dừng', 'mấy trang vậy gửi cho shop', 'hỏi shop khi nào xong', 'Hỏi Shop xem cần bao nhiêu chỗ. Đừng xoá gì cả.'])('and there is one in "%s"', (words) => { expect(ordersIt(words, ['shop'])).toBe(true) })
  it.each([
    'who can print it', 'did docs print it', 'did the new shop open the page', 'how do I open it', 'what does it cost to print it', 'why did docs delete the old ones', 'what happens when they merge it', 'is it safe to open it',
    'is the print ready', 'is the open page the new one', 'how is the build', 'what is the plan for today', 'which agents run the tests', 'did docs already open the page', 'who will docs send it to', 'is that the change they want', 'how many people use it',
    'ai mở nó', 'docs có mở nó không', 'khi nào mở nó', 'mở nó chưa', 'ai xoá cái cũ vậy', 'docs đã gửi cho shop chưa',
  ])('but a verb that is the question\'s own leaves it one: "%s"', (words) => { expect([wantsAnswer(words), wantsAnswer(words, true)]).toEqual([true, true]) })
  it.each([
    'Hey Chief. How is the lamp doing?', 'Hello. What is going on?', 'So, how is the shop?', 'Thanks. And how is the shop?', 'How is the shop? And the docs?', 'Who is stuck? Is it Docs?', 'What did Docs say? Is it done?', 'Sorry, what did Docs say?',
    'Chief, is it tested?', 'If I plug it in now, how long does it take?', 'By the way, how is the shop?', 'How is docs, by the way?', 'Good morning, Chief. What did I miss?', 'Tell me about the shop. Is it open?', 'Can you tell me more? Why is it red?',
    'Is it done? I mean the shop.', 'How is the shop doing, please?', 'Really? How long does it take?', 'Oh. Why is that?', 'Hey, quick question. How is the shop?', 'I have a question. How is the shop?', 'Is my cover ready, or is it still at the printer?',
    'Yes, but is it tested?', 'Great, thanks. How is the shop?', 'Chào em. Trang mới sao rồi?',
  ])('but where that wants nothing itself it is a question: "%s"', (words) => { expect([wantsAnswer(words), wantsAnswer(words, true)]).toEqual([true, true]) })
  it.each(['Okay. What is next?', 'No, I mean how is the shop?', 'Tell me about the shop, the docs and the blog.', 'What did the shop, the docs and the blog do today?'])('a word that may be the answer to a question before them is one only there: "%s"', (words) => { expect([wantsAnswer(words), wantsAnswer(words, true)]).toEqual([true, false]) })
})

// "Được chưa?" got "Ý là not yet, đúng không?", and "vậy được không?" "Sẽ nhắc giúp sau.": the word that makes it a question was heard as a no (2026-12-30).
describe('the no at the end of a question', () => {
  it.each(['Được chưa?', 'Được chưa em?', 'Được không?', 'Được không vậy?', 'Đúng không?', 'Đúng chưa?', 'Có chưa?', 'Có không?', 'Ok chưa?', 'Ok không em?', 'Vậy ok chưa?', 'Ok được chưa?', 'Thế có được không?', 'Vậy được không?', 'Ừ, được không?', 'Đi không?', 'Chắc không?', 'Chắc chưa?', 'Còn không?', 'Mới không?', 'Rồi được chưa?', 'Để sau được không?', 'Được chưa', 'Được không', 'Đúng không', 'Vậy được không', 'Ổn không'])('"%s" asks', (words) => { expect(asksByNo(words)).toBe(true) })
  it.each(['Không?', 'Chưa?', 'Không nhé?', 'Dạ không?', 'Dạ chưa?', 'Dạ không.', 'Dạ chưa.', 'Ừ không.', 'Ok, không.', 'Ok, không?', 'Ok, chưa.', 'Được, không.', 'Có. Không.', 'Chắc không.', 'Chắc là không.', 'Không không.', 'Yes. Không không.', 'Không, không?', 'Không, chưa.', 'Không được.', 'Không được?', 'Chưa được.', 'Vẫn chưa.', 'Tôi nghĩ là không.', 'Được.', 'Được?', 'Có.', 'No?', 'Okay, no?', 'Is it ready yet?'])('"%s" does not, by that', (words) => { expect(asksByNo(words)).toBe(false) })
})

// Read for Vietnamese (2026-12-30). What is no plain question here is answered as well, two seconds later; what is one, and holds an order, loses it.
describe('what wants an answer, in Vietnamese', () => {
  /** As the talk has it: without what leads up to it, or ends it. */
  const both = (words: string): boolean[] => [wantsAnswer(bareWords(words)), wantsAnswer(bareWords(words, 'question'), true)]
  it.each([
    'Docs sao rồi em?', 'Docs xong chưa em', 'Docs xong chưa vậy em', 'Em ơi, hôm nay có mấy đơn?', 'Thế khi nào xong vậy em?', 'Cảm ơn em. Docs sao rồi?', 'Cho anh hỏi, Docs sao rồi?', 'Cho anh hỏi chút, máy in của anh sao rồi em?', 'Em cho anh biết mấy đơn rồi nhé.', 'Em cho anh biết bao nhiêu tiền nhé em.',
    'Nói anh nghe Docs sao rồi đi em.', 'Cho anh xem Docs làm tới đâu rồi.', 'Cho anh coi hôm nay có mấy đơn em.', 'Ai bảo Docs làm vậy em?', 'Em đã nhắn Docs chưa?', 'Docs bảo sao rồi?', 'mấy giờ mình đi', 'bao giờ anh về', 'What did you tell Docs?', 'Who told Docs about it?', 'did you ask Docs about the page',
  ])('"%s" does', (words) => { expect(both(words)).toEqual([true, true]) })
  it.each([
    'Mấy trang vậy? Ừ em.', 'Mấy trang vậy? Được em.', 'Mấy trang vậy? Không em.', 'Mấy trang vậy, ừ em?', 'Mấy trang vậy? Thôi.', 'Thôi. Mấy trang vậy?', 'Không em. Mấy trang vậy?', 'Ừ, in đi. Mấy trang vậy?', 'Ừ in đi em. Docs xong chưa?', 'Mấy trang vậy? In đi em.', 'Docs xong chưa em? Bảo Docs dừng lại nhé em.',
    'Khi nào xong? Nhắc anh lúc bốn giờ nhé em.', 'mấy trang vậy ừ in đi em', 'mấy trang vậy in đi', 'bao nhiêu tiền làm luôn đi em', 'ai hỏi cái này vậy để sau nhé', 'nó tốn bao nhiêu thôi để sau em', 'ai hỏi cái này vậy bảo Docs dừng lại', 'how many pages are there yes print it', 'is docs done then tell shop to start',
  ])('with a question before them not where an answer or an order stands beside it: "%s"', (words) => { expect(both(words)[1]).toBe(false) })
  it('a yes, and a question of the thing itself, is answered first in either way of saying yes', () => { for (const words of ['Ừ, nhưng test chưa?', 'Ừ em, nhưng test chưa?', 'Ừ em. Mấy trang vậy?']) expect(both(words)[1], words).toBe(both('Ừ. Mấy trang vậy?')[1]) })
})

it('"why not" by itself asks nothing, and with something behind it does', () => {
  for (const words of ['Why not?', 'Why not!', 'why not', 'Sure, why not?', 'Why not then?', 'Why not, open it.', 'Why not? Tonight.', 'Yes, why not tonight?', 'Sao không?', 'Sao không em?', 'Ừ, sao không.', 'Sao không, mở đi.', 'Open it, why not.', 'I know why not to open it.']) expect(asksWhyNot(words), words).toBe(false)
  for (const words of ['Why not tonight?', 'why not tonight', 'So why not open it?', 'I see. Why not tonight?', 'Sao không làm tối nay?', 'sao chưa mở', 'Vậy sao mình không mở tối nay?']) expect(asksWhyNot(words), words).toBe(true)
})

// "Put it", cut off by a pause, sent "Yes, put it up" (the net, 2026-12-30).
describe('half an option is said back, and a short whole one is it', () => {
  const of = (...options: string[]) => ({ options, spoken: options.length === 2 ? `${options[0]}, or ${options[1]!.toLowerCase()}?` : 'Which one?' })
  const page = { options: ['Yes, put it up', 'No, leave it off'], spoken: 'The page is ready. Put it up?', yes: 0, no: 1 }
  it.each([
    [page, 'Put it', 0], [page, 'put', 0], [page, 'Yes, put it', 0], [page, 'Put it.', 0], [of('Turn it down', 'Leave it on'), 'Turn it', 0], [of('Move it to Friday', 'Keep it on Monday'), 'Move it to', 0], [of('Move it to Friday', 'Keep it on Monday'), 'Move it', 0], [of('Make it blue', 'Leave it green'), 'make it', 0],
    [of('Keep the old picture', 'Use the new picture', 'Take both'), 'Keep the', 0], [of('Keep the old picture', 'Use the new picture', 'Take both'), 'keep the old', 0], [of('Put it on the shelf', 'Leave it here'), 'Put it on', 0], [of('Đưa nó lên', 'Để đó'), 'Đưa nó', 0], [of('Đổi sang xanh', 'Giữ nguyên'), 'Đổi sang', 0],
  ] as const)('%o: "%s" is said back', (d, words, option) => { expect(understood(d as never, words)).toEqual({ option, sure: false }) })
  it.each([
    [page, 'Put it up', 0], [page, 'Leave it', 1], [page, 'Leave it off', 1], [of('Hold it until Monday', 'Send it now'), 'Hold it', 0], [of('Hold it', 'Send it now'), 'Hold it', 0], [of('Hold it', 'Send it now'), 'Send it', 1], [of('Dark blue', 'Light green'), 'Blue', 0], [of('Dark blue', 'Light green'), 'Dark', 0],
    [of('Open the beta tonight', 'Keep it closed'), 'Open the beta', 0], [of('Open the beta to everyone', 'Keep it closed'), 'Open the beta', 0], [of('Turn it on tonight', 'Leave it'), 'Turn it on', 0], [of('Keep the old picture', 'Use the new picture', 'Take both'), 'both', 2], [of('Move it to Friday', 'Keep it on Monday'), 'Friday', 0],
    [of('Put it up tonight', 'Leave it'), 'Put it up', 0], [of('Đưa nó lên tối nay', 'Để đó'), 'Đưa nó lên', 0],
  ] as const)('%o: "%s" is it', (d, words, option) => { expect(understood(d as never, words)).toMatchObject({ option, sure: true }) })
  it('and after it was said back, the half of it is a yes to that', () => { expect(understood(page, 'Put it', { option: 0, how: 'back' })).toMatchObject({ option: 0, sure: true }) })
})

describe('asksOpenly', () => {
  it.each(['What should happen to them?', 'Where may the tents go?', 'So, how long should it run?', 'For the fair, which colour?', 'Trial length: how long?', 'To whom should it go?', 'Nên làm gì với mấy tấm đó?', 'Giao tới đâu?', 'Xử lý thế nào?', 'Đặt mấy cái?', "What's next for it?", 'When should it start?', 'Where else can they go?', 'But what should it say?', 'Into which box?', 'Do you know where they should go?', 'Nên làm gì với mấy tấm đó ạ?', 'Giao tới đâu hả?', 'Mấy giờ mở cửa?', 'The photos, what should happen to them?', 'Of these, which one goes first?', 'Where in the city may they go?', 'Now what?', 'Any thoughts on what to do with them?', 'Could you say which one?', 'Site asks where they should go?', 'What you want done with them?', 'Đặt mấy cái ạ?', 'Xử lý thế nào nhé?', 'Of these, which goes first?', 'The sign, which colour?', 'The tents, who puts them up?', 'Let me know which one?', 'Can you pick which one?', 'They should go where?', 'Nên làm gì với mấy tấm đó nhé?', 'Giao cho ai nhé?', 'What should it say, then?', 'So, what colour?', 'Để giá bao nhiêu chứ?'])('"%s" is open', (asks) => {
    expect(asksOpenly(`The page is ready. ${asks}`)).toBe(true)
  })
  it.each(['Put it up tonight?', 'When it is ready, put it up?', 'How about blue?', 'What about tonight?', 'What if we wait?', 'Why not put it up?', 'Put it where the old one was?', 'Có gì cần đổi không?', 'Chưa ai đồng ý, xoá nhé?', 'Đưa lên tối nay nhé?', 'Do it whatever it costs?', 'Tell Shop which one it is?', 'Dùng AI cho mấy tấm này?', 'Sao lưu trước khi xoá?', 'Drop the label, which nobody reads?', 'Xoá bản sao cũ?', 'Có gì cần đổi không anh?', 'Khi nào xong thì đăng luôn?', 'Không sao, đăng luôn?', 'Màu nào cũng được, in luôn?', 'Should I ask Shop which one it is?', 'Should I ask which one it is?', 'What we have now, ship it?', 'Show it to Mia, who is free?', 'Want me to say where it is?', 'Làm luôn nhé?', 'Add a line to say when it opens?', 'Have the app ask where they live?', 'Have Shop decide which ones go?', 'Ask what it costs?', 'The label, which nobody reads, goes?', 'Không ai dùng nữa, xoá đi?', 'Cái nào hỏng thì bỏ?', 'Khi nào khô thì treo?', 'Khi nào khô thì treo nhé?', 'Ai cũng thích, đăng nhé?', 'Không đổi gì, đăng đi?', 'Không còn ai dùng, tắt đi?', 'Không có gì sai, in đi?', 'Không gửi cho ai nhé?', 'Tạm chưa làm gì nhé?', 'Khi nào xong báo anh nhé?', 'Bao giờ xong thì đăng nhé?', 'Không sao đâu, đăng đi?', 'Cho bất kỳ ai xem?', 'Nhờ ai đó xem lại?', 'Gửi cho mấy anh em?', 'Give it to Anna, who will print it?', 'What Anna wrote, put it up?', 'It goes up no matter what?', 'Không mất gì đâu, xoá đi?', 'Giữ lại những gì đang chạy?', 'Bỏ hết tấm nào mờ?', 'Báo khách mở cửa ở đâu nhé?', 'Cho ai có link xem được nhé?', 'Báo giá bao nhiêu cũng được nhé?'])('"%s" is a yes or a no', (asks) => {
    expect(asksOpenly(`The page is ready. ${asks}`)).toBe(false)
  })
})
describe('a limit alone, with no yes and nothing to do in it', () => {
  it.each(['until six', 'By Friday.', 'only for the kitchen', 'just the first two', 'only Europe', 'only after the test', 'not in Europe', 'but not before nine', 'except the small ones', 'without the pictures', 'if Docs agrees', 'once the prices are in', 'đến sáu giờ', 'chỉ cho bếp thôi', 'trừ mấy cái nhỏ', 'không trước thứ sáu'])('"%s" is one', (words) => expect(isLimitAlone(words)).toBe(true))
  it.each(['yes, until six', 'open it until six', 'only open it for the kitchen', 'chỉ mở cho bếp thôi', 'wait until Monday', 'if it rains, close it', 'by the way', 'after all', 'not at all', 'once more', 'by all means', 'if you like', 'just now', 'just a second', 'until when?', 'without a doubt', 'tomorrow at ten', 'no', 'just so you know, Mia is away', 'only Docs, yes', 'chỉ soạn thư thôi', 'just draft the letter', 'only archive them'])('"%s" is none', (words) => expect(isLimitAlone(words)).toBe(false))
})

describe('"mấy" at the head is "those", and asks only where the rest asks', () => {
  it.each(['Mấy tấm đó của Ben.', 'Mấy cái ở biển là của vợ anh.', 'Mấy thư mục của mẹ thì để lại.', 'Mấy tấm của ông nội ở trong.', 'Mấy món chay thì má còn nấu', 'Mấy trang này xong rồi.', 'Mấy ngày qua bận quá.'])('"%s" asks nothing', (text) => { expect(isQuestion(text)).toBe(false) })
  it.each(['Mấy giờ rồi', 'Mấy giờ phải trả lời.', 'Mấy giờ thì phải chọn', 'Mấy tấm?', 'Mấy tấm', 'Mấy trang vậy', 'Mấy trang vậy.', 'Mấy ngày nữa xong', 'Mấy cái đó của ai', 'Mấy cái đó xong chưa', 'Mấy tấm đó có đẹp không', 'Mấy chuyến vào rồi?', 'Có mấy tấm?'])('"%s" does', (text) => { expect(isQuestion(text)).toBe(true) })
})

describe('a question that takes up what was said', () => {
  const SAID = 'Shop is done: the brass clock is on the windowsill.', NAMES = ['Shop', 'Harbor']
  it.each(['Where did we put the brass cloth?', 'Which windowsill?', 'Did you move the clocks?'])('"%s" does', (words) => { expect(takesUp(words, SAID, NAMES)).toBe(true) })
  it.each(['Are you coming to lunch?', 'What time is your train?', 'Is the shop open?', 'Are you done?', 'Where did we put it?'])('"%s" does not', (words) => { expect(takesUp(words, SAID, NAMES)).toBe(false) })
  it('nor does an everyday word that both have, or a name', () => {
    expect([takesUp('What time is your train?', 'The review takes a long time.', []), takesUp('How long is the break today?', 'The trail is four kilometres long today.', []), takesUp('Has Dana called you?', "Shop is done: Dana's list is printed.", []), takesUp('Mấy giờ anh về?', 'Hôm nay mấy giờ cũng được.', [])]).toEqual([false, false, false, false])
  })
  it('in Vietnamese too', () => { expect(takesUp('Mình để cái đèn lồng ở đâu?', 'Shop xong rồi: đèn lồng đỏ ở cạnh cửa.', NAMES)).toBe(true) })
})
