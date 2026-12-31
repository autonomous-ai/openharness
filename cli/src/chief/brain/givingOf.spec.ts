/** "Ask all of them for a short summary": the agent can only give it, so that verb is theirs, and nothing else is that they did not say (withoutGiving in deliver.ts). */
import { beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions } from './decisions.js'
import { openDelivery, type Delivery, type Turn } from './deliver.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let devices: FakeDevices, delivery: Delivery
beforeEach(async () => {
  const reader = new FakeReader()
  devices = new FakeDevices()
  for (const name of ['Ribbon', 'Otter']) reader.add(name)
  delivery = openDelivery({ reader, decisions: await openDecisions({ book: new Book(folder()), reader, model: 'm', log: () => {} }), devices })
})
const tell = async (heard: string, message: string, agents = ['Ribbon']) => {
  const turn: Turn = { heard, before: '', signal: new AbortController().signal, sent: [], done: new Map(), step: '' }
  return await delivery.tell(turn, { agents, message, words: heard })
}

describe('what they ask somebody for', () => {
  it.each([
    ['Ask all of them for a short summary of today.', 'Send a short summary of today.', ['everyone']],
    ['Ask all of them for a short summary of today.', 'Give me a short summary of today.', ['everyone']],
    ['Ask Ribbon for a list of the open pages', 'Write a list of the open pages.', ['Ribbon']],
    ['Could you ask Ribbon for the new logo, please?', 'Show the new logo.', ['Ribbon']],
    ['Get a list from Ribbon.', 'Send a list.', ['Ribbon']],
    ['I want a short note from Ribbon.', 'Write a short note.', ['Ribbon']],
    ['Xin Ribbon bản tóm tắt.', 'Gửi bản tóm tắt.', ['Ribbon']],
    ['Hỏi Ribbon bản tóm tắt hôm nay nha.', 'Gửi bản tóm tắt hôm nay nha.', ['Ribbon']],
    ['Hỏi Ribbon danh sách mấy lỗi còn lại nha.', 'Cho xem danh sách mấy lỗi còn lại.', ['Ribbon']],
  ])('"%s" goes as "%s"', async (heard, message, agents) => {
    expect(await tell(heard, message, agents)).toMatchObject({ ok: true })
    expect(devices.sends).toHaveLength(agents[0] === 'everyone' ? 2 : 1)
  })
  it.each([
    ['Ask Ribbon for a short summary of the old list.', 'Send the old list.'],
    ['Ask Ribbon for a short summary.', 'Send a short summary to the customers.'],
    ['Ask Ribbon for a short summary.', 'Send a short summary. Send the invoices.'],
    ['Ask Ribbon for a short summary, and check the invoices.', 'Check the short summary. Send the invoices.'],
    ['Ask Ribbon for a short summary, and check the invoices.', 'Send the invoices.'],
    ['Ask Ribbon for a short summary.', 'Delete a short summary.'],
    ['Tell Ribbon to check the invoices.', 'Send the invoices.'],
    ['Tell Ribbon the letter from Anna is late.', 'Send the letter.'],
    ['Did Ribbon get a list from Otter?', 'Send a list.'],
    ["Don't ask Ribbon for a list.", 'Send a list.'],
    ['Hỏi Ribbon bản tóm tắt xong chưa?', 'Gửi bản tóm tắt.'],
    ['Bảo Ribbon xem lại hóa đơn.', 'Gửi hóa đơn.'],
  ])('"%s" never as "%s"', async (heard, message) => {
    expect(await tell(heard, message)).toMatchObject({ ok: false })
    expect(devices.sends).toEqual([])
  })
})
