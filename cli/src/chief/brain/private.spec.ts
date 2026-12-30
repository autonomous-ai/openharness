import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { rowsOf } from './list.js'
import { openNotes } from './notes.js'
import { hasMoney } from './private.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const DAY = 24 * 60 * 60_000
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string
let voice = 0
/** Beside this Pro others were heard this week, unless [alone]. */
const start = async (report?: 'yes' | 'part', alone = false) => {
  if (!alone) new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: '', over: true, many: true })
  const book = new Book(dir)
  devices = new FakeDevices()
  talk = openTalk({
    book, reader, decisions, devices, notes: await openNotes({ book, log: () => {} }),
    delivery: openDelivery({ reader, decisions, devices }), log: () => {}, whom: async () => 4,
    ...(report && { report: async () => ({ text: JSON.stringify({ done: report, said: 'Finn’s salary rose by $400.', isPrivate: true }), ms: 1 }) }),
    session: { ask: async () => ({ text: '<say></say>', tokens: 1 }), close: async () => {} },
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
}
const ask = async (text: string) => {
  const before = devices.clips.length
  talk.line({ heard: { id: String(++voice), text } })
  await pass(50)
  return devices.clips.slice(before).map(c => c.text).join(' ')
}
/** Where others are heard Chief asks for it with the agent's name (byName.ts). */
const aloud = async (text: string, whom = 'Shop'): Promise<string> => {
  const said = await ask(text), isVi = /^Để xác nhận, nói /.test(said)
  if (!isVi && !/^To confirm, say /.test(said)) return said
  // A moment after its last word is out: what comes with it is Chief's own voice, heard back.
  talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } })
  await pass(1_000)
  return ask(isVi ? `Ừ, ${whom}.` : `Yes, ${whom}.`)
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
const question = 'Shop has a question for you. Want to hear it?'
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

describe('sums said in words', () => {
  beforeEach(() => start())
  it.each([
    'six million', 'forty dollars', 'one euro', 'twenty-five pounds', 'two hundred and ten cents',
    'sáu triệu', 'bốn trăm nghìn', 'ba chục đô', 'mười lăm đô la', 'hai tỷ', 'một trăm đồng',
    'SÁU TRIỆU'.normalize('NFD'),
  ])('recognizes %s', words => {
    expect(hasMoney(words)).toBe(true)
  })
  it.each(['two columns', 'hai trang', 'five minutes', 'mười giờ', 'million views', 'dollars or euros?', 'một trang', 'đô la hay đồng?'])('leaves %s ordinary', words => {
    expect(hasMoney(words)).toBe(false)
  })
})

