import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const DAY = 24 * 60 * 60_000
const pro = '1234567890abcdef'
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string
let voice = 0
const start = async (pros = [pro], report?: 'yes' | 'part') => {
  const book = new Book(dir)
  devices = new FakeDevices()
  talk = openTalk({
    book, reader, decisions, devices, notes: await openNotes({ book, log: () => {} }),
    delivery: openDelivery({ reader, decisions, devices }), log: () => {}, whom: async () => 4,
    ...(report && { report: async () => ({ text: JSON.stringify({ done: report, said: 'Finn’s salary rose by $400.', isPrivate: true }) }) }),
    session: { ask: async () => ({ text: '<say></say>', tokens: 1 }), close: async () => {} },
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false, pros })
  talk.line({ locked: false })
}
const ask = async (text: string) => {
  const before = devices.clips.length
  talk.line({ heard: { id: String(++voice), text } })
  await pass(50)
  return devices.clips.slice(before).map(c => c.text).join(' ')
}
const row = (topic: string, more: Partial<Decision> = {}) => {
  const agent = reader.agents()[0]!
  const spoken = more.spoken ?? `Use ${topic}?`
  return decisions.add({
    agent: agent.id, message: reader.write(agent, 'agent', spoken).n, kind: 'ship', topic,
    question: spoken, spoken, options: ['Yes', 'No'], yes: 0, no: 1, facts: [], pick: 0, why: '', isPrivate: true, ...more,
  })
}
const last = () => devices.clips.at(-1)?.text
const question = 'Shop has a question for you. Check the screen.'
const tapped = "It's on screen. To hear it out loud, say 'read it to me.'"
const touch = async (d: Decision) => {
  talk.line({ touch: 'next', decision: d.id })
  await pass(50)
}
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 10, 0) })
  dir = folder()
  reader = new FakeReader()
  reader.add('Shop')
  decisions = await openDecisions({ reader, book: new Book(dir), log: () => {}, model: 'stub' })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })

