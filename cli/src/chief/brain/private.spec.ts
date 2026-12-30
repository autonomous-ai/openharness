import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { rowsOf } from './list.js'
import { openNotes } from './notes.js'
import { hasMoney } from './private.js'
import { openTalk, type Talk } from './talk.js'
import type { TalkOptions } from './talk/talking.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const DAY = 24 * 60 * 60_000
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string
let voice = 0
/** Beside this Pro others were heard this week, unless [alone]. */
const start = async (report?: 'yes' | 'part' | { text: string; isPrivate: boolean }, alone = false, extra: Partial<TalkOptions> = {}) => {
  if (!alone) new Book(dir).write('talk', { t: new Date().toISOString(), heard: '', said: '', over: true, many: true })
  const book = new Book(dir)
  devices = new FakeDevices()
  talk = openTalk({
    book, reader, decisions, devices, notes: await openNotes({ book, log: () => {} }),
    delivery: openDelivery({ reader, decisions, devices }), log: () => {}, whom: async () => 4, isDone: async () => true,
    ...(report && { report: async () => ({ text: JSON.stringify(typeof report === 'string'
      ? { done: report, said: 'Finn’s salary rose by $400.', isPrivate: true }
      : { done: 'yes', said: report.text, isPrivate: report.isPrivate }), ms: 1 }) }),
    ...extra,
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
const tapped = 'Shop has a question for you. Want to hear it?'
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

describe('what can be heard', () => {
  const plan = (text: string) => row('Print run', {
    due: new Date(2026, 11, 29, 11, 45).toISOString(),
    warning: { plan: text, against: 'Wait until I sign off.' },
  })
  const report = async (text: string, isPrivate: boolean, alone: boolean, ordinary?: TalkOptions['ordinary'], order = 'Check the latest changes.') => {
    const site = reader.agents()[0]!
    reader.write(site, 'person', order, { state: 'working' })
    new Book(dir).write('talk', { t: new Date().toISOString(), heard: order, said: 'Sent to Shop!', sent: [{ agent: site.id, ok: true, text: order }] })
    await start({ text, isPrivate }, alone, { ordinary })
    reader.write(site, 'agent', text, { state: 'idle' })
    await pass(30_000)
  }

  it.each(['I will post the draft at 11:45.', 'I will send the envelope at 11:45.'])('offers a marked warning where others can hear: %s', async text => {
    await start()
    plan(text)
    await pass(25_000)
    expect(last()).toBe("Shop's plan for 11:45 goes against your instructions. Want to hear it?")
    expect(await aloud('Read it to me.')).toContain(text)
    expect(devices.sends).toEqual([])
  })
  describe.each(['tap', 'brief', 'news', 'warning', 'list'] as const)('a private offer from %s', via => {
    it.each(['Read it to me, Shop.', 'Đọc đi, Shop.', 'Read it.', 'Yes.', 'Yes, Shop.'])('reads only on request: %s', async words => {
      const detail = via === 'news' ? 'The invoice went to the buyer.' : via === 'warning' ? 'I will post the draft at 11:45.' : 'Send the sealed letter?'
      if (via === 'news') await report(detail, true, false)
      else {
        await start()
        if (via === 'warning') {
          plan(detail)
          await pass(25_000)
        } else {
          const d = row('Sealed letter', { spoken: detail })
          if (via === 'tap') await touch(d)
          else {
            talk.line({ touch: 'talk' })
            await ask(via === 'brief' ? 'Catch me up.' : 'What needs me?')
          }
        }
      }
      expect(last()).toMatch(/Want (?:to hear it|the details)\?$/)
      expect(last()).not.toContain(detail)
      const answer = await ask(words)
      const expected = via === 'news' ? 'the invoice went to the buyer' : via === 'warning' ? 'I will post the draft' : detail
      if (words === 'Read it.' || words === 'Yes.') {
        expect(answer).toBe('To confirm, say “yes, Shop.”')
        talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } })
        await pass(1_000)
        expect(await ask('Yes, Shop.')).toContain(expected)
      } else expect(answer).toContain(expected)
      expect(devices.sends).toEqual([])
    })
  })
  it('offers a private report among others and reads it only when asked', async () => {
    const text = 'The parcel now goes to 17 Oak Lane.'
    await report(text, true, false)
    expect(last()).toBe('Shop finished. Want the details?')
    expect(await aloud('Read it to me.')).toContain('Oak Lane')
  })
  it('tells whose work is done as they come back, and of a private question beside it whose it is alone', async () => {
    await start()
    const wentAt = new Date(Date.now() - 25 * 60_000).toISOString(), docs = reader.add('Docs')
    reader.write(docs, 'person', 'Check the poster.', { state: 'working' }); reader.write(docs, 'agent', 'The poster is ready.', { state: 'idle' })
    await pass(60_000)
    row('The draft', { spoken: 'Send the letter to the tenant?' })
    const at = new Date().toISOString()
    reader.goes({ there: true, since: at, lastWord: at, wentAt })
    await pass(5_000)
    expect(last()).toBe('Welcome back. Docs is done. ' + question)
    expect(await aloud('Yes.')).toContain('tenant')
  })
  // Its agent asked nothing, so it has no question (2026-12-31).
  describe.each([['The tenant has signed the letter.', 'Shop has something for you. Want to hear it?', 'What needs me?'], ['Bên thuê ký thư rồi.', 'Shop có chuyện muốn báo. Nghe luôn không?', 'Có gì đang chờ?'], ['The tenant has signed. Shall I file it?', question, 'What needs me?']])('a private one whose agent wrote "%s"', (wrote, words, asks) => {
    const isVi = asks !== 'What needs me?'
    const opens = async (): Promise<Decision> => {
      if (isVi) new Book(dir).write('talk', { t: new Date().toISOString(), heard: 'Có gì mới không?', said: 'Dạ.' })
      await start()
      const d = row('The letter', { message: reader.write(reader.agents()[0]!, 'agent', wrote).n, spoken: isVi ? 'Cất thư đi nhé?' : 'File the letter?' })
      await pass(50)
      return d
    }
    it('is offered so by itself, and read on a yes', async () => {
      await opens()
      await pass(25_000)
      expect(last()).toBe(words)
      expect(await aloud(isVi ? 'Ừ.' : 'Yes.')).toMatch(/letter|thư/)
      expect(devices.sends).toEqual([])
    })
    it('by a tap', async () => { await touch(await opens()); expect(last()).toBe(words) })
    it('as they ask what waits', async () => { await opens(); talk.line({ touch: 'talk' }); expect(await ask(asks)).toBe(words) })
    it('and as they come back', async () => {
      const wentAt = new Date(Date.now() - 25 * 60_000).toISOString()
      await opens()
      const at = new Date().toISOString()
      reader.goes({ there: true, since: at, lastWord: at, wentAt })
      await pass(5_000)
      expect(last()).toBe(`${isVi ? 'Về rồi à!' : 'Welcome back.'} ${words}`)
    })
  })
  it('offers the marked question in a shared room', async () => {
    await start()
    row('The draft', { spoken: 'Send the letter to the tenant?' })
    await pass(25_000)
    expect(last()).toBe(question)
    expect(await aloud('Yes.')).toContain('tenant')
    expect(devices.sends).toEqual([])
  })
  it('offers a marked choice in a general request among others', async () => {
    await start()
    row('Offer letter', { spoken: 'Use the revised offer?' })
    talk.line({ touch: 'talk' })
    expect(await ask('What needs me?')).toBe(question)
  })
  it('keeps a private topic out of the spoken brief and offers to read it', async () => {
    await start()
    row('Board minutes', { spoken: 'Circulate the minutes?' })
    talk.line({ touch: 'talk' })
    expect(await ask('Catch me up.')).toBe(question)
    expect(await aloud('Read it to me.')).toContain('minutes')
  })
  it('includes ordinary work in a mixed brief without the private topic', async () => {
    await start()
    row('Contract extension', { spoken: 'Send the contract to the buyer?' })
    reader.add('Docs')
    row('Font size', { agent: reader.agents()[1]!.id, spoken: 'Make the title bigger?', isPrivate: false })
    talk.line({ touch: 'talk' })
    const text = await ask('Catch me up.')
    expect(text).toMatch(/font size/i)
    expect(text).toContain(question)
    expect(text).not.toMatch(/contract|buyer/i)
  })
  it('gives the ordinary subject alongside an offer in a mixed list', async () => {
    await start()
    row('Transfer details', { spoken: 'Share the signed copy?' })
    reader.add('Docs')
    row('New heading', { agent: reader.agents()[1]!.id, isPrivate: false })
    talk.line({ touch: 'talk' })
    const text = await ask('What needs me?')
    expect(text).toContain(question)
    expect(text).toMatch(/new heading/i)
    expect(text).not.toContain('Transfer')
  })
  it.each(['yes', 'unsure', 'failed', 'late', ''])('only offers a report when one check says "%s"', async answer => {
    const judge = vi.fn(async () => 'no').mockImplementationOnce(async () => {
      if (answer === 'failed') throw new Error('unavailable')
      if (answer === 'late') return new Promise<string>(resolve => setTimeout(() => resolve('no'), 5_500))
      return answer
    })
    await report('Her application is in the folder.', false, false, judge)
    expect(last()).toBe('Shop finished. Want the details?')
    expect(judge).toHaveBeenCalledTimes(2)
    expect(await aloud('Yes.')).toContain('application')
    expect(devices.sends).toEqual([])
  })
  it('offers a report without a judge', async () => {
    await report('The client has received the letter.', false, false)
    expect(last()).toBe('Shop finished. Want the details?')
  })
  it('speaks the count in a public report after two clear verdicts', async () => {
    const judge = vi.fn(async () => 'no')
    await report('The archive now has three thousand scans.', false, false, judge)
    expect(judge).toHaveBeenCalledTimes(2)
    expect(last()).toContain('three thousand scans')
  })
  it('gives the judge the agent and the whole announcement for a subjectless report', async () => {
    const judge = vi.fn(async (text: string) => text.startsWith('Shop xong rồi: ') || text.startsWith('Đã ') ? 'no' : 'yes')
    await report('Đã ghép đủ bốn trang.', false, false, judge, 'Ghép các trang lại nhé.')
    expect(last()).toBe('Shop xong rồi: đã ghép đủ bốn trang.')
    expect(judge.mock.calls.map(([text]) => text)).toContain(last())
  })
  it('speaks directly at home, without any extra check', async () => {
    const judge = vi.fn(async () => 'yes')
    await report('Their forms are ready.', true, true, judge)
    expect(judge).not.toHaveBeenCalled()
    expect(last()).toContain('forms are ready')
  })
  it('does not offer a public label when tapped', async () => {
    await start(undefined, false, { ordinary: async () => 'no' })
    const d = row('Checkout title', { spoken: 'Call the page Payments?', isPrivate: false })
    await pass(0)
    await touch(d)
    expect(last()).toContain('Payments')
  })
  it('offers a choice before a privacy answer, even when no word looks private', async () => {
    await start(undefined, false, { ordinary: async () => new Promise(() => {}) })
    const d = row('Staff columns', { spoken: 'Show what the crew brings home?', isPrivate: undefined })
    talk.line({ touch: 'talk' })
    expect(await ask('What needs me?')).toBe(question)
    expect(rowsOf([d], reader, Date.now(), 'ask', true, talk.covered)[0]?.cover).toBeDefined()
  })
  it.each(['yes', 'unsure', 'failed', 'gone', 'late'])('keeps a row covered when the answer is %s', async result => {
    let reply!: (value: string) => void
    await start(undefined, false, { ordinary: async () => {
      if (result === 'failed') throw new Error('failed')
      if (result !== 'late') return result
      return new Promise(resolve => { reply = resolve })
    } })
    const d = row('Team details', { spoken: 'Include the figures?', isPrivate: undefined })
    await pass(6_000)
    if (result === 'late') reply('no')
    await pass(0)
    expect(talk.covered(d)).toBe(true)
    await touch(d)
    expect(last()).toBe(question)
  })
  it('does not reuse a public answer for changed words', async () => {
    const ordinary = vi.fn(async () => 'no')
    await start(undefined, false, { ordinary })
    const d = row('Label', { spoken: 'Use the short title?', isPrivate: undefined })
    await pass(0)
    expect(talk.covered(d)).toBe(false)
    const fresh = decisions.better(d.id, { spoken: 'Show each net amount?' })!
    expect(talk.covered(fresh)).toBe(true)
    await touch(fresh)
    expect(last()).toBe(question)
  })
  it('retries a failed check and speaks the ordinary question', async () => {
    const ordinary = vi.fn().mockRejectedValueOnce(new Error('failed')).mockResolvedValue('no')
    await start(undefined, false, { ordinary })
    const d = row('Header', { spoken: 'Use the short title?', isPrivate: undefined })
    await pass(9_999)
    expect(talk.covered(d)).toBe(true)
    expect(ordinary).toHaveBeenCalledTimes(1)
    await pass(1)
    expect(ordinary).toHaveBeenCalledTimes(2)
    expect(talk.covered(d)).toBe(false)
    await touch(d)
    expect(last()).toContain(d.spoken)
  })
  it('backs off after unanswered checks and stops when the row closes', async () => {
    const ordinary = vi.fn(async () => 'unsure')
    await start(undefined, false, { ordinary })
    const d = row('Draft', { isPrivate: undefined })
    for (const [delay, calls] of [[10_000, 2], [30_000, 3], [120_000, 4], [120_000, 5]]) {
      await pass(delay - 1)
      expect(ordinary).toHaveBeenCalledTimes(calls - 1)
      await pass(1)
      expect(ordinary).toHaveBeenCalledTimes(calls)
      expect(talk.covered(d)).toBe(true)
    }
    decisions.close(d.id, 'moved_on')
    await pass(120_000)
    expect(ordinary).toHaveBeenCalledTimes(5)
  })
  it('retries on a list request without overlapping a check in flight', async () => {
    let finish!: (answer: string) => void
    const ordinary = vi.fn().mockRejectedValueOnce(new Error('failed')).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    await start(undefined, false, { ordinary })
    const d = row('Draft', { isPrivate: undefined })
    await pass(1)
    talk.line({ touch: 'talk' })
    expect(await ask('What needs me?')).toBe(question)
    expect(ordinary).toHaveBeenCalledTimes(2)
    talk.changed()
    await pass(1_000)
    expect(ordinary).toHaveBeenCalledTimes(2)
    finish('no')
    await pass(1)
    expect(talk.covered(d)).toBe(false)
    await pass(120_000)
    expect(ordinary).toHaveBeenCalledTimes(2)
  })
  it('uses the judgment on an unmarked service test before the first list answer', async () => {
    const ordinary = vi.fn(async () => '**No**\n\nThis is a routine test of the service.')
    await start(undefined, false, { ordinary })
    row('Máy chủ', { spoken: 'Kiểm tra sức khỏe máy chủ bị lỗi. Chạy lại nhé?', isPrivate: undefined })
    talk.line({ touch: 'talk' })
    expect(await ask('Có gì cần anh không?')).toContain('máy chủ')
    expect(ordinary).toHaveBeenCalledTimes(1)
  })
  it.each(['no change', 'I think no', '**no** or yes', 'not sure', 'yes\n\nno'])('does not clear an unmarked row for "%s"', async reply => {
    await start(undefined, false, { ordinary: async () => reply })
    const d = row('Staff records', { spoken: 'Include the last column?', isPrivate: undefined })
    await pass(0)
    expect(talk.covered(d)).toBe(true)
  })
  it('speaks ordinary work once judged public', async () => {
    await start(undefined, false, { ordinary: async () => 'no' })
    row('Service status', { spoken: 'The health check timed out. Run another?', isPrivate: undefined })
    await pass(25_000)
    talk.line({ touch: 'talk' })
    expect(await ask('What needs me?')).toContain('health check')
  })
})

