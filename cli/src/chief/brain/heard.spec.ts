import { describe, expect, it } from 'vitest'
import { against, asksDecided, asksPicture, asksSent, asksStuck, asksView, choiceOf, chooses, isAnswer, isNoise, isOrder, isQuestion, isYesOrNo, optionOf, putForward, saysWhat, shortOf, theirWords, tongueOf, within, wrongTongue } from './heard.js'

const beta = { options: ['Yes', 'Keep it closed'], spoken: 'The beta is ready. Open it to everyone tonight?' }
const all = (test: (text: string) => boolean, yes: string[], no: string[]): void => {
  for (const text of yes) expect(test(text), text).toBe(true)
  for (const text of no) expect(test(text), text).toBe(false)
}

describe('the language', () => {
  it('is that of what was just said, and goes on when the words are of both', () => {
    expect([tongueOf('mở bản beta đi'), tongueOf("who's stuck?", 'vi'), tongueOf('OK', 'vi'), tongueOf('ok'), tongueOf('uh', 'vi'), tongueOf('yes', 'vi')]).toEqual(['vi', 'en', 'vi', 'en', 'vi', 'en'])
  })
  it('of an answer is told from its words, not from a name in it', () => {
    expect(wrongTongue('Đã dừng việc dọn dẹp đến mai.', 'en')).toBe(true)
    expect(wrongTongue('The page "Giới thiệu" is done and live.', 'en')).toBe(false)
    expect(wrongTongue('Site has finished the page.', 'vi')).toBe(true)
    expect(wrongTongue('Site xong trang giá rồi.', 'vi')).toBe(false)
    expect(wrongTongue('Site.', 'vi')).toBe(false)
  })
})

