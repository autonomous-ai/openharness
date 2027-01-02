/** What the model answered is what they hear: code cuts none of it for something else that waits, and puts no sentence of its own in its place. Made-up words only. */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Decision } from '../types.js'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { plain } from './heard.js'
import { openNotes } from './notes.js'
import { keptBy } from './standsWith.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, written } from './testing/fakes.js'

/** Every write of the book asks the system when this process started, by a process of its own. That is the same all through: it is asked once. */
vi.mock('../../lib/processLiveness.js', async (original) => {
  const real = await original<typeof import('../../lib/processLiveness.js')>(), its = real.processLockIdentity(process.pid)
  return { ...real, processLockIdentity: (pid: number) => (pid === process.pid ? its : real.processLockIdentity(pid)) }
})

let devices: FakeDevices, reader: FakeReader, decisions: Decisions, talk: Talk, says: string[], asks: number, isOrder: boolean | undefined, borne: (one: string) => boolean, found: boolean, odds: number, put: string, made: string[]
const begin = async (): Promise<void> => {
  const book = new Book(folder())
  ;[reader, devices, says, asks, isOrder, borne, found, odds, made] = [new FakeReader(), new FakeDevices(), [], 0, false, () => true, false, 7, []]
  for (const name of ['Lamp', 'Otter', 'Ribbon']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const delivery = openDelivery({ reader, decisions, devices, fits: async () => 'so', settles: async () => 'send' })
  const session = { ask: async (text: string) => { asks++; put = text; const turn = talk.turn(); if (asksIt && turn) { const { words, to } = asksIt; asksIt = undefined; await delivery.ask(turn, { agents: [to], words, isWanted: true }) } if (found) Object.assign(talk.turn()!, { looks: ['read_agent'], hasFound: true }); return { text: written(`${says.length > 1 ? says.shift()! : says[0]!}`, text), tokens: 1 } }, close: async () => {} }
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {},
    reads: async ({ d }) => (reading === undefined ? undefined : { options: d.options.map(() => 0.01), ways: { own: 0.01, later: 0.01, over: 0.01, else: 0.95 } }), orders: async () => isOrder, touches: async ({ heard }) => { judged.push(heard); return judge(heard) }, whom: async () => odds, claims: async ({ sentences }) => sentences.filter((one) => !struck.test(one)), wroteSo: async ({ sentence, who, wrote }) => { read = { who, wrote }; return !made.includes(sentence) }, bears: async ({ sentences }) => sentences.filter(borne), tells: async () => isTold,
  })
}
let reading: 'else' | undefined
/** What the model says is the answer that they wanted an agent asked for. */
let isTold = false
/** What the judge of whether their words bear on what is asked says: undefined where it says nothing in time. */
let judge: (heard: string) => boolean | undefined = () => true, judged: string[] = []
beforeEach(() => { judge = (heard) => !/noodles|dentist|dog needs|nha sĩ|last bus|What is Lamp|What time|lunch|game last/.test(heard); judged = [] })
/** What the reader of claims takes for untrue. */
let struck = /^(?!)/u
beforeEach(() => { struck = /^(?!)/u })
/** What the model has an agent asked with its next answer. */
let asksIt: { to: string; words: string } | undefined
beforeEach(() => { asksIt = undefined })
beforeEach(() => { reading = undefined })
let read: { who: readonly string[]; wrote: readonly string[] } | undefined
beforeEach(() => { read = undefined })
/** No row waits for a real clock: time goes on as a row lets it, and only once all that has begun is through. Real waits had this file take 400 s (2027-01-02). */
beforeEach(() => { vi.useFakeTimers({ now: Date.now(), toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }) })
beforeEach(begin)
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const STEP_MS = 10, STILL_MS = 2_000, SILENT_MS = 60_000
/** Nothing is being read or written, and nobody has more to do. */
const through = async (): Promise<void> => { for (let calm = 0; calm < 2; calm++) { await new Promise((done) => setImmediate(done)); if (process.getActiveResourcesInfo().some((one) => one.startsWith('FSReq'))) calm = -1 } }
/** [ms] go by, and what Chief is at comes to its end. */
const passes = async (ms: number, isOpen = false): Promise<void> => {
  await through()
  for (let gone = 0; gone < ms || (!isOpen && talk.turn()); gone += STEP_MS) {
    if (gone >= ms + STILL_MS) throw new Error('it still answers')
    await vi.advanceTimersByTimeAsync(STEP_MS)
    await through()
  }
}
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: randomUUID(), text } })
  for (let gone = 0; !(devices.clips.length > from && !devices.clips.at(-1)!.more); gone += STEP_MS) { if (gone > SILENT_MS) throw new Error('nothing is said'); await passes(STEP_MS, true) }
  return devices.clips.slice(from).map(({ text: one }) => one.replace(/\[\w+\] ?/g, '')).join(' ')
}
const agent = (name: string) => reader.agents().find((one) => one.name === name)!
const waits = (name: string, spoken: string, more: Partial<Decision> = {}): Decision => decisions.add({ kind: 'design', agent: agent(name).id, message: reader.write(agent(name), 'agent', spoken).n, question: spoken, options: ['Yes', 'No'], facts: [], spoken, pick: 0, why: 'x', ...more })