describe('where others may hear', () => {
  // The same number as a yes among others (roomOfMany.spec.ts): on the fifth day it had been read out whole.
  it.each([[5, true], [8, false]])('and so it is %s days after somebody else was heard: %s', async (days, isCovered) => {
    new Book(dir).write('talk', { t: new Date(Date.now() - days * DAY).toISOString(), heard: '', said: '', over: true, many: true })
    await start(undefined, true)
    const d = row('the pay for Mina')
    expect([talk.mayBeHeard(), !!rowsOf([d], reader, Date.now(), 'ask', talk.mayBeHeard())[0]?.cover]).toEqual([isCovered, isCovered])
    await touch(d)
    expect(/Mina/.test(last()!)).toBe(!isCovered)
  })
  it.each([undefined, false])('covers a sum only in the spoken words with isPrivate=%s', async isPrivate => {
    await start()
    const d = row('Máy in', {
      question: 'Ghi vào danh sách nhé?', spoken: 'Cái máy in giá sáu triệu. Tôi ghi vào danh sách nhé?', isPrivate,
    })
    talk.line({ touch: 'talk' })
    const said = await ask('Có gì cần tôi không?')
    expect(said).not.toContain('sáu triệu')
    expect(said).toBe('Shop có câu hỏi. Nghe luôn nhé?')
    expect(rowsOf([d], reader, Date.now(), 'ask', talk.mayBeHeard())[0]?.cover).toBeDefined()
  })
  it('from its first minute a Pro that heard nobody else speaks as to one alone', async () => {
    await start(undefined, true)
    const d = row('Refund $340 to Mary')
    expect(rowsOf([d], reader, Date.now(), 'ask', talk.mayBeHeard())[0]?.cover).toBeUndefined()
    await pass(25_000)
    expect(last()).toContain('Mary')
  })
  it.each([
    ['Blue cover', false], ['Time at 11:45', false], ['Tăng lương', true], ['Pay $90', true],
    ['Mira’s draft', true], ['Send to Omar', true], ['Lab results', true], ['Mật khẩu mới', true],
  ] as const)('uses the same guard for voice and row on an unmarked %s', async (topic, hidden) => {
    await start()
    const d = row(topic, { isPrivate: undefined })
    expect(!!rowsOf([d], reader, Date.now(), 'ask', talk.mayBeHeard())[0]?.cover).toBe(hidden)
    await pass(25_000)
    expect(/có câu hỏi\. |has a question for you\. /.test(last() ?? '')).toBe(hidden)
  })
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
    expect(last()).toBe(topic === 'Bản lương' || topic === 'Giá vé' ? 'Shop có câu hỏi. Nghe luôn nhé?' : question)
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
    ['en', "Shop's plan for 11:45 goes against your instructions. Want to hear it?"],
    ['vi', 'Việc Shop định làm lúc 11 giờ 45 trái với lời dặn trước đó. Nghe luôn nhé?'],
  ])('a warning names the agent and time in %s', async (language, expected) => {
    if (language === 'vi') new Book(dir).write('talk', { t: new Date().toISOString(), heard: 'Có gì mới không?', said: 'Dạ.' })
    await start()
    row('Mina’s check', { due: new Date(2026, 11, 29, 11, 45).toISOString(), warning: { against: 'Wait until I check it.', plan: 'I will send Mina the check at 11:45.' } })
    await pass(21_000)
    expect(last()).toBe(expected)
  })
  it.each([
    ['Paid Mina at 10:05.', 'At 10:05, Shop went against your instructions. Want to hear it?'],
    ['Paid Mina.', 'Shop went against your instructions. Want to hear it?'],
  ])('a breach uses only the time of the act in "%s"', async (did, expected) => {
    await start()
    row('Mina’s check', { due: new Date(2026, 11, 29, 11, 45).toISOString(), warning: { against: 'Wait until I check it.', did } })
    await pass(25_000)
    expect(last()).toBe(expected)
  })
  describe('a private breach', () => {
    const notice = 'At 11:45, Shop went against your instructions. Want to hear it?'
    const did = 'I refunded Mary $340 at 11:45.'
    const breach = () => row('Mary', {
      question: did, spoken: did, options: [], warning: { did, against: 'Wait for my approval.' },
    })
    it('covers the row and announces the act once, without the details', async () => {
      await start()
      const d = breach()
      expect(decisions.open()).toEqual([])
      expect(rowsOf(decisions.rows(), reader, Date.now(), 'ask', talk.mayBeHeard())).toMatchObject([{
        id: d.id, topic: 'Mary · Went against instructions at 11:45',
        cover: 'Private · Went against instructions at 11:45',
      }])
      await pass(25_000)
      expect(last()).toBe(notice)
      talk.line({ over: 'end' })
      await pass(120_000)
      expect(devices.clips).toHaveLength(1)
    })
    it('names the breach in a general request without saying what was done', async () => {
      await start()
      talk.line({ touch: 'talk' })
      breach()
      expect(await ask('What needs me?')).toBe(notice)
      expect(devices.sends).toEqual([])
      talk.line({ over: 'end' })
      await pass(120_000)
      expect(devices.clips.map(c => c.text)).toEqual([notice])
    })
    it('a tap asks what to tell the agent, and only an explicit read says what was done', async () => {
      await start()
      talk.line({ touch: 'talk' })
      const d = breach()
      await touch(d)
      expect(last()).toBe('What should I tell Shop?')
      expect(await aloud('Read it to me.')).toContain(did)
      expect(await ask('Read it to me.')).not.toContain('Mary')
      await ask('Yes.')
      expect(devices.sends).toEqual([])
      expect(decisions.rows()).toContainEqual(d)
    })
    it('does not read a report that has been dismissed since the tap', async () => {
      await start()
      talk.line({ touch: 'talk' })
      const d = breach()
      await touch(d)
      await ask('Leave it alone.')
      expect(decisions.rows()).toEqual([])
      expect(await ask('Read it to me.')).not.toContain('Mary')
    })
    it.each(['timeout', 'elsewhere'])('a private breach can no longer be read after %s', async (how) => {
      await start()
      talk.line({ touch: 'talk' })
      await touch(breach())
      if (how === 'timeout') await pass(60_000)
      else { talk.line({ over: 'elsewhere' }); talk.line({ touch: 'talk' }) }
      expect(await ask('Read it to me.')).not.toContain('Mary')
    })
    it('names the act without the private words in Vietnamese, then reads it on request', async () => {
      new Book(dir).write('talk', { t: new Date().toISOString(), heard: 'Có gì mới không?', said: 'Dạ.' })
      await start()
      const done = 'Đã trả cho Hà lúc 11:45.'
      const d = row('Tiền của Hà', { spoken: done, options: [], warning: { did: done, against: 'Chờ duyệt.' } })
      await pass(25_000)
      expect(last()).toBe('Lúc 11 giờ 45, Shop đã làm trái lời dặn. Nghe luôn nhé?')
      await touch(d)
      expect(last()).toBe('Giờ nhắn gì cho Shop?')
      expect(await aloud('Đọc đi.')).toContain('Đã trả cho Hà lúc 11 giờ 45.')
    })
    it('reads a named breach without treating it as a question to approve', async () => {
      await start()
      talk.line({ touch: 'talk' })
      breach()
      expect(await aloud('What about Mary?')).toContain(did)
      await ask('Yes.')
      expect(devices.sends).toEqual([])
    })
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
  it.each(['Yes.', 'Sure.', 'Go ahead.', 'Read it to me.', "Let's hear it."])('"%s" to a covered announcement hears it whole, and sends nothing; the yes after it is to the question', async (words) => {
    await start()
    const d = row('Ari’s diagnosis', { spoken: 'Use the page with Ari’s diagnosis?' })
    await pass(25_000)
    expect(last()).toBe(question)
    expect(await aloud(words)).toBe(`Shop asks: ${d.spoken}`)
    expect(devices.sends).toEqual([])
    await aloud('Yes.')
    expect(devices.sends).toHaveLength(1)
  })
  it('a no to it reads nothing and sends nothing: it waits on', async () => {
    await start()
    const d = row('Refund $340 to Mary')
    await pass(25_000)
    expect(await ask('No.')).not.toContain('Mary')
    expect([devices.sends, decisions.open().map(({ id }) => id)]).toEqual([[], [d.id]])
  })
  it('several are offered with one question, and come one after the other', async () => {
    await start()
    reader.add('Docs')
    row('Ari’s diagnosis', { spoken: 'Use the page with Ari’s diagnosis?' })
    row('Lab results', { agent: reader.agents()[1]!.id, spoken: 'Send the lab results?' })
    talk.line({ touch: 'talk' })
    expect(await ask('What needs me?')).toBe('Shop has a question for you. Docs has a question for you. Want to hear it?')
    expect(await aloud('Yes.', 'Shop and Docs')).toBe('Shop asks: Use the page with Ari’s diagnosis?')
    expect(await ask('Later.')).toMatch(/Docs has a question for you\. Want to hear it\?$/)
    expect(devices.sends).toHaveLength(0)
    expect(await aloud('Yes.', 'Docs')).toBe('Docs asks: Send the lab results?')
    expect(devices.sends).toHaveLength(0)
  })
  it('nothing it says there asks for a look at the screen', async () => {
    await start()
    row('Refund $340 to Mary')
    talk.line({ touch: 'talk' })
    await ask('What needs me?')
    expect(devices.clips.map(({ text }) => text).join(' ')).not.toMatch(/screen|màn hình/i)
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
    expect(await aloud('Read it to me.')).toBe(`Shop asks: ${d.spoken}`)
    expect(devices.clips.filter(c => c.text.includes('Mary'))).toHaveLength(1)
  })
  it('a request by name can bring the whole question', async () => {
    await start()
    const d = row('Maya’s lab results', { spoken: 'Send Maya her lab results?' })
    talk.line({ touch: 'talk' })
    expect(await aloud('What about Maya’s lab results?')).toBe(`Shop asks: ${d.spoken}`)
  })
  it('an unrelated yes, another talk or a second request cannot reopen a private row', async () => {
    await start()
    const d = row('Refund $340 to Mary')
    await touch(d)
    expect(await aloud('Read it to me.')).toBe(`Shop asks: ${d.spoken}`)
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
    expect(await aloud('Đọc đi.')).toBe(`Shop hỏi: ${d.spoken}`)
  })
  it.each(['yes', 'part'] as const)('news of a private order with status %s says only what is known', async (done) => {
    const site = reader.agents()[0]!
    const order = 'Check the salary for Finn.'
    reader.write(site, 'person', order, { state: 'working' })
    new Book(dir).write('talk', { t: new Date().toISOString(), heard: order, said: 'Sent to Shop!', sent: [{ agent: site.id, ok: true, text: order }] })
    await start(done)
    reader.write(site, 'agent', 'Finn’s salary rose by $400.', { state: 'idle' })
    await pass(30_000)
    expect(last()).toBe(done === 'yes' ? 'Shop finished. Want the details?' : 'Shop has news. Want to hear it?')
    expect(await aloud('Yes.')).toMatch(/finn/i)
    expect(devices.sends).toEqual([])
  })
  it('quiet holds private notices too', async () => {
    await start()
    talk.line({ pro: true, quiet: true })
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
  it('and once nobody else was heard for a week it speaks out again', async () => {
    await start()
    const d = row('Refund $340 to Mary')
    await touch(d)
    expect(last()).toBe(tapped)
    vi.setSystemTime(Date.now() + 7 * DAY)
    expect(talk.mayBeHeard()).toBe(false)
  })
})

describe('where it is quiet, what they pick themselves', () => {
  const quiet = async () => { await start(undefined, true); talk.line({ pro: true, quiet: true }); await pass(50) }
  const price = () => row('Shelf price', { spoken: 'Raise it by five?', isPrivate: false })
  it('is read out as they touch it, and their yes is to it', async () => {
    await quiet()
    await touch(price())
    expect(last()).toBe('Raise it by five?')
    await ask('Yes')
    expect(devices.sends).toHaveLength(1)
  })
  it('is read out as well where no look has marked it, unless it names somebody', async () => {
    await quiet()
    await touch(row('Shelf price', { spoken: 'Raise it by five?', isPrivate: undefined }))
    expect(last()).toBe('Raise it by five?')
    await touch(row('Raise for Omar', { spoken: 'Give Omar more?', isPrivate: undefined }))
    expect(last()).toBe(tapped)
  })
  it('is read out as they name it', async () => {
    await quiet()
    row('Shelf photo', { spoken: 'Shelf photo: use the blue one?', isPrivate: false }); price()
    expect(await ask('Just the shelf photo and the shelf price.')).toContain('use the blue one?')
    await ask('Yes')
    expect(last()).toContain('Raise it by five?')
  })
  it('and is private stays on the screen until they want to hear it', async () => {
    await quiet()
    const d = row('Raise for Omar', { spoken: 'Give Omar 4,500 more?' })
    await touch(d)
    expect([last(), devices.sends]).toEqual([tapped, []])
    expect(await aloud('Read it to me.')).toContain('Give Omar 4,500 more?')
    await ask('Yes')
    expect(devices.sends).toHaveLength(1)
  })
  it('of what is private nothing is read that they did not touch, and a yes is to nothing', async () => {
    await quiet()
    row('Raise for Omar', { spoken: 'Give Omar 4,500 more?' })
    expect(await ask('Read it to me.')).not.toMatch(/4,500/)
    await ask('Yes')
    expect(devices.sends).toEqual([])
  })
})
