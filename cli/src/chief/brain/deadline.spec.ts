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
  it.each<[string, number | undefined, string]>([
    ['How long do I have to decide?', at(14, 30), 'About 24 minutes. Florist needs your answer by 2:30 pm.'], ['How much time do I have left?', at(14, 30), 'About 24 minutes. Florist needs your answer by 2:30 pm.'],
    ['What time does Florist need my answer?', at(14, 30), 'Florist needs your answer by 2:30 pm.'], ["What's the deadline?", at(14, 30), 'Florist needs your answer by 2:30 pm.'], ['When do I have to choose?', at(9, 0, 1), 'Florist needs your answer by 9 am tomorrow.'],
    ['How long do I have?', at(17), 'About 3 hours. Florist needs your answer by 5 pm.'], ['How long do I have to decide?', at(15, 25), 'About an hour and 20 minutes. Florist needs your answer by 3:25 pm.'],
    ['How long do I have to decide?', undefined, "Florist didn't give a deadline."], ['When do I have to answer?', at(14), "Florist's 2 pm deadline has passed."],
  ])('"%s"', async (heard, due, says) => {
    const id = await put(asks(due))
    expect([await say(heard), decisions.get(id)!.how]).toEqual([says, undefined])
  })
  it.each<[string, number | undefined, string]>([
    ['Anh còn bao lâu để quyết định?', at(14, 30), 'Còn khoảng 24 phút. Hạn trả lời Florist là 2 giờ 30 chiều.'], ['Mấy giờ phải trả lời?', at(14, 30), 'Hạn trả lời Florist là 2 giờ 30 chiều.'], ['Hạn chót là khi nào?', at(9, 0, 1), 'Hạn trả lời Florist là 9 giờ sáng mai.'], ['Còn bao lâu nữa?', undefined, 'Florist chưa cho biết hạn trả lời.'],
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
    expect(await say('Ask me again later.')).toBe("It has to be settled in 24 minutes, so I'll ask you before that.")
    expect(until(id)).toBe('14:22')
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
    expect(await say('So who moved it?')).toBe("Only the reminder changed. I'll ask again at 5 pm. Florist's deadline is still 8 pm.")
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
    expect(await say('Who moved the deadline?')).toBe("I don't see a change. Florist still needs your answer by 2:30 pm.")
  })
  it('the model hears both, each by whose it is', async () => {
    await put(asks(at(20))); await say('Remind me at 5.'); way = 'else'; seen = []
    await say('And what was it about?'); await say('Tell me more about the flowers.')
    const all = seen.join('\n')
    expect(all).toMatch(/Florist needs the answer by 31 Dec 20:00/)
    expect(all).not.toMatch(/Put off until/)
  })
})