it('a question that waits comes after their next word where there is no room for it behind the answer', async () => {
  const d = waits('Ribbon', 'The ribbon for it is cut to length, and lies ready beside the two boxes in the hall. Tie the ribbon on the small box, or the tall one?', { options: ['The small box', 'The tall one'], topic: 'Market ribbon' })
  const answer = 'Monday went well. Eleven stalls are booked, and the band is paid until late in the evening.'
  says = [`${answer} Tie the ribbon on the small box, or the tall one?`]
  expect(await say('how is the market going')).toBe(answer)
  expect(decisions.get(d.id)!.how).toBeUndefined()
  // It comes behind the next one.
  says = ['Glad to hear it.']
  expect(await say('good, thanks')).toContain('Tie the ribbon on the small box, or the tall one?')
})
it.each([['when did Otter send the crates', 'Nobody has said when the crates went.'], ['Otter gửi mấy cái thùng khi nào vậy', 'Chưa ai nói mấy cái thùng đi lúc nào.']])('that nobody has said it is said as the model says it: "%s"', async (heard, answer) => {
  found = true
  reader.write(agent('Otter'), 'agent', 'Four of the six crates are painted.', { state: 'working' })
  says = [answer]
  expect(await say(heard)).toContain(answer.replace(/[.]$/, ''))
})
it.each([['Otter, paint the gate red. How many crates are painted?', 'Four crates are painted.'], ['Otter sơn cổng màu đỏ nha. Sơn được mấy thùng rồi?', 'Bốn thùng sơn xong rồi.']])('beside an order that did not go the answer to their question is heard too: "%s"', async (heard, answer) => {
  isOrder = true
  says = [answer]
  const heardNow = await say(heard)
  expect(heardNow).toContain(answer)
  expect(heardNow.replace(answer, '')).toMatch(/Otter/)
  expect(devices.sends).toEqual([])
  // What nothing bears out is not said, as before.
  borne = () => false
  expect(await say(heard)).not.toContain(answer)
})
it.each([['Ask Otter how many crates are painted.', 'Otter says four crates are painted.'], ['Ask Otter how many crates there are.', 'There are four crates.'], ['Hỏi Otter có mấy thùng.', 'Otter nói có bốn thùng.']])('and a count that was just said is heard whole, and asked of nobody: "%s"', async (heard, answer) => {
  isOrder = isTold = true; says = [answer]
  const all = await say(heard); isTold = false
  expect(all).toBe(answer); expect(devices.sends).toEqual([])
})
it.each([['how is it going', 'Ribbon found two wrong labels.', 'Tell Otter to fix them. How many crates are painted?', 'Four crates are painted.', 'Fix what?'], ['sao rồi', 'Ribbon thấy hai nhãn sai.', 'Bảo Otter sửa nó đi. Sơn được mấy thùng rồi?', 'Bốn thùng sơn xong rồi.', 'Sửa cái gì?']])('and where that order says no more than "them" of what another had, they are asked what behind it: "%s" "%s" "%s"', async (before, told, heard, answer, which) => {
  says = [told]; await say(before)
  isOrder = true; says = [answer]
  expect(await say(heard)).toBe(`${answer} ${which}`); expect(devices.sends).toEqual([])
})
it.each([
  ['Otter, no more emojis on the page. How many crates are painted?', 'Four crates are painted, and the fifth one is drying in the yard since noon.', /Nothing went to Otter yet|I didn't send/],
  ['Otter bỏ hết hình cười trên trang nha. Sơn được mấy thùng rồi?', 'Bốn thùng sơn xong rồi, còn thùng thứ năm đang phơi ngoài sân từ trưa tới giờ.', /Chưa gửi/],
])('and that it did not go is heard however long the answer is: "%s"', async (heard, answer, unsent) => {
  isOrder = true
  says = [answer]
  const short = await say(heard)
  expect(short).toMatch(unsent)
  expect(short).toContain(answer)
  // A longer one gives way to it.
  says = [`${answer} ${answer.replace(/^\S+/, 'Seven')} ${answer.replace(/^\S+/, 'Nine')}`]
  expect(await say(heard.replace('emojis', 'smileys').replace('hình cười', 'mặt cười'))).toMatch(unsent)
})
it.each([
  ['Tell Otter to paint the gate red. How many crates are painted?', 'Four crates are painted.', "I didn't send"],
  ['Bảo Otter sơn cổng màu đỏ. Sơn được mấy thùng rồi?', 'Bốn thùng sơn xong rồi.', 'Chưa gửi'],
])('nor is an order in plain words lost behind the answer: "%s"', async (heard, answer, unsent) => {
  says = [answer]
  const all = await say(heard)
  expect(all).toContain(answer)
  expect(all).toMatch(new RegExp(`${unsent}|${unsent === 'Chưa gửi' ? 'Otter.*nhé' : 'Otter.*\\?'}`))
  expect(devices.sends).toEqual([])
})
it('asked about the very agent whose question waits, they hear that question at once', async () => {
  waits('Ribbon', 'The ribbon for it is cut to length, and lies ready beside the two boxes in the hall. Tie the ribbon on the small box, or the tall one?', { options: ['The small box', 'The tall one'], topic: 'Market boxes' })
  says = ['Ribbon has finished the hall and swept the floor, and one thing is still open. Tie the ribbon on the small box, or the tall one?']
  expect(await say('how is Ribbon doing')).toContain('Tie the ribbon on the small box, or the tall one?')
})
it.each(['is Otter done yet', 'what is Otter doing', 'did Otter finish the crates', 'is Otter stuck'])('whether one is at it or done is told by what code knows, where the model has seen nothing: "%s"', async (heard) => {
  found = true
  reader.write(agent('Otter'), 'agent', 'Four of the six crates are painted.', { state: 'working' })
  says = ['Nobody has said whether Otter is done.']
  expect(await say(heard)).toContain('Four of the six crates are painted')
})
it('of two that Chief came for the second waits for their asking where they had been at something else, and is not lost', async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  try {
    await talk.close()
    decisions.stop()
    await begin()
    decisions.follow(() => talk.changed())
    talk.line({ pro: true, quiet: false })
    talk.line({ locked: false })
    waits('Ribbon', 'The ribbon for it is cut to length, and lies ready beside the two boxes in the hall. Tie the ribbon on the small box, or the tall one?', { options: ['The small box', 'The tall one'], topic: 'Market ribbon' })
    waits('Lamp', 'The hall lamp flickers since this morning, and the shop shuts at noon. Buy the brass lamp, or the glass one?', { options: ['The brass lamp', 'The glass one'], topic: 'Hall lamp' })
    await vi.advanceTimersByTimeAsync(20_100)
    expect(devices.clips.at(-1)?.text).toMatch(/^(?:\[\w+\] )?Two things/)
    const heard = async (text: string): Promise<string> => {
      const from = devices.clips.length
      talk.line({ heard: { id: randomUUID(), text } })
      await vi.advanceTimersByTimeAsync(100)
      return devices.clips.slice(from).map(({ text: one }) => one).join(' ')
    }
    says = ['Monday went well. Eleven stalls are booked, and the band is paid until late in the evening. Tie the ribbon on the small box, or the tall one?']
    expect(await heard('how did the market go')).not.toContain('?')
    says = ['Good.']
    expect(await heard('good, thanks')).toContain('Tie the ribbon on the small box, or the tall one?')
    expect(await heard('the small one')).not.toContain('lamp')
    expect(await heard('What else?')).toContain('uy the brass lamp, or the glass one?')
  } finally { vi.useRealTimers() }
})
it.each([
  ['Thanks for that. Can you tell Otter to paint the fence?', 'The fence is still bare.', 'fence?'],
  ['The gate looks great. Can Otter paint the fence too?', 'The fence is still bare.', 'Otter paint the fence'],
  ['Cổng đẹp rồi đó. Bảo Otter sơn luôn hàng rào được không?', 'Hàng rào chưa sơn.', 'hàng rào'],
])('what did not go is told by the order in it, and not by what stands before that: "%s"', async (heard, answer, order) => {
  isOrder = true
  says = [answer]
  expect((await say(heard)).replace(answer, '')).toContain(order.replace('?', ''))
})
it.each([
  ['I told Otter to paint the gate red. Is it done?', 'The gate is red since ten.'],
  ['Otter is doing great. How many crates are painted?', 'Four crates are painted.'], ['I spoke with Otter. Is it done?', 'The gate is red since ten.'], ['I like what Otter did. How many crates are painted?', 'Four crates are painted.'],
  ['Otter painted the gate. How many crates are painted?', 'Four crates are painted.'], ['Otter keeps deleting things. How many crates are painted?', 'Four crates are painted.'], ['Otter paints the gate today. How many crates are painted?', 'Four crates are painted.'], ['Otter sơn cổng rồi. Sơn được mấy thùng rồi?', 'Bốn thùng sơn xong rồi.'],
  ['Never mind Otter. What is Lamp doing?', 'Lamp is on the hall light.'],
  ['Hồi nãy có bảo Otter sơn cổng. Xong chưa vậy?', 'Cổng đỏ từ mười giờ rồi.'], ['Anh bảo Otter sơn cổng màu đỏ rồi. Xong chưa?', 'Cổng đỏ từ mười giờ rồi.'], ['Bảo Otter sơn cổng màu đỏ rồi. Xong chưa vậy?', 'Cổng đỏ từ mười giờ rồi.'],
])('where nobody can say whether an order is in it, none is said to be unsent: "%s"', async (heard, answer) => {
  isOrder = undefined
  says = [answer]
  const all = await say(heard)
  expect(all).toContain(answer)
  expect(all).not.toMatch(/didn't send|Nothing went|Chưa gửi/)
})
it.each([['I told Otter to paint the gate red. Is it done?', 'The gate is red since ten.'], ['Anh bảo Otter sơn cổng màu đỏ rồi. Xong chưa?', 'Cổng đỏ từ mười giờ rồi.'], ['Bảo Otter sơn cổng màu đỏ rồi. Xong chưa vậy?', 'Cổng đỏ từ mười giờ rồi.']])('nor where the reader takes what they had told it for an order: "%s"', async (heard, answer) => {
  isOrder = true; says = [answer]
  expect([await say(heard), devices.sends]).toEqual([answer, []])
})
it.each(['did Otter change the price on the page', 'does Otter have the key to the shed', 'has Otter told Ribbon about the gate'])('what one did, or has, is not answered by how it stands: "%s"', async (heard) => {
  found = true
  reader.write(agent('Otter'), 'agent', 'Four of the six crates are painted.', { state: 'working' })
  says = ['Nobody has said that.']
  const all = await say(heard)
  expect(all).toContain('Nobody has said that')
  expect(all).not.toContain('crates')
})
it.each([
  ['Tell Otter to paint the gate red. How many crates are painted?', 'Four crates are painted.', 'how many', 'paint the gate red'],
  ['Bảo Otter sơn cổng màu đỏ. Sơn được mấy thùng rồi?', 'Bốn thùng sơn xong rồi.', 'mấy thùng', 'sơn cổng màu đỏ'],
])('the question that was answered is no part of the order that is offered: "%s"', async (heard, answer, question, order) => {
  says = [answer]
  expect((await say(heard)).replace(answer, '').toLowerCase()).not.toContain(question)
  says = ['Good.']
  await say(heard.startsWith('Tell') ? 'yes' : 'ừ')
  expect(devices.sends.map((one) => one.text.split('\n')[0]!.toLowerCase().replace(/[.]$/, ''))).toEqual([order])
})
it.each([
  ['Tell Otter to paint the gate. Use the red one. How many crates are painted?', 'Four crates are painted.', 'yes', 'paint the gate. use the red one'],
  ['Bảo Otter sơn hàng rào. Dùng màu đỏ nha. Được mấy thùng rồi?', 'Bốn thùng sơn xong rồi.', 'ừ', 'sơn hàng rào. dùng màu đỏ nha'],
])('an order of two sentences goes whole: "%s"', async (heard, answer, yes, order) => {
  says = [answer]
  await say(heard)
  says = ['Good.']
  await say(yes)
  expect(devices.sends.map((one) => one.text.split('\n')[0]!.toLowerCase().replace(/[.]$/, ''))).toEqual([order])
})
it.each([
  ['Otter did a great job. Can you have it paint the fence too?', 'The fence is still bare.', 'paint the fence'],
  ['Otter painted the gate. Tell it to do the fence too. How many crates are done?', 'Four crates are done.', 'do the fence'],
  ['Otter xong cổng rồi. Bảo nó sơn hàng rào luôn. Được mấy thùng rồi?', 'Bốn thùng xong rồi.', 'sơn hàng rào'],
])('nor is what did not go told by a remark before it: "%s"', async (heard, answer, order) => {
  isOrder = true
  says = [answer]
  expect((await say(heard)).replace(answer, '')).toContain(order)
})
it.each([
  ['Thanks for that. Can you tell Otter to paint the fence?', 'The fence is still bare.', 'paint the fence'],
  ['Cổng đẹp rồi đó. Bảo Otter sơn luôn hàng rào được không?', 'Hàng rào chưa sơn.', 'hàng rào'],
])('a plain order behind a remark is not lost where nobody can say: "%s"', async (heard, answer, order) => {
  isOrder = undefined
  says = [answer]
  expect((await say(heard)).replace(answer, '')).toContain(order)
})
it('a sentence with a word of those who build it is heard with the rest of the answer', async () => {
  says = ['Two specs still fail on the branch. The price page is live.']
  expect(await say('Give me an update on the price page that we are doing')).toBe(says[0])
  expect(asks).toBe(1)
})
it.each([
  ['what happened last week', 'Nobody has said anything of last week.'],
  ['what happened last month', 'I have no notes from last month, only from this one.'],
  ['tháng trước có gì', 'Chưa ai nói gì về tháng trước.'],
])('that there is nothing from that time is heard as the model says it: "%s"', async (heard, answer) => {
  says = [answer]
  expect(await say(heard)).toBe(answer)
})
it.each([
  ['how far is the gate, and wake me for it at nine', 'The gate is half painted.', "I'll remind you at nine.", "can't set reminders"],
  ['cái cổng tới đâu rồi, chín giờ gọi dậy coi nha', 'Cổng sơn được một nửa.', 'Chín giờ em sẽ nhắc anh.', 'chưa đặt được lời nhắc'],
])('of an answer that promises a reminder only the promise goes: "%s"', async (heard, answer, promise, none) => {
  says = [`${answer} ${promise}`]
  const all = await say(heard)
  expect(all).toContain(answer)
  expect(all).toContain(none)
  expect(all).not.toContain(promise)
})
it.each([
  ['did anything break last week', 'Nothing was broken last week.', 'I have no record of last week.'],
  ['did we release anything last month', 'There was no release last month.', 'I have no record of last month.'],
  ['what happened last month', 'I have no notes from last month, but the shop moved to a new server.', 'I have no record of last month.'],
  ['tuần trước có gì hỏng không', 'Không có gì hỏng tuần trước.', 'Không có ghi chép tuần trước.'],
  ['did anything break last week', 'I have no notes of anything breaking last week, so it was a quiet one.', 'I have no record of last week.'],
  ['did anything break last week', 'I have no notes from last week, and nothing broke.', 'I have no record of last week.'],
  ['what did we do last week', 'I have no notes from last week, probably it was quiet.', 'I have no record of last week.'],
  ['what did we do last week', 'I have no notes from last week: nothing happened.', 'I have no record of last week.'],
  ['what did we do last week', 'I have no notes from last week. Which project do you mean?', 'I have no notes from last week. Which project do you mean?'],
  ['tuần trước mình làm gì', 'Không có ghi chép tuần trước, chắc là tuần yên ắng.', 'Không có ghi chép tuần trước.'],
  ['tuần trước có gì hỏng không', 'Không có ghi chép nào, nên chắc không có gì hỏng.', 'Không có ghi chép tuần trước.'],
])('but that nothing happened then is more than anybody knows: "%s"', async (heard, answer, none) => {
  says = [answer]
  expect(await say(heard)).toBe(none)
})
it.each([
  ['Give me an update on the price page that we are doing', 'The refactor of the parser is merged to main. CI is red on two specs. The new prices are on the page now.', 'The new prices are on the page now.'],
  ['how is Falcon doing', 'Three specs fail on the branch. You can use the new menu since noon. Want it on the phone too?', 'You can use the new menu since noon. Want it on the phone too?'],
])('where there is no room for all of it what is plain comes first: "%s"', async (heard, answer, plain) => {
  says = [answer]
  expect(await say(heard)).toContain(plain)
  expect(asks).toBe(1)
})
it.each([
  ['how is Falcon doing', 'The build is green on CI. The PR waits for a rebase. After that it can go live.', 'The PR waits for a rebase. After that it can go live.'],
  ['how is Falcon doing', 'CI is red on two specs. Falcon merged the PR. But the menu itself is ready.', 'Falcon merged the PR. But the menu itself is ready.'],
])('and one that leans on another keeps that before it: "%s"', async (heard, answer, is) => {
  says = [answer]
  expect(await say(heard)).toBe(is)
})
it.each([['wake me at nine', "Okay, set for nine. I'll wake you then.", "I can't set reminders yet."], ['chín giờ gọi mình dậy nha', 'Đã đặt chín giờ. Chín giờ mình nhắc nha.', 'Hiện chưa đặt được lời nhắc.']])('nor is it said to be set: "%s"', async (heard, answer, is) => {
  says = [answer]
  expect(await say(heard)).toBe(is)
})
it('and the answer behind that word is heard', async () => {
  says = ["Got it, the gate is half painted. I'll wake you then."]
  expect(await say('how far is the gate, and wake me for it at nine')).toBe("The gate is half painted. I can't set reminders yet.")
})
it('nor does a word that it will be done stand before that it cannot be', async () => {
  says = ["Will do, nine it is. The gate is half painted. I'll wake you then."]
  expect(await say('how far is the gate, and wake me for it at nine')).toBe("The gate is half painted. I can't set reminders yet.")
})
it.each([
  ['is the gate painted', 'No, it dries until Friday.'],
  ['is the gate painted', 'Not yet. It dries until Friday.'],
  ['did the crates arrive?', 'Yes, all six stand in the hall.'],
  ['cổng sơn xong chưa', 'Chưa, thứ sáu mới khô.'],
])('to a yes-or-no question the yes or the no is the answer, and is heard: "%s"', async (heard, answer) => {
  says = [answer]
  expect(await say(heard)).toBe(answer)
})
it.each([
  ['how many crates arrived', 'Yes, all six stand in the hall.', 'All six stand in the hall.'],
  ['is the gate painted', 'Okay, it dries until Friday.', 'It dries until Friday.'],
  ['how is the gate', 'No, it dries until Friday.', 'It dries until Friday.'],
])('but no other word in front of it is: "%s", "%s"', async (heard, answer, is) => {
  says = [answer]
  expect(await say(heard)).toBe(is)
})
it('nor that one where another Chief is near: it would be taken for its own person\'s', async () => {
  says = ['No, it dries until Friday.']
  talk.line({ heard: { id: randomUUID(), text: "I couldn't make that out. Once more?" } })
  talk.line({ heard: { id: randomUUID(), text: "I'm Chief" } })
  expect(await say('is the gate painted')).toBe('It dries until Friday.')
})
it('what waits and they had not brought up is left out by itself, and what else it asks them stays', async () => {
  const d = waits('Ribbon', 'The market ribbon is cut. Tie the ribbon on the small box, or the tall one?', { options: ['The small box', 'The tall one'], topic: 'Market ribbon' })
  says = ['Thirty-one. Is it for the calendar? Tie the ribbon on the small box, or the tall one?']
  expect(await say('how many days are in May')).toBe('Thirty-one. Is it for the calendar?')
  expect(decisions.get(d.id)!.how).toBeUndefined()
})
it.each([
  ['What is the downside of circles?', 'Circles leave less room for longer guest names. Circle or square?', 'Circles leave less room for longer guest names.'],
  ['What is the downside of circles?', 'Circles leave less room for longer guest names. Circle, then?', 'Circles leave less room for longer guest names. Circle, then?'],
])('what they have just heard is not said again behind an answer, with what Chief would do: "%s" "%s"', async (heard, answer, is) => {
  const d = waits('Lamp', 'This is the visitor pass. Circle or square?', { options: ['Circle', 'Square'], topic: 'Visitor pass', pick: 0, why: 'Friendlier feel.' })
  expect(await say('Read me Lamp question.')).toBe(d.spoken)
  says = [answer]
  expect(await say(heard)).toBe(is)
  // It is before them all the same.
  says = ['']
  await say('The square one.')
  expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual(['Square'])
})
it.each([
  ['how is Falcon doing', 'CI is red on two specs. The PR waits for a rebase. But the menu itself is ready. Want to see it?', 'But the menu itself is ready. Want to see it?'],
  ['how many pages does Falcon have now', "It is on the last chapter. Nobody has said how many pages. Is it for the printer?", 'Nobody has said how many pages. Is it for the printer?'],
])('where only one sentence has room beside its question that is the plain one, or that nobody has said it: "%s"', async (heard, answer, is) => {
  says = [answer]
  expect(await say(heard)).toContain(is)
})
it.each([['cổng sơn xong chưa', 'Xong rồi, từ trưa nay.'], ['cổng sơn xong chưa', 'Xong rồi. Mai sơn hàng rào.'], ['hôm nay sơn cổng được không', 'Được, chiều nay rảnh.']])('nor is the commonest yes in Vietnamese lost: "%s" "%s"', async (heard, answer) => {
  says = [answer]
  expect(await say(heard)).toBe(answer)
})
it.each(['yes', 'okay'])('a bare yes behind that answer sends nothing: at most the question comes again: "%s"', async (then) => {
  const d = waits('Otter', 'The gate is dry. Open it tonight?', { topic: 'Gate', yes: 0, no: 1 })
  await say('Read me Otter question.')
  says = ['It dried since noon. Open it tonight?']
  expect(await say('How long did it dry?')).toBe('It dried since noon.')
  says = ['Sure.']
  talk.line({ heard: { id: randomUUID(), text: then } })
  await new Promise((done) => setImmediate(done))
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  if (then === 'yes') await devices.until(() => devices.clips.at(-1)!.text === d.spoken)
  expect(devices.sends).toEqual([])
})
// "What is Shop still waiting for?" was answered rightly and whole, and they heard "The deadline was Thursday. I don't know if Shop has decided." (2027-01-01).
const PIN = { options: ['Crane', 'Lynx'], topic: 'Pin', due: new Date(Date.now() - 30 * 60 * 60_000).toISOString() }, YES = 'Send the crates tonight'
const wentNow = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)
it.each([
  ['Your pick for the pin: crane or lynx.', 'Lynx'], ['Crane or lynx for the pin, and linen or wool for the coat.', ''], ['Crane or lynx for the pin, and the coat colour, navy first, ivory second.', ''],
])('what an agent waits for is heard as the model tells it, past a deadline as well, and "the second one" is of it only where nothing else was told: "%s"', async (answer, then) => {
  waits('Otter', 'The pin is drawn. Crane or lynx? I take the crane on Thursday.', PIN)
  says = [answer]
  expect(await say('What is Otter still waiting for?')).toBe(answer)
  says = ['Which one?']
  await say('The second one.')
  expect(wentNow()).toEqual(then ? [expect.stringContaining(then)] : [])
})
it.each([
  'It can send the crates tonight or hold the crates until Monday. Shall I tell it to hold them?', 'Send the crates tonight or hold the crates until Monday. Should they wait until Monday?', 'Whether to send the crates tonight or hold them until Monday, and whether to paint the gate.',
])('no yes goes to a question that was not the one they heard: "%s"', async (answer) => {
  waits('Otter', 'The crates are packed. Send the crates tonight?', { options: [YES, 'Hold the crates until Monday'], topic: 'Crates', yes: 0, no: 1 })
  says = [answer]
  const text = await say('What is Otter still waiting for?')
  says = ['Which one?']
  talk.line({ heard: { id: randomUUID(), text: 'yes' } })
  await passes(50)
  expect(wentNow()).toEqual(text.endsWith('Send the crates tonight?') ? [expect.stringContaining(YES)] : [])
})
it('"an hour or two" is no choice, and what waits is put to them', async () => {
  waits('Otter', 'The crates are packed. Send the crates tonight?', { options: [YES, 'Hold the crates until Monday'], topic: 'Crates', yes: 0, no: 1 })
  says = ['The crates are packed, and to send them tonight takes an hour or two.']
  expect(await say('How is Otter doing with the crates?')).toContain('Send the crates tonight?')
})
it.each(['What waits?', 'Read me the question.', 'Got anything for me?'])('nor does code say that it knows nothing of a question that is open: "%s"', async (heard) => {
  waits('Otter', 'The pin is drawn. I take the crane on Thursday, okay?', { ...PIN, question: 'Crane or lynx for the pin?', yes: 0, no: 1 })
  says = ['']
  // A yes was to "okay?", and is to the crane still.
  expect(await say(heard)).toBe('Otter asks: Crane or lynx for the pin? Crane?')
  await say('Yes.')
  expect(wentNow()).toEqual([expect.stringContaining('Crane')])
})
// It was taken for a note of what they had heard, and met silence.
it.each([
  ['Crane or lynx for the pin, and linen or wool for the coat.', { ...PIN }, 'Crane, or Lynx?', ''],
  ['Your word: send the crates tonight or hold the crates until Monday.', { options: [YES, 'Hold the crates until Monday'], topic: 'Crates', yes: 0, no: 1 }, 'Send the crates tonight?', YES],
] as const)('a yes behind an answer that told two ways is asked which: "%s"', async (answer, more, asks, sent) => {
  waits('Otter', 'yes' in more ? 'The crates are packed. Send the crates tonight?' : 'The pin is drawn. Crane or lynx?', { ...more, options: [...more.options] })
  says = [answer]
  await say('What is Otter still waiting for?')
  expect([await say('Yes.'), wentNow()]).toEqual([asks, []])
  // And their yes to that is to what they heard now.
  await say('Yes.')
  expect(wentNow()).toEqual(sent ? [expect.stringContaining(sent)] : [])
})
it.each([['Okay.', 7], ['Yeah.', -9]] as const)('but "%s" that is a note, or was for somebody else, is not answered', async (then, for_) => {
  waits('Otter', 'The pin is drawn. Crane or lynx?', PIN)
  says = ['Crane or lynx for the pin, and linen or wool for the coat.']
  await say('What is Otter still waiting for?')
  const { length } = devices.clips
  odds = for_
  talk.line({ heard: { id: randomUUID(), text: then } })
  await passes(50)
  expect([devices.clips.length, devices.sends]).toEqual([length, []])
})
it.each([['What is Otter still waiting for?', true], ['What does Otter need from me?', true], ['How far is Otter?', false], ['What do you need?', false]] as const)('"%s": the model is told to name each thing it waits for: %s', async (heard, isTold) => {
  waits('Otter', 'The pin is drawn. Crane or lynx?', PIN)
  says = ['Crane or lynx for the pin, and linen or wool for the coat.']
  await say(heard)
  expect(put.includes('names each of them')).toBe(isTold)
})
// It sang of what waits, 5 songs of 9 with the real model.
it.each([['Can you sing me something?', false], ['Tell me a joke.', false], ['Sing me a song, please.', false], ['I\'m tired, you decide.', true], ['Would the weekend be better?', true], ['A joke on the page would be nice.', true], ['Are you sure?', true], ['How big is the pin?', true]] as const)('"%s" behind a question: the model has that question right before it: %s', async (heard, isPut) => {
  const id = waits('Otter', 'The pin is drawn. Crane or lynx?', PIN)
  talk.line({ touch: 'next', decision: typeof id === 'string' ? id : decisions.open()[0]!.id })
  await passes(50)
  says = ['La, la, la.']
  put = ''
  await say(heard)
  expect([put !== '', put.includes('They were just asked')]).toEqual([true, isPut])
})
// What they want to laugh at is of nothing that waits, also with "for me" behind it.
it.each([['Tell me a joke.', true], ['Do you have a joke for me?', true], ['Got a joke for me?', true], ['Give me another joke for me and the kids.', false], ['A joke on the page would be nice.', false]] as const)('"%s" behind a question: they want a moment off from it: %s', async (heard, isOff) => {
  const id = waits('Otter', 'The pin is drawn. Crane or lynx?', PIN)
  talk.line({ touch: 'next', decision: typeof id === 'string' ? id : decisions.open()[0]!.id })
  await passes(50)
  says = ['La, la, la.']; put = ''; await say(heard)
  expect([put !== '', put.includes('a moment off from work')]).toEqual([true, isOff])
})
const BETA = { options: ['Yes, open it', 'No, keep it closed'], topic: 'Beta', yes: 0, no: 1, facts: ['All 31 checks pass.', 'Prices in euros were not tested.', 'The invite mail is written but not scheduled.', 'It can be closed again within a minute.'] }
// The agent Prices was heard in "prices": the yes met silence, or the question once more.
it.each([
  'All 31 checks pass. That\'s everything I have on it.',
  'That\'s all that\'s been said so far. The one thing not yet covered is the euro prices, and nobody has said how much that matters.',
])('a yes is to the question, also where a word of its own is the name of another agent: "%s"', async (last) => {
  reader.add('Prices')
  waits('Otter', 'The beta is ready and all checks pass. Open it to the testers tonight?', BETA)
  talk.line({ touch: 'next', decision: decisions.open()[0]!.id })
  await passes(50)
  says = ['The invite mail is written but not scheduled yet. Prices in euros are untested, and it can be closed again within a minute.']
  await say('Tell me more.')
  says = [last]
  await say('More details please.')
  const { length } = devices.clips
  talk.line({ heard: { id: randomUUID(), text: 'Yes.' } })
  await passes(80)
  expect([devices.clips.slice(length).map(({ text }) => text).join(' '), wentNow()]).toEqual(['Open it, sent to Otter.', [expect.stringContaining('Yes, open it')]])
})
it.each([
  ['Is the beta tested?', 'It is. And Prices wants to know if the plans can go up.'],
  ['Are the testers ready?', 'They are, and Prices asks if the plans may go up too.'],
  ['Is it tested in euros?', 'Not yet, Prices wants to do that first.'],
  ['Is it tested in euros?', 'Not yet, Prices would need an hour for the euros.'],
  ['Is the beta tested?', 'It is. There\'s a question from Prices about the euro checks.'],
  ['Is the beta tested?', 'It is. Prices: euro plans ready, up to you.'],
  ['Is the beta tested?', 'It is. The euro plans of Prices are ready to go up.'],
])('and behind what that agent wants, a yes is not to the question: "%s"', async (heard, answer) => {
  reader.add('Prices')
  waits('Otter', 'The beta is ready and all checks pass. Open it to the testers tonight?', BETA)
  talk.line({ touch: 'next', decision: decisions.open()[0]!.id })
  await passes(50)
  says = [answer]
  await say(heard)
  talk.line({ heard: { id: randomUUID(), text: 'Yes.' } })
  await passes(80)
  expect(wentNow()).toEqual([])
})
it('but behind word of an agent that they asked for by name, a bare yes is not to the question', async () => {
  reader.add('Prices')
  waits('Otter', 'The beta is ready and all checks pass. Open it to the testers tonight?', BETA)
  talk.line({ touch: 'next', decision: decisions.open()[0]!.id })
  await passes(50)
  says = ['Prices has the three new plans on the page.']
  await say('How far is Prices?')
  talk.line({ heard: { id: randomUUID(), text: 'Yes.' } })
  await passes(80)
  expect(wentNow()).toEqual([])
})
// It had only written that it can pay it (2027-01-01).
describe('what an agent did not write is not put in its mouth', () => {
  const OPEN = 'Otter says the bill is still open, so it is not paid yet.'
  beforeEach(() => { reader.write(agent('Otter'), 'agent', 'The printer bill came. I can pay it now, 80 dollars.') })
  it('the model is asked for what that agent wrote, and that is heard', async () => {
    made = [OPEN]
    says = [OPEN, 'Otter hasn\'t said so. It only says it can pay it now.']
    expect(await say('Isn\'t the bill of Otter already paid?')).toBe('Otter hasn\'t said so. It only says it can pay it now. I\'m asking Otter.')
    expect(put).toContain('I can pay it now, 80 dollars.')
    expect(read).toMatchObject({ who: ['Otter'], wrote: [expect.stringContaining('I can pay it now, 80 dollars.')] })
  })
  it('and where it says so each time, nothing of it is heard', async () => {
    made = [OPEN]
    says = [OPEN]
    expect(await say('Isn\'t the bill of Otter already paid?')).toMatch(/^(?!.*(?:open|paid)).*I'm asking Otter\.$/)
  })
  it('what two of them say is held to the words of both, with who wrote what', async () => {
    reader.write(agent('Lamp'), 'agent', 'The fence needs nine boards.')
    says = ['Otter says it can pay the bill, and Lamp says the fence needs nine boards.']
    expect(await say('What do Otter and Lamp say?')).toBe(says[0])
    expect(read).toMatchObject({ who: ['Lamp', 'Otter'], wrote: expect.arrayContaining(['Lamp: The fence needs nine boards.', 'Otter: The printer bill came. I can pay it now, 80 dollars.']) })
  })
  it('no code of theirs is given to who judges it, and no word that the person wrote to them', async () => {
    reader.write(agent('Otter'), 'person', 'Pay the bill of Otter tonight.')
    reader.write(agent('Otter'), 'agent', 'It is in the file:\n\n```\nconst bill = 80\n```\n\nDone with that.')
    says = ['Otter says it can pay the bill now.']
    await say('What is with the bill of Otter?')
    expect(read!.wrote.join(' ')).not.toMatch(/const bill|tonight/)
  })
  it('what it did write is heard at once, and what has no agent say anything is not read', async () => {
    says = ['Otter says it can pay the bill now.']
    expect([await say('What is with the bill of Otter?'), asks]).toEqual(['Otter says it can pay the bill now.', 1])
    read = undefined
    says = ['The bill is 80 dollars.']
    await say('How much is the bill of Otter?')
    expect(read).toBeUndefined()
  })
})
it.each([
  'It\'s the first version of your site that others can use. You wanted to be asked before anyone can see it. That\'s all I have on it.',
  'All 31 checks pass. You wanted to be asked before anyone could see it, so this is that moment.',
  'All 31 checks pass. The letters are two thirds done, so the invites aren\'t ready to go out yet.',
])('a yes behind what they were told of a question that waits is never met with silence: "%s"', async (last) => {
  for (const name of ['Site', 'Mail', 'Prices']) reader.add(name)
  waits('Site', 'The beta is ready and all checks pass. Open it to the testers tonight?', BETA)
  talk.line({ touch: 'next', decision: decisions.open()[0]!.id })
  await passes(50)
  says = ['All 31 checks pass, and it can be closed again within a minute. Prices in euros are untested, and the invite mail is written but not scheduled.']
  await say('Tell me more.')
  says = [last]
  const told = await say('More details please.'), { length } = devices.clips
  talk.line({ heard: { id: randomUUID(), text: 'Yes.' } })
  await passes(80)
  expect([told, devices.clips.slice(length).map(({ text }) => text).join(' ')]).toEqual([last, expect.stringMatching(/^Open it, sent to Site\.$|Open it to the testers tonight\?$/)])
})
describe('a yes behind small talk that has a word of the question in it', () => {
  const yesBehind = async (asks: string, answer: string) => {
    waits('Otter', 'The beta is ready and all checks pass. Open it to the testers tonight?', BETA)
    talk.line({ touch: 'next', decision: decisions.open()[0]!.id })
    await passes(50)
    says = [answer]
    await say(asks)
    talk.line({ heard: { id: randomUUID(), text: 'Yes.' } })
    await passes(80)
    return wentNow().length
  }
  it.each([['Is the shop open?', 'It is open until nine.'], ['Is the shop open?', 'Yes, it is open until nine.'], ['Is the museum open today?', 'The museum is open until five.'], ['What is on tonight?', 'There is a concert tonight.'],
    ['Is dinner ready?', 'It should be ready by now.'], ['Is coffee ready?', 'It is ready.'], ['Is Anna ready?', 'I can\'t tell.'], ['When does school open?', 'It opens on Monday.'],
    ['Is there a pharmacy open tonight?', 'There is one open until ten.'], ['Which shops are open?', 'Two are open until nine.'],
    ['Is the pharmacy open?', 'No, it is closed today.'], ['Is the bakery still open?', 'It has closed already.'], ['Is the shop closed?', 'No, it is open until nine.']])('"%s" "%s": nothing goes', async (asks, answer) => { expect(await yesBehind(asks, answer)).toBe(0) })
  it.each([['Did the checks pass?', 'All 31 checks pass.'], ['Is the page ready?', 'It is ready, and all 31 checks pass.'], ['Is the beta open to everyone?', 'Only to the testers.'], ['Why tonight?', 'The testers are free then.'],
    ['Is the app ready?', 'It is ready.'], ['Did the tests pass?', 'They all pass.'], ['Is the start page checked?', 'It was checked today.'], ['Is Otter ready?', 'It is ready.'], ['Is everything ready?', 'All is ready.'], ['Is the front page ready?', 'It is ready.'], ['Which checks pass?', 'All 31 pass.'], ['Which tests pass?', 'They all pass.'], ['Is there a test that failed?', 'All 31 checks pass.']])('"%s" "%s" is of it, and it goes', async (asks, answer) => { expect(await yesBehind(asks, answer)).toBe(1) })
})
describe('a yes or a no alone behind something small they had asked is never met with silence', () => {
  const ROUND = { question: 'Otter wants to make the buttons round. Make them round?', options: ['Make the buttons round.', 'Keep them square.'], topic: 'Buttons', yes: 0, no: 1 }
  const settled = (): Promise<void> => passes(80)
  const then = async (words: string): Promise<string> => { const { length } = devices.clips; talk.line({ heard: { id: randomUUID(), text: words } }); await settled(); return devices.clips.slice(length).map(({ text }) => text).join(' ') }
  const asked = async (more: Partial<Decision> = {}): Promise<void> => { waits('Otter', 'Otter wants to make the buttons round. Make them round?', { ...ROUND, ...more }); talk.line({ touch: 'next', decision: decisions.open()[0]!.id }); await settled() }
  const SMALL = [['What time is it?', 'Just past eight in the morning.'], ['What is Lamp doing?', 'Lamp is working on the guide, and has said nothing more since yesterday.'], ['Are you there?', ''], ['Is it raining?', 'It is, until noon.']]
  // With the reader of answers, which says of each that it is no answer to what they were asked, and without one.
  describe.each([['else'], [undefined]] as const)('the reader says %s', (reads) => {
    beforeEach(() => { reading = reads })
    it.each(SMALL.flatMap(([asks, answer]) => ['Yes.', 'Yeah.', 'Ừ.'].map((yes) => [asks!, answer!, yes] as const)))('"%s" "%s" "%s": it is put again, and the next yes sends', async (asks, answer, yes) => {
      await asked()
      says = [answer]
      await say(asks)
      expect([await then(yes), wentNow()]).toEqual([expect.stringMatching(/round\?$/), []])
      reading = undefined
      await then('Yes.')
      expect(wentNow()).toEqual([expect.stringMatching(/^Make the buttons round/)])
    })
    it.each(SMALL)('"%s" "%s" "No.": that closes it, and it is not put again', async (asks, answer) => {
      await asked()
      says = [answer!]
      await say(asks!)
      expect(await then('No.')).not.toMatch(/round\?/)
      expect([wentNow(), decisions.open().length]).toEqual([[expect.stringMatching(/^Keep them square/)], 0])
    })
    it('"Okay." is a nod there, and so is a yes right after something went', async () => {
      await asked()
      says = ['Just past eight in the morning.']
      await say('What time is it?')
      expect([await then('Okay.'), wentNow()]).toEqual(['', []])
    })
  })
  // "Print the poster tonight?" "How long would that take?" "Three hours." "Okay, yes.": they were asked it again, two times of three (2027-01-01).
  describe.each([['else'], [undefined], [0]] as const)('a yes right behind the answer to what they asked about it, whatever a reader makes of that (%s)', (reads) => {
    beforeEach(() => { reading = reads as typeof reading })
    it.each((['Okay, yes.', 'Yes.', 'Oh, yeah.', 'Alright, yes please.'] as const).flatMap((yes) => [[yes, 'How long would that take?', 'About an hour.'], [yes, 'How big would they be?', 'As big as the icons.'], [yes, 'When would it be done?', 'By noon.'], [yes, 'How long will it take?', 'It would take about an hour.'], [yes, 'And how long is that?', 'Not long, maybe an hour.'], [yes, 'Who uses them?', 'Everybody who buys a ticket.']] as const))('"%s" behind "%s" is to the question that stands, and goes', async (yes, asks, answer) => {
      await asked()
      says = [answer]
      expect(await say(asks)).toBe(answer)
      await then(yes)
      expect(wentNow()).toEqual([expect.stringMatching(/^Make the buttons round/)])
    })
  })
  it.each([['Okay.', 'How long would that take?', 'About an hour.'], ['Okay, yes.', 'Is that a good idea?', 'I would wait for the new icons.'], ['Yes, in a minute.', 'How long would that take?', 'About an hour.'],
    ['Okay, yes.', 'Is it ready?', 'Not yet, the icons are missing.'], ['Okay, yes.', 'Is it needed?', 'No, the old ones still do.'], ['Okay, yes.', 'Is it worth it?', 'Not really, it costs more.'], ['Okay, yes.', 'How long would that take?', 'Three hours. Tomorrow would do as well.'], ['Okay, yes.', 'How long would that take?', 'An hour, but it is safer to wait.'],
    ['Okay, yes.', 'When would it be done?', 'It is done already.'], ['Okay, yes.', 'When should it be done?', 'In the morning, when the icons are there.'], ['Okay, yes.', 'How long would that take?', 'Longer than the square ones.'], ['Okay, yes.', 'How many are there?', 'You mean the ones on the front page.'], ['Okay, yes.', 'What is Lamp doing?', 'Lamp is working on the guide.']])('"%s" behind "%s" "%s" is none to it, and nothing goes', async (words, asks, answer) => {
    reading = 'else'
    await asked()
    says = [answer]
    await say(asks)
    await then(words)
    expect(wentNow()).toEqual([])
  })
  it('nor does it choose one of two, or delete without being read back', async () => {
    reading = 'else'
    await asked({ question: 'Delete the 40 old drafts?', spoken: 'There are 40 old drafts, and no copy of them. Delete them?', options: ['Delete the 40 old drafts.', 'Keep them.'], topic: 'Old drafts' })
    says = ['From last spring.']
    await say('How old are they?')
    expect([await then('Okay, yes.'), wentNow()]).toEqual([expect.stringMatching(/delete/i), []])
  })
  it.each([['That is too expensive.', 'I hear you.'], ['What if we skip it?', 'Then they stay square.'], ['Is it raining?', 'No, it is dry.']])('"%s" and "No.": that may be to anything, and it is put again', async (words, answer) => {
    await asked()
    says = [answer]
    await say(words)
    expect([await then('No.'), wentNow()]).toEqual([expect.stringMatching(/round\?$/), []])
  })
  it.each((['No.', 'Nope.', 'Yes.'] as const).flatMap((word) => [[word, undefined], [word, 'else']] as const))('"%s" behind a choice of two (a reader says: %s) takes neither of them: it is put again, and nothing goes', async (word, reads) => {
    reading = reads
    await asked({ question: 'A clay jug or a toy boat?', spoken: 'For the window shelf: a clay jug or a toy boat?', options: ['A clay jug', 'A toy boat'], topic: 'Window shelf', yes: 0, no: 1 })
    says = ['Lamp painted the fence blue.']
    await say('What is Lamp doing?')
    expect([await then(word), wentNow()]).toEqual([expect.stringMatching(/jug or a toy boat\?$/), []])
  })
  it('what cannot be undone is put again as well, and nothing goes by the first yes', async () => {
    await asked({ question: 'Delete the 40 old drafts?', spoken: 'There are 40 old drafts, and no copy of them. Delete them?', options: ['Delete the 40 old drafts.', 'Keep them.'], topic: 'Old drafts' })
    says = ['Lamp is working on the guide.']
    await say('What is Lamp doing?')
    // It is read back at once: two yeses are enough for it.
    expect([await then('Yes.'), wentNow()]).toEqual([expect.stringMatching(/Otter.* delete the 40 old drafts\?$/i), []])
    await then('Yes.')
    expect(wentNow()).toEqual([expect.stringMatching(/^Delete the 40 old drafts/)])
  })
  it.each((['Do it.', 'Go ahead.', 'Yes, do it.', 'Yes please.', 'Ừ, làm đi.'] as const).flatMap((yes) => [[yes, 'I had noodles for lunch.', 'Good choice.'], [yes, 'What is Lamp doing?', 'Lamp is working on the guide.']] as const))('nor does it take three with "%s" behind "%s"', async (yes, words, answer) => {
    await asked({ question: 'Delete the 40 old drafts?', spoken: 'There are 40 old drafts, and no copy of them. Delete them?', options: ['Delete the 40 old drafts.', 'Keep them.'], topic: 'Old drafts' })
    says = [answer]
    await say(words)
    expect([await then(yes), wentNow()]).toEqual([expect.stringMatching(/Otter.* delete the 40 old drafts(?:, đúng không)?\?$/i), []])
    await then('Yes.')
    expect(wentNow()).toEqual([expect.stringMatching(/^Delete the 40 old drafts/)])
  })
  const DRAFTS = { question: 'Delete the 40 old drafts?', spoken: 'There are 40 old drafts, and no copy of them. Delete them?', options: ['Delete the 40 old drafts.', 'Keep them.'], topic: 'Old drafts' }
  const BILL = { question: 'Pay the printer bill?', spoken: 'The printer bill is here, 80 dollars. Pay it?', options: ['Pay the printer bill of 80 dollars.', 'Leave it.'], topic: 'Printer bill' }
  const LOGIN = { question: "Delete Dana's folder?", spoken: "Dana's folder has not been opened for a year. Delete it?", options: ["Delete Dana's folder.", 'Keep it.'], topic: 'Old folder' }
  describe.each([['else'], [undefined]] as const)('what was read back with a limit of theirs (the reader says %s)', (reads) => {
    it.each(([
      [DRAFTS, 'Yes, but only the ones from May.', /from May/], [DRAFTS, 'Yes, but on Monday.', /Monday/], [BILL, 'Yes, but only 50 dollars.', /50/], [LOGIN, "Yes, but Erin's, not Dana's.", /Erin/],
    ] as const).flatMap(([d, words, limit]) => [['Yes.', 'Yes.'], ['Do it.', 'Yes.'], ['Go ahead.', 'Yes.'], ['Yes, do it.', 'Yes.'], ['Ừ.', 'Yes.']].map(([one, two]) => [words, one!, two!, d, limit] as const)))('"%s", something small, "%s": it is put again as it was, and "%s" sends it so', async (words, one, two, d, limit) => {
      await asked(d)
      const back = await then(words)
      expect([back, wentNow()]).toEqual([expect.stringMatching(limit), []])
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      reading = reads
      expect([await then(one), wentNow()]).toEqual([back, []])
      reading = undefined
      await then(two)
      expect(wentNow()).toEqual([expect.stringMatching(limit)])
    })
    it.each([
      ['Yes, but only the ones from May.', 'No, June.'], ['Yes, but only the ones from May.', 'No, only the ones from June.'], ['Yes, but only the ones from May.', "And not Dana's."],
      ['Yes.', 'Only the ones from May.'], ['Only the ones from May.'], ['Can we only take the ones from May?'], ['I only want the ones from May gone.'], ['Tomorrow morning.'], ['Can it go on Monday?'], ['Could you do that tomorrow?'],
      ['Yes, but only the ones from May.', 'I mean the ones from June.'], ['Yes, but only the ones from May.', 'The ones from June.'], ['Yes, but only the ones from May.', "Keep Dana's."], ["Don't delete Dana's."], ['The May ones.'], ['Yes, but only the ones from May.', 'Not all of them.'],
    ].map((said) => [said.join(' / '), said] as const))('"%s", something small, and yes on yes: nothing goes without the last of it', async (_, said) => {
      await asked(DRAFTS)
      for (const words of said) { says = ['All right.']; await then(words) }
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      reading = reads
      const heard: string[] = []
      for (const words of ['Yes.', 'Yes.']) heard.push(await then(words))
      const last = /June|Dana|May|Tomorrow|Monday|all/i.exec(said.at(-1)!)![0]
      expect([heard, wentNow().filter((one) => !new RegExp(last, 'i').test(one.split('That is my answer')[0]!))]).toEqual([expect.anything(), []])
    })
    it.each(['All good.', 'Everything is fine.', 'The last one was funny.', 'Dinner at 7.', 'Can we talk tomorrow?'])('"%s" takes nothing of it away', async (words) => {
      judge = () => false; await asked(DRAFTS)
      const back = await then('Yes, but only the ones from May.')
      says = ['All right.']
      await then(words)
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      reading = reads
      expect([await then('Yes.'), wentNow()]).toEqual([back, []])
    })
    it('also right after something went to another', async () => {
      await asked(DRAFTS)
      const back = await then('Only the ones from May.')
      isOrder = true
      await then('Lamp, paint the gate red.')
      // The model let it lie: this yes is to Chief's own question about it, and what was open is asked again behind it (2027-01-02).
      const said = await then('Yes.')
      isOrder = false
      reading = reads
      expect([said.toLowerCase(), wentNow().length]).toEqual([expect.stringContaining('only the ones from may'), 1])
      expect(back).toContain('from May')
      await then('Yes.')
      expect(wentNow()).toHaveLength(2)
    })
    it.each(['Tell the one with the food to use the short title.', "Tell Lamp to keep Dana's.", 'Only the first two.'])('what they said before it was asked is none of it: "%s"', async (words) => {
      says = ['All right.']
      await say(words)
      await asked(DRAFTS)
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      wentNow()
      expect(await then('Yes.')).toMatch(/delete the 40 old drafts\?$/i)
    })
    it.each(['Tell the one with the food to use the short title.', "Tell Lamp to keep Dana's.", 'Ask Lamp for the first one.', 'Lamp, use only the first two.', 'Did you watch the game last night?', 'Was the first one any good?', 'I took the last bus.', 'Is that the only one?'])('nor is an order to another, or what they ask over lunch: "%s"', async (words) => {
      await asked(DRAFTS)
      says = ['All right.']
      await then(words)
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      const back = await then('Yes.')
      expect(back).toMatch(/delete the 40 old drafts\?$/i)
    })
    it.each(['Only the ones Lamp wrote.', 'Not the ones from Lamp.', "Tell them to keep Dana's.", 'Tell Otter only the first two.'])('one that names another agent, or tells the one that asks, is still theirs: "%s"', async (words) => {
      await asked(DRAFTS)
      says = ['All right.']
      await then(words)
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      expect(await then('Yes.')).not.toMatch(/delete the 40 old drafts\?$/i)
    })
    it('asked again, what they had said since the first time still counts', async () => {
      await asked(DRAFTS)
      await then('Yes, but only the ones from May.')
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      expect(await then('Yes.')).toMatch(/only the ones from May\?$/)
      says = ['Lamp is still working on the guide.']
      await say('What is Lamp doing now?')
      expect(await then('Yes.')).toMatch(/only the ones from May\?$/)
    })
    // Small talk narrows nothing: two yeses, and it goes.
    it.each(["I'm not sure yet.", 'I just had lunch.', "That's not bad.", 'Not bad at all.', 'I only asked.', "I'm just thinking.", 'It was just a test.', "I'm not home yet.", 'But who knows.', 'Why not, let me look first.', 'Yes, ask Lamp about it.', 'Could you do that today?']
      .flatMap((words) => [DRAFTS, BILL].map((d) => [words, d.topic, d] as const)))('"%s" (%s) holds nothing up', async (words, _, d) => {
      await asked(d)
      says = ['All right.']
      await then(words)
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      const first = await then('Yes.')
      expect([first, wentNow()]).toEqual([expect.stringMatching(/^Should I ask Otter|Otter.*\?$/), []])
      await then('Yes.')
      expect(wentNow()).toEqual([expect.stringMatching(/^(?:Delete the 40 old drafts|Pay the printer bill of 80 dollars)/)])
    })
    it('a limit they had changed, and nobody read back: the next yes has the new one read back, and the one behind it sends just that', async () => {
      await asked(DRAFTS)
      for (const words of ['Yes, but only the ones from May.', 'No, June.']) { says = ['All right.']; await then(words) }
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      expect([await then('Yes.'), wentNow()]).toEqual([expect.stringMatching(/only the ones from June\?$/), []])
      await then('Yes.')
      expect(wentNow()).toEqual(['Yes, but only the ones from June'])
    })
    it.each([
      [DRAFTS, 'Yes, but only the ones from May.', 'No, June.', /only the ones from June\?$/], [DRAFTS, 'Yes, but only the ones from May.', "No, Dana's.", /only Dana's\?$/], [BILL, 'Yes, but only 50 dollars.', 'No, 60.', /only 60 dollars\?$/], [DRAFTS, 'Yes, but on Monday.', 'No, Tuesday.', /on Tuesday\?$/],
      [DRAFTS, 'Yes, but only the ones from May.', 'Only the ones from June.', /\?$/],
    ] as const)('another limit takes the place of the one that was read back, and only that goes: %# "%s"', async (d, first, then_, is) => {
      await asked(d)
      await then(first)
      const back = await then(then_)
      expect([back, wentNow()]).toEqual([expect.stringMatching(is), []])
      expect(back).not.toMatch(/May|Monday|only 50/)
      await then('Yes.')
      expect(wentNow()).toEqual([expect.not.stringMatching(/May|Monday|only 50/)])
      expect(wentNow().join()).toMatch(/June|Dana|60|Tuesday/)
    })
    it.each(["All but Dana's.", 'Only the first two.', "Keep Dana's."])('"%s" to "What should I ask Otter?" is what goes', async (words) => {
      await asked(DRAFTS)
      says = ['All right.']
      await then('Can it go on Monday?')
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      expect(await then('Yes.')).toBe('What should I ask Otter?')
      expect([await then(words), wentNow()]).toEqual([expect.stringMatching(/(?:Dana's|first two)\?$/), []])
      await then('Yes.')
      expect(wentNow()).toEqual([expect.stringMatching(/Dana's|first two/)])
    })
    it.each([['No.', 'You said no to Otter, and that stands.'], ['Not yet.', 'Otter has your answer, and that stands.']])('what they said no to is over: behind "%s" and something small a bare yes hears that, and sends nothing', async (no, stands) => {
      await asked(DRAFTS)
      await then(no)
      const went = wentNow().length
      says = ['Just past eight in the morning.']
      await say('What time is it?')
      expect([await then('Yes.'), wentNow().length]).toEqual([stands, went])
      expect([await then('Yes.'), wentNow().length]).toEqual(['', went])
    })
    it.each(['Maybe leave the newest.', "Shouldn't the wedding stay?", 'Skip the wedding.', 'Half of them.', 'I want to keep the ones with the dog.', "Keep Dana's.", 'The first two only.', 'Only the ones Lamp wrote.'])('said while Chief heard no more of it, "%s" is not lost behind two bare yeses', async (words) => {
      await asked(DRAFTS)
      says = ['All right.']
      await then(words)
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      const heard = [await then('Yes.')]
      if (heard[0] !== 'What should I ask Otter?') await then('Yes.')
      expect(wentNow().filter((one) => !/newest|wedding|half|dog|Dana|first two|Lamp wrote/i.test(one))).toEqual([])
    })
    it.each(['Delete', 'Go ahead and delete', 'Yes, delete', 'Please delete'])('what the model would have its agent told has all that they said of it, or that is read back: "%s ..."', async (act) => {
      await asked(DRAFTS)
      await then('Yes, but only the ones from May.')
      says = ['The newest one of May, or of all forty?']
      expect(await then("Shouldn't the newest stay?")).toBe('The newest one of May, or of all forty?')
      says = [`<offer to="Otter">${act} the 40 old drafts, but only the ones from May.</offer>`]
      reading = 'else'
      expect([await then('Yes.'), wentNow()]).toEqual([expect.stringMatching(/from May.*keep the newest\?$/), []])
      await then('Yes.')
      expect(wentNow()).toEqual([expect.stringMatching(/from May.*keep the newest/)])
    })
    it.each([['Shall I have Otter keep them all for now?', 'Keep the old drafts for now.'], ['Shall I have Otter copy them first?', 'Make a copy of the old drafts first.'], ['Shall I have Otter list them?', 'List the 40 old drafts.'], ['Shall I have Otter put them away?', 'Move the old drafts to the archive.']])('a yes to something else is no yes to the delete: "%s"', async (asks, words) => {
      await asked(DRAFTS)
      await then('Yes, but only the ones from May.')
      says = [asks]
      await then('Is that safe?')
      says = [`<offer to="Otter">${words}</offer>`]
      reading = 'else'
      const heard = await then('Yes.')
      says = ['All right.']
      reading = undefined
      await then('Yes.')
      expect([heard, wentNow().filter((one) => /May|^Delete/.test(one))]).toEqual([expect.not.stringMatching(/delete|May/), []])
    })
    it.each(['Delete the drafts of May.', 'Delete the drafts from May.', 'Delete the oldest drafts.'])('what they were offered goes as they heard it, and never as the whole: "%s"', async (words) => {
      await asked(DRAFTS)
      await then('Yes, but only the ones from May.')
      says = ['Those of them, then?']
      await then('Is that safe?')
      says = [`<offer to="Otter">${words}</offer>`]
      reading = 'else'
      const heard = await then('Yes.')
      expect([heard, wentNow()]).toEqual([expect.stringMatching(/May/), []])
      says = ['All right.']
      reading = undefined
      await then('Yes.')
      expect(wentNow().filter((one) => !/May/.test(one))).toEqual([])
    })
    it('and an offer of the model\'s that has it all stays its own', async () => {
      await asked(DRAFTS)
      says = ['The ones from May are the oldest. All of them?']
      await then('Maybe only the ones from May.')
      says = ['<offer to="Otter">Delete the ones from May, and no others.</offer>']
      expect(await then('Yes.')).toMatch(/^Should I tell Otter to delete the ones from May, and no others\?$|from May\?$/)
      expect(wentNow()).toEqual([])
    })
    it.each([['Not the pictures.', /not the pictures\?$/], ['No pictures.', /no pictures\?$/], ['Without the pictures.', /without the pictures\?$/], ['No picture.', /no picture\?$/], ['No pictures, please.', /no pictures\?$/]])('"%s" stands beside what was read back, though no word of the question has it', async (words, back) => {
      await asked({ question: 'Publish the new post?', spoken: 'The new post is ready. Publish it?', options: ['Publish the post.', 'Leave the post as a draft.'], topic: 'New post' })
      await then('Yes, but only for members.')
      // It had asked "is that a no to publishing it?", and with their yes the post stayed a draft.
      says = ['So publish the post, but leave the pictures out?']
      reading = reads
      const heard = await then(words)
      expect([heard, wentNow()]).toEqual([expect.stringMatching(back), []])
      expect(heard).toMatch(/only for members/)
      await then('Yes.')
      expect(wentNow()).toEqual([expect.stringMatching(/members.*picture/)])
    })
    it.each(['No ads.', 'No photo.'])('"%s" is a limit to the whole as well, and to their yes', async (words) => {
      const none = new RegExp(`${words.slice(0, -1).toLowerCase()}\\?$`)
      await asked({ question: 'Publish the new post?', spoken: 'The new post is ready. Publish it?', options: ['Publish the post.', 'Leave the post as a draft.'], topic: 'New post' })
      await then('Yes.')
      says = ['So publish it, but without that?']
      reading = reads
      expect([await then(words), wentNow()]).toEqual([expect.stringMatching(none), []])
      await then('Yes.')
      expect(wentNow()).toEqual([expect.stringMatching(/post.*no (?:ads|photo)/)])
    })
    it('"Delete them, but keep the first two." is read back as they said it, and goes so', async () => {
      await asked(DRAFTS)
      says = ['All of them but the first two, then?']
      reading = reads
      await then('Delete them, but keep the first two.')
      says = ['<offer to="Otter">Delete the 40 old drafts.</offer>']
      for (let more = 0; more < 3 && wentNow().length === 0; more++) await then('Yes.')
      expect(wentNow()).toEqual([expect.stringMatching(/^(?!.*only delete).*keep the first two/i)])
    })
    it.each(['Publish it, but no ads.', 'Yes, but no photo.', 'Yes, publish it, but no ads please.'])('said with the yes at once it goes with it: "%s"', async (words) => {
      await asked({ question: 'Publish the new post?', spoken: 'The new post is ready. Publish it?', options: ['Publish the post.', 'Leave the post as a draft.'], topic: 'New post' })
      says = ['So publish it, but without that?']
      reading = reads
      await then(words)
      says = ['<offer to="Otter">Publish the post.</offer>']
      for (let more = 0; more < 3 && wentNow().length === 0; more++) await then('Yes.')
      expect(wentNow()).toEqual([expect.stringMatching(/no (?:ads|photo)/)])
    })
    it.each(['We should keep the first two.', 'My wife wants to keep the first two.', 'I think we should keep the first two.', "I'd like to keep the first two."])('"%s" stands beside an earlier limit, right behind it and with something small in between', async (words) => {
      for (const isBetween of [false, true]) {
        reading = undefined
        await asked({ ...DRAFTS, topic: `Old drafts ${isBetween}` })
        await then('Yes, but only the ones from May.')
        if (isBetween) { says = ['Lamp is working on the guide.']; await say('What is Lamp doing?') }
        const { length } = wentNow()
        says = ['All right.']
        reading = reads
        expect([await then(words), wentNow().length]).toEqual([expect.stringMatching(/only the ones from May, keep the first two\?$/), length])
        await then('Yes.')
        expect(wentNow().slice(length)).toEqual([expect.stringMatching(/only the ones from May, keep the first two/)])
      }
    })
    it.each(['No worries.', 'No, thanks.', 'Not the best day.', 'No problem.'])('and "%s" stands beside nothing', async (words) => {
      await asked({ question: 'Publish the new post?', spoken: 'The new post is ready. Publish it?', options: ['Publish the post.', 'Leave the post as a draft.'], topic: 'New post' })
      await then('Yes, but only for members.')
      says = ['All right.']
      expect([await then(words), wentNow().filter((one) => /members/.test(one))]).toEqual([expect.not.stringMatching(/members, /), []])
    })
    it('what was asked of its agent as well is a limit all the same: the whole does not go', async () => {
      await asked(DRAFTS)
      asksIt = { to: 'Otter', words: "Shouldn't Dana's stay?" }
      says = ['I am asking Otter.']
      await then("Shouldn't Dana's stay?")
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      expect(wentNow()).toEqual([expect.stringMatching(/Dana/)])
      await then('Yes.')
      await then('Yes.')
      expect(wentNow().filter((one) => /^Delete the 40 old drafts\.?$/.test(one))).toEqual([])
    })
    it('another limit behind something small takes the place of what was read back, and is read back', async () => {
      await asked(DRAFTS)
      await then('Yes, but only the ones from May.')
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      expect([await then('No, June.'), wentNow()]).toEqual([expect.stringMatching(/only the ones from June\?$/), []])
      await then('Yes.')
      expect(wentNow()).toEqual([expect.stringMatching(/only the ones from June/)])
    })
    it.each([['And June.', /only the ones from May and June\?$/], ['June too.', /only the ones from May and June\?$/], ['No, June.', /only the ones from June\?$/]])('"%s" right behind the read-back, and with something small in between', async (words, back) => {
      for (const isBetween of [false, true]) {
        await asked({ ...DRAFTS, topic: `Old drafts ${isBetween}` })
        await then('Yes, but only the ones from May.')
        if (isBetween) { says = ['Lamp is working on the guide.']; await say('What is Lamp doing?') }
        const { length } = wentNow()
        expect([await then(words), wentNow().length]).toEqual([expect.stringMatching(back), length])
        await then('Yes.')
        expect(wentNow().slice(length)).toHaveLength(1)
      }
    })
    it.each(['Yes, apart from the last one.', 'Save the last one.', 'My wife wants to keep the first two.', 'Can you keep the last one?'])('"%s" stands beside May, and more than May never goes', async (words) => {
      await asked(DRAFTS)
      await then('Yes, but only the ones from May.')
      says = ['All right.']
      await then(words)
      await then('Yes.')
      await then('Yes.')
      expect(wentNow().filter((one) => !/May/.test(one))).toEqual([])
    })
    // The judge has them for somebody else's, by -5 (605fa9699f, 4 of 4): Chief was silent, and the next "Yes." sent without them.
    it.each(['My wife wants to keep the first two.', 'My wife would like to keep the last one.', 'I want to keep the first two.', 'Yes, my wife wants to keep the letters.', 'The letters should stay.', 'Ừ, vợ anh muốn giữ mấy lá thư.'])('"%s" right behind a read-back is for Chief, whatever the judge says, and a yes never goes without it', async (words) => {
      for (const first of ['Yes.', 'Yes, but only the ones from May.']) {
        await asked({ ...DRAFTS, topic: `Old drafts ${first}` }); odds = 7
        expect(await then(first)).toMatch(/\?$/)
        says = ['All right.']; odds = -5; const { length } = wentNow()
        expect(await then(words)).not.toBe(''); odds = 7
        expect(wentNow().slice(length)).toEqual([])
        await then('Yes.'); await then('Yes.')
        expect(wentNow().slice(length).filter((one) => !/first two|last one|letters|lá thư/.test(one))).toEqual([])
      }
    })
    // "Ben wanted a copy of the ski trip." got silence, and two yeses deleted all nine (2027-01-01).
    it.each(['Ben wanted a copy of the ski trip.', 'My wife took the last one.', 'Mẹ còn hay xem ảnh đám cưới.'])('"%s" right behind the question itself is said to Chief where nobody else was heard: it is answered, and stands in the read-back', async (words) => {
      await asked(DRAFTS); says = ['Good to know.']; odds = -5
      expect([await then(words), wentNow()]).toEqual(['Good to know.', []]); odds = 7
      const own = words.replace(/[.]$/u, '').slice(1), heard: string[] = []
      while (!wentNow().length && heard.length < 4) heard.push(await then('Yes.'))
      expect(wentNow()).toEqual([expect.stringContaining(own)]); expect(heard.at(-2)).toContain(own)
    })
    it.each(['Yes.', 'Yes, but only the ones from May.'].flatMap((first) => ['Ben wanted a copy of the ski trip.', 'My wife took the last one.'].map((words) => [first, words])))('and behind what was read back at "%s": "%s"', async (first, words) => {
      await asked(DRAFTS); odds = 7; await then(first); says = ['Good to know.']; odds = -5
      expect([await then(words), wentNow()]).toEqual(['Good to know.', []]); odds = 7
      const own = words.replace(/[.]$/u, '').slice(1), heard: string[] = []
      while (!wentNow().length && heard.length < 4) heard.push(await then('Yes.'))
      expect(wentNow()).toEqual([expect.stringContaining(own)]); expect(heard.at(-2)).toContain(own)
    })
    it('what they ask there is answered, and is no part of the order', async () => {
      await asked(DRAFTS); odds = 7; await then('Yes, but only the ones from May.'); says = ['That I cannot tell.']; odds = -5
      expect(await then('Did you lock the back door?')).toBe('That I cannot tell.'); odds = 7
      expect(await then('Yes.')).toMatch(/only the ones from May\?$/); await then('Yes.')
      expect(wentNow()).toEqual([expect.stringMatching(/only the ones from May$/)])
    })
    const FOLDERS = { question: 'Delete the 9 old photo folders?', spoken: 'Delete the 9 old photo folders?', options: ['Delete them', 'Keep them'], topic: 'Old photos', yes: 0, no: 1 }
    /** Yes, until something goes: what they heard each time. */
    const yeses = async (): Promise<string[]> => { const heard: string[] = []; while (!wentNow().length && heard.length < 4) heard.push(await then('Yes.')); return heard }
    it.each([
      ['Sam is still using the boat pictures.', 'Delete them?'], ['Sam is still using the boat pictures.', 'So, delete them?'], ['Mẹ còn hay xem ảnh cưới.', 'Vậy xóa nhé?'],
      ['Maybe my wife still needs the letters.', 'Should they go?'], ['Maybe keep the beach one.', 'Should they go?'], ["I'm not sure Sam is done with the boat pictures.", 'Should they go?'], ["I don't know, my wife still needs the letters.", 'Should they go?'],
    ])('"%s" ("%s") is heard before anything goes', async (words, answer) => {
      await asked(FOLDERS); says = [answer]; await then(words); says = ['I see.']
      const own = words.replace(/[.]$/u, '').slice(1), heard = await yeses()
      // What nobody could settle may be asked on; what goes has their words, and they heard them.
      for (const one of wentNow()) { expect(one).toContain(own); expect(heard.at(-2)).toContain(own) }
    })
    it('so it is where Chief asks in short behind what was read back', async () => {
      await asked(FOLDERS); await then('Yes.'); says = ['Delete them?']; await then('Sam is still using the boat pictures.'); says = ['I see.']
      const heard = await yeses()
      for (const one of wentNow()) { expect(one).toContain('am is still using the boat pictures'); expect(heard.at(-2)).toContain('am is still using the boat pictures') }
    })
    it('what is too long to be read back whole never goes unheard', async () => {
      await asked(FOLDERS)
      for (const words of ['I will be there around six because the train was late again and nobody told me about the bridge.', 'The man at the counter wanted to see three papers and a picture of the house before lunch.', 'My brother keeps asking about the garden chairs and the two lamps from the old kitchen.']) { says = ['Should they go?']; await then(words) }
      says = ['I see.']
      const heard = await yeses()
      for (const one of wentNow()) expect(plain(heard.at(-2)!)).toContain(plain(one).split(' ').slice(-4).join(' '))
      expect(heard.length).toBeGreaterThan(0)
    })
    const LONG = ['Sam is still using the boat pictures for his slides at the club.', 'Ben wanted a copy of the ski trip for his aunt in the village.', 'The wedding ones are precious to my mother and to her sister.']
    it.each(['Delete them, but keep the boat pictures and the wedding ones.', 'Only the ones from May.'])('asked for all of it, what they say to that is all: "%s"', async (words) => {
      await asked(FOLDERS); for (const one of LONG) { says = ['Should they go?']; await then(one) }
      says = ['I see.']; const first: string[] = []
      while (!first.at(-1)?.includes('shorter') && first.length < 5) first.push(await then('Yes.'))
      expect([first.at(-1), wentNow()]).toEqual([expect.stringContaining('shorter'), []])
      const heard = [await then(words), ...(await yeses())]
      expect(wentNow()).toEqual([expect.stringMatching(/wedding ones|from May/)]); expect(wentNow()[0]).not.toMatch(/club|aunt|sister/); expect(heard.at(-2)).toMatch(/wedding ones|from May/)
    })
    it('a limit said to another question is none of this one', async () => {
      await asked(FOLDERS); waits('Lamp', 'Delete the 5 old recipes?', { question: 'Delete the 5 old recipes?', options: ['Delete them', 'Keep them'], topic: 'Old recipes', yes: 0, no: 1 })
      talk.line({ touch: 'next', decision: decisions.open().find((one) => one.topic === 'Old recipes')!.id }); await settled()
      says = ['Should they go?']; await then('My wife still needs the soup one.')
      talk.line({ touch: 'next', decision: decisions.open().find((one) => one.topic === 'Old photos')!.id }); await settled()
      says = ['I see.']; expect([(await yeses()).join(' '), wentNow().join(' ')].join(' ')).not.toMatch(/soup/)
    })
    it('but one with the name of who asks this is, whatever is open', async () => {
      await asked(FOLDERS); waits('Lamp', 'The printer bill is here, 80 dollars. Pay it?', BILL)
      talk.line({ touch: 'next', decision: decisions.open().find((one) => one.topic === 'Printer bill')!.id }); await settled()
      says = ['All right.']; await then('Otter should keep the boat pictures.')
      talk.line({ touch: 'next', decision: decisions.open().find((one) => one.topic === 'Old photos')!.id }); await settled()
      says = ['I see.']; const heard = await yeses()
      for (const one of wentNow()) { expect(one).toMatch(/boat pictures/); expect(heard.at(-2)).toMatch(/boat pictures/) }
    })
    it('what they say the other way round is not the same words', async () => {
      await asked(FOLDERS); says = ['Should they go?']; await then('Only the ones from May, not the ones from June.'); says = ['I see.']
      for (let n = 0; n < 4 && !/June/.test(await then('Yes.')); n++);
      says = ['Should they go?']; await then('Not the ones from May, only the ones from June.'); says = ['I see.']; const heard = await yeses()
      for (const one of wentNow()) { expect(one).toMatch(/only the ones from June/i); expect(heard.at(-2)).toMatch(/only the ones from June/i) }
    })
    it('a question of theirs is not all of it, where they were asked for that', async () => {
      await asked(FOLDERS); for (const one of LONG) { says = ['Should they go?']; await then(one) }
      says = ['I see.']; for (let n = 0; n < 5 && !(await then('Yes.')).includes('shorter'); n++);
      says = ['Just past eight.']; await then('What time is it?'); says = ['I see.']; await yeses()
      expect(wentNow()).toEqual([])
    })
    it('the same words before and behind a read-back are in the order once', async () => {
      await asked(FOLDERS); says = ['Should they go?']; await then('Sam is still using the boat pictures.'); says = ['I see.']
      for (let n = 0; n < 4 && !/boat/.test(await then('Yes.')); n++);
      says = ['Should they go?']; await then('Sam is still using the boat pictures.'); says = ['I see.']; await yeses()
      expect(wentNow().join(' ').match(/boat pictures/g)).toHaveLength(1)
    })
    it('"Yes, but only the ones from May." of the room is not lost', async () => {
      await asked(FOLDERS); odds = -5; await then('Yes, but only the ones from May.'); odds = 7; await yeses()
      for (const one of wentNow()) expect(one).toMatch(/from May/)
    })
    it.each([7, -5])('what they say to another question is none of this one (the judge: %s)', async (by) => {
      await asked(DRAFTS); waits('Lamp', 'The printer bill is here, 80 dollars. Pay it?', BILL)
      talk.line({ touch: 'next', decision: decisions.open().find((one) => one.topic === 'Printer bill')!.id }); await settled()
      says = ['Pay it, or hold it?']; odds = by; await then('The printer man was rude to Sam.'); odds = 7
      talk.line({ touch: 'next', decision: decisions.open().find((one) => one.topic === 'Old drafts')!.id }); await settled()
      const heard = await yeses()
      expect([heard.join(' '), wentNow().join(' ')].join(' ')).not.toMatch(/rude/)
    })
    it.each(['Good to know.', 'Noted.', 'I see.', 'All right.', 'That was nice of Ben.'])('what the judge does not call something else is heard, whatever Chief said to it: "%s"', async (answer) => {
      for (const words of ['Sam is still using the boat pictures.', "Isn't Sam still using the boat pictures?", 'Make a backup first.']) {
        await asked({ ...FOLDERS, topic: `Old photos ${words}` }); const { length } = wentNow()
        says = [answer]; await then(words); says = ['I see.']
        const heard: string[] = []; while (wentNow().length === length && heard.length < 4) heard.push(await then('Yes.'))
        const own = words.replace(/[.?]$/u, '').slice(1)
        for (const one of wentNow().slice(length)) { expect(one).toContain(own); expect(heard.at(-2)).toContain(own) }
      }
    })
    it('nor where nobody could say in time', async () => {
      judge = () => undefined; await asked(FOLDERS); says = ['Good to know.']; await then('Sam is still using the boat pictures.'); says = ['I see.']
      const heard = await yeses(); for (const one of wentNow()) { expect(one).toContain('boat pictures'); expect(heard.at(-2)).toContain('boat pictures') }
    })
    it('what it surely calls something else is left out, and is asked of once, as the read-back is made', async () => {
      await asked(DRAFTS); says = ['Poor you.']; await then('I took the last bus.'); expect(judged).toEqual([]); says = ['I see.']
      const heard = await yeses(); expect(wentNow().join(' ')).not.toMatch(/bus/); expect(heard.join(' ')).not.toMatch(/bus/)
      expect(judged.filter((one) => one === 'I took the last bus.').length).toBeLessThanOrEqual(1)
    })
    it.each([['Delete the blurry ones.', /blurry/], ["Get rid of Ben's.", /Ben's/], ['Xóa mấy tấm mờ thôi.', /mờ/], ['Pay Sam back first.', /Sam back/]] as const)('what has an order in it is never read back in place of what is asked: "%s"', async (words, part) => {
      await asked(FOLDERS); says = ['Good to know.']; await then(words); says = ['I see.']
      const heard = await yeses(); expect(wentNow().join(' ')).toMatch(part)
      expect(heard.find((one) => part.test(one))).toMatch(/delete the 9 old photo folders/)
    })
    it.each(['I already told you.', 'Sorry, one second.', 'The kettle is on.'])('asked for it shorter, what says nothing of it leaves all of it as it was: "%s"', async (words) => {
      await asked(FOLDERS); says = ['Good to know.']
      for (const one of ['Sam is still using the boat pictures that we took on the long trip to the islands two years ago with everybody from the school.', 'Ben wanted a copy of the ski trip with the big jump in it, and of the evening in the hut with his cousins and the two dogs.', 'The wedding ones belong to my sister, who has asked me for them three times already since the spring and has no copy of them herself.']) await then(one)
      judge = (heard) => heard !== words; says = ['I see.']
      expect(await then('Yes.')).toMatch(/shorter/); await then(words)
      for (let i = 0; i < 3; i++) await then('Yes.')
      expect(wentNow()).toEqual([])
    })
    it('a no to what was read back keeps the limit that was in it, whatever they say then', async () => {
      await asked(FOLDERS); says = ['I see.']; await then('Yes, but keep the wedding ones.'); await then('No.'); says = ['Good to know.']; await then('Sam is still using the boat pictures.'); says = ['I see.']
      await yeses(); expect(wentNow().join(' ')).toMatch(/wedding/); expect(wentNow().join(' ')).toMatch(/boat/)
    })
    it.each(['Keep the wedding photos.', 'Sam still needs the boat photos.'])('said while another question was open it is of the one whose things it names: "%s"', async (words) => {
      await asked(FOLDERS); const d = decisions.open()[0]!, other = waits('Lamp', 'Delete the 5 old recipes?', { options: ['Delete them', 'Keep them'], topic: 'Recipes', yes: 0, no: 1 })
      talk.line({ touch: 'next', decision: other.id }); await settled(); says = ['Good to know.']; await then(words); says = ['I see.']
      talk.line({ touch: 'next', decision: d.id }); await settled(); const { length } = wentNow(); await yeses()
      expect(wentNow().slice(length).filter((one) => /^Delete them$/.test(one))).toEqual([])
    })
    it.each(['The last one stays.', 'Leave the last one.'])('a part told with no word of its own is in no other limit: "%s"', async (words) => {
      await asked(FOLDERS); says = ['Good to know.']; await then(words); says = ['I see.']; const heard = [await then('Yes, but only after lunch.')]
      for (let i = 0; i < 3 && !wentNow().length; i++) heard.push(await then('Yes.'))
      expect(heard[0]).toMatch(/last one/i); expect(wentNow().join(' ')).toMatch(/last one/i)
    })
    it.each(['Not hers.', 'Some are still his.', 'Send Ben the ski ones first.'])('and so is whose it is, and what is to be done with a part: "%s"', async (words) => {
      await asked(FOLDERS); says = ['Good to know.']; await then(words); says = ['I see.']; await yeses()
      expect(wentNow().join(' ')).toMatch(new RegExp(words.slice(1, -1)))
    })
    it.each(['Ribbon has to check them.', 'Lamp must look at those.', 'Ben has to see them first.'].flatMap((words) => ['So, delete all nine?', 'Delete the 9 old photo folders?', 'I see.'].map((answer) => [words, answer] as const)))('what somebody has to do with them first stands behind their order too: "%s", then "%s"', async (words, answer) => {
      await asked(FOLDERS); says = [answer]; await then(words); says = ['I see.']; const heard = [await then('Delete them.')]
      for (let i = 0; i < 3 && !wentNow().length; i++) heard.push(await then('Yes.'))
      expect([heard, wentNow().join(' ')]).toEqual([heard, expect.stringMatching(new RegExp(words.slice(1, -1)))])
      expect(wentNow().every((one) => one.startsWith('Delete them'))).toBe(true)
    })
    it.each([['Mình cần hai cái của Ben.', 'Xóa cả mấy cái còn lại.', /hai cái của Ben/], ['Ben wants two of them.', 'Delete all the rest.', /two of them/], ['Ben wants two of them.', 'Delete all the others.', /two of them/]] as const)('the rest is none of what they need: "%s", then "%s"', async (words, order, part) => {
      await asked(FOLDERS); says = ['']; await then(words); says = ['I see.']; const heard = [await then(order)]
      for (let i = 0; i < 3 && !wentNow().length; i++) heard.push(await then('Yes.'))
      expect([heard, wentNow().join(' ')]).toEqual([heard, expect.stringMatching(part)])
    })
    // Chief itself had said what stays, and they said yes to that: read back without it, all twelve were gone (2027-01-01).
    const RECIPES = { question: 'Delete the 12 old recipes?', spoken: 'Delete the 12 old recipes?', options: ['Delete them', 'Keep them'], topic: 'Old recipes', yes: 0, no: 1 }
    const CONG_THUC = { question: 'Xóa 12 công thức nấu ăn cũ nhé?', spoken: 'Xóa 12 công thức nấu ăn cũ nhé?', options: ['Xóa hết', 'Giữ lại'], topic: 'Công thức cũ', yes: 0, no: 1 }
    it.each(([
      [CONG_THUC, 'Mấy món chay thì má còn nấu.', 'Vậy để lại mấy món chay, còn lại thì xóa hết nhé?', 'Ừ.', /món chay/], [CONG_THUC, 'Mấy món chay thì má còn nấu.', 'Vậy giữ mấy món chay và xóa phần còn lại nhé?', 'Ừ.', /món chay/],
      [CONG_THUC, 'Má còn nấu mà.', 'Vậy để lại mấy món chay, còn lại thì xóa hết nhé?', 'Ừ.', /món chay/],
      [RECIPES, 'Mum still cooks the meatless ones.', 'So keep the meatless ones, and delete the rest?', 'Yes.', /meatless/], [RECIPES, 'Mum still cooks the meatless ones.', 'Then the meatless ones stay, and the rest can go?', 'Yes.', /meatless/],
      [RECIPES, 'Mum still cooks some of those.', 'So keep the meatless ones, and delete the others?', 'Yes.', /meatless/],
      // In two sentences, or the other way round.
      [RECIPES, 'Mum still cooks the meatless ones.', 'Then the meatless ones stay. Delete the rest?', 'Yes.', /meatless/],
      [CONG_THUC, 'Mấy món chay thì má còn nấu.', 'Trừ mấy món chay, còn lại xóa nhé?', 'Ừ.', /món chay/], [CONG_THUC, 'Má còn nấu mà.', 'Vậy xóa hết trừ mấy món chay nhé?', 'Ừ.', /món chay/],
      [RECIPES, 'Mum still cooks some of those.', 'So delete all but the meatless ones?', 'Yes.', /meatless/], [RECIPES, 'Mum still cooks some of those.', 'Delete them, except for the meatless ones?', 'Yes.', /meatless/],
      [CONG_THUC, 'Má còn nấu mà.', 'Ngoài mấy món chay ra, xóa hết nhé?', 'Ừ.', /món chay/], [CONG_THUC, 'Má còn nấu mà.', 'Chỉ xóa mấy món mặn thôi nhé?', 'Ừ.', /chỉ mấy món mặn/], [RECIPES, 'Mum still cooks some of those.', 'Everything except the meatless ones, then?', 'Yes.', /meatless/],
      [RECIPES, 'Mum still cooks some of those.', 'So only delete the fish ones?', 'Yes.', /only the fish ones/], [RECIPES, 'Mum still cooks some of those.', 'Delete just the fish ones, then?', 'Yes.', /only the fish ones/],
    ] as const).flatMap((row) => ([true, false, undefined] as const).map((is) => [...row, is] as const)))('what Chief said that it keeps, and they said yes to, stands in the read-back: %j "%s" "%s" "%s" %s, the judge says %s', async (d, words, answer, yes, part, is) => {
      judge = () => is; await asked(d); says = [answer]; await then(words); says = ['I see.']
      const heard: string[] = []; while (!wentNow().length && heard.length < 4) heard.push(await then(yes))
      expect([heard, wentNow()]).toEqual([heard, [expect.stringMatching(part)]]); expect(heard.at(-2)).toMatch(part)
    })
    it.each(['Mấy món của bà nội ở trong đó.', 'Mấy món bánh là của bà nội.'])('"%s" is no question, and stands too', async (words) => {
      judge = () => undefined; await asked(CONG_THUC); says = ['Ừm.']; await then(words); says = ['I see.']
      const heard = [await then('Xóa đi.')]; while (!wentNow().length && heard.length < 4) heard.push(await then('Ừ.'))
      expect([heard, wentNow()]).toEqual([heard, [expect.stringMatching(/bà nội/)]])
    })
    it.each([false, undefined])('said and not asked too, the judge says %s', async (is) => {
      judge = () => is; await asked(CONG_THUC); says = ['Vậy giữ lại mấy món chay, còn mấy món kia thì xóa.']; await then('Mấy món chay thì má còn nấu.'); says = ['I see.']
      const heard = [await then('Xóa đi.')]; while (!wentNow().length && heard.length < 4) heard.push(await then('Ừ.'))
      expect([heard, wentNow()]).toEqual([heard, [expect.stringMatching(/món chay/)]])
    })
    it.each([['So keep the meatless ones — should Otter delete the other six?', 'Yes.', 'Delete them, but keep the meatless ones'], ['Then the meatless ones stay — should Otter keep those and delete the rest?', 'Yes.', 'Delete them, but keep the meatless ones'], ['So the meatless ones stay — keep all twelve, or just those?', 'Delete them.', 'Delete them, but keep the meatless ones']])('behind a dash it goes on with something else: "%s"', async (answer, next, goes) => {
      judge = () => false; await asked(RECIPES); says = [answer]; await then('Mum still cooks the meatless ones.'); says = ['I see.']
      const heard = [await then(next), ...(await yeses())]; expect([heard, wentNow()]).toEqual([heard, [goes]])
    })
    it.each([
      [RECIPES, 'Keep the cake ones and the soup, delete the rest?', 'Delete them, but keep the cake ones and the soup'], [RECIPES, 'So the cake ones and the soup stay, and the rest goes?', 'Delete them, but keep the cake ones and the soup'],
      [RECIPES, 'So keep the cake ones, the soup and the pie, and delete the others?', 'Delete them, but keep the cake ones and the soup and the pie'], [RECIPES, 'Delete all but the cake ones and the soup?', 'Delete them, but keep the cake ones and the soup'],
      [RECIPES, 'Everything except the cake ones and the soup goes?', 'Delete them, but keep the cake ones and the soup'], [RECIPES, 'Should the cake ones stay?', 'Delete them, but keep the cake ones'], [RECIPES, 'Keep everything except the fish ones?', 'Delete them, but keep everything except the fish ones'],
      [CONG_THUC, 'Vậy giữ món chay và món bánh, còn lại xóa nhé?', 'Xóa hết, nhưng để lại món chay và món bánh'], [CONG_THUC, 'Trừ món chay với món bánh, còn lại xóa nhé?', 'Xóa hết, nhưng để lại món chay với món bánh'], [CONG_THUC, 'Để em giữ món chay, còn lại xóa nhé?', 'Xóa hết, nhưng để lại món chay'],
      [RECIPES, 'Should the cake ones and the soup stay?', 'Delete them, but keep the cake ones and the soup'], [CONG_THUC, 'Vậy món chay thì giữ, mấy món kia xóa?', 'Xóa hết, nhưng để lại món chay'],
      [RECIPES, 'So only delete the fish ones, and keep the soup?', 'Delete them, but only the fish ones'], [RECIPES, 'Delete just the fish ones and the pie, and keep the others?', 'Delete them, but only the fish ones and the pie'],
    ])('all of what stays is there, and only that: $question "%s"', async (d, answer, goes) => {
      judge = () => false; await asked(d); says = [answer]; await then(d === RECIPES ? 'Mum still cooks some of those.' : 'Má còn nấu mà.'); says = ['I see.']
      const yes = d === RECIPES ? 'Yes.' : 'Ừ.', heard = [await then(yes)]; while (!wentNow().length && heard.length < 4) heard.push(await then(yes))
      // What Má still cooks has no name there, and stands too.
      expect([heard, wentNow()]).toEqual([heard, [d === RECIPES ? goes : `${goes}, Má còn nấu mà`]])
    })
    // Asked, it is of theirs: read back without it, all of them had gone with the next yes (2027-01-02).
    it.each([[RECIPES, 'So keep the ones on the list?', /^but keep the ones on the list/], [RECIPES, 'So leave the shared ones open?', /^but keep the shared ones open/], [RECIPES, 'Keep the ones in the question list, then?', /^but keep the ones in the question list/], [RECIPES, 'So keep the cake ones for later?', /^but keep the cake ones/], [CONG_THUC, 'Vậy giữ mấy món chay để sau nhé?', /món chay/]] as const)('asked whether a part stays: $question "%s"', (d, answer, part) => { expect(keptBy(answer, { ...d, options: [...d.options] } as never, 'en')).toMatch(part) })
    it.each([[RECIPES, 'Shall I keep the recipes question warm for later?'], [RECIPES, 'Should I keep the recipes question open?'], [RECIPES, 'I will keep that in mind. Anything else?'], [RECIPES, 'I will keep it open for later. Shall I read the list?']])('but asked whether the question is to wait, no part does: $question "%s"', (d, answer) => { expect(keptBy(answer, { ...d, options: [...d.options] } as never, 'en')).toBeUndefined() })
    it('"So keep the ones on the list?" "Yes.": that is read back, and goes', async () => {
      await asked(RECIPES); says = ['So keep the ones on the list?']; await then('Mum still cooks some of those.'); says = ['I see.']
      const heard: string[] = []; while (!wentNow().length && heard.length < 4) heard.push(await then('Yes.'))
      expect([heard, wentNow()]).toEqual([heard, [expect.stringMatching(/ones on the list/)]])
    })
    it.each([[RECIPES, 'So keep the meatless ones for later, and delete the rest?'], [RECIPES, "I'll keep the meatless ones for later and delete the rest."]])('and a part of it is one, for later too: $question "%s"', (d, answer) => { expect(keptBy(answer, { ...d, options: [...d.options] } as never, 'en')).toMatch(/^but keep the meatless ones/) })
    it.each([[RECIPES, "I'll keep an eye on it."], [RECIPES, "I'll keep it in mind."], [RECIPES, "I'll keep you posted."], [CONG_THUC, 'Để em nhớ.'], [RECIPES, 'Delete the fish ones and keep the rest?'], [RECIPES, 'The question stays open.'], [RECIPES, "I'll keep the recipes question warm for later."], [RECIPES, "I'll keep the old recipes in mind."], [RECIPES, 'I will keep the cake ones on my list.'], [RECIPES, "I'll leave the meatless ones for later."], [RECIPES, 'We keep the recipe cards open.'], [CONG_THUC, 'Em giữ lại câu hỏi về mấy món chay.'], [RECIPES, 'Otter asked whether the cake ones should stay.'], [CONG_THUC, 'Để nhớ.'], [CONG_THUC, 'Giữ câu hỏi này lại.']])('no thing that stays: $question "%s"', (d, answer) => { expect(keptBy(answer, { ...d, options: [...d.options] } as never, 'en')).toBeUndefined() })
    it('with "those two" for what stays, their own words say which, beside it', async () => {
      judge = () => true; await asked(RECIPES); says = ['So keep those two for Leo, and the others can go?']; await then('Leo wants to cook the two about the soup.'); says = ['I see.']
      const heard = [await then('Yes.'), ...(await yeses())]; expect([heard, wentNow()]).toEqual([heard, [expect.stringMatching(/keep those two for Leo.*about the soup/)]])
    })
    it('with no name for what stays, it is their own words that say it', async () => {
      await asked(CONG_THUC); says = ['Vậy giữ hai cái đó và xóa phần còn lại?']; await then('Anh cần hai cái cho cuốn lịch.'); says = ['I see.']
      const heard: string[] = []; while (!wentNow().length && heard.length < 4) heard.push(await then('Ừ.'))
      expect([heard, wentNow()]).toEqual([heard, [expect.stringMatching(/cuốn lịch/)]])
    })
    it.each(['No, delete all of them.', 'Delete all of them.'])('and it is over where they want all of it gone: "%s"', async (words) => {
      await asked(RECIPES); says = ['So keep the meatless ones, and delete the rest?']; await then('Mum still cooks the meatless ones.'); says = ['I see.']
      const heard = [await then(words), ...(await yeses())]; expect([heard, wentNow().join(' ')]).toEqual([heard, expect.not.stringMatching(/meatless/)]); expect(wentNow()).toHaveLength(1)
    })
    it('a no to it leaves what they had said', async () => {
      await asked(RECIPES); says = ['So keep the soups, and delete the rest?']; await then('Mum still cooks the meatless ones.'); says = ['I see.']
      const heard = [await then('No.'), ...(await yeses())]; for (const one of wentNow()) { expect([heard, one]).toEqual([heard, expect.stringMatching(/meatless/)]); expect(one).not.toMatch(/soups/) }
    })
    it.each(['Delete them, my knee still hurts.', 'Yes, my knee still hurts.', 'Delete them, the soup is nearly ready.'])('nor does what is surely of something else stand there, said in one breath with the order: "%s"', async (words) => {
      judge = () => false; await asked(FOLDERS); says = ['I see.']; const heard = [await then(words)]
      for (let i = 0; i < 3 && !wentNow().length; i++) heard.push(await then('Yes.'))
      expect([heard, wentNow()]).toEqual([heard, ['Delete them']]); expect(heard.join(' ')).not.toMatch(/knee|soup/)
    })
    it('what got no answer behind the read-back is put to them before it goes', async () => {
      await asked(FOLDERS); says = ['I see.']; await then('Yes.'); says = ['<say></say>']; odds = -6; await then('Yeah, Sam is still using the boat pictures.'); odds = 7; says = ['I see.']
      const heard = await then('Yes.'); expect([heard, wentNow()]).toEqual([expect.stringMatching(/boat pictures/), []])
      await then('Yes.'); expect(wentNow()).toEqual([expect.stringMatching(/boat pictures/)])
    })
    const MONEY = { question: 'Pay the printer bill of 80 dollars?', spoken: 'Pay the printer bill of 80 dollars?', options: ['Pay it', 'Leave it'], topic: 'Printer bill', yes: 0, no: 1 }
    it.each(["No, don't delete them. Ask Lamp to print the map, and keep the boat folder.", 'No, ask Lamp to print the map, and keep the boat folder.', 'Not now, ask Lamp to print the map, and keep the boat folder.', 'Leave them, and ask Lamp to print the map, and keep the boat folder.', 'Không, bảo Lamp in bản đồ, và giữ thư mục thuyền.'])('a no with an order for another is a no, whatever stays: "%s"', async (words) => {
      await asked(FOLDERS); says = ['I see.']; const heard = [await then(words)]
      expect([heard, wentNow().filter((one) => /^delete/i.test(one))]).toEqual([[expect.not.stringMatching(/ask Otter to delete/)], []])
      heard.push(await then('Yes.')); expect([heard, wentNow().filter((one) => /^delete/i.test(one))]).toEqual([heard, []])
    })
    it.each([['Yes, but let Lamp check them first.', /check them first/], ['Yes, but ask Lamp to check them first.', /check them first/], ['Yes, but let Lamp make a copy first.', /copy first/], ['Yes, but tell Lamp to back them up first.', /back them up first/], ['Yes, Lamp has to check them.', /Lamp has to check them/]] as const)('what another is to do with them first stands behind the yes, whoever reads it: "%s"', async (words, part) => {
      await asked(FOLDERS); says = ['I see.']; const heard = [await then(words)]
      for (let i = 0; i < 3 && !wentNow().some((one) => /^(?:yes|delete)/i.test(one)); i++) heard.push(await then('Yes.'))
      expect([heard, wentNow().filter((one) => /^(?:yes|delete)/i.test(one) && !part.test(one))]).toEqual([heard, []]); expect(heard.join(' ')).toMatch(part)
    })
    it.each([['Sam is still using the boat pictures.', 'Delete them.', /boat pictures/, FOLDERS], ['Keep the wedding ones.', 'Delete them.', /wedding/, FOLDERS], ['Keep the wedding ones.', 'Delete them today.', /wedding/, FOLDERS], ['Sam already paid half of it.', 'Pay it now.', /paid half/, MONEY]] as const)('what stood before is in it where their own words are asked back: "%s", then "%s"', async (words, order, part, d) => {
      await asked({ ...d, options: [...d.options] }); says = ['Good to know.']; await then(words); says = ['I see.']; const heard = [await then(order)]
      for (let i = 0; i < 3 && !wentNow().length; i++) heard.push(await then('Yes.'))
      expect([heard, wentNow().filter((one) => !part.test(one))]).toEqual([heard, []])
    })
    it.each(['Lamp, clean up the page, but keep the big photo.', 'Lamp, clean up the page.', 'Lamp should fix the other page.', 'Lamp should use the blue one for the cover.', 'Lamp should send them the map.'])('what is for another alone is no part of it: "%s"', async (words) => {
      await asked(FOLDERS); says = ['I see.']; const heard = [await then(words)]
      for (let i = 0; i < 4; i++) heard.push(await then('Yes.'))
      expect([heard, wentNow().filter((one) => /^delete/i.test(one) && one !== 'Delete them')]).toEqual([heard, []])
    })
    it('and what stays behind another\'s order, with its name in front, is left to neither alone', async () => {
      await asked(FOLDERS); says = ['I see.']; const heard = await then('Lamp, print the map, and keep the boat folder.'); expect(heard).toMatch(/Lamp/)
      for (let i = 0; i < 4; i++) await then('Yes.')
      expect(wentNow().filter((one) => one === 'Delete them')).toEqual([])
    })
    it.each(["Ask Lamp to print the map, but don't delete the wedding photos.", 'Ask Lamp to print the map, and leave the wedding photos alone.', 'Ask Lamp to print the map and keep the boat folder.', 'Ask Lamp to print the map, but keep the boat folder.'])('what stays is of the question, however it hangs on the order: "%s"', async (words) => {
      await asked(FOLDERS); says = ['I see.']; const heard = [await then(words)]
      for (let i = 0; i < 4; i++) heard.push(await then('Yes.'))
      expect([heard, wentNow().filter((one) => one === 'Delete them')]).toEqual([heard, []]); expect(wentNow().filter((one) => /^print the map.*(?:wedding|boat)/i.test(one))).toEqual([])
    })
    it.each([['Get rid of the blurry ones.', /but only the blurry ones/, FOLDERS], ['Remove the duplicates.', /but only the duplicates/, FOLDERS], ['Throw out the blurry ones.', /but only the blurry ones/, FOLDERS], ['Bỏ mấy cái trùng đi.', /chỉ mấy cái trùng|only mấy cái trùng/, FOLDERS], ['Pay half of it.', /but only half of it/, MONEY]] as const)('what may go of it is said as that much: "%s"', async (words, part, d) => {
      await asked({ ...d, options: [...d.options] }); says = ['Good to know.']; await then(words); says = ['I see.']; const heard = await yeses()
      expect([heard, wentNow()]).toEqual([heard, [expect.stringMatching(part)]])
    })
    it.each([['Delete them after Lamp has made a copy.', /only them/], ['Xóa luôn đi.', /chỉ luôn|only luôn/]] as const)('the order said again names no part: "%s"', async (words, wrong) => {
      await asked(FOLDERS); says = ['I see.']; const heard = [await then(words)]
      for (let i = 0; i < 3 && !wentNow().length; i++) heard.push(await then('Yes.'))
      expect(`${heard.join(' ')} ${wentNow().join(' ')}`).not.toMatch(wrong)
    })
    it.each(["Don't worry about my knee, it's fine. Nora was asking about those pictures though.", "Don't mind the noise. Sam is still using the boat pictures."])('a no to something small takes nothing from the sentence behind it: "%s"', async (words) => {
      await asked(FOLDERS); says = ['All right.']; await then(words); says = ['I see.']
      const heard = await yeses(); expect([heard, wentNow()]).toEqual([heard, [expect.stringMatching(/pictures/)]])
    })
    it('a word of theirs in Chief\'s answer makes no part of what is surely of something else', async () => {
      judge = () => false; await asked(FOLDERS); says = ['Sorry about your knee.']; await then('My knee still hurts.'); says = ['I see.']
      await yeses(); expect(wentNow()).toEqual(['Delete them'])
    })
    it('and a yes to those words alone sends those words, and deletes nothing', async () => {
      await asked(FOLDERS); says = ['']; const heard = await then('Ben has to see them first.'); says = ['I see.']
      if (/should I tell Otter/.test(heard)) { await then('Yes.'); expect(wentNow()).toEqual([expect.stringMatching(/^ben has to see them first\.?$/i)]) }
    })
    it.each(['Lamp finished before noon.', 'Ribbon decides on the colour.'])('what the judge is sure is of something else is left out, whoever is named in it: "%s"', async (words) => {
      judge = () => false; await asked(FOLDERS); says = ['Good to know.']; await then(words); says = ['I see.']
      const heard = await yeses(); expect([heard, wentNow()]).toEqual([heard, ['Delete them']])
    })
    it.each(['Yes, but ask Lamp first.', 'Yes, but Lamp should have a copy first.'])('and a question whose answer can be taken back is not sent bare: "%s"', async (words) => {
      await asked(); says = ['I see.']; await then(words); expect(wentNow().filter((one) => !/Lamp/.test(one) && /round/.test(one))).toEqual([])
    })
    it.each(['Good luck there.', 'Good luck there. So, delete all nine?', 'So, delete all nine?', 'Delete them?', ''])('of their own day nothing goes to an agent, whatever Chief said to it: "%s"', async (answer) => {
      for (const words of ['I have to see the dentist at four.', 'The dog needs a walk.', 'Bốn giờ mình đi nha sĩ.']) {
        await asked({ ...FOLDERS, topic: `Old photos ${words}` }); const { length } = wentNow()
        says = [answer]; await then(words); says = ['I see.']
        const heard: string[] = []; while (wentNow().length === length && heard.length < 4) heard.push(await then('Yes.'))
        expect(wentNow().length).toBe(length + 1)
        for (const one of [...heard, ...wentNow()]) expect(one).not.toMatch(/dentist|dog|nha sĩ/)
      }
    })
    it.each(['but only after lunch', 'but not before Friday', 'except the wedding ones', 'but only the old ones', 'but keep the wedding ones'])('what they said before and the limit behind their yes are both in it: "%s"', async (limit) => {
      for (const words of ['Ben wanted a copy of the ski trip.', 'Sam is still using the boat pictures.']) for (const act of ['Delete them', 'Yes', 'Yes, delete them', 'Go ahead']) for (const answer of ['Should they go?', 'Good to know.']) {
        await asked({ ...FOLDERS, topic: `Old photos ${words}${act}${answer}` }); const { length } = wentNow()
        says = [answer]; await then(words); says = ['I see.']; await then(`${act}, ${limit}.`)
        const heard: string[] = []; while (wentNow().length === length && heard.length < 3) heard.push(await then('Yes.'))
        expect([act, answer, wentNow().slice(length)]).toEqual([act, answer, [expect.stringContaining(limit)]]); expect(wentNow().at(-1)).toContain(words.slice(1, -1))
      }
    })
    it('nor what they say of it behind a read-back, and the next yes sends what was read back', async () => {
      await asked(FOLDERS); await then('Yes, but keep the ones from the lake.'); says = ['Good luck there.']; await then('I have to see the dentist at four.'); says = ['I see.']
      const heard = await yeses(); expect(wentNow()).toEqual([expect.stringMatching(/lake/)]); expect([...heard, ...wentNow()].join(' ')).not.toMatch(/dentist/)
    })
    it('a yes with more than can be read back is asked for shorter, and nothing of it goes unread', async () => {
      await asked(FOLDERS); const long = 'Yes, but keep the boat pictures that Sam shows at the club every winter, and the ones from the ski trip that Ben wanted for his aunt in the village, and the wedding ones that are so precious to my mother and to her sister in the north, and the ones from the lake with the old dog.'
      expect([await then(long), wentNow()]).toEqual([expect.stringContaining('shorter'), []])
      expect([await then('Yes.'), wentNow()]).toEqual([expect.stringContaining('shorter'), []])
      expect([await then('Yes, but keep the ones from the lake.'), wentNow()]).toEqual([expect.stringMatching(/keep the ones from the lake\?$/), []])
      await then('Yes.'); expect(wentNow()).toEqual([expect.stringMatching(/keep the ones from the lake[.]?$/)])
    })
    it('a yes of the room is still the room\'s', async () => {
      await asked(FOLDERS); odds = -5; expect([await then('Yes, dinner is at seven.'), wentNow()]).toEqual(['', []])
    })
    it('a no with what stays is not lost there', async () => {
      await asked(FOLDERS); odds = -5
      says = ['Should they go?']; expect(await then('No, Sam is still using the boat pictures.')).not.toBe(''); expect(wentNow()).toEqual([])
    })
    it('beside a question that can be taken back the judge is heard', async () => {
      await asked(); odds = -5; expect([await then('Ben wanted a copy of the ski trip.'), wentNow()]).toEqual(['', []])
    })
    it('who calls somebody there by name is heard to speak to that one all the same', async () => {
      await asked(DRAFTS); odds = -5; expect([await then('Anna, keep the first two.'), wentNow()]).toEqual(['', []])
    })
    it('and with another voice near it stays the room\'s', async () => {
      await asked(DRAFTS); odds = -5; await then('Anna, keep the first two.')
      expect([await then('Ben wanted a copy of the ski trip.'), wentNow()]).toEqual(['', []])
    })
    it.each(['Anna, keep the first two.', 'Minh ơi, người ta đợi kìa.'])('"%s" there is still for somebody else, and the judge is heard', async (words) => {
      await asked(DRAFTS); odds = 7
      await then('Yes, but only the ones from May.'); odds = -5
      expect([await then(words), wentNow()]).toEqual(['', []])
    })
    it.each([['Keep the last one.', /keep the last one\?$/], ["Keep Dana's.", /keep Dana's\?$/], ['Not the last one.', /not the last one\?$/], ['Save the last one.', /save the last one\?$/], ['No, keep the last one.', /keep the last one\?$/], ['I want to keep the last one.', /keep the last one\?$/], ['Can you keep the last one?', /keep the last one\?$/], ["Can we keep Dana's?", /keep Dana's\?$/]])('"%s" behind the whole that was read back is no "Keep them."', async (words, back) => {
      await asked(DRAFTS)
      expect(await then('Yes.')).toMatch(/40 old drafts\?$/)
      expect([await then(words), wentNow()]).toEqual([expect.stringMatching(back), []])
      await then('Yes.')
      expect(wentNow()).toEqual([expect.stringMatching(/^Delete the 40 old drafts, /)])
    })
    it.each(['Keep them.', 'Keep the drafts.', 'Keep the old drafts.', 'Keep all of them.', 'No, keep the drafts.', 'Not yet.', 'Not now.', 'Leave it.', 'Leave the drafts.', 'Not the drafts.'])('and "%s" never becomes a part of the delete, with a limit or without', async (words) => {
      for (const first of ['Yes.', 'Yes, but only the ones from May.']) {
        await asked({ ...DRAFTS, topic: `Old drafts ${first}` })
        await then(first)
        says = ['All right.']
        expect(await then(words)).not.toMatch(/^Should I ask \w+ to delete.*(?:keep|not|leave)/i)
        expect(wentNow().filter((one) => /^(?:Delete|Yes)/.test(one))).toEqual([])
        await talk.close()
        decisions.stop()
        await begin()
      }
    })
    it('a limit that Chief took for the other option is still one', async () => {
      const d = decisions.get((await asked(DRAFTS), decisions.open()[0]!.id))!
      says = ['Send keep them to Otter?']
      await then('Maybe leave the newest.')
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      await then('Yes.')
      await then('Yes.')
      expect([d.question, wentNow().filter((one) => /^Delete the 40 old drafts\.?$/.test(one))]).toEqual([DRAFTS.question, []])
    })
    it('a no to what was read back asks them once more: the yes to that hears it as it was, and never the whole', async () => {
      await asked(DRAFTS)
      await then('Yes, but only the ones from May.')
      expect(await then('No.')).toMatch(/Nothing sent\..*\?$/)
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      expect([await then('Yes.'), wentNow()]).toEqual([expect.stringMatching(/only the ones from May\?$/), []])
    })
    it('nor is it said again behind something else', async () => {
      await asked(DRAFTS)
      await then('No.')
      for (const none of [false, true]) {
        says = ['Lamp is working on the guide.']
        await say('What is Lamp doing?')
        expect(await then('Yes.')).toBe(none ? '' : 'You said no to Otter, and that stands.')
      }
    })
    it('what they say behind a question of theirs is how it is to be, whatever Chief made of it', async () => {
      await asked(DRAFTS)
      says = ['Nobody has said when it could go.']
      await then('Can it go on Monday?')
      says = ['All right.']
      await then("All but Dana's.")
      expect([await then('Yes.'), wentNow()]).toEqual([expect.stringMatching(/all but Dana's\?$/), []])
      await then('Yes.')
      expect(wentNow()).toEqual([expect.stringMatching(/all but Dana's/i)])
    })
    it('a limit behind the whole stands in one sentence with it', async () => {
      await asked(DRAFTS)
      await then('Yes.')
      await then('Only the ones from May.')
      await then('Yes.')
      expect(wentNow()).toEqual(['Delete the 40 old drafts, only the ones from May'])
    })
    it('"Ừ, bảo Lamp đi." limits nothing: they are not asked for the whole of it again and again', async () => {
      await asked({ question: 'Xoá 40 bản nháp cũ?', spoken: 'Otter muốn xoá 40 bản nháp cũ. Xoá nhé?', options: ['Xoá 40 bản nháp cũ.', 'Giữ lại.'], topic: 'Bản nháp cũ' })
      says = ['Lamp chưa làm việc đó.']
      const heard = [await then('Ừ, bảo Lamp đi.'), await then('Ừ.'), await then('Ừ.')]
      expect(heard.filter((one, at) => one !== '' && one === heard[at - 1])).toEqual([])
      expect(heard.filter((one) => /chuyện gì/.test(one)).length).toBeLessThan(2)
    })
    it.each(['Ok, sáu ảnh thôi.', 'Ok, just the six photos.'])('"%s" to six photos goes at once', async (words) => {
      const isVi = /ảnh/.test(words)
      await asked(isVi ? { question: 'Cắt còn sáu ảnh?', spoken: 'Trang này chín ảnh, hơi dài. Cắt còn sáu ảnh nhé?', options: ['Cắt còn sáu ảnh.', 'Giữ chín ảnh.'], topic: 'Ảnh' } : { question: 'Cut it to six photos?', spoken: 'The page has nine photos and is slow. Cut it to six photos?', options: ['Cut it to six photos.', 'Keep all nine.'], topic: 'Photos' })
      await then(words)
      expect(wentNow().length).toBe(1)
    })
    it.each(['Delete all of them.', 'Yes, delete all 40.'])('"%s" is all of it, whatever they had said before', async (all) => {
      await asked(DRAFTS)
      for (const words of ['Yes, but only the ones from May.', 'No, June.']) { says = ['All right.']; await then(words) }
      expect(await then(all)).not.toMatch(/May/)
      await then('Yes.')
      expect(wentNow().filter((one) => /only the ones from May/.test(one.split('That is my answer')[0]!))).toEqual([])
    })
    it('their no to it closes nothing, and has nothing sent', async () => {
      await asked(DRAFTS)
      await then('Yes, but only the ones from May.')
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      reading = reads
      await then('No.')
      expect([wentNow(), decisions.open().length]).toEqual([[], 1])
    })
    it.each(['Thanks.', 'My boss is here.'])('and with "%s" in between as well nothing goes without it', async (between) => {
      await asked(DRAFTS)
      await then('Yes, but only the ones from May.')
      says = ['Lamp is working on the guide.']
      await say('What is Lamp doing?')
      says = ['I hear you.']
      await then(between)
      reading = reads
      const heard = await then('Yes.')
      await then('Yes.')
      expect([heard, wentNow().filter((one) => !/from May/.test(one))]).toEqual([expect.not.stringMatching(/drafts\?$/), []])
    })
  })
  it('with nothing open that stands before them, "Ừ." and "Yes." get nothing', async () => {
    says = ['Just past eight in the morning.']
    await say('What time is it?')
    expect([await then('Ừ.'), await then('Yes.'), wentNow()]).toEqual(['', '', []])
  })
  it('"Ừ." behind what they were told of the question itself stays a nod: nothing goes', async () => {
    await asked()
    says = ['The buttons are square on every page now.']
    await say('How are the buttons now?')
    expect([await then('Ừ.'), wentNow()]).toEqual(['', []])
  })
})
describe('said again word for word, because they asked for it', () => {
  it.each(['What did Otter write, word for word?', 'Could you repeat it word for word?', 'Otter viết nguyên văn là gì vậy?'])('"%s": what the agent wrote passes, and nothing else does', async (heard) => {
    reader.write(agent('Otter'), 'agent', 'Lift your colors, ride the wind!')
    says = ['Otter wrote: Lift your colors, ride the wind!']
    expect(await say('What did Otter write?')).toContain('ride the wind')
    struck = /colors|crates|told/u
    says = ['"Lift your colors, ride the wind!"']
    expect(await say(heard)).toContain('Lift your colors, ride the wind!')
    says = ['I told Ribbon: Lift your colors, ride the wind!', 'I told Ribbon: Lift your colors, ride the wind!']
    expect(await say(heard)).not.toContain('I told')
    says = ['I have just sent the crates.', 'I have just sent the crates.']
    expect(await say(heard)).not.toContain('sent the crates')
  })
})
