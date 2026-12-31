/** How long they have for a question, and when Chief asks it again, are two times (deadline.ts). Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { asksOnly } from './deadline.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Way } from './reads.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const START = new Date(2026, 11, 31, 14, 6).getTime(), at = (hour: number, minute = 0, days = 0): number => new Date(2026, 11, 31 + days, hour, minute).getTime()
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, florist: ChiefAgent, clock: number, voices: number, wrote: string, seen: string[], way: Way | undefined
beforeEach(async () => {
  clock = START; voices = 0; wrote = '<say>I see.</say>'; seen = []; way = 'later'
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices(); florist = reader.add('Florist'); reader.add('Tower')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices, lasts: async () => false }), devices, now, log: () => {}, trace: (step) => { if (process.env.WHY && step.code) process.stderr.write(`${step.code.join(' | ')}\n`); return step.id ?? 's' }, whom: async () => 4,
    session: { ask: async (text: string) => { seen.push(text); return { text: wrote, tokens: 1 } }, close: async () => {} },
    // The small model takes whatever they say for a wish to wait.
    reads: async ({ d }) => (way === undefined ? undefined : { options: d.options.map(() => 0.01), ways: { own: 0.01, later: 0.01, over: 0.01, else: 0.01, [way]: 0.95 } }),
  })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] /gu, '')).join(' ')
}
const asks = (due?: number, vi = false): Decision => decisions.add({
  kind: 'design', agent: florist.id, message: reader.write(florist, 'agent', 'Roses or tulips for the hall?').n, question: vi ? 'Hoa hồng hay hoa tulip cho sảnh?' : 'Roses or tulips for the hall?', options: vi ? ['Hoa hồng', 'Hoa tulip'] : ['Roses', 'Tulips'],
  facts: [], spoken: vi ? 'Sảnh cần hoa. Hoa hồng hay hoa tulip?' : 'The hall needs flowers. Roses, or tulips?', pick: 0, why: 'x', by: 'm', ...(due !== undefined && { due: new Date(due).toISOString() }),
} as never)
const put = async (d: Decision): Promise<string> => { const from = devices.clips.length; talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from); return d.id }
const until = (id: string): string | undefined => { const d = decisions.get(id)!; return d.how === 'later' ? new Date(d.until!).toTimeString().slice(0, 5) : undefined }

describe('a question about the time, or why now, puts nothing off', () => {
  it.each(['How long have I got to choose?', 'How much time is left?', 'Why must I choose right now?', 'Why not later?', 'What happens if I choose tomorrow?', 'Is it urgent?', 'Why does this need an answer this minute?', 'Does it have to be today?', 'When will you ask me again?', 'How long can I put it off',
    'Còn bao lâu để chọn?', 'Sao phải chọn ngay bây giờ?', 'Để tới mai thì có sao không?', 'Có gấp không?', 'Mấy giờ thì phải chọn'])('"%s", though the small model takes it for that', async (heard) => {
    const id = await put(asks(at(14, 40), /[ăâđêôơưàảãáạ]/iu.test(heard)))
    await say(heard)
    expect([decisions.get(id)!.how, devices.sends]).toEqual([undefined, []])
  })
  it.each(['This evening?', 'Tomorrow morning?', 'At nine?', 'This afternoon?', 'In an hour?', 'I wonder if the flowers can wait.', "I'm wondering whether this could wait until Friday.", 'Could it wait until Friday?', 'Can the hall wait a day?', 'Will this keep until Friday?', 'Do you think it can wait?', "I'm not sure whether that can wait.",
    'Tối nay hả?', 'Sáng mai?', 'Cái này đợi tới thứ sáu được không?', 'Không biết chuyện này có chờ được không.'])('nor does one that asks whether it may wait, or only names a time: "%s"', async (heard) => {
    for (const is of ['later', 'else'] as const) {
      way = is
      const id = await put(asks(at(20), /[ăâđêôơưàảãáạ]/iu.test(heard))); await say(heard)
      expect([is, decisions.get(id)!.how, devices.sends]).toEqual([is, undefined, []]); decisions.close(id, 'moved_on')
    }
  })
  it.each(['This evening?', 'Can they wait until Friday?', 'I wonder if all of that can wait.', 'Tối nay hả?'])('nor all that waits, right after they asked for it: "%s"', async (heard) => {
    way = 'else'
    const all = [asks(at(20)), asks(), asks()].map(({ id }) => id)
    await say('What is waiting for me?'); await say(heard)
    expect(all.map((id) => decisions.get(id)!.how)).toEqual([undefined, undefined, undefined])
  })
  it('nor does it wait with an order that was read back, or go: "This evening?"', async () => {
    way = 'else'
    const id = await put(asks(at(20))); await say('Tulips?'); way = 'later'; await say('This evening?')
    expect([decisions.get(id)!.how, devices.sends]).toEqual([undefined, []])
  })
  it('who does not know yet asks nothing', () => { for (const words of ["I don't know which one yet.", "I'm not sure what I want.", 'Not sure when I get to it.']) expect(asksOnly(words), words).toBe(false) })
  it('a time that Chief had asked for is the answer, however it is said', async () => {
    way = 'else'
    const id = await put(asks(at(20))); await say('Remind me before the deadline.'); way = 'later'
    expect(decisions.get(id)!.how).toBeUndefined(); await say('At five?')
    expect(until(id)).toBe('17:00')
  })
  it.each(['Ask me again later.', 'Remind me at 2:20.', 'Not now, later.', 'Can you ask me again later?', 'Later, okay?', 'What about later?', 'Is tomorrow okay?', 'Do you mind if we do it later?', 'Let me think about it.', 'How long have I got? Ask me again later.', 'Để lát nữa đi.', 'Lát hỏi lại được không?', 'Để tối nay được không?', 'This evening.', 'Can we wait with it until this evening?', 'Could you bring it back this evening?', 'I wonder if we could do it later.'])('and "%s" does', async (heard) => {
    const id = await put(asks(at(20), /[ăâđêôơưàảãáạ]/iu.test(heard)))
    await say(heard)
    expect(decisions.get(id)!.how).toBe('later')
  })
})

describe('how long they have, and until when, code says from the agent\'s own time', () => {
  // It was said as "by January 7".
  it.each(['It takes oak at 2 pm Thursday unless you say otherwise', 'It takes oak at 2 pm on December 31 unless you say otherwise'])('one of today that is over is not next week\'s: %s', async (fact) => {
    await put({ ...asks(undefined), facts: [fact] })
    expect(await say('What time does Florist need my answer?')).toBe("I haven't seen a deadline from Florist.")
  })
  it.each<[string, number | undefined, string]>([
    ['How long do I have to decide?', at(14, 30), 'About 24 minutes. Florist needs your answer by 2:30 pm.'], ['How much time do I have left?', at(14, 30), 'About 24 minutes. Florist needs your answer by 2:30 pm.'],
    ['What time does Florist need my answer?', at(14, 30), 'Florist needs your answer by 2:30 pm.'], ["What's the deadline?", at(14, 30), 'Florist needs your answer by 2:30 pm.'], ['When do I have to choose?', at(9, 0, 1), 'Florist needs your answer by 9 am tomorrow.'],
    ['How long do I have?', at(17), 'About 3 hours. Florist needs your answer by 5 pm.'], ['How long do I have to decide?', at(15, 25), 'About an hour and 20 minutes. Florist needs your answer by 3:25 pm.'],
    ['How long do I have to decide?', undefined, "I haven't seen a deadline from Florist."], ['When do I have to answer?', at(14), "Florist's 2 pm deadline has passed."],
  ])('"%s"', async (heard, due, says) => {
    const id = await put(asks(due))
    expect([await say(heard), decisions.get(id)!.how]).toEqual([says, undefined])
  })
  it.each<[string, number | undefined, string]>([
    ['Anh còn bao lâu để quyết định?', at(14, 30), 'Còn khoảng 24 phút. Hạn trả lời Florist là 2 giờ 30 chiều.'], ['Mấy giờ phải trả lời?', at(14, 30), 'Hạn trả lời Florist là 2 giờ 30 chiều.'], ['Hạn chót là khi nào?', at(9, 0, 1), 'Hạn trả lời Florist là 9 giờ sáng mai.'], ['Còn bao lâu nữa?', undefined, 'Chưa thấy Florist nói hạn trả lời.'],
  ])('"%s"', async (heard, due, says) => {
    await put(asks(due, true))
    expect(await say(heard)).toBe(says)
  })
  it.each(['How long do I have to cook the rice?', 'When does Florist need the list?', 'How long do I have to wait for the page?', 'What time is it?', 'Who changed the colour?'])('"%s" is about something else', async (heard) => {
    await put(asks(at(14, 30)))
    expect(await say(heard)).not.toMatch(/Florist needs your answer/)
  })
})

describe('when Chief asks again is no time of the agent\'s', () => {
  it('is never past the agent\'s own, and that is said', async () => {
    const id = await put(asks(at(14, 30)))
    expect(await say('Ask me again later.')).toBe("Florist needs your answer in 24 minutes, so I'll ask you before that.")
    expect(until(id)).toBe('14:22')
  })
  // "At 09:00" was said of the next morning, with no day (2026-12-31).
  it.each([[false, 'Ask me again tomorrow at nine.', 'When will you ask me again?', /^I.ll ask about .+ at 9 am tomorrow\.$/u], [true, 'Mai 9 giờ hỏi lại.', 'Khi nào nhắc lại?', /^Sẽ nhắc về .+ lúc 9 giờ sáng mai\.$/u]])('and when that is, they hear with its day', async (vi, later, when, says) => {
    await put(asks(undefined, vi)); await say(later); expect(await say(when)).toMatch(says)
  })
  it.each<[string, boolean, string]>([['Remind me at 4.', false, "4 pm would be too late. Florist needs your answer by 2:30 pm. I'll remind you at 2:22 pm."], ['Nhắc lại lúc 4 giờ chiều.', true, '4 giờ chiều thì muộn quá. Hạn trả lời Florist là 2 giờ 30 chiều. Chief sẽ nhắc lúc 2 giờ 22 chiều.']])('"%s", past it, is told so', async (heard, vi, says) => {
    await put(asks(at(14, 30), vi)); expect(await say(heard)).toBe(says)
  })
  it.each(['Remind me at 4.', 'Not now.', 'Some other time.'])('"%s": before it too', async (heard) => {
    const id = await put(asks(at(14, 30))); await say(heard)
    expect(until(id)! < '14:30').toBe(true)
  })
  it('at their own time where that is before it', async () => { const id = await put(asks(at(14, 30))); await say('Remind me at 2:20.'); expect(until(id)).toBe('14:20') })
  it('and asked about once it is put off, the agent\'s time is the agent\'s', async () => {
    await put(asks(at(20))); await say('Remind me at 5.')
    expect(await say('What time does Florist need my answer?')).toBe('Florist needs your answer by 8 pm.')
    expect(await say('Who changed that deadline?')).toBe("Only the reminder changed. I'll ask again at 5 pm. Florist's deadline is still 8 pm.")
    expect(await say('So who moved it?')).toBe('Still 8 pm. Only the reminder changed.')
  })
  it.each<[string, true | undefined]>([['Remind me at 5.', true], ['Ask me again in two hours.', true], ['This evening.', true], ['Can we do this tomorrow morning?', true], ['Nhắc lại lúc 5 giờ chiều.', true], ['Ask me again later.', undefined], ['Not now.', undefined], ['Let me think about it.', undefined],
    ['Some other time.', undefined], ['Hold on a second.', undefined], ['Để lát nữa đi.', undefined], ['Ask me again in a bit.', undefined]])('whose time it is stays with it: "%s"', async (heard, isSet) => {
    const id = await put(asks(undefined, /[ăâđêôơưàảãáạ]/iu.test(heard))); await say(heard)
    expect([decisions.get(id)!.how, decisions.get(id)!.isSet]).toEqual(['later', isSet])
    decisions.close(id, 'later'); expect(decisions.get(id)!.isSet).toBeUndefined()
  })
  it('one that Chief moved before the deadline is its own', async () => { const id = await put(asks(at(14, 30))); await say('Remind me at 4.'); expect([decisions.get(id)!.how, decisions.get(id)!.isSet]).toEqual(['later', undefined]) })
  // Nobody but Chief had put it off, and it said that nobody knew who (2026-12-31).
  it.each([['Ask me again later.', at(20), 'Who changed that deadline?', /^I moved my reminder to [\d:]+ [ap]m\. Florist's deadline is still 8 pm\.$/], ['Remind me at 4.', at(14, 30), 'Who moved it?', /^I moved my reminder to 2:22 pm\. Florist's deadline is still 2:30 pm\.$/],
    ['Để lát nữa đi.', at(20), 'Ai đổi hạn đó vậy?', /^Chief dời giờ nhắc sang .+\. Hạn trả lời Florist vẫn là 8 giờ tối\.$/]] as const)('where Chief chose the time it says that it was Chief: "%s"', async (heard, due, asked, says) => {
    await put(asks(due, /[ăâđêôơưàảãáạ]/iu.test(heard))); await say(heard)
    expect(await say(asked)).toMatch(says)
  })
  it('nobody is told that they changed what nobody changed', async () => {
    await put(asks(at(14, 30)))
    expect(await say('Who moved the deadline?')).toBe("Nobody changed it. It's still 2:30 pm.")
  })
  it('the model hears both, each by whose it is', async () => {
    await put(asks(at(20))); await say('Remind me at 5.'); way = 'else'; seen = []
    await say('And what was it about?'); await say('Tell me more about the flowers.')
    const all = seen.join('\n')
    expect(all).toMatch(/Florist needs the answer by 31 Dec 20:00/)
    expect(all).not.toMatch(/Put off until/)
  })
})

describe('nobody is told that there is no time, where Chief only does not know of one', () => {
  const knows = (fact: string, vi = false): Decision => { const { id } = asks(undefined, vi), d = decisions.get(id)!; d.facts.push(fact); return d }
  it.each<[string, boolean, string, string]>([
    ['The hall has to be ready by 5:40 p.m. today', false, 'How long do I have to decide?', "Florist mentioned 5:40 pm. I'm not sure that's the deadline."],
    ['The van is loaded before 9:15 am tomorrow', false, "What's the deadline?", "Florist mentioned 9:15 am tomorrow. I'm not sure that's the deadline."],
    ['Sảnh phải xong trước 5 giờ 40 chiều nay', true, 'Còn bao lâu để quyết định?', 'Florist có nhắc 5 giờ 40 chiều. Chưa chắc đó là hạn trả lời.'],
    ['Twelve tables, 14 vases', false, 'How long do I have to decide?', "I haven't seen a deadline from Florist."],
    ['5:40 p.m. today', false, 'How long do I have to decide?', "Florist mentioned 5:40 pm. I'm not sure that's the deadline."],
    ['The flower shop closes at 4 pm', false, 'How long do I have to decide?', "Florist mentioned 4 pm. I'm not sure that's the deadline."],
    ['Đến 5 giờ chiều chưa trả lời thì lấy hoa hồng', true, 'Còn bao lâu để quyết định?', 'Còn khoảng 3 tiếng. Florist sẽ lấy hoa hồng lúc 5 giờ chiều nếu chưa nghe trả lời.'],
    ['Cần 3 giờ để cắm hoa', true, 'Còn bao lâu để quyết định?', 'Chưa thấy Florist nói hạn trả lời.'],
    ['The vases came at 9:10 am', false, 'How long do I have to decide?', "I haven't seen a deadline from Florist."],
    ['The order failed at 13:05', false, 'How long do I have to decide?', "I haven't seen a deadline from Florist."],
    ['The van left before 9:10 am', false, 'How long do I have to decide?', "I haven't seen a deadline from Florist."],
    ['Cần 2 giờ để cắm hoa', true, 'Còn bao lâu để quyết định?', 'Chưa thấy Florist nói hạn trả lời.'],
    ['Mười hai bàn, 14 bình hoa', true, 'Hạn chót là mấy giờ?', 'Chưa thấy Florist nói hạn trả lời.'],
  ])('"%s"', async (fact, vi, heard, says) => { await put(knows(fact, vi)); expect(await say(heard)).toBe(says) })
})

describe('what an agent does by itself at a time is the time to answer it by', () => {
  const knows = (fact: string, vi = false): Decision => { const { id } = asks(undefined, vi), d = decisions.get(id)!; d.facts.push(fact); return d }
  it.each<[string, string]>([
    ['I will take the roses at 2:30 pm unless you say otherwise.', 'Florist will take the roses at 2:30 pm unless you say otherwise.'], ["I'll take the roses at 2:30 p.m. unless I hear from you.", 'Florist will take the roses at 2:30 pm unless you say otherwise.'], ['At 2:30 pm it will take the roses, unless you object.', 'Florist will take the roses at 2:30 pm unless you say otherwise.'],
    ['If you do not answer by 2:30 pm, Florist takes the roses.', 'Florist will take the roses at 2:30 pm unless you say otherwise.'], ["Florist is going to take the roses at 2:30 pm if it hears nothing.", 'Florist will take the roses at 2:30 pm unless you say otherwise.'],
    // Not in words that can be said again: that it needs an answer by then is so all the same.
    ["I'll use my own list at 2:30 pm unless you say otherwise.", 'Florist needs your answer by 2:30 pm.'],
  ])('"%s"', async (fact, does) => {
    await put(knows(fact))
    expect([await say('How long do I have to decide?'), await say('What time does Florist need my answer?'), await say('Who changed that deadline?')]).toEqual([`About 24 minutes. ${does}`, 'By 2:30 pm.', "Nobody changed it. It's still 2:30 pm."])
  })
  it.each<[string, string]>([
    ['Em sẽ lấy hoa hồng lúc 2 giờ 30 chiều trừ khi anh nói khác.', 'Florist sẽ lấy hoa hồng lúc 2 giờ 30 chiều nếu chưa nghe trả lời.'], ['Đến 2 giờ 30 chiều không ai trả lời thì lấy hoa hồng', 'Florist sẽ lấy hoa hồng lúc 2 giờ 30 chiều nếu chưa nghe trả lời.'], ['Em sẽ dùng danh sách của em lúc 2 giờ 30 chiều trừ khi anh nói khác.', 'Hạn trả lời Florist là 2 giờ 30 chiều.'],
  ])('"%s"', async (fact, does) => {
    await put(knows(fact, true))
    expect([await say('Còn bao lâu để quyết định?'), await say('Mấy giờ phải trả lời?'), await say('Ai đổi hạn đó vậy?')]).toEqual([`Còn khoảng 24 phút. ${does}`, 'Trước 2 giờ 30 chiều.', 'Chưa ai đổi. Vẫn là 2 giờ 30 chiều.'])
  })
  it.each<[string, string]>([
    ['Roses are the default at 2:30 pm', 'Florist will take roses at 2:30 pm unless you say otherwise.'], ['The default at 2:30 pm is roses.', 'Florist will take roses at 2:30 pm unless you say otherwise.'], ['The default is to wait until 2:30 pm', 'Florist needs your answer by 2:30 pm.'], ['The default is dark after 2:30 pm', 'Florist needs your answer by 2:30 pm.'], ['The default is that the shop picks at 2:30 pm', 'Florist needs your answer by 2:30 pm.'],
    ['Hoa hồng là mặc định lúc 2 giờ 30 chiều', 'Florist sẽ lấy hoa hồng lúc 2 giờ 30 chiều nếu chưa nghe trả lời.'], ['Mặc định lúc 2 giờ 30 chiều là không gửi', 'Hạn trả lời Florist là 2 giờ 30 chiều.'],
  ])('a default is one where the record has its time: "%s"', async (fact, does) => {
    const vi = /[ăâđêôơưàảãáạ]/iu.test(fact), { id } = asks(at(14, 30), vi); decisions.get(id)!.facts.push(fact)
    await put(decisions.get(id)!)
    expect(await say(vi ? 'Mấy giờ phải trả lời?' : 'What time does Florist need my answer?')).toBe(does)
  })
  it.each<[string, string]>([
    ["I'll take 12 roses at 2:30 pm unless you say otherwise.", 'Florist will take 12 roses at 2:30 pm unless you say otherwise.'], ["I'll raise the price to 20 dollars at 2:30 pm unless you say otherwise.", 'Florist will raise the price to 20 dollars at 2:30 pm unless you say otherwise.'],
    ['I will not send the card at 2:30 pm unless you say otherwise.', 'Florist will not send the card at 2:30 pm unless you say otherwise.'], ['I will wait until 2:30 pm unless you say otherwise.', 'Florist needs your answer by 2:30 pm.'], ['I will take the roses right after 2:30 pm unless you say otherwise.', 'Florist needs your answer by 2:30 pm.'], ['I will never take the roses before 2:30 pm unless you say otherwise.', 'Florist needs your answer by 2:30 pm.'],
  ])('its words stay as they are, or are left out: "%s"', async (fact, does) => {
    await put(knows(fact)); expect(await say('What time does Florist need my answer?')).toBe(does)
  })
  it.each<[string, string]>([['How long do I have to decide?', 'Who changed it?'], ['What time does Florist need my answer?', 'Did I change that?'], ['Who changed that deadline?', 'So who moved it?'], ['Còn bao lâu để quyết định?', 'Ai đổi vậy?']])('and "%s", then "%s", is of that time', async (first, second) => {
    const vi = /[ăâđêôơưàảãáạ]/iu.test(first)
    await put(knows(vi ? 'Em sẽ lấy hoa hồng lúc 2 giờ 30 chiều trừ khi anh nói khác.' : 'I will take the roses at 2:30 pm unless you say otherwise.', vi)); await say(first)
    expect(await say(second)).toMatch(/^(?:Nobody changed it\. It's still|Still|Chưa ai đổi\. Vẫn là) 2/u)
  })
  it('of two such times nobody knows which', async () => {
    const d = knows('I will take the roses at 2:30 pm unless you say otherwise.'); d.facts.push('I will take the tulips at 4 pm unless you say otherwise.'); await put(d)
    expect(await say('What time does Florist need my answer?')).toBe("I haven't seen a deadline from Florist.")
  })
  it('of another day too', async () => {
    await put(knows('I will take the roses tomorrow at 9:15 am unless you say otherwise.'))
    expect(await say("What's the deadline?")).toBe('Florist will take the roses at 9:15 am tomorrow unless you say otherwise.')
  })
  it.each(["I won't send the card at 2:30 pm unless you say so.", 'The list goes out at 2:30 pm by default', 'By default the lights turn off at 2:30 pm', 'Tower will take the roses at 2:30 pm if nobody answers', 'The shop will close at 2:30 pm if nobody answers', 'The default colour changes at 2:30 pm', 'The oven turns off at 2:30 pm unless it rains', 'I looked at the roses at 2:30 pm', 'The shop will open at 2:30 pm'])('"%s" says nothing of an answer', async (fact) => {
    await put(knows(fact))
    expect(await say('How long do I have to decide?')).toBe("Florist mentioned 2:30 pm. I'm not sure that's the deadline.")
  })
})

// They spoke of one agent's cookies, which had no question open: "Who changed that deadline?" was answered of another's, whose question Chief had put before them (2026-12-31).
describe('the time is of what is being talked of, and never of a question that only lies before them', () => {
  const spoken = async (heard: string, said: string): Promise<void> => { wrote = `<say>${said}</say>`; await say(heard); wrote = '<say>Let me see.</say>' }
  it.each<[string, boolean]>([['How long do I have to decide?', false], ['Who changed that deadline?', false], ["What's the deadline?", false], ['When do I have to answer?', false], ['Còn bao lâu để quyết định?', true], ['Ai đổi hạn đó vậy?', true]])('"%s", behind an answer of an agent with no question open: the model has it, and hears nothing of the other from code', async (heard, vi) => {
    await put(asks(at(17), vi))
    await (vi ? spoken('Tower cần gì vậy?', 'Tower cần chọn xe trước 8 giờ tối.') : spoken('What does Tower need for the vans?', 'Tower needs a van picked by 8 pm.'))
    const from = seen.length, said = await say(heard)
    expect([said, seen.length > from, devices.sends]).toEqual([expect.not.stringMatching(/Florist|5 pm|5 giờ/u), true, []])
  })
  it('and is theirs again as they come back to it', async () => {
    await put(asks(at(17))); await spoken('What does Tower need for the vans?', 'Tower needs a van picked by 8 pm.')
    expect(await say('What time does Florist need my answer?')).toMatch(/5 pm/)
    expect(await say('Who changed that deadline?')).toMatch(/5 pm/)
  })
  it('nor of another matter of the same agent, whose question is on the table', async () => {
    await put(asks(at(17))); await spoken('Did Florist paint the gate?', 'Florist painted the gate green.')
    const from = seen.length, said = await say('Who changed that deadline?')
    expect([said, seen.length > from]).toEqual([expect.not.stringMatching(/5 pm/u), true])
  })
  it('of two questions of one agent it is the one that they spoke of', async () => {
    const vans = decisions.add({ kind: 'design', agent: florist.id, message: reader.write(florist, 'agent', 'Red van or blue van?').n, question: 'Red van or blue van for the delivery?', options: ['Red van', 'Blue van'], topic: 'Delivery van', facts: [], spoken: 'Red van, or blue van?', pick: 0, why: 'x', by: 'm', due: new Date(at(20)).toISOString() } as never)
    await put(asks(at(17))); await spoken('Which delivery van did Florist mean?', 'Florist meant the red van or the blue van for the delivery.')
    expect([await say('How long do I have to decide?'), decisions.get(vans.id)!.how]).toEqual([expect.stringContaining('8 pm'), undefined])
  })
})

describe('no answer about the time is heard twice running', () => {
  it.each<[string, number | undefined, string | undefined]>([['How long do I have to decide?', undefined, 'The flower shop closes at 4 pm'], ['How long do I have to decide?', undefined, undefined], ['What time does Florist need my answer?', at(14, 30), undefined], ['Who changed that deadline?', at(14, 30), undefined], ['When do I have to answer?', at(14), undefined], ['Còn bao lâu để quyết định?', undefined, 'Tiệm hoa đóng cửa lúc 4 giờ chiều'], ['Mấy giờ phải trả lời?', at(14, 30), undefined], ['Còn bao lâu để quyết định?', undefined, undefined]])('"%s" (%s, %s)', async (heard, due, fact) => {
    const d = asks(due, /[ăâđêôơưàảãáạ]/iu.test(heard)); if (fact) decisions.get(d.id)!.facts.push(fact)
    await put(d)
    const said: string[] = []
    for (let n = 0; n < 4; n++) said.push(await say(heard))
    for (const [n, one] of said.entries()) expect([one !== '', one === said[n - 1]], said.join(' | ')).toEqual([true, false])
  })
  it('nor where they ask the same in other words', async () => {
    await put(asks(at(14, 30)))
    const said = [await say("What's the deadline?"), await say('What time does Florist need my answer?'), await say('Who moved the deadline?'), await say('Did I change the deadline?')]
    for (const [n, one] of said.entries()) expect(one, said.join(' | ')).not.toBe(said[n - 1])
  })
})

describe('a reminder with the name of what waits is set, whatever else is before them', () => {
  const others = (vi = false): { tower: Decision; hall: Decision } => {
    const tower = reader.agents().find(({ name }) => name === 'Tower')!
    const its = decisions.add({ kind: 'design', agent: tower.id, message: reader.write(tower, 'agent', 'Bell or horn?').n, question: vi ? 'Chuông hay còi cho cái đồng hồ?' : 'Bell or horn for the clock?', options: vi ? ['Chuông', 'Còi'] : ['Bell', 'Horn'], topic: vi ? 'Tiếng đồng hồ' : 'Clock sound', facts: [], spoken: vi ? 'Đồng hồ cần tiếng. Chuông hay còi?' : 'The clock needs a sound. Bell, or horn?', pick: 0, why: 'x', by: 'm' } as never)
    return { tower: decisions.get(its.id)!, hall: asks(undefined, vi) }
  }
  it.each<[string, boolean, string]>([
    ["Remind me about Tower's question at 6:05 p.m.", false, '18:05'], ['Remind me about Towers question at six zero five PM.', false, '18:05'], ['Remind me at 6:05 about Tower.', false, '18:05'], ["Remind me at 6:05 p.m. about Tower's question.", false, '18:05'], ["I'm busy, remind me about Tower's question at six.", false, '18:00'], ['Anh đang bận, 6 giờ chiều nhắc anh vụ của Tower.', true, '18:00'], ["Can you remind me about Tower's question at six?", false, '18:00'],
    ['Please remind me to answer Tower at 6:05.', false, '18:05'], ['Ask me about Tower again at six.', false, '18:00'], ['Remind me about the clock sound at six.', false, '18:00'], ['In half an hour, remind me about Tower.', false, '14:36'],
    ['Nhắc anh vụ của Tower lúc 6 giờ 5 chiều nhé.', true, '18:05'], ['6 giờ chiều nhắc anh câu hỏi của Tower nha.', true, '18:00'], ['Nhắc tôi về Tower lúc sáu giờ không năm chiều nay.', true, '18:05'], ['Nhắc anh trả lời Tower lúc 6 giờ chiều.', true, '18:00'],
  ])('"%s"', async (heard, vi, time) => {
    for (const isPut of [true, false]) {
      const { tower, hall } = others(vi)
      if (isPut) await put(hall)
      const said = await say(heard)
      expect([said, until(tower.id), decisions.get(tower.id)!.isSet, decisions.get(hall.id)!.how, seen.length, devices.sends.length].join(' | ')).toBe([said, time, true, undefined, 0, 0].join(' | '))
      expect(said).toMatch(vi ? /sẽ hỏi lại/ : /I will ask you/); expect(said).toMatch(vi ? /đồng hồ/i : /clock/i)
      for (const { id } of [tower, hall]) decisions.close(id, 'moved_on')
    }
  })
  it.each<[string, string]>([['Nhắc lại lúc 5 giờ chiều.', '17:00'], ['Nhắc lại lúc 5 giờ 20 chiều.', '17:20'], ['Ba tiếng nữa nhắc lại.', '17:06'], ['2 giờ nữa nhắc lại nhé.', '16:06'], ['Mai 9 giờ hỏi lại.', '09:00'], ['Nhắc lại sau 2 giờ.', '16:06'], ['Hỏi lại sau 1 giờ nhé.', '15:06'], ['1 giờ sau nhắc lại.', '15:06'], ['Nhắc lại sau 5 giờ chiều.', '17:00']])('and "5 giờ" is a time of the day, "5 giờ nữa" a while: "%s"', async (heard, time) => {
    const { id } = asks(undefined, true); await put(decisions.get(id)!); await say(heard); expect(until(id)).toBe(time)
  })
  it.each<[string, boolean, string]>([["Sure, I'll remind you about it at six.", false, 'Whatever Tower wants, do not let me forget it at six.'], ['Dạ, sáu giờ em sẽ nhắc.', true, 'Chuyện của Tower đừng để anh quên lúc sáu giờ.']])('and what the model alone promises of one is not said: "%s"', async (promise, vi, heard) => {
    way = 'else'; wrote = `<say>${promise}</say>`; others(vi); expect(await say(heard)).not.toMatch(/remind you about|sẽ nhắc/)
  })
  it('never past the time its agent has for it', async () => {
    const { tower } = others(); tower.due = new Date(at(18)).toISOString()
    expect(await say("Remind me about Tower's question at 6:30 pm.")).toBe("6:30 pm would be too late. Tower needs your answer by 6 pm. I'll remind you at 5:45 pm.")
    expect(until(tower.id)).toBe('17:45')
  })
  it.each(["Remind me about Tower's question at six. Go with the roses.", 'Remind me about Tower at six, and roses for the hall.', 'Remind me about Tower at six. Tell it to stop the bell.', 'Remind me about Tower at six and please tell it to stop.', 'Remind me about Tower at six, and stop the build.',
    'Nhắc anh vụ Tower lúc 6 giờ. Bảo nó dừng lại đi.', 'Nhắc anh vụ Tower lúc 6 giờ, còn sảnh thì hoa hồng.', 'Remind me about the meeting with Tower at three.', 'Remind me about my call with the Tower team at three.', 'Nhắc anh về cuộc họp với Tower lúc 3 giờ.', 'Nhắc lại chuyện Tower làm lúc 2 giờ.', 'Remind me about the thing Tower wrote at two.',
  ])('and what is said beside it, or is of something else, is not lost in it: "%s"', async (heard) => {
    way = 'else'
    const { tower, hall } = others(/[ăâđêôơưàảãáạ]/iu.test(heard)); await put(hall); await say(heard)
    expect([decisions.get(tower.id)!.how, seen.length + devices.sends.length + Number(decisions.get(hall.id)!.how === 'said') > 0 || devices.clips.at(-1)!.text.includes("can't set") || devices.clips.at(-1)!.text.includes('chưa đặt được')]).toEqual([undefined, true])
  })
  it.each(["Remind Tower about the clock at six.", 'Remind me at six to feed the cat.', 'Remind me what Tower said at six.', 'Remind me at six to feed the cat, and tell Tower to stop.', 'Nhắc Tower chuyện cái đồng hồ lúc 6 giờ.', 'Nhắc anh lúc 6 giờ cho mèo ăn.'])('and "%s" puts none of them off', async (heard) => {
    way = 'else'
    const { tower, hall } = others(/[ăâđêôơưàảãáạ]/iu.test(heard)); await put(hall); await say(heard)
    expect([tower, hall].map(({ id }) => decisions.get(id)!.how)).toEqual([undefined, undefined])
  })
})
