// In Vietnamese Chief says no word for "I" and none for "you" (chief.md). Made-up words only.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openFeelings } from './feeling.js'
import { saysPair, withoutPair } from './pronouns.js'
import { redact } from '../listen/redact.js'
import { SAID } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'
import { openVoice } from './voice.js'

describe('a word for "I" or "you"', () => {
  it.each([
    ['Anh ơi, em chỉ nói được với các agent của anh thôi.', 'Chỉ nói được với các agent thôi.'],
    ['Bống là ai vậy anh?', 'Bống là ai vậy?'],
    ['Em ghi nhận rồi.', 'Ghi nhận rồi.'],
    ['Chị yên tâm, Harbor xong rồi.', 'Yên tâm, Harbor xong rồi.'],
    ['Harbor chưa viết gì cho anh cả.', 'Harbor chưa viết gì cả.'],
    ['Mình chưa đặt được lời nhắc.', 'Chưa đặt được lời nhắc.'],
    ['Không có gì đang chờ bạn cả.', 'Không có gì đang chờ cả.'],
    ['Nếu là tôi thì tôi xóa.', 'Xóa.'],
    ['Harbor xong rồi nha em. Còn Magnet thì chưa.', 'Harbor xong rồi nha. Còn Magnet thì chưa.'],
    ['[happy] Em đây anh.', '[happy] Đây.'],
  ])('is found, and what is left without it can be said: "%s"', (said, left) => {
    expect([saysPair(said), withoutPair(said)]).toEqual([true, left])
    expect(saysPair(left)).toBe(false)
  })
  it.each([
    'Chief chỉ nói được với các agent thôi.', 'Chị Loan gửi bản vẽ rồi.', 'Harbor đợi anh Tuấn trả lời.', 'Cô ấy đã ký.', 'Anh ấy chưa trả lời.', 'Còn sáu em chưa có giấy.', 'Các bạn trong lớp đã có danh sách.',
    'Trang tiếng Anh xong rồi.', 'Giá ở Anh lên rồi.', 'Pixel tự mình sửa xong.', 'Magnet làm một mình.', 'Cả sáu agent vẫn đang làm phần của mình.', 'Magnet xong việc của mình rồi.', 'Con số đó đúng rồi.', 'Bạn bè của Loan đều nhận được thư.', 'Hai anh em nhà đó đặt bàn rồi.',
    'Harbor hỏi: Tôi xóa các bản cũ nhé? Xóa rồi là không lấy lại được, anh chọn sao?', 'Harbor viết "em chờ anh duyệt".', 'Nó nói “chờ chị xem”.', 'Harbor hỏi, ‘em bảo Magnet xóa nhé?’', 'Còn bốn cái chưa xong.',
  ])('is none where it is of somebody else, of a thing, or in what an agent wrote: "%s"', (said) => {
    expect([saysPair(said), withoutPair(said)]).toEqual([false, said])
  })
  // "Cấp quyền cho chị kế toán" was read back as "Cấp quyền kế toán".
  it.each([
    ['Bảo Harbor cấp quyền cho chị kế toán, đúng không?', 'Bảo Harbor cấp quyền cho kế toán, đúng không?'], ['Bảo Harbor xóa tài khoản của bạn giao hàng, đúng không?', 'Bảo Harbor xóa tài khoản của giao hàng, đúng không?'],
    ['Harbor gửi bản vẽ cho anh xem rồi.', 'Harbor gửi bản vẽ cho xem rồi.'], ['Bảo Harbor chỉ soạn thư cho mình xem, đúng không?', 'Bảo Harbor chỉ soạn thư cho xem, đúng không?'], ['Harbor làm giúp anh rồi nhé.', 'Harbor làm rồi nhé.'],
  ])('and whom it is for stays, where that is somebody else: "%s"', (said, left) => { expect(withoutPair(said)).toBe(left) })
  it('stands in no sentence of code\'s own', () => {
    const all = Object.values(SAID).map((one) => (one as { vi?: unknown }).vi).filter((one): one is string => typeof one === 'string')
    expect(all.length).toBeGreaterThan(40)
    expect(all.filter(saysPair)).toEqual([])
  })
})