describe('where others may hear', () => {
  it.each([
    ['Refund $340 to Mary', 'Pay Mary $340?', true],
    ['Ari’s diagnosis', 'Send Ari’s diagnosis?', true],
    ['Lab results', 'Is her test ready?', true],
    ['A new customer', 'Do we accept the deal?', true],
    ['Payment', 'Pay $450 now?', false],
    ['Bản lương', 'Gửi bảng lương?', true],
    ['Giá vé', 'Trả 300.000 đồng?', false],
  ] as const)('a new Pro covers "%s" and speaks only of the agent', async (topic, spoken, isPrivate) => {
    await start()
    row(topic, { spoken, isPrivate })
    await pass(25_000)
    expect(last()).toBe(topic === 'Bản lương' || topic === 'Giá vé' ? 'Shop có câu hỏi. Xem trên màn hình nhé.' : question)
  })
  it('covers the topic of an idea too', async () => {
    await start()
    row('Pay review for Omar', { kind: 'idea', order: 'Review Omar’s pay.', message: 0 })
    await pass(25_000)
    expect(last()).toBe(question)
  })
  it('a promised reminder says only whose it is', async () => {
    await start()
    const d = row('Ben’s surgery', { spoken: 'Ask Ben about his surgery?' })
    decisions.close(d.id, 'later', { until: new Date(Date.now() + 30_000).toISOString() })
    await pass(31_000)
    expect(last()).toBe(question)
  })
  it('a welcome keeps the private topic off the air', async () => {
    await start()
    row('Maya’s lab results')
    const at = new Date().toISOString()
    reader.goes({ there: true, since: at, lastWord: at, wentAt: new Date(Date.now() - DAY).toISOString() })
    await pass(5_000)
    expect(last()).toBe('Welcome back. ' + question)
  })
  it.each([
    ['en', "Shop's plan for 11:45 goes against your instructions. Check the screen."],
    ['vi', 'Việc Shop định làm lúc 11 giờ 45 trái với lời dặn trước đó. Xem trên màn hình nhé.'],
  ])('a warning names the agent and time in %s', async (language, expected) => {
    if (language === 'vi') new Book(dir).write('talk', { t: new Date().toISOString(), heard: 'Có gì mới không?', said: 'Dạ.' })
    await start()
    row('Mina’s check', { due: new Date(2026, 11, 29, 11, 45).toISOString(), warning: { against: 'Wait until I check it.', plan: 'I will send Mina the check at 11:45.' } })
    await pass(21_000)
    expect(last()).toBe(expected)
  })
  it.each([
    ['Paid Mina at 10:05.', 'At 10:05, Shop went against your instructions. Check the screen.'],
    ['Paid Mina.', 'Shop went against your instructions. Check the screen.'],
  ])('a breach uses only the time of the act in "%s"', async (did, expected) => {
    await start()
    row('Mina’s check', { due: new Date(2026, 11, 29, 11, 45).toISOString(), warning: { against: 'Wait until I check it.', did } })
    await pass(25_000)
    expect(last()).toBe(expected)
  })
  it('a general request says only the agent and where to look', async () => {
    await start()
    row('Refund $340 to Mary')
    talk.line({ touch: 'talk' })
    expect(await ask('What needs me?')).toBe(question)
    expect(devices.sends).toEqual([])
  })
  it('an idle tap and a request for the next question do not read the private topic', async () => {
    await start()
    row('Refund $340 to Mary')
    talk.line({ touch: 'talk' })
    talk.line({ nothing: true })
    await pass(50)
    expect(last()).toBe(question)
    expect(await ask('Next.')).not.toContain('Mary')
  })
  it('a bare yes to a covered announcement never names the topic or sends an answer', async () => {
    await start()
    row('Refund $340 to Mary')
    await pass(25_000)
    await ask('Yes.')
    expect(devices.clips.map(clip => clip.text).join(' ')).not.toContain('Mary')
    expect(devices.sends).toEqual([])
  })
  it('a private topic stays covered when the person asks what else is waiting', async () => {
    await start()
    row('Refund $340 to Mary')
    talk.line({ touch: 'talk' })
    expect(await ask('What is waiting?')).toBe(question)
    expect(await ask('What else is waiting?')).not.toContain('Mary')
  })
  it('opening a row does not speak it until asked, and then only once', async () => {
    await start()
    const d = row('Refund $340 to Mary', { spoken: 'Refund $340 to Mary?' })
    await touch(d)
    expect(last()).toBe(tapped)
    expect(await ask('Yes.')).not.toContain('Mary')
    expect(devices.sends).toEqual([])
    expect(await ask('Read it to me.')).toBe(d.spoken)
    expect(devices.clips.filter(c => c.text.includes('Mary'))).toHaveLength(1)
  })
  it('a request by name can bring the whole question', async () => {
    await start()
    const d = row('Maya’s lab results', { spoken: 'Send Maya her lab results?' })
    talk.line({ touch: 'talk' })
    expect(await ask('What about Maya’s lab results?')).toBe(d.spoken)
  })
  it('an unrelated yes, another talk or a second request cannot reopen a private row', async () => {
    await start()
    const d = row('Refund $340 to Mary')
    await touch(d)
    expect(await ask('Read it to me.')).toBe(d.spoken)
    expect(await ask('Read it to me.')).not.toContain('Mary')
    await touch(d)
    talk.line({ over: 'elsewhere' })
    talk.line({ touch: 'talk' })
    expect(await ask('Read it to me.')).not.toContain('Mary')
    expect(devices.sends).toEqual([])
  })
  it('a tap and a request in Vietnamese use the words of the question', async () => {
    await start()
    const d = row('Lương của Hà', { spoken: 'Tăng lương cho Hà?' })
    await touch(d)
    expect(last()).toBe("Đã hiện trên màn hình. Muốn Chief đọc to thì nói 'đọc đi'.")
    expect(await ask('Đọc đi.')).toBe(d.spoken)
  })
  it.each(['yes', 'part'] as const)('news of a private order with status %s says only what is known', async (done) => {
    const site = reader.agents()[0]!
    const order = 'Check the salary for Finn.'
    reader.write(site, 'person', order, { state: 'working' })
    new Book(dir).write('talk', { t: new Date().toISOString(), heard: order, said: 'Sent to Shop!', sent: [{ agent: site.id, ok: true, text: order }] })
    await start([pro], done)
    reader.write(site, 'agent', 'Finn’s salary rose by $400.', { state: 'idle' })
    await pass(30_000)
    expect(last()).toBe(done === 'yes' ? 'Shop finished the task. Check the screen for details.' : 'Shop has news. Check the screen.')
  })
  it('quiet holds private notices too', async () => {
    await start()
    talk.line({ pro: true, quiet: true, pros: [pro] })
    row('Salary review')
    await pass(60_000)
    expect(devices.clips).toEqual([])
  })
  it.each(['Blue cover', 'Button edge', 'Menu layout', 'Map legend', 'Poster size', 'New heading', 'Draft title', 'The footer', 'Shop colours', 'Photo crop'])('still speaks of the ordinary %s', async (topic) => {
    await start()
    row(topic, { isPrivate: false })
    await pass(25_000)
    expect(last()?.toLowerCase()).toContain(topic.toLowerCase())
  })
  it('an older Pro can speak, but a room of many still covers it', async () => {
    await start()
    await talk.close()
    vi.setSystemTime(Date.now() + 7 * DAY)
    await start()
    const d = row('Refund $340 to Mary')
    await touch(d)
    expect(last()).toContain('Mary')
    await talk.close()
    new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: '', over: true, many: true })
    await start()
    await touch(d)
    expect(last()).toBe(tapped)
  })
  it('an unknown Pro is new even when another has been here a week', async () => {
    await start()
    await talk.close()
    vi.setSystemTime(Date.now() + 7 * DAY)
    await start(['0123456789abcdef'])
    await touch(row('Maya’s lab results'))
    expect(last()).toBe(tapped)
  })
})