describe('speech in a shared room', () => {
  it.each([
    ['Contract', 'Send the signed copy to the buyer?'],
    ['Return label', 'Use the address from the last delivery?'],
    ['Đơn hàng', 'Gửi hóa đơn cho khách này nhé?'],
    ['Notes', 'Keep the account details on the first page?'],
    ['Staff', 'Add how much each person clears after deductions?'],
  ])('offers the private question about %s without the details', async (topic, spoken) => {
    await start()
    await touch(row(topic, { spoken }))
    expect(last()).toMatch(/^Shop (?:has a question for you|có câu hỏi)\. (?:Want to hear it|Nghe luôn nhé)\?$/)
    expect(devices.sends).toEqual([])
  })

  it.each([
    ['Roster', 'Show everyone’s take-home amount?'],
    ['Parcel', 'Redirect the box to the flat above the bakery?'],
    ['Contact', 'Use the number from the last call?'],
    ['Hồ sơ', 'Chuyển kết quả khám cho người nhà nhé?'],
    ['Letter', 'Include the amount each person gets?'],
  ])('offers an unmarked %s while its words are being judged', async (topic, spoken) => {
    await start(undefined, false, { ordinary: async () => new Promise(() => {}) })
    row(topic, { spoken, isPrivate: undefined })
    talk.line({ touch: 'talk' })
    const said = await ask('What needs me?')
    expect(said).toMatch(/^Shop (?:has a question for you|có câu hỏi)\./)
    expect(said).not.toContain(spoken)
  })

  it.each([
    ['Login', 'Put the password field below the email field?'],
    ['Service', 'Retry the health check on the backup host?'],
    ['Đăng nhập', 'Đặt ô mật khẩu dưới tên đăng nhập nhé?'],
    ['Máy chủ', 'Chạy kiểm tra sức khỏe của máy chủ dự phòng nhé?'],
    ['Page title', 'Name the tab Payments?'],
  ])('reads a public design or test about %s', async (topic, spoken) => {
    await start(undefined, false, { ordinary: async () => 'no' })
    const d = row(topic, { spoken, isPrivate: false })
    await pass(0)
    await touch(d)
    expect(last()).toContain(spoken)
    expect(talk.covered(d)).toBe(false)
  })

  it.each([
    ['Run', 'Run the tests at noon?'],
    ['Files', 'Keep two copies of the guide?'],
    ['Bản in', 'In bản thử vào sáng mai nhé?'],
    ['Shape', 'Round the corners of the menu?'],
    ['Search', 'Try the new search index?'],
  ])('does not wait for another judgment of public work on %s', async (topic, spoken) => {
    const ordinary = vi.fn(async () => 'yes')
    await start(undefined, false, { ordinary })
    await touch(row(topic, { spoken, isPrivate: false }))
    expect(last()).toContain(spoken)
    expect(ordinary).not.toHaveBeenCalled()
  })
})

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
    expect(rowsOf([d], reader, Date.now(), 'ask', talk.mayBeHeard(), talk.covered)[0]?.cover).toBeUndefined()
    await pass(25_000)
    expect(last()).toContain('Mary')
  })
  it.each([
    ['Blue cover', false], ['Time at 11:45', false], ['Tăng lương', true], ['Pay $90', true],
    ['Mira’s draft', true], ['Send to Omar', true], ['Lab results', true], ['Mật khẩu mới', true],
  ] as const)('uses the same guard for voice and row on an unmarked %s', async (topic, hidden) => {
    await start(undefined, false, { ordinary: async () => hidden ? 'yes' : 'no' })
    const d = row(topic, { isPrivate: undefined })
    await pass(0)
    expect(!!rowsOf([d], reader, Date.now(), 'ask', talk.mayBeHeard(), talk.covered)[0]?.cover).toBe(hidden)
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
  it.each([true, undefined])('counts a tapped offer once after silence, with mark %s', async isPrivate => {
    await start()
    const d = row('Return label', { spoken: 'Show the address on the label?', isPrivate })
    await touch(d)
    expect(last()).toBe(question)
    await pass(20_000)
    talk.line({ over: 'silence' })
    await pass(100_000)
    expect(devices.clips.map(clip => clip.text)).toEqual([question])
    expect(decisions.open()).toContainEqual(d)
    await touch(d)
    expect(devices.clips.map(clip => clip.text)).toEqual([question, question])
  })
  it('still offers a private row if the tap was refused', async () => {
    await start()
    const d = row('Return label')
    devices.takes = () => false
    await touch(d)
    devices.takes = () => true
    talk.line({ over: 'silence' })
    await pass(100_000)
    expect(last()).toBe(question)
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
  it.each(['Yes.', 'Sure.', 'Go ahead.', 'Read it to me.', "Let's hear it.", 'Go ahead, read it to me.', 'Okay, what does it say?', 'Ừ, đọc cho anh nghe đi.'])('"%s" to a covered announcement hears it whole, and sends nothing; the yes after it is to the question', async (words) => {
    await start()
    const d = row('Ari’s diagnosis', { spoken: 'Use the page with Ari’s diagnosis?' })
    await pass(25_000)
    expect(last()).toBe(question)
    expect(await aloud(words)).toBe(`Shop asks: ${d.spoken}`)
    expect(devices.sends).toEqual([])
    await aloud('Yes.')
    expect(devices.sends).toHaveLength(1)
  })
  it.each(["I'll read it later.", 'Go ahead and pay it.', 'Read it to Omar.', 'I read it already.'])('"%s" to it has it read by nobody', async (words) => {
    await start()
    row('Ari’s diagnosis', { spoken: 'Use the page with Ari’s diagnosis?' })
    await pass(25_000)
    await ask(words)
    expect(devices.clips.map(({ text }) => text).join(' ')).not.toContain('diagnosis')
    expect(devices.sends).toEqual([])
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
    expect(await aloud('Yes.')).toBe(`Shop asks: ${d.spoken}`)
    expect(devices.sends).toEqual([])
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
    expect(last()).toBe('Shop có câu hỏi. Nghe luôn nhé?')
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