// Whichever model wrote it: what an agent asks, what is told by itself, what is read back.
describe('all that is said aloud', () => {
  const said = async (text: string): Promise<[string | undefined, string, string | undefined]> => {
    const devices = new FakeDevices(), voice = openVoice({ devices, trace: () => 's1', feelings: openFeelings() })
    voice.make(text)
    const { clip, taken } = voice.say({ text, from: [] })
    await taken
    return [devices.clips[0]?.text, clip.text, devices.made[0]]
  }
  it.each([
    ['Trang giá xong rồi. Tôi đăng lên cho mọi người đọc nhé?', 'Trang giá xong rồi. Đăng lên cho mọi người đọc nhé?'],
    ['Harbor xong trang giá cho anh rồi.', 'Harbor xong trang giá rồi.'],
    ['Bảo Harbor chờ anh duyệt rồi gửi, đúng không?', 'Bảo Harbor chờ duyệt rồi gửi, đúng không?'],
  ])('has none, and what is kept of it is as it was written: "%s"', async (text, heard) => { expect(await said(text)).toEqual([heard, text, heard]) })
  it.each(['Harbor hỏi: Tôi xóa các bản cũ nhé?', 'Với câu "Tôi chọn có nhé?", nói Harbor: chọn có, đúng không?', 'Tell Mực that the em dash stays.'])('and keeps what an agent wrote, and English: "%s"', async (text) => {
    expect(await said(text)).toEqual([text, text, text])
  })
  // The voice drops what stands in brackets, and the sentence had a hole.
  it.each([
    ['The password is maple-seven-cloud. Keep it for tonight?', 'The password is hidden. Keep it for tonight?'],
    ['The password is [secret]. Keep it for tonight?', 'The password is hidden. Keep it for tonight?'],
    ['Mật khẩu là hoa-cuc-vang. Giữ nó tối nay nhé?', 'Mật khẩu đã giấu. Giữ nó tối nay nhé?'],
    ['Đổi mã cổng thành [secret] rồi.', 'Đổi mã cổng thành một mã đã giấu rồi.'],
    ['Docs asks: Use [secret] as the staff code?', 'Docs asks: Use a hidden one as the staff code?'],
  ])('says where something is hidden, and shows no more: "%s"', async (text, heard) => {
    expect(await said(text)).toEqual([heard, heard, heard])
    // Whatever it goes to next masks it again.
    expect(redact(heard)).toBe(heard)
  })
})

describe('in the talk', () => {
  let devices: FakeDevices, decisions: Decisions, talk: Talk, says: string[], asked: string[]
  beforeEach(async () => {
    const book = new Book(folder()), reader = new FakeReader()
    devices = new FakeDevices()
    for (const name of ['Harbor', 'Magnet']) reader.add(name)
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    ;[says, asked] = [[], []]
    const session = {
      ask: async (words: string, { onText }: { onText?: (soFar: string, besideTool: boolean) => void } = {}) => {
        asked.push(words)
        const text = `<say>${says.length > 1 ? says.shift()! : says[0]!}</say>`
        onText?.(`${text.slice(0, -6)} `, false)
        return { text, tokens: 1 }
      }, close: async () => {},
    }
    talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {}, orders: async () => false })
  })
  afterEach(async () => { await talk.close(); decisions.stop() })
  const say = async (text: string): Promise<string> => {
    const from = devices.clips.length
    talk.line({ heard: { id: randomUUID(), text } })
    await devices.until(() => devices.clips.length > from)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map((one) => one.text).join(' ')
  }
  it('it is asked to say it once more without, and that is heard', async () => {
    says = ['Harbor đang sửa trang giá cho anh.', 'Harbor đang sửa trang giá.']
    expect(await say('Harbor đang làm gì vậy em?')).toBe('Harbor đang sửa trang giá.')
    expect([asked.length, asked[1]]).toEqual([2, expect.stringContaining('Nói lại')])
  })
  it('and where it says it again, code leaves it out', async () => {
    says = ['Harbor đang sửa trang giá cho anh.']
    expect(await say('Harbor đang làm gì vậy em?')).toBe('Harbor đang sửa trang giá.')
    expect(asked).toHaveLength(2)
  })
  it('also behind a first sentence that they hear already', async () => {
    says = ['Harbor đang sửa trang giá. Còn Magnet thì chưa viết gì cho anh.']
    expect(await say('Harbor với Magnet sao rồi?')).toBe('Harbor đang sửa trang giá. Còn Magnet thì chưa viết gì.')
    expect(asked).toHaveLength(1)
  })
  it('what an agent wrote is said as it wrote it, and English has its "you"', async () => {
    says = ['Harbor viết: chờ anh duyệt trang giá.']
    expect(await say('Harbor đang làm gì vậy em?')).toBe('Harbor viết: chờ anh duyệt trang giá.')
    says = ['Harbor waits for you, I think.']
    expect(await say('What is Harbor doing?')).toBe('Harbor waits for you, I think.')
    expect(asked).toHaveLength(2)
  })
})