it('a sound is no turn', () => all(isNoise, ['uh', 'Um...', 'hmm', 'Ờ', 'uh, um'], ['uh huh', 'mm-hmm', 'yes', 'ừ', 'uh yes', 'no']))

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
    for (const words of ['Yes.', 'Yeah let us do that one then.', "let's do it", 'yeah go ahead', 'uh huh', 'okay do it', 'ừ', 'được', 'Có, làm đi']) expect(choiceOf(open, words), words).toBe(0)
    for (const words of ['No.', 'nope', "don't", 'chưa', 'không']) expect(choiceOf(open, words), words).toBe(1)
    for (const words of ['yes but not Europe', 'is it ready', 'yes?', 'no idea', 'okay so what is it', 'maybe']) expect(choiceOf(open, words), words).toBeUndefined()
    expect(choiceOf({ options: ['Blue', 'White'], spoken: 'Blue or white?' }, 'yes')).toBeUndefined()
  })
  it('is "the second one" only where they heard the options in that order', () => {
    expect(choiceOf({ options: ['Blue', 'White'], spoken: 'Shall the logo be blue or white?' }, 'the second one')).toBe(1)
    expect(choiceOf({ options: ['Blue', 'White'], spoken: 'Shall the logo be white or blue?' }, 'the second one')).toBeUndefined()
    expect(choiceOf({ options: ['Bản xanh', 'Bản trắng'], spoken: 'Dùng bản xanh hay bản trắng?' }, 'cái đầu tiên')).toBe(0)
    expect(choiceOf(beta, 'the second one')).toBeUndefined()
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

it('a question is one with its mark or without', () => all(isQuestion, ["what's going on", 'who is stuck', 'Is it done', 'do you know why', 'Site xong chưa', 'có gì mới không', 'open it?', 'bao nhiêu test đã qua'],
  ['open it', 'do it', 'do the second one', 'yes', 'không', 'keep it closed', 'chưa', 'mở đi']))

describe('what they ask for', () => {
  it('is Chief\'s own view only when they ask for one', () => all(asksView,
    ['what would you do', 'What do you think?', "what's your pick", 'which one would you choose', 'should we open it', 'any advice?', 'what do you recommend', 'theo em thì sao', 'em nghĩ sao', 'nên chọn cái nào', 'có nên mở không?', 'cho xin ý kiến'],
    ['yes', 'open it', "what's Site doing", 'what do you need from me', 'what do you know about the site', 'how many checks passed', 'mở đi', 'Site tới đâu rồi', 'tell Docs to wait']))
  it('is the whole picture when it is about no one', () => all(asksPicture,
    ["what's going on?", "what's new", 'how is it going', "so, how's everything going", 'catch me up', 'anything new?', 'give me an update', 'what did I miss', 'có gì mới không', 'tình hình sao rồi', 'mọi thứ thế nào rồi', 'chief ơi, có gì mới không'],
    ["what's going on with Docs", "what's new on the beta", 'how is the site going', 'yes', 'tình hình bản beta sao rồi', "who's stuck"]))
  it('is who cannot go on', () => all(asksStuck, ["who's stuck?", 'is anyone blocked', 'which agents are waiting', 'có ai bị kẹt không', 'anybody having trouble?'], ['is the deploy stuck', 'what is Site waiting for'.replace('what', 'why'), 'Docs is stuck']))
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

describe('a yes to what was put forward', () => {
  const merge = { options: ['Hold the four and merge the rest', 'Merge all of them'], spoken: 'Four of them clash. Hold them, or merge all?' }
  it('is to that option, and to none when there was none', () => {
    for (const words of ['okay do that', 'yes', 'do that then', "let's go with that", 'go with your idea', 'as you say', 'agreed', 'làm vậy đi', 'ok làm thế đi', 'theo ý đó nhé', 'được đó']) {
      expect(choiceOf(merge, words, 0), words).toBe(0)
      expect(choiceOf(merge, words), words).toBeUndefined()
      expect(isYesOrNo(words), words).toBe(true)
    }
    // A no to what was put forward chooses nothing yet.
    expect(choiceOf({ options: ['Yes, open it', 'No, keep it closed'], spoken: 'Open it?' }, 'no', 1)).toBeUndefined()
    for (const words of ['do that for the US only', 'yes but hold two', 'merge all of them', 'do you think that is right']) expect(isYesOrNo(words), words).toBe(false)
  })
  it('is found in what Chief said when it said one of them', () => {
    expect(putForward(merge.options, 'I would hold the four and merge the rest: they undo each other.')).toBe(0)
    expect(putForward(merge.options, 'Hold the four and merge the rest, or merge all of them?')).toBeUndefined()
    expect(putForward(merge.options, 'I am not sure.')).toBeUndefined()
  })
  it('says nothing by itself, where an order does', () => {
    for (const words of ['only for the US', 'wait until Monday', 'hold two of them', 'mở cho nước Mỹ thôi']) expect(saysWhat(words), words).toBe(true)
    for (const words of ['okay do that', 'the other one', 'go with your idea', 'something else', 'yes', 'làm vậy đi']) expect(saysWhat(words), words).toBe(false)
  })
})

it('whether their word arrived is one question, however they ask it', () => {
  const names = ['Site', 'Price page']
  for (const text of ['did you send it?', 'did you send it yet', 'did it get it', 'did they get my answer', 'has it been sent', 'was it delivered', 'is it sent', 'did it go through', 'have you told them', 'đã gửi chưa', 'gửi chưa', 'gửi rồi chưa', 'nó nhận được chưa', 'em gửi chưa']) expect(asksSent(text, names), text).toEqual({})
  for (const text of ['did Site get it', 'has Site got my answer', 'Site nhận được chưa', 'gửi cho Site chưa']) expect(asksSent(text, names), text).toEqual({ of: 'Site' })
  for (const text of ['did the invoices go out', 'did you see the news', 'did Site finish the page', 'send it', 'is it done', 'Site xong chưa', 'did it work', 'did you send the invoices to the client']) expect(asksSent(text, names), text).toBeUndefined()
  for (const text of ['what did I decide', 'what have I decided so far', 'what did we say on the beta', 'mình quyết gì rồi', 'tôi đã chọn gì']) expect(asksDecided(text), text).toBe(true)
  for (const text of ['what did Site decide', 'what should I decide']) expect(asksDecided(text), text).toBe(false)
})
