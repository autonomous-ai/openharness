/** "Garden has to see them first.", to what another agent asks: who is to look is asked to, with their yes, and the question waits for them. Made-up words only. */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { lookAt, looksFirst } from './orderToOne.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
import type { ChiefAgent } from '../types.js'

let talk: Talk, decisions: Decisions, devices: FakeDevices, attic: ChiefAgent, garden: ChiefAgent, others: ChiefAgent[], way: string | undefined, odds: number
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: randomUUID(), text, ms: 2_000 } }); await pass(8_000); return devices.clips.slice(from).map((one) => one.text).join(' ') }
const asks = async (spoken: string, options: string[], kind = 'delete'): Promise<void> => {
  const d = decisions.add({ kind, agent: attic.id, message: 1, question: spoken, options, facts: [], spoken, pick: 0, why: 'x', yes: 0, no: 1 } as never)
  talk.line({ touch: 'next', decision: d.id }); await pass(8_000); expect(devices.clips.at(-1)!.text).toContain(spoken)
}
const got = () => devices.sends.map((one) => [one.agentId, one.text.split('\n')[0]])
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  devices = new FakeDevices(); way = 'later'; odds = 4
  const book = new Book(folder()), its = new FakeReader(), notes = await openNotes({ book, log: () => {} })
  others = ['Site', 'Garden'].map((name) => its.add(name)); garden = others[1]!; attic = its.add('Attic')
  decisions = await openDecisions({ book, reader: its, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader: its, decisions, notes, delivery: openDelivery({ reader: its, decisions, devices }), devices, session: { ask: async () => ({ text: '<say></say>', tokens: 1 }), close: async () => {} }, log: () => {},
    whom: async () => odds, orders: async () => undefined,
    // As the reader has it, 3 plays of 3: they want time for it.
    reads: async ({ heard }: { heard: string }) => (/first|trước/u.test(heard) && way ? { options: [0, 0], ways: { own: 0, over: 0, else: 0.01, later: 0, [way]: 0.98 } } : undefined),
  } as never)
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); its.write(attic, 'agent', 'Delete the 9 old photo folders?')
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })

describe('another one is to look first', () => {
  const ASKS = 'Delete the 9 old photo folders?', XOA = 'Xoá 9 thư mục ảnh cũ nhé?'
  it.each(['later', 'own', 'else', undefined])('they are asked whether to tell it, whatever the reader makes of it: %s', async (is) => {
    way = is; await asks(ASKS, ['Delete them', 'Leave them'])
    expect(await say('Garden has to see them first.')).toBe('Should I ask Garden to look at the 9 old photo folders first?'); expect(devices.sends).toEqual([])
    await say('Yes.'); expect(got()).toEqual([[garden.id, expect.stringMatching(/^look at the 9 old photo folders first/i)]])
    // What Attic asked waits for them still, and no yes of theirs was to that.
    expect(decisions.open().map(({ spoken }) => spoken)).toEqual([ASKS])
  })
  it.each(['Yes.', 'Okay.', 'Yes, go ahead.'])('and no second yes deletes them: "%s"', async (words) => {
    await asks(ASKS, ['Delete them', 'Leave them']); for (const one of ['Garden has to see them first.', 'Yes.', words, words]) await say(one)
    expect(devices.sends.filter(({ agentId, text }) => agentId === attic.id && !text.includes('Garden has to see them first'))).toEqual([])
  })
  it.each([['Delete them.'], ['Yes.', 'Delete them.']])('and behind it the delete is read back with that: %s %s', async (...all) => {
    await asks(ASKS, ['Delete them', 'Leave them']); await say('Garden has to see them first.'); let back = ''
    for (const one of all.filter((one) => one !== undefined)) back = await say(one)
    expect(back).toMatch(/Attic.*delete the 9 old photo folders.*Garden has to see them first/); expect(got().filter(([to]) => to === attic.id)).toEqual([])
  })
  // The others are not all of them: all nine had been read back, and the yes was to that (2027-01-01).
  it.each(['Anh cần hai cái cho cuốn lịch.', 'Mẹ còn cần ảnh cưới.'].flatMap((needs) => ['Xóa cả mấy cái còn lại.', 'Xóa hết mấy cái còn lại.', 'Xóa hết mấy cái kia đi.', 'Còn lại xóa hết.', 'Xoá hết đống còn lại.'].map((order) => [needs, order])))('"%s", and then "%s": what they need is in the read-back', async (needs, order) => {
    await asks(XOA, ['Xoá đi', 'Giữ lại']); await say(needs); const back = await say(order)
    expect(back).toMatch(/hai cái|cuốn lịch|ảnh cưới|còn lại|kia/u); expect(got()).toEqual([])
    for (const one of ['Ừ.', 'Ừ.']) await say(one)
    for (const [, text] of got()) expect(text).toMatch(/hai cái|cuốn lịch|ảnh cưới|còn lại|kia/u)
  })
  // With the folders named as all of them, or behind a no, it was in neither the read-back nor what Attic got (2027-01-01).
  it.each([
    ['Garden has to see all of them first.', ASKS, 'Delete them.', 'Yes.'], ['No, Garden needs to check the folders first.', ASKS, 'Delete them.', 'Yes.'],
    ['Garden phải xem hết tất cả trước đã.', XOA, 'Xoá đi.', 'Ừ.'], ['Không, Garden phải xem các thư mục trước đã.', XOA, 'Xoá đi.', 'Ừ.'],
  ])('"%s" is in the read-back, and in what goes', async (words, asked, order, yes) => {
    await asks(asked, asked === ASKS ? ['Delete them', 'Leave them'] : ['Xoá đi', 'Giữ lại']); await say(words); const back = await say(order)
    expect(back).toMatch(/Attic.*9 .*Garden.*(?:first|trước)/u); expect(got().filter(([to]) => to === attic.id)).toEqual([])
    await say(yes); expect(devices.sends.filter(({ agentId }) => agentId === attic.id).map(({ text }) => text).join()).toMatch(/Garden.*(?:first|trước)/u)
  })
  it('a no to that sends nothing, and the question is open', async () => {
    await asks(ASKS, ['Delete them', 'Leave them']); await say('Garden has to see them first.'); await say('No.')
    expect(devices.sends).toEqual([]); expect(decisions.open()).toHaveLength(1)
  })
  it('and in Vietnamese', async () => {
    await asks(XOA, ['Xoá đi', 'Giữ lại'])
    expect(await say('Garden phải xem trước đã.')).toMatch(/Garden.*xem 9 thư mục ảnh cũ trước.*\?$/u); await say('Ừ.'); expect(got()).toEqual([[garden.id, expect.stringMatching(/^xem 9 thư mục ảnh cũ trước/iu)]])
  })
  it('where the question names no thing, they hear that it was heard, and that it is open', async () => {
    await asks('Is it okay to go live?', ['Yes', 'No'], 'release'); const said = await say('Garden has to see it first.')
    expect(said).toContain('Got it.'); expect(said).not.toContain('ask again'); expect(decisions.open()).toHaveLength(1); expect(devices.sends).toEqual([])
  })
  it.each(['Garden has to see them first.', 'No, Garden needs to check the folders first.', 'Wait, Garden must look at them first.', 'Garden wants to see them.', 'Garden cần xem trước.', 'Garden needs to look first.', 'Garden has to have a look first.', "Garden's got to see them first.",
    'Yes, but Garden has to see them first.', 'Leave them, Garden has to see them first.', 'Let Garden see them first.', 'I want Garden to see them first.', 'Garden should see them first.', 'Để Garden xem trước đã.', 'Cho Garden xem trước.', 'Garden xem trước đã.', 'Garden nên xem trước.', 'I think Garden has to see them first.', 'First Garden has to see them.'])('"%s" has Garden look', (words) => expect(looksFirst(words, others, ASKS)).toBe(garden.id))
  it.each(['Garden has to see the dentist first.', 'Garden has to go first.', 'Let me see them first.', 'Garden, look at the map first.', 'Has Garden seen them?', 'Garden should print them first.', 'Garden does not have to see them.', 'Garden needs to review the photo.', 'Garden wants to check the old photo.', 'Garden needs to see it delete them.',
    'Garden không cần xem.', 'Garden không cần xem trước.', 'Let Garden see them.', 'Garden and Site have to see them first.'])('"%s" does not', (words) => expect(looksFirst(words, others, ASKS)).toBeUndefined())
  it.each([['Replace the map with the new one?', 'look at the map first'], ['Move the photos to the big disk?', 'look at the photos first'], ['Push the fix to the live page tonight?', 'look at the fix first'], ['Delete the old drafts now?', 'look at the old drafts first'], ['Turn off the backup?', 'look at the backup first'],
    ['Should I delete the old drafts?', 'look at the old drafts first'], ['Merge the branch?', 'look at the branch first'], ['Xoá 9 thư mục ảnh cũ đi nhé?', 'xem 9 thư mục ảnh cũ trước'], ['Gửi 40 thư mời cho khách được không?', 'xem 40 thư mời trước'], ['In 3 bản đồ mới nhé anh?', 'xem 3 bản đồ mới trước'], ['Em xoá mấy bản nháp cũ nhé?', 'xem mấy bản nháp cũ trước'], ['Gộp nhánh này nhé?', 'xem nhánh này trước'],
    ['Delete the folder with the backups?', 'look at the folder with the backups first'], ['Send your photo to Ben?', undefined], ['Want the 3 tests removed?', undefined], ['Is it okay to go live?', undefined], ['Crane or lynx?', undefined], ['Có cần nhắc lại không?', undefined], ['Delete it?', undefined], ['Xoá đi nhé?', undefined]])('"%s": %s', (spoken, words) => expect(lookAt(spoken)).toBe(words))
  it.each([['Yes, delete them.', /Attic.*delete.*Garden has to see them first/], ['Yes, then delete them.', /Attic.*delete.*Garden has to see them first/], ['Leave them.', /Leave them, sent to Attic/], ['No, leave them.', /Attic/]])('what is to the other question goes there, and never to Garden: "%s"', async (words, said) => {
    await asks(ASKS, ['Delete them', 'Leave them']); await say('Garden has to see them first.'); expect(await say(words)).toMatch(said); await say('Yes.')
    expect(got().filter(([to]) => to === garden.id)).toEqual([])
  })
  it.each(['Ask Garden.', 'Please tell Garden.', 'Yes, ask Garden.', 'Yes, tell Garden.', 'Okay, do that.', 'Sure, go ahead.', 'Yes, please.'])('and a yes to it has Garden look, and nothing else: "%s"', async (words) => {
    await asks(ASKS, ['Delete them', 'Leave them']); await say('Garden has to see them first.'); await say(words); await say('Yes.')
    expect(got()).toEqual([[garden.id, expect.stringMatching(/^look at the 9 old photo folders first/i)]])
  })
  it.each(['Ừ, bảo Garden đi.', 'Bảo Garden đi.', 'Ừ, để nó xem.', 'Ừ, bảo nó đi.'])('and so "%s"', async (words) => {
    await asks(XOA, ['Xoá đi', 'Giữ lại']); await say('Garden phải xem trước đã.'); await say(words); expect(got()).toEqual([[garden.id, expect.stringMatching(/^xem 9 thư mục ảnh cũ trước/iu)]])
  })
  it.each(['Yes, but quickly.', 'Yes, ask Garden today.', 'Yes, and tell me when it is done.'])('a yes with more is no yes to the other question: "%s"', async (words) => {
    await asks(ASKS, ['Delete them', 'Leave them']); await say('Garden has to see them first.'); await say(words); await say('Yes.'); expect(got().filter(([to]) => to === attic.id)).toEqual([])
  })
  it('"Send it." is to what would be sent', async () => {
    await asks('Send the newsletter to all 40 customers?', ['Send it', 'Hold it'], 'send'); await say('Garden has to see it first.'); expect(await say('Send it.')).toMatch(/Attic.*Garden has to see it first/); await say('Yes.'); expect(got().filter(([to]) => to === garden.id)).toEqual([])
  })
  it('"Yes, but Garden has to see them first." has Garden look too', async () => {
    await asks(ASKS, ['Delete them', 'Leave them']); expect(await say('Yes, but Garden has to see them first.')).toBe('Should I ask Garden to look at the 9 old photo folders first?'); expect(devices.sends).toEqual([])
  })
  it('nor in Vietnamese', async () => {
    await asks(XOA, ['Xoá đi', 'Giữ lại']); await say('Garden phải xem trước đã.'); await say('Xoá đi.'); await say('Ừ.'); expect(got().filter(([to]) => to === garden.id)).toEqual([])
  })
})
describe('a yes behind what was put off', () => {
  const LATER = "I'll ask again in an hour."
  it('hears that nothing waits for it, and when it is asked again', async () => {
    await asks('Delete the 9 old photo folders?', ['Delete them', 'Leave them']); expect(await say('Later.')).toBe(LATER)
    for (const yes of ['Yes.', 'Yeah.']) expect(await say(yes)).toMatch(/^Nothing waits for a yes now\. I.*ask .*(?:hour|minutes)/)
    expect(devices.sends).toEqual([])
  })
  it.each(['Vâng.'])('and in Vietnamese: "%s"', async (words) => {
    await asks('Xoá 9 thư mục ảnh cũ nhé?', ['Xoá đi', 'Giữ lại']); await say('Để sau.'); expect(await say(words)).toMatch(/^Giờ không có gì chờ trả lời\./); expect(devices.sends).toEqual([])
  })
  it('but not where another question is open', async () => {
    decisions.add({ kind: 'other', agent: garden.id, message: 1, question: 'Print the 3 new maps?', options: ['Print them', 'Not now'], facts: [], spoken: 'Print the 3 new maps?', pick: 0, why: 'x', yes: 0, no: 1 } as never)
    await asks('Delete the 9 old photo folders?', ['Delete them', 'Leave them']); await say('Later.'); expect(await say('Yes.')).not.toContain('Nothing waits'); expect(devices.sends.filter(({ agentId }) => agentId === attic.id)).toEqual([])
  })
  it.each(['Okay.', 'Good.'])('but "%s" only takes note of it', async (words) => {
    await asks('Delete the 9 old photo folders?', ['Delete them', 'Leave them']); await say('Later.'); expect(await say(words)).toBe('')
  })
})
