/** What they put right in the same breath counts, and its "không" is no "not" (slip.ts). */
import { describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions } from './decisions.js'
import { openDelivery, type Turn } from './deliver.js'
import { slipOf } from './slip.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

describe('what stands in place of what', () => {
  it.each([
    ['kêu sóng cắt đoạn cuối à không đoạn đầu', 'đoạn cuối', 'đoạn đầu'],
    ['bảo quế xóa dòng thứ ba à không dòng thứ tư', 'dòng thứ ba', 'dòng thứ tư'],
    ['Tell Shop to cut the last part, uh no, the first part.', 'the last part', 'the first part'],
    ['Bảo Shop gửi cho Mai, à nhầm, Lan, rồi báo lại.', 'Mai', 'Lan'],
  ])('"%s"', (heard, was, now) => { expect(slipOf(heard)).toMatchObject({ was, now }) })
  it.each(['bảo Shop cắt đoạn cuối, à không, đừng cắt nữa', 'bảo Shop gửi đi à không cần đâu', 'bảo Shop gửi bản tin à không gửi nữa', 'Tell Shop to stop, no wait.', 'cắt đoạn cuối, không cắt đoạn đầu', 'Is it done, oh no?', 'à không đoạn đầu'])('"%s" puts nothing in its place', (heard) => { expect(slipOf(heard)).toBeUndefined() })
})

const turnOf = (heard: string): Turn => ({ heard, before: '', signal: new AbortController().signal, sent: [], done: new Map(), step: '' })
const tell = async (heard: string, message: string): Promise<{ ok: boolean; sent: string[] }> => {
  const reader = new FakeReader(), devices = new FakeDevices(); reader.add('Shop')
  const decisions = await openDecisions({ book: new Book(folder()), reader, model: 'm', log: () => {} })
  const { ok } = await openDelivery({ reader, decisions, devices }).tell(turnOf(heard), { agents: ['Shop'], message, words: heard })
  decisions.stop()
  return { ok, sent: devices.sends.map((one) => one.text.split('\n')[0]!) }
}
const VI = 'kêu Shop cắt đoạn cuối à không đoạn đầu', EN = 'Tell Shop to cut the last part, uh no, the first part.'
it.each([[VI, 'Cắt đoạn cuối, không cắt đoạn đầu.'], [VI, 'Cắt đoạn cuối.'], [EN, 'Cut the last part, not the first part.'], [EN, 'Cut the last part.']])('"%s" never goes as "%s"', async (heard, message) => {
  expect(await tell(heard, message)).toEqual({ ok: false, sent: [] })
})
it.each([[VI, 'Cắt đoạn đầu.'], [EN, 'Cut the first part.'], ['Tell Shop to cut the last part and not the first.', 'Cut the last part and not the first.']])('"%s" goes as "%s"', async (heard, message) => {
  expect(await tell(heard, message)).toEqual({ ok: true, sent: [message] })
})
