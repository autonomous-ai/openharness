/** What cannot be taken back goes at a second, fresh yes, to the whole of it read back: an answer, an order and an idea of Chief's own alike. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { digest } from '../shared/saw.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery, type Turn } from './deliver.js'
import { openNotes } from './notes.js'
import { yesInItsWords, yesWithMore, isHalfLimit, insteadOf, wholeSaid, type Second } from './second.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, site: ChiefAgent, docs: ChiefAgent
/** The model, which takes everything for a yes when it is [eager]. */
let eager: (() => Promise<unknown>) | undefined
beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices()
  ;[site, docs] = ['Site', 'Docs', 'Shop'].map((name) => reader.add(name)) as [ChiefAgent, ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  eager = undefined
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: obeys(() => talk, delivery, () => reader.agents(), async () => { await eager?.(); return { text: '<say>Tell me more.</say>', tokens: 1 } }), close: async () => {} }, log: () => {}, bears: async () => [] })
})
afterEach(async () => { await talk.close(); decisions.stop() })

let voices = 0
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `s${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.length > from ? devices.clips.at(-1)!.text.replace(/^\[\w+\] /, '') : ''
}
const ask = async (question: string, more: Partial<Decision> = {}): Promise<Decision> => {
  const d = decisions.add({ kind: 'ship', agent: docs.id, message: reader.write(docs, 'agent', question).n, question, options: ['Yes', 'No'], facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1, ...more })
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  return d
}
const sent = (): string[] => devices.sends.map((one) => one.text)

describe('the whole of it, read back', () => {
  it.each([
    ['Publish the guide?', 'Yes', 'Yes', 'Should I ask Docs to publish the guide?'],
    ['Publish the guide?', 'Yes', 'Yes, but without the video', 'Should I ask Docs to publish the guide, but without the video?'],
    ['Delete the old photos?', 'Yes', 'Yes, but not the ones from May', 'Should I ask Docs to delete the old photos, but not the ones from May?'],
    ['Delete the old photos?', 'Delete them, but not the ones from May', 'Yes', 'Delete the old photos: should I ask Docs to delete them, but not the ones from May?'],
    ['Delete the old photos, or only some?', 'Yes, all of them', 'Yes', 'Should I ask Docs to delete the old photos, all of them?'],
    ['Shall I make the guide public?', 'Yes', 'yes, only in Europe', 'Should I ask Docs to make the guide public, only in Europe?'],
    ['Delete the old photos, or keep them?', 'Delete them', 'Delete them', 'Should I ask Docs to delete the old photos?'],
    ['What about the old photos?', 'Delete them all', 'Delete them all', 'About the old photos: should I ask Docs to delete them all?'],
    ['Should the old recordings be deleted?', 'Yes', 'Yes', 'Should I ask Docs to have the old recordings deleted?'],
    ['Should it go live today?', 'Yes', 'Yes', 'The page is done. Should I ask Docs to let it go live today?'],
    ['Publish it now?', 'Yes, publish it', 'Yes', 'The page is done. Should I ask Docs to publish it now?'],
    ['Đăng thực đơn mùa đông tối nay không?', 'Có', 'Có', 'Bảo Docs đăng thực đơn mùa đông tối nay, đúng không?'],
  ])('"%s", "%s", "%s"', (question, option, heard, whole) => {
    const spoken = / it /.test(question) ? `The page is done. ${question}` : question
    expect(wholeSaid('Docs', { d: { question, spoken, options: [option, 'No'] }, option: 0, heard }, /[đĐ]/.test(question) ? 'vi' : 'en')).toBe(whole)
  })
})

// "Should I ask Harbor to step four wipes the old one and sets up the new, go on with step four, ...?" was what a yes was to (2026-12-31).
describe('what is read back is one sentence', () => {
  const back = (question: string, option: string, heard: string): string => wholeSaid('Docs', { d: { question, spoken: question, options: [option, 'No'], yes: 0 }, option: 0, heard }, /[đĐưọ]|Tôi/.test(question) ? 'vi' : 'en')
  it.each([
    ['Step two is done. Step three wipes the old list and makes a new one. Go on with step three?', 'Go on with step three, which wipes the old list.', 'Yes, go on.', 'Should I ask Docs to go on with step three, which wipes the old list?'],
    ['The cards for all 90 guests are ready. As soon as I start, they go out. Shall I start?', 'Start, which sends the cards to all 90 guests.', 'Yes, start.', 'Should I ask Docs to start, which sends the cards to all 90 guests?'],
    ['The free plan is used up. The larger one is 30 dollars a month. Shall I buy it?', 'Buy the larger plan for thirty dollars a month.', 'yes by it', 'Should I ask Docs to buy the larger plan for thirty dollars a month?'],
    ['Two drafts are the same. Merge them into one and publish it?', 'Merge the two drafts into one and publish it.', 'Yes.', 'Should I ask Docs to merge the two drafts into one and publish it?'],
    ['Giỏ hàng xong rồi. Đặt là trừ tiền ngay. Đặt nhé?', 'Đặt đơn, tức là trừ tiền trong thẻ.', 'ừ đặt đi em', 'Bảo Docs đặt đơn, tức là trừ tiền trong thẻ, đúng không?'],
    ['Máy gần đầy. Tôi muốn xóa các ảnh cũ, xóa rồi là không lấy lại được. Xóa nhé?', 'Xóa các ảnh cũ.', 'Ừ.', 'Bảo Docs xóa các ảnh cũ, đúng không?'],
  ])('in the option\'s own words, where they say all of it: "%s", "%s", "%s"', (question, option, heard, whole) => { expect(back(question, option, heard)).toBe(whole) })
  // "Không thêm nữa" was read back as "thêm nữa": the "không" was taken for a no before it, and the yes to that was to its contrary (2026-12-31).
  it.each([
    ['Tối muốn thêm một bước xem lại. Thêm nhé?', 'Không thêm bước xem lại.', 'Không thêm nữa, nhiều bước quá rồi.', /không thêm nữa, nhiều bước quá rồi/],
    ['Đổi màu nút nhé?', 'Không đổi màu nút.', 'Không đổi gì hết, để vậy đẹp hơn.', /không đổi gì hết/],
    ['Add one more step?', 'Leave the steps as they are.', 'No more steps, it is long enough.', /no more steps, it is long enough/],
    ['Send the cards today?', 'Wait with the cards.', 'No cards until Monday.', /no cards until Monday/],
    ['Shall I add a banner?', 'Do not add a banner.', 'No banner, we have three.', /no banner, we have three/],
  ])('a no that belongs to the words behind it stays with them: "%s", "%s", "%s"', (question, option, heard, whole) => { expect(back(question, option, heard)).toMatch(whole) })
  it.each([['Docs muốn thêm bước xem lại trước khi khách đặt hàng. Thêm nhé?', 'Không thêm bước xem lại.', 'Không thêm nữa, nhiều bước quá rồi.'], ['Add one more step for the guests?', 'Leave the steps as they are.', 'No more steps, it is long enough.']])('and goes with it, at the first yes to that: "%s"', async (question, no, heard) => {
    await talk.close()
    const isVi = /Thêm/.test(question), its = openDelivery({ reader, decisions, devices, lasts: async () => true })
    talk = openTalk({ book: new Book(folder()), reader, decisions, notes: await openNotes({ book: new Book(folder()), log: () => {} }), delivery: its, devices, session: { ask: obeys(() => talk, its, () => reader.agents(), async () => { if (talk.turn()!.heard === heard) talk.turn()!.onSecond?.({ key: `${d.id}|${no}`, agents: [d.agent], words: heard, decision: d.id, option: 1 }); return { text: '<say>Okay.</say>', tokens: 1 } }), close: async () => {} }, log: () => {},
      reads: async (one) => (one.heard === heard ? { options: [0, 0], ways: { own: 0, later: 0, over: 0, else: 1 } } : undefined) })
    talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
    const d = await ask(question, { kind: 'design', options: [isVi ? 'Thêm bước xem lại trước khi khách đặt hàng.' : 'Add one more step.', no] })
    const turned = isVi ? /(?<!không )thêm nữa/iu : /(?<!no )more steps/iu
    expect(await say(heard)).not.toMatch(turned)
    await say(isVi ? 'Ừ.' : 'Yes.')
    expect(sent()).toHaveLength(1)
    expect(sent()[0]).not.toMatch(turned)
  })
  it('with the agent\'s own sentence behind the name, where the option says no more than a yes', () => {
    expect(back('Step two is done. Step three wipes the old list and makes a new one. Go on?', 'Yes', 'Yes, go on.')).toBe('Docs: step three wipes the old list and makes a new one. Go on?')
    expect(back('Tôi muốn xóa các ảnh cũ, xóa rồi là không lấy lại được. Được không?', 'Có', 'Ừ.')).toBe('Docs: tôi muốn xóa các ảnh cũ, xóa rồi là không lấy lại được. Được không?')
  })
  it('and in their own words, with no option, what it does is named as well', () => {
    const own = (question: string, heard: string): string => wholeSaid('Docs', { d: { question, spoken: question, options: ['Yes', 'No'], yes: 0 }, heard }, /[đĐư]|Mua/.test(question) ? 'vi' : 'en')
    expect(own('Step two is done. Step three wipes the old list. Go on with step three?', 'Yes, go on.')).toBe('Docs: step three wipes the old list. Go on with step three?')
    expect(own('Gói cũ hết rồi. Mua thêm là 90.000 đồng một tháng. Mua nhé?', 'Mua đi.')).toBe('Gói cũ hết rồi. Mua thêm là 90.000 đồng một tháng. Bảo Docs mua, đúng không?')
  })
  // "Should I ask Clover to start?", and the yes to that wrote to 240 people: no word of it stood in the question (2026-12-31).
  it.each([
    ['The cards for all 90 guests are ready. As soon as I start, they go out. Shall I start?', 'Yes', 'Yes, start.', 'Docs: the cards for all 90 guests are ready. As soon as I start, they go out. Shall I start?'],
    ['The new menu lies behind a switch. Once it is flipped, every visitor sees the menu. Flip the switch now?', 'Yes', 'Sure, flip it.', 'Docs: the new menu lies behind a switch. Once it is flipped, every visitor sees the menu. Flip the switch now?'],
    ['The new menu lies behind a switch. Once it is flipped, every visitor sees the menu. Flip the switch now?', 'Flip the switch', 'Yes.', 'Docs: the new menu lies behind a switch. Once it is flipped, every visitor sees the menu. Flip the switch now?'],
    ['Chép xong rồi. Lệnh dọn sẽ xóa các ảnh gốc, không lấy lại được. Chạy lệnh dọn luôn không?', 'Có', 'Ừ, chạy đi.', 'Docs: lệnh dọn sẽ xóa các ảnh gốc, không lấy lại được. Chạy lệnh dọn luôn không?'],
    ['Tám cái ghế đã ở trong giỏ. Xác nhận là trừ tiền trong thẻ ngay. Xác nhận nhé?', 'Có', 'ok xác nhận đi em', 'Docs: tám cái ghế đã ở trong giỏ. Xác nhận là trừ tiền trong thẻ ngay. Xác nhận nhé?'],
    ['The old list is still there. This deletes it for good. Go on?', 'Yes', 'Yes.', 'Docs: the old list is still there. This deletes it for good. Go on?'],
  ])('and what a yes does is said, whichever words tell it: "%s", "%s", "%s"', (question, option, heard, whole) => { expect(back(question, option, heard)).toBe(whole) })
  // A no is never put as the bare question: the yes to that had sent "No", and which of two they chose is said as well.
  it.each([
    ['The cards for all 90 guests are ready. They go out tonight if not. Keep the cards back?', ['Yes', 'No'], 1, 'No.', 'The cards for all 90 guests are ready. They go out tonight if not. To "Keep the cards back?" should I tell Docs: no?'],
    ['The cards for all 90 guests are ready. As soon as I start, they go out. All of them or half?', ['All of them', 'Half'], 1, 'Half.', 'The cards for all 90 guests are ready. As soon as I start, they go out. To "All of them or half?" should I tell Docs: half?'],
    ['The cards for all 90 guests are ready. As soon as I start, they go out. All of them or half?', ['All of them', 'Half'], 0, 'All.', 'The cards for all 90 guests are ready. As soon as I start, they go out. To "All of them or half?" should I tell Docs: all of them?'],
    ['The cards for all 90 guests are ready. As soon as I start, they go out. Shall I start?', ['Yes', 'No'], 0, 'Yes, but only the ones from May.', 'The cards for all 90 guests are ready. As soon as I start, they go out. Should I ask Docs to start, but only the ones from May?'],
    ['The cards for all 90 guests are ready. As soon as I start, they go out. Shall I start?', ['Yes', 'No'], 0, 'Yes, but delete the old list first.', 'The cards for all 90 guests are ready. As soon as I start, they go out. Should I ask Docs to start, but delete the old list first?'],
  ])('and what they answered is never left out: "%s", %j, %i, "%s"', (spoken, options, option, heard, whole) => {
    expect(wholeSaid('Docs', { d: { question: spoken.split('. ').at(-1)!, spoken, options, yes: 0 }, option, heard }, 'en')).toBe(whole)
  })
  it('a no in the words of the question is no yes to it, also where nobody knows which option is the yes', () => {
    const spoken = 'The cards are ready. As soon as I start, they go out. Shall I start?'
    expect(wholeSaid('Docs', { d: { question: 'Shall I start?', spoken, options: ['Start', 'No start'] }, option: 1, heard: 'No start.' }, 'en')).toMatch(/no start\?$/)
  })
  it('one that is too long for that is said to be long, and what "they" are is never left out', () => {
    const long = `The cards for all 90 guests are ready. ${'I checked the names twice and the streets as well. '.repeat(4)}As soon as I start, they go out. Shall I start?`
    expect(back(long, 'Yes', 'Yes, start.')).toMatch(/^The question is long, and ends: /)
    for (const [option, heard, goes] of [[0, 'Yes, start.', 'yes, start'], [0, 'Yes, but only the ones from May.', 'yes, but only the ones from May'], [1, 'No.', 'no']] as const) {
      const whole = wholeSaid('Docs', { d: { question: 'Shall I start?', spoken: long, options: ['Yes', 'No'], yes: 0 }, option, heard }, 'en')
      expect([whole.startsWith('The question is long, and ends: "'), whole.endsWith(`As soon as I start, they go out. Shall I start?" Should I tell Docs: ${goes}?`)]).toEqual([true, true])
    }
  })
  // "Bảo Cau xóa, đúng không?" said nothing of what (2026-12-31).
  it.each([
    ['Gói cũ sắp hết. Mua thêm là 90.000 đồng một tháng. Tôi mua nhé?', /Mua thêm là 90\.000 đồng một tháng\..*mua/iu],
    ['Máy gần đầy. Tôi muốn xóa các ảnh cũ. Xóa nhé?', /Tôi muốn xóa các ảnh cũ\..*xóa/iu],
    ['Bên bán hoa cần sửa thiệp. Tôi cấp quyền cho họ nhé?', /Bên bán hoa cần sửa thiệp\..*cấp quyền cho họ/iu],
  ])('and what it is done to is named, where the question itself does not: "%s"', (question, whole) => {
    expect(wholeSaid('Docs', { d: { question, spoken: question, options: ['Có', 'Không'], yes: 0 }, option: 0, heard: 'Ừ.' }, 'vi')).toMatch(whole)
  })
  it('and what they say beside it is told as theirs, or limits it', () => {
    expect(back('Delete the old photos?', 'Delete the old photos', 'Sure, they only take up space.')).toBe('Should I ask Docs to delete the old photos, and say: they only take up space?')
    expect(back('Cho họ vào xem ảnh nhé?', 'Cấp quyền xem ảnh cho họ', 'Có, cho vào đi.')).toMatch(/, và nhắn: cho vào đi, đúng không\?$/)
    expect(back('Delete the old photos?', 'Delete the old photos', 'Delete the old photos now, yes.')).toBe('Should I ask Docs to delete the old photos now?')
    expect(back('Delete the old photos?', 'Delete the old photos', 'Yes, but not the ones from May.')).toBe('Should I ask Docs to delete the old photos, but not the ones from May?')
    expect(back('Tôi xóa các ảnh cũ nhé?', 'Xóa các ảnh cũ', 'Được, xóa hết cho gọn.')).toBe('Bảo Docs xóa các ảnh cũ, và nhắn: xóa hết cho gọn, đúng không?')
    expect(back('Delete the old photos?', 'Delete the old photos', 'Yes, delete the ones from May.')).toMatch(/to delete the ones from May\?$/)
  })
})

describe('an answer', () => {
  it.each([
    ['Should I write to the bank and ask for the transfer back?', 'Just draft the letter for me to review. Don’t contact the bank yet.', 'Yes, draft only.', 'Should I ask Docs to just draft the letter for me to review. Don’t contact the bank yet?', 'draft the letter'],
    ['Gửi thư đòi tiền cho khách ngay nhé?', 'Chỉ soạn thư cho mình xem. Đừng gửi cho khách.', 'Ừ, chỉ soạn thôi.', 'Bảo Docs chỉ soạn thư cho xem. Đừng gửi cho khách, đúng không?', 'soạn thư'],
  ])('reads only the actual instruction and takes a repeated limit as a yes: "%s"', async (question, words, yes, back, action) => {
    const d = await ask(question)
    eager = async () => { const turn = talk.turn(); if (turn) await delivery.decide(turn, { decision: d.id, words: turn.heard, clear: true }) }
    expect(await say(words)).toBe(back)
    expect(sent()).toEqual([])
    await say(yes)
    expect(devices.sends.map(one => one.agentId)).toEqual([docs.id])
    expect(sent()[0]?.split('\n')[0]?.toLowerCase()).toContain(action)
    expect(sent()[0]).toContain(words)
  })
  // Less than what was read back is a limit: with a plain yes the June photos would go too.
  it.each([
    ['Should I write to the bank and ask for the transfer back?', 'Just draft the letter and the invoice. Don’t contact the bank yet.', 'Yes, draft the letter only.'],
    ['Delete the old photos?', 'Just archive the May photos and the June photos. Don’t delete them.', 'Yes, archive the May photos only.'],
    ['Delete the old photos?', 'Just archive the May photos, the June photos. Don’t delete them.', 'Yes, only archive the May photos.'],
    ['Delete the old photos?', 'Just archive the photos from May to June. Don’t delete them.', 'Yes, archive the photos from May only.'],
    ['Delete the old photos?', 'Just archive the photos and send the list. Don’t delete them.', 'Yes, archive only.'],
    ['Xoá hết ảnh cũ nhé?', 'Chỉ cất ảnh tháng năm và ảnh tháng sáu. Đừng xoá.', 'Ừ, cất ảnh tháng năm thôi.'],
  ])('a yes to only a part of it is no yes to all: "%s" "%s" "%s"', async (question, words, yes) => {
    const d = await ask(question)
    eager = async () => { const turn = talk.turn(); if (turn) await delivery.decide(turn, { decision: d.id, words: turn.heard, clear: true }) }
    expect(await say(words)).toContain('Docs')
    // Asked back, it holds what they cut it down to: a yes to the old one would send it all.
    const back = await say(yes), part = yes.replace(/^\p{L}+, |\.$/gu, '').toLowerCase()
    expect([back.toLowerCase(), sent()]).toEqual([expect.stringContaining(part), []])
  })
  it.each([
    ['Just draft the letter for me to review. Don’t contact the bank yet.', 'Yes, review only.'],
    ['Chỉ soạn thư cho mình xem. Đừng gửi cho khách.', 'Ừ, chỉ xem thôi.'],
  ])('a word in the explanation is not the action to confirm: "%s"', async (words, yes) => {
    const d = await ask('Send the letter to the client?', { kind: 'spend' })
    eager = async () => { const turn = talk.turn(); if (turn) await delivery.decide(turn, { decision: d.id, words: turn.heard, clear: true }) }
    expect(await say(words)).toContain('Docs')
    await say(yes)
    expect(sent()).toEqual([])
  })
  it('goes at the second yes, and not at the first', async () => {
    const d = await ask('Publish the guide?')
    expect(await say('Yes.')).toBe('Should I ask Docs to publish the guide?')
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], undefined])
    expect(await say('Yes.')).toMatch(/^(?:Sent|Told)/)
    expect([sent(), decisions.get(d.id)!.call]).toEqual([['Yes\n\nThat is my answer to "Publish the guide?"'], 0])
  })
  it.each(['No.', 'Wait.', 'Not yet.', 'Never mind.', 'Hmm.', 'What does it say?', 'Is it tested?', 'Bless you.'])('and "%s" to what was read back sends no yes', async (words) => {
    await ask('Publish the guide?'); await say('Yes.')
    eager = async () => { const turn = talk.turn(), d = decisions.open()[0]; if (turn && d) await delivery.decide(turn, { decision: d.id, option: 'Yes', words: turn.whole ?? turn.heard, clear: true }) }
    await say(words)
    expect(sent().filter((one) => /^(?:Yes|Publish)/.test(one))).toEqual([])
  })
  // "Yes, send it to them." was read back, and each yes to that got the very same question again (2026-12-30).
  it.each([
    ['Send the letter to the customers?', ['Yes, send it', 'No, hold it'], 'Yes, send it to them.', 'Yes, send it'], ['Send the letter to the customers?', ['Yes, send it', 'No, hold it'], 'Send it now.'],
    ['Publish the guide again, or stop?', ['Publish again', 'Stop'], 'Publish it again.', 'Publish again'], ['Delete the old photos?', ['Yes, delete them', 'No, keep them'], 'Yes, delete them all.'],
    ['Delete the old photos?', ['Yes, delete them', 'No, keep them'], 'Yes, delete the ones from May.'],
  ])('to "%s", %s, given in words of their own is read back once, and goes at one yes as it was read back: "%s"', async (question, options, words, goes = words) => {
    const d = await ask(question, { options })
    const whole = await say(words)
    expect(whole).toMatch(/should I ask Docs to .+\?$/i)
    expect(sent()).toEqual([])
    expect(await say('Yes.')).toMatch(/[Ss]ent|Told|on its way/)
    expect(sent().map((one) => one.split('\n')[0])).toEqual([goes])
    expect(decisions.get(d.id)!.how).toBe('said')
  })
  it('a change begins it again, whole', async () => {
    await ask('Publish the guide?'); await say('Yes.')
    expect(await say('Yes, but not all of it.')).toBe('What should be left out?')
    expect(await say('Yes, but without the video.')).toBe('Should I ask Docs to publish the guide, but without the video?')
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent()).toHaveLength(1)
    expect(sent()[0]).toContain('but without the video')
  })
  it('and one yes is enough for what can be taken back, or for the option that leaves it', async () => {
    await ask('Merge the branch?'); await say('Yes.'); expect(sent()).toHaveLength(1)
    await ask('Delete the old photos?', { kind: 'delete' }); await say('No.'); expect(sent()).toHaveLength(2)
  })
  it('a model that is sure of it changes nothing', async () => {
    const d = await ask('Delete the old photos?', { kind: 'delete' })
    eager = async () => { const turn = talk.turn(); if (turn) await delivery.decide(turn, { decision: d.id, option: 'Yes', words: turn.heard, clear: true }) }
    for (const words of ['Yes, mum.', 'Those can go.', 'Get them off my disk.']) { await say(words); expect(sent(), words).toEqual([]) }
  })
})

describe('an order', () => {
  it.each([['Tell Site to delete the old photos.', 'Should I ask Site to delete the old photos?'], ['Ask Docs to publish the guide.', 'Should I ask Docs to publish the guide?'], ['Tell Site and Docs to publish the prices.', 'Should I ask Site and Docs to publish the prices?']])('"%s" is read back, and goes at their yes', async (order, back) => {
    expect(await say(order)).toBe(back)
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent()).toHaveLength(order.includes(' and ') ? 2 : 1)
  })
  it('a no sends nothing, and an ordinary one goes at once', async () => {
    await say('Tell Site to delete the old photos.'); await say('No.')
    expect(sent()).toEqual([])
    await say('Tell Site to merge the branch.')
    expect(sent()).toHaveLength(1)
  })
  it('a change begins it again, whole', async () => {
    await say('Tell Site to delete the old photos.')
    expect(await say('Yes, but not the ones from May.')).toBe('Should I ask Site to delete the old photos, but not the ones from May?')
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent()).toHaveLength(1)
    expect(sent()[0]).toContain('not the ones from May')
  })
})

describe("an idea of Chief's own", () => {
  it('goes at the second yes', async () => {
    const d = await ask('Your disk fills up. Shall I have Site delete the old videos?', { kind: 'idea', agent: site.id, message: 0, options: ['Yes, do it', 'No, leave it'], order: 'Delete the old videos.' })
    expect(await say('Yes.')).toBe('Just to be sure: Shall I have Site delete the old videos?')
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], undefined])
    await say('Yes.')
    expect([sent().length, decisions.get(d.id)!.how]).toEqual([1, 'said'])
    expect(sent()[0]).toContain('Shall I have Site delete the old videos?')
  })
})

describe('that yes is fresh, and to just that', () => {
  it.each(['Yes.', 'Yeah.', 'Yes, please.', 'Yes, do it.', 'Go ahead.', 'Okay.', 'Do it.', 'Sure.', 'Ừ.', 'Yes, publish the guide.', 'Yes, thanks.', 'Yes, that is right.'])('"%s" is one', async (words) => {
    await ask('Publish the guide?'); await say('Yes.'); await say(words)
    expect(sent()).toHaveLength(1)
  })
  it('one to another question that came between is none', async () => {
    const d = await ask('Publish the guide?'); await say('Yes.')
    await ask('Use the dark green?', { agent: site.id })
    await say('Yes.')
    expect(sent()).toHaveLength(1)
    expect([sent()[0], decisions.get(d.id)!.how]).toEqual([expect.stringContaining('dark green'), undefined])
  })
  it('put again later, it needs both once more', async () => {
    const d = await ask('Publish the guide?'); await say('Yes.'); await say('Not now.')
    const from = devices.clips.length
    talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
    expect(await say('Yes.')).toBe('Should I ask Docs to publish the guide?')
    expect(sent()).toEqual([])
  })
  it('both of two that ask the same are named', async () => {
    const d = decisions.add({ kind: 'ship', agent: docs.id, message: reader.write(docs, 'agent', 'Publish the prices?').n, question: 'Publish the prices?', options: ['Yes', 'No'], facts: [], spoken: 'Publish the prices?', pick: 0, why: '', yes: 0, no: 1 })
    expect(decisions.join(d.id, { agent: site.id, message: reader.write(site, 'agent', 'Publish the prices?').n }, d.spoken)).toBeDefined()
    const from = devices.clips.length
    talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
    expect(await say('Yes.')).toBe('Should I ask Docs and Site to publish the prices?')
    await say('Yes.')
    expect(sent()).toHaveLength(2)
  })
  it('what is too long to follow by ear is asked for shorter, and that goes', async () => {
    await ask('Publish the guide?')
    const limit = Array.from({ length: 12 }, (_, at) => `not page ${at + 1} of the winter list`).join(' and ')
    expect(await say(`Yes, but ${limit}.`)).toBe('That is more than I can read back. Could you say it shorter?')
    expect(sent()).toEqual([])
    expect(await say('Yes, but not the winter list.')).toContain('not the winter list')
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent()).toEqual([expect.stringContaining('not the winter list')])
  })
  it("a limit of theirs to an idea is read back, and goes with it", async () => {
    await ask('Your disk fills up. Shall I have Site delete the old videos?', { kind: 'idea', agent: site.id, message: 0, options: ['Yes, do it', 'No, leave it'], order: 'Delete the old videos.' })
    const back = await say('Yes, but only the big ones.')
    expect(sent()).toEqual([])
    expect(back).toBe('Just to be sure: Shall I have Site delete the old videos?'); await say('Yes.'); expect(sent()[0]).toContain('only the big ones')
  })
  it('an idea given to another names that one', async () => {
    await ask('Your disk fills up. Shall I have Site delete the old videos?', { kind: 'idea', agent: site.id, message: 0, options: ['Yes, do it', 'No, leave it'], order: 'Delete the old videos.' })
    expect(await say('Give it to Docs.')).toBe('Just to be sure: Shall I have Docs delete the old videos?')
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(devices.sends.map((one) => one.agentId)).toEqual([docs.id])
  })
  it.each(['Publish it on Monday.', 'Publish it, but only in Europe.', 'Put it online tomorrow.'])('"%s" as their answer waits for it too', async (words) => {
    const d = await ask('Publish the guide?')
    eager = async () => { const turn = talk.turn(); if (turn) await delivery.decide(turn, { decision: d.id, words: turn.heard, clear: true }) }
    expect(await say(words)).toMatch(/^(?:Should I ask Docs to|Shall I tell Docs: ) ?p/)
    expect(sent()).toEqual([])
  })
})

it.each(['Yes, and tell Shop to wait.', 'Tell Shop to wait, and yes.', 'Yes. Tell Shop to wait.'])('"%s": the order for another goes, and the answer is read back', async (words) => {
  await ask('Publish the guide?')
  const back = await say(words)
  expect(sent()).toHaveLength(1)
  expect(sent()[0]).toMatch(/^wait/i)
  expect(back).toMatch(/Should I ask Docs to publish the guide\?$/)
  await say('Yes.')
  expect(devices.sends.at(-1)!.agentId).toBe(docs.id)
  expect(sent()).toHaveLength(2)
})

describe('what they say to what was read back', () => {
  it.each([
    ['Tell Docs to send the report to the customers.', 'Yes, but ask Site to approve it first.', 'Yes.', /approve it first/i],
    ['Nhắn Docs gửi báo cáo cho khách hàng.', 'Ừ, nhưng bảo Site duyệt trước.', 'Ừ.', /duyệt trước/i],
  ])('has the prerequisite told alone, and asks once more, in "%s"', async (order, change, yes, action) => {
    expect(await say(order)).toMatch(/Docs.*\?$/)
    expect(await say(change)).toMatch(/Site.*Docs.*\?$/)
    expect(devices.sends.map((one) => one.agentId)).toEqual([site.id])
    expect(sent()[0]).toMatch(action)
    await say(yes)
    expect(devices.sends.map((one) => one.agentId)).toEqual([site.id, docs.id])
  })
  const VIDEOS: Partial<Decision> = { kind: 'idea', message: 0, options: ['Yes, do it', 'No, leave it'], order: 'Delete the old videos.' }
  const GUIDE = 'Should I ask Docs to publish the guide'
  it.each([
    // A limit is part of it from then on.
    ['Yes, but not the prices.', `${GUIDE}, but not the prices?`], ['No, on Monday.', `${GUIDE}, on Monday?`], ['Without the video.', `${GUIDE}, without the video?`], ['Only in Europe.', `${GUIDE}, only in Europe?`], ['Yes, tomorrow.', `${GUIDE}, tomorrow?`],
    // What is no limit is none: it is asked as it was.
    ['Yes, mum.', `${GUIDE}?`], ['Yes, she is here.', `${GUIDE}?`],
  ])('"%s"', async (words, back) => {
    await ask('Publish the guide?'); await say('Yes.')
    expect(await say(words)).toBe(back)
    expect(sent()).toEqual([])
  })
  it('an order for another beside their yes goes to that one, and the yes is the second', async () => {
    await ask('Publish the guide?'); await say('Yes.')
    await say('Yes, and tell Shop to wait.')
    expect(devices.sends.map((one) => [reader.agent(one.agentId)!.name, one.text.split('\n')[0]]).sort()).toEqual([['Docs', 'Yes'], ['Shop', 'Wait.']])
  })
  it.each(['No, tell Docs.', 'Yes, tell Docs as well.', 'No, Docs.'])('another agent that they name in "%s" is no limit for the first', async (words) => {
    await say('Tell Site to delete the old photos.')
    expect(await say(words)).not.toMatch(/ask Site to .*Docs/)
    expect(sent()).toEqual([])
  })
  it('words of their own that are no yes are read back as they are', async () => {
    await ask('Publish the guide?')
    expect(await say('Ask Mia, she knows.')).toBe('To "Publish the guide?" should I tell Docs: ask Mia, she knows?')
    await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/^Ask Mia, she knows\./)])
  })
  it.each([[['Yes.', 'Yes, but only the big ones.']], [['Yes, but only the big ones.']]])('a limit to an idea goes with it: %j', async (says) => {
    await ask('Your disk fills up. Shall I have Site delete the old videos?', { ...VIDEOS, agent: site.id })
    let back = ''
    for (const one of says) back = await say(one)
    expect(back).toMatch(/Shall I have Site delete the old videos\?$/)
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent()).toHaveLength(1)
    expect(sent()[0]).toContain('only the big ones')
  })
})
describe('what has gone when all of it is said', () => {
  const KEEP: Partial<Decision> = { options: ['Yes, keep them', 'No, delete them'] }, MERGE: Partial<Decision> = { options: ['Yes, merge it', 'No, wait'] }
  const played = async (says: string[], question?: string, more: Partial<Decision> = {}): Promise<string[]> => {
    if (question) await ask(question, more)
    for (const one of says) await say(one)
    return sent().map((one) => one.split('\n')[0]!)
  }
  it.each([
    // A no in front of what was read back, or a piece of it, is no yes to it.
    ['Publish the guide?', {}, ['Yes, but not the prices.', 'No, the prices.']], ['Publish the guide?', {}, ['Yes.', 'No, Docs.']],
    // One saying is not enough, whatever stands around the act.
    ['Merge the branch?', MERGE, ['Yes, but delete the old one first.']], ['Merge the branch?', MERGE, ['No, but publish the prices.']], ['Keep the old photos?', {}, ['No.']],
    ['Publish the guide?', {}, ['No, on Monday.']], ['Publish it to the shop or to staging?', { options: ['The shop', 'Staging'], yes: undefined, no: undefined }, ['The shop.']],
    ['Shall I have Site delete the old videos?', { kind: 'idea', message: 0, options: ['Yes, do it', 'No, leave it'], order: 'Get the old videos off the disk.' }, ['Yes.']],
    // What came in between takes it away.
    ['Publish the guide?', {}, ['Yes.', 'How is Site?', 'Yes.']],
  ] as Array<[string, Partial<Decision>, string[]]>)('"%s" %j %j: nothing', async (question, more, says) => { expect(await played(says, question, more)).toEqual([]) })
  it.each([
    [['Tell Site to delete the old photos.', 'Yes, but not the ones from May.', 'No, the ones from May.']], [['Tell Site to delete the old photos.', 'Yes, the.']], [['Tell Site to delete the old photos.', 'No, keep them.', 'Yes.']],
    [['Tell Site, Docs and Shop to delete the old photos.']], [['Tell Site to merge the branch, but delete the old photos first.']], [['Tell Site to stop testing and just delete the photos.']], [['Tell Site to permanently delete the old photos.']],
    [['Tell Site to test it on staging, then publish the guide.']], [['Tell Site to push it to production.']], [['Tell Site to email Mia the prices.']],
  ])('%j: nothing', async (says) => { expect(await played(says)).toEqual([]) })
  it.each(['all but the big ones', 'but keep the ones from May', 'but leave out May', 'but ask Mia first'])('the limit "%s" is never left out', async (limit) => {
    expect((await played(['Tell Site to delete the old photos.', `Yes, ${limit}.`, 'Yes.'])).join()).toContain(limit)
  })
  it('a yes to what was read back is to that, though an option is called "Yes"', async () => {
    expect(await played(['No.', 'Yes.'], 'Keep the old photos?', { options: ['Yes', 'No, delete them'] })).toEqual(['No, delete them'])
  })
  it('it is held to the question as they first heard it: what its agent wrote once that was read back is not among what Chief had read', async () => {
    const d = await ask('Delete the old photos?')
    await new Promise((done) => setTimeout(done, 5))
    expect(await say('Yes.')).toMatch(/delete the old photos/i)
    reader.write(docs, 'agent', 'I found the originals. Delete those as well?')
    await say('Yes.')
    expect(sent()).toHaveLength(1)
    const [about] = devices.abouts
    expect(about!.read).toContain(digest('Delete the old photos?'))
    expect(about!.read).not.toContain(digest('I found the originals. Delete those as well?'))
    expect(decisions.get(d.id)!.how).toBe('said')
  })
  it('and where it wrote between the question and their first yes too', async () => {
    await ask('Delete the old photos?')
    await new Promise((done) => setTimeout(done, 5))
    reader.write(docs, 'agent', 'I found the originals. Delete those as well?')
    await say('Yes.')
    await say('Yes.')
    expect(sent()).toHaveLength(1)
    expect(devices.abouts[0]!.read).not.toContain(digest('I found the originals. Delete those as well?'))
  })
  it('a no to what was read back sends nothing, and a yes behind it has the question once more', async () => { expect(await played(['Yes.', 'Nope.', 'Yes.'], 'Delete the old photos?')).toEqual([]) })
  it('"No, keep them" is the other answer', async () => { expect((await played(['Yes.', 'No, keep them.'], 'Delete the old photos?', { options: ['Delete them', 'Keep them'] })).join()).not.toMatch(/delete/i) })
  it('two acts beside each other are read back as one, and go at one yes', async () => {
    await ask('Publish the guide?')
    expect(await say('Yes, and delete the drafts.')).toBe('Should I ask Docs to publish the guide and delete the drafts?')
    await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/^Yes and delete the drafts/)])
  })
  it('its contrary is not put behind a limit', async () => {
    await ask('Publish the guide?'); await say('Yes, but without the video.')
    expect(await say('No, with the video.')).toBe("Nothing sent. What should I say instead?")
    expect(await played(['Yes.'])).toEqual([])
  })
  it('letting go of it on its screen never picks what deletes', async () => {
    reader.change(docs, { state: 'asking', question: { id: 'q1', text: 'Keep the old photos?', options: KEEP.options! } })
    expect(await played(['Never mind.'], 'Keep the old photos?', KEEP)).toEqual(['Yes, keep them'])
    expect(devices.abouts.at(-1)!.screen).toMatchObject({ id: 'q1' })
    expect(devices.abouts.at(-1)).not.toHaveProperty('option')
  })
  it('"Shall I tell Docs: …?" of their own words is the read-back already', async () => {
    expect(await say('I think Docs could just call Mia')).toBe('Shall I tell Docs: call Mia?')
    expect((await played(['Yes.'])).join()).toMatch(/^Call Mia/i)
  })
  // What was read back with their words goes with them, also where the model takes it for a plain yes.
  it.each([
    ['Delete the old photos?', {}, 'Delete the ones from May.'], ['Delete the old photos?', { options: ['Yes, delete them', 'No, keep them'] }, 'Delete the photos from May.'], ['Publish the guide?', {}, 'Yes, when Shop is done.'],
  ] as Array<[string, Partial<Decision>, string]>)('"%s" %j "%s" goes as it was read back', async (question, more, words) => {
    const d = await ask(question, more)
    eager = async () => { const turn = talk.turn(); if (turn && decisions.open().length) await delivery.decide(turn, { decision: d.id, option: d.options[0]!, words: turn.whole ?? turn.heard, clear: true }) }
    expect(await played([words])).toEqual([])
    expect(await played(['Yes.'])).toEqual([words])
  })
  it.each(['Yes, on Monday.', 'Do it on Monday.', 'Yes, tonight.', 'Give it to Site, but only the big ones.'])('an idea goes with "%s", whichever of its sentences tells the act', async (words) => {
    await ask('Shall I have Site delete the old videos?', { kind: 'idea', message: 0, agent: site.id, options: ['Yes, do it', 'No, leave it'], order: 'Get the old videos off the disk.' })
    await say(words); expect(sent()).toEqual([])
    await say('Yes.')
    expect(sent().join()).toMatch(/Monday|tonight|only the big ones/)
  })
  it.each([
    [['Tell Site to delete the old photos and publish the guide.', 'Yes, delete them.']], [['Bảo Site xoá mấy ảnh cũ.', 'Ừ, nhưng trừ ảnh tháng năm.', 'Ừ, ảnh tháng năm.']], [['Bảo Site đăng bài mới, nhưng không có giá.', 'Ừ, có giá.']],
    [['Tell Site to merge the branch and after that delete it.']], [['Tell Site to put the guide without the video online.']], [['Tell Site to deploy it from staging to production.']], [['Tell Site to publish the guide with Docs.']],
    [['Tell Site to send the notes to Docs and Mia.']],
  ])('%j: a part of it, or one saying, sends nothing', async (says) => { expect(await played(says)).toEqual([]) })
  it.each(['it is only the old ones from May', 'they are only the big ones', 'it has to be Monday'])('nor is "%s" mere talk', async (limit) => {
    expect((await played(['Tell Site to delete the old photos.', `Yes, ${limit}.`, 'Yes.'])).join()).toContain(limit)
  })
  // "Shall I keep it open for you?" is an offer, and a yes to it puts the question off (time.ts).
  it.each(['Open the page to everyone?', 'Open it to everyone again?', 'Publish the guide until Friday?'])('"Yes." to "%s", read back, is no wish for time', async (question) => {
    expect(await played(['Yes.', 'Yes.'], question)).toEqual(['Yes'])
  })
  it('letting go of it never picks what goes on with it', async () => {
    docs.state = 'asking' as never
    expect((await played(['Never mind.'], 'Merge the branch?', { options: ['Yes, merge it', 'No, delete it'] })).join()).not.toMatch(/merge|delete/i)
  })
  it.each(['No, never.', 'No, leave them.', 'No, thank you very much.', 'No, I will do it myself.'])('"%s" is a plain no', async (no) => {
    await say('Tell Site to delete the old photos.')
    expect(await say(no)).not.toMatch(/\?$/)
    expect(await played(['Yes.'])).toEqual([])
  })
  it('the no of an idea ends it', async () => {
    const d = await ask('Shall I have Site delete the old videos?', { kind: 'idea', message: 0, agent: site.id, options: ['Yes, do it', 'No, leave it'], order: 'Delete the old videos.' })
    expect(await played(['Yes.', 'No, leave it.'])).toEqual([])
    expect(decisions.get(d.id)!.how).toBeDefined()
  })
})

// "Yes. The ones from Shop.", to a deletion read back: the talk took the "Yes" for the answer, and all of it was deleted (2026-12-30). So whoever sends looks at all they said.
// "No, don't.", to "Delete them?", came back as "Should I ask Docs to delete the old garden pages, don't?", and a yes to that turned it round (2026-12-30).
describe('a no to what is before them is a no', () => {
  const NOS = ["No, don't.", "No, don't delete them.", "No. Don't delete them.", "Don't delete them.", "No no, don't do that.", 'No, not those.', 'No, never.', "No, please don't.", "Nope, don't touch them.", 'No, leave them.']
  // The others name a way of their own ("leave them"), or nobody can tell which: those are asked about, as they were.
  it.each(NOS.filter((one) => /do(?:n't| not)/.test(one) && !/touch/.test(one)))('"%s" goes to its agent as they said it, and nothing is read back', async (words) => {
    await ask('Delete the old garden pages?', { kind: 'delete', options: ['Yes, delete them', 'Keep them'] }); await say(words)
    expect(sent()).toEqual([expect.stringMatching(new RegExp(`^${words.replace(/\\.$/, '')}|^Keep them[^]*${words.replace(/\\.$/, '')}`))])
  })
  it.each([...NOS, "Don't.", 'No.'])('behind a read-back no yes turns "%s" round', async (words) => {
    await ask('Delete the old garden pages?', { kind: 'delete', options: ['Yes, delete them', 'Keep them'] }); await say('Yes.')
    const said = await say(words)
    expect(said).not.toMatch(/delete[^?]*(?:don't|never|not|leave)/)
    if (/\?$/.test(said)) await say('Yes.')
    expect(sent().filter((one) => /^(?:Yes|Delete)/.test(one))).toEqual([])
  })
  it('of two ways, "don\'t keep them" is no no to deleting them', async () => {
    await ask('Delete them, or keep them?', { kind: 'delete', options: ['Delete them', 'Keep them'] })
    expect(await say("Don't keep them.")).toMatch(/don't keep them\?$/)
    expect(sent()).toEqual([])
  })
  it('where the no is what deletes, it is read back', async () => {
    await ask('Keep the old garden pages?', { kind: 'delete', options: ['Yes, keep them', 'No, delete them'] })
    expect([await say("No, don't keep them."), sent()]).toEqual([expect.stringMatching(/\?$/), []])
  })
  it('"No, not today." goes as they said it, and never stands behind the order', async () => {
    await ask('Delete the old garden pages?', { kind: 'delete' })
    expect([await say('No, not today.'), sent()]).toEqual(['Told Docs: no, not today.', [expect.stringMatching(/^No, not today\.\n\nThat is my answer to/)]])
  })
  it.each(["No, don't.", "Don't delete them.", 'No, never.'])('to an order read back, "%s" lets go of it', async (words) => {
    await say('Tell Docs to delete the old photos.'); await say(words); await say('Yes.')
    expect(sent()).toEqual([])
  })
})

describe('there is one door, and every sender goes through it', () => {
  const turnOf = (heard: string, more: Partial<Turn> = {}): Turn => ({ heard, before: 'Delete the old photos, or delete the ones from May?', step: '', since: Date.now(), signal: new AbortController().signal, sent: [], done: new Map(), ...more }) as Turn
  const photos = (more: Partial<Decision> = {}): Decision => decisions.add({ kind: 'delete', agent: docs.id, message: reader.write(docs, 'agent', 'Delete the old photos?').n, question: 'Delete the old photos?', options: ['Yes, delete them', 'Keep them'], facts: [], spoken: 'Delete the old photos?', pick: 0, why: '', yes: 0, no: 1, ...more })
  const idea = (): Decision => photos({ kind: 'idea', order: 'Delete the old photos.' })
  /** Each way to an agent, as the talk or the model calls it. */
  const WAYS: Record<string, () => (turn: Turn) => Promise<{ ok: boolean }>> = {
    choose: () => { const d = photos(); return (turn) => delivery.choose(Object.assign(turn, { table: d.id }), 0) },
    'choose, an idea': () => { const d = idea(); return (turn) => delivery.choose(Object.assign(turn, { table: d.id }), 0) },
    'decide, an option': () => { const d = photos(); return (turn) => delivery.decide(Object.assign(turn, { table: d.id }), { decision: d.id, option: 'Yes, delete them', words: turn.heard, clear: true }) },
    'decide, their own words': () => { const d = photos(); return (turn) => delivery.decide(Object.assign(turn, { table: d.id, isOffered: true, earlier: 'Delete the ones from May.' }), { decision: d.id, words: 'Delete the ones from May.' }) },
    change: () => { const d = photos({ pick: 1 }); decisions.took(d.id, 1, [{ agent: docs.id, ok: true }]); return (turn) => delivery.change(turn, d.id, { option: 0 }) },
    entrust: () => { const d = idea(); return (turn) => delivery.entrust(Object.assign(turn, { table: d.id }), d.id, site.id) },
    handOver: () => { const d = idea(); return (turn) => delivery.handOver(Object.assign(turn, { table: d.id }), d.id) },
    // Read back it stands as an offer, or as an order for many (asksBack.ts).
    tell: () => (turn) => delivery.tell(Object.assign(turn, { isOffered: true, earlier: 'Delete the old photos.' }), { agents: ['Docs'], message: 'Delete the old photos.', words: turn.heard }),
    'tell, several': () => (turn) => delivery.tell(Object.assign(turn, { isOffered: true, earlier: 'Delete the old photos.' }), { agents: ['Docs', 'Shop'], message: 'Delete the old photos.', words: turn.heard, isSure: true }),
  }
  it('and these are all of them: a new one is walked here too', () => {
    // [again] sends what had their yes already, [letGo] never picks what deletes (above), [handedTo] tells who does it, and nothing else (held.spec.ts), [whole] only tells what is read back, and [ahead] asks
    // what an order will wait for, and sends nothing (ahead.spec.ts). [remind] and [ask] send nothing that needs a yes (below), [takeBack] is an order to stop, [uncut] sends nothing by itself, and [lasts] is the judge itself, which warnings ask too. [settled] and [speaksOfTelling] only tell whether something is to go now, and [isSending] whether something is on its way.
    expect(Object.keys(delivery).sort()).toEqual([...new Set([...Object.keys(WAYS).map((way) => way.split(',')[0]!), 'again', 'ahead', 'aheadOf', 'lasts', 'letGo', 'handedTo', 'whole', 'remind', 'ask', 'takeBack', 'uncut', 'isSending', 'settled', 'speaksOfTelling'])].sort())
  })
  it('what they had ordered goes once more by itself only where it can be taken back', async () => {
    const order = { agent: docs.id, words: 'Delete the old photos.' }
    expect([(await delivery.remind(turnOf('How is Docs?'), order)).ok, sent()]).toEqual([false, []])
    for (const words of ['Can you delete the old photos?', 'Shall we delete the old photos?', 'Is it up? Delete the old photos.']) expect([(await delivery.ask(turnOf(words), { agents: [docs.id], words })).ok, sent()], words).toEqual([false, []])
  })
  it.each(Object.keys(WAYS))('%s', async (way) => {
    const go = WAYS[way]!()
    let waits: Second | undefined
    const onSecond = (second: Second): void => { waits = second }
    expect([(await go(turnOf('Yes.', { onSecond }))).ok, sent()]).toEqual([false, []])
    expect(waits).toBeDefined()
    const second = { key: waits!.key, agents: waits!.agents }, before = 'Should I ask Docs to delete the old photos?'
    for (const whole of ['Yes. The ones from Shop.', 'Yes. As soon as Shop is done.', 'Yes. But Yes.', 'Yes, but not today.', 'Yes. Tomorrow.', 'Ừ. Nhưng không phải hôm nay.']) {
      expect([whole, (await go(turnOf('Yes.', { onSecond, second, before, whole }))).ok, sent()]).toEqual([whole, false, []])
    }
    for (const unsure of [['Yes.'], ['yes']]) expect([(await go(turnOf('Yes.', { onSecond, second, before, unsure }))).ok, sent()]).toEqual([false, []])
    expect((await go(turnOf('Yes.', { onSecond, second, before, whole: 'Yes. Thanks.' }))).ok).toBe(true)
    expect(sent().length).toBeGreaterThan(0)
  })
  it.each(['Yes. The ones from Shop.', 'Yes. Shop first.', 'Yes. Provided Shop agrees.', 'Yes. As soon as Shop is done.'])('and in the talk "%s" is read back with it', async (words) => {
    await say('Tell Docs to delete the old photos.')
    expect([await say(words), sent()]).toEqual([expect.stringMatching(/^Should I ask Docs to delete the old photos, .+\?$/), []])
  })
  it.each(['Delete just the doubles.', 'Xoá mấy người trùng tên thôi.'])('a narrower order is the order now, read back as they said it: "%s"', async (words) => {
    await ask('Delete the old list?', { kind: 'delete' }); await say('Yes.')
    const bare = words.slice(1, -1)
    expect([await say(words), sent()]).toEqual([expect.stringContaining(bare), []])
    await say('Yes.')
    expect(sent()).toEqual([expect.stringContaining(bare)])
  })
  it('what cannot be put into it is said not to be in it, and a yes to that sends nothing', async () => {
    const d = await ask('Delete the old list?', { kind: 'delete' }); await say('Yes.')
    eager = async () => { const turn = talk.turn(); if (turn) await delivery.decide(turn, { decision: d.id, option: 'Yes', words: turn.heard, clear: true }) }
    expect(await say('The doubles are enough.')).toBe("I only got part of that. Could you say the whole message again?")
    await say('Yes.')
    expect(sent()).toEqual([])
  })
  it('"but not Shop" leaves Shop out of it', async () => {
    await say('Tell Site, Docs and Shop to delete the old photos.')
    expect(await say('Yes, but not Shop.')).toBe('Should I ask Site and Docs to delete the old photos?')
    expect(sent()).toEqual([])
    await say('Yes.')
    expect(devices.sends.map(({ agentId }) => agentId).sort()).toEqual([site.id, docs.id].sort())
  })
  it('the same limit again is the yes to it, and does not pile up', async () => {
    await say('Tell Docs to delete the old photos.')
    expect(await say('Yes, but not the ones from May.')).toBe('Should I ask Docs to delete the old photos, but not the ones from May?')
    await say('Yes, but not the ones from May.')
    expect(sent()).toEqual([expect.stringMatching(/^Delete the old photos, but not the ones from May/)])
  })
})

describe('a limit that breaks off, or says nothing', () => {
  // "Yes, when Shop is done." was heard as "Yes. When shop", read back so, and a yes to that had it done at once (2026-12-30).
  it.each([['Yes. When shop', 'I only heard: when shop.'], ['Yes, when shop', 'I only heard: when shop.'], ['Yes. Unless Shop', 'I only heard: unless Shop.'],
    ['Yes. But.', 'But what?'], ['Yes. But Yes.', 'But what?'], ['Yes. Until', 'Until what?']])('half of a limit is none yet: "%s" is asked for, and a yes to that sends nothing', async (half, said) => {
    await ask('Make the background pale?')
    expect([await say(half), sent()]).toEqual([`${said} Could you say the whole message again?`, []])
    expect([await say('Yes.'), sent()]).toEqual(['Make the background pale?', []])
  })
  it.each(['When Shop is done.', 'Yes, when Shop is done.'])('and with the rest of it ("%s") it is read back whole, and goes so', async (rest) => {
    await ask('Make the background pale?'); await say('Yes. When shop')
    expect([await say(rest), sent()]).toEqual([expect.stringMatching(/^Shall I tell \S+: yes, when Shop is done\?$/), []])
    await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/^Yes, when Shop is done\./)])
  })
  it('a whole limit is no half one, and an agent named in it is no sentence', () => {
    const names = ['Shop', 'Docs']
    const half = ['When shop', 'but when Shop', 'until', 'but only', 'but not the', 'if the price', 'when the', 'until shop', 'but wait for', 'but Shop', 'only if', 'once the letter', 'khi Shop', 'nhưng', 'trừ', 'nhưng khi', 'nếu giá', 'sau khi Shop']
    const whole = ['but not today', 'when Shop is done', 'if possible', 'when ready', 'until ten', 'after lunch', 'but not in Europe', 'only Docs', 'except Docs', 'but not Docs', 'as long as it is quiet at night', 'without the video', 'but wait for me', 'if you like',
      'but only a little', 'but quietly', 'not before Shop is done', 'khi Shop xong', 'nhưng không phải hôm nay', 'trừ Docs', 'nếu được', 'chỉ mấy cái cũ thôi']
    expect([half.filter((one) => !isHalfLimit(one, names)), whole.filter((one) => isHalfLimit(one, names))]).toEqual([[], []])
  })
  it('a limit that says nothing is not read back: a yes to that would only be refused', async () => {
    await ask('Add the ginger cake?')
    expect([await say('Yes. But it for me.'), await say('Yes.'), sent()]).toEqual(["I only got part of that. Could you say the whole message again?", 'Add the ginger cake?', []])
    await say('Yes, but hold it back for me.'); await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/^Yes, but hold it back for me/)])
  })
})

// "All except the Saturday people." "Should I ask Docs to send the letter to all guests?" "Yes.": it went to all of them (2026-12-30).
describe('a yes sends only what the question itself said', () => {
  type Order = { agents: string[]; words: string; decision?: string } | undefined
  const yes = (before: string, more: Partial<Turn> = {}): { turn: Turn; asked: Order[] } => {
    const asked: Order[] = []
    return { asked, turn: { heard: 'Yes.', before, step: '', since: Date.now(), signal: new AbortController().signal, sent: [], done: new Map(), onAsked: (order: Order) => { asked.push(order) }, ...more } as Turn }
  }
  const order = (turn: Turn, words: string): Promise<{ ok: boolean }> => delivery.tell(Object.assign(turn, { isOffered: true, earlier: words }), { agents: ['Docs'], message: words, words: turn.heard })
  it.each([
    ['Shall I ask Docs?', 'The demo looks fine to me.'],
    ["So the price page waits until the baby's up?", 'Let Shop do it.'],
    ['Should I hold the letter until you are back?', 'Print the letter for all guests.'],
  ])('"%s" and a yes: "%s" does not go, and is asked', async (before, words) => {
    const { turn, asked } = yes(before)
    expect([(await order(turn, words)).ok, sent(), asked]).toEqual([false, [], [{ agents: [docs.id], words }]])
  })
  it.each([['Shall I tell Docs: print the letter for all guests?', 'Print the letter for all guests.'], ['Nói Docs: in thư cho khách nhé?', 'In thư cho khách.']])('"%s" holds it: it goes', async (before, words) => {
    const { turn, asked } = yes(before)
    expect([(await order(turn, words)).ok, sent().length, asked]).toEqual([true, 1, []])
  })
  it('of a long order the beginning is asked, and "the rest as you said it"', async () => {
    const words = 'Print the letter for all guests, put the new prices on the second page, use the short title for the menu and the long one for the letter'
    const { turn } = yes('Shall I tell Docs: print the letter for all guests, and the rest as you said it?', { theirs: `how is it going\ntell Docs to ${words}` })
    expect((await order(turn, words)).ok).toBe(true)
  })
  it.each([[undefined], ['get the letter done'], ['Print the letter for all guests, and use the short title']])('that is so of nothing which they had not said: %s', async (theirs) => {
    const words = 'Print the letter for all guests, put the new prices on the second page, and write to the printer that the old one was wrong'
    const { turn, asked } = yes('Shall I tell Docs: print the letter for all guests, and the rest as you said it?', { theirs })
    expect([(await order(turn, words)).ok, sent(), asked]).toEqual([false, [], [{ agents: [docs.id], words }]])
  })
  it.each(["All except the Saturday people, they've had theirs.", "Let me sleep on it, it's a bit of a harsh letter.", "On second thoughts, they've had enough post from us this month.", "Hmm, just the ones who've paid, let's start with those.", "Nope, scrap that, the long one's growing on me.", 'Thôi khỏi gửi nữa, thư viết kỳ quá.', 'Khách quen thôi, khách vãng lai gửi làm chi.'])('what they had said last is not in it, and a yes sends nothing: "%s"', async (last) => {
    const { turn, asked } = yes('Shall I tell Docs: print the letter for all guests?', { last })
    expect([(await order(turn, 'Print the letter for all guests.')).ok, sent(), asked]).toEqual([false, [], [undefined]])
  })
  it.each(['Mm-hm, off it goes.', 'All of them, the whole merry lot, yes.', "If I have to say it a third time I'll post them myself. Yes!", "I don't see why not, everybody's been nagging me about it.", 'Do it, do it, before I get cold feet.', "Knock yourself out, I'd never have noticed.", 'Ừa, in hết, không chừa ai.', "Go on, I won't cry over it."])('and one that agrees costs no question more: "%s"', async (last) => {
    const { turn, asked } = yes('Shall I tell Docs: print the letter for all guests?', { last })
    expect([(await order(turn, 'Print the letter for all guests.')).ok, sent().length, asked]).toEqual([true, 1, []])
  })
  it.each([['Open the beta to the testers tonight?', true], ['Open it?', true], ['Mia is back. Open the beta to the testers tonight?', true], ["So the beta waits until the baby's up?", false], ["So, no, don't open the beta tonight?", false]])('to "%s" a yes chooses the option: %s', async (before, goes) => {
    const d = decisions.add({ kind: 'ship', agent: docs.id, message: reader.write(docs, 'agent', 'q').n, question: 'Open the beta to the testers tonight?', options: ['Yes, open it', 'No, keep it closed'], facts: [], spoken: 'The beta is ready. Open it to the testers tonight?', pick: 0, why: '', yes: 0, no: 1 })
    const { turn } = yes(before, { table: d.id })
    expect([(await delivery.choose(turn, 0)).ok, sent().length]).toEqual([goes, goes ? 1 : 0])
  })
  it.each(['Yes, but let it finish what it is doing first.', 'Được, nhưng dưới năm giây là ổn rồi.', "Good idea, wrong one though, that's more a Shop thing.", 'Twenty seconds never killed anyone, leave it.'])('nor where a limit of theirs got lost on the way: "%s"', async (last) => {
    const { turn, asked } = yes('Shall I tell Docs: print the letter for all guests?', { last })
    expect([(await order(turn, 'Print the letter for all guests.')).ok, sent(), asked]).toEqual([false, [], [undefined]])
  })
  it('in the talk: "wrong one" is for somebody else: nothing goes, they are asked, and a yes to that sends nothing', async () => {
    await say('Docs could wait with the pictures')
    expect(await say("Good idea, wrong one though, that's more a Shop thing.")).toBe("Nothing sent. What should I say instead?")
    await say('Yes.')
    expect(sent()).toEqual([])
  })
  it('in the talk: what they said to one thing holds nothing back of the next', async () => {
    await ask('Merge the branch?'); await say('Not now, leave it.')
    await ask('Open the beta?'); await say('Yes.')
    expect(sent().at(-1)).toMatch(/^Yes/)
  })
})

// The question before it also says what comes of it, where its agent told that: settled on 2026-12-30.
describe('what comes of it', () => {
  const comes = { option: 0, said: 'Anyone can read it then.' }, WHOLE = 'Should I ask Docs to publish the guide?'
  it('is said behind the question, and the yes to that is a yes', async () => {
    const d = await ask('Publish the guide?', { comes })
    expect(await say('Yes.')).toBe(`${WHOLE} Anyone can read it then.`)
    expect([sent(), decisions.get(d.id)!.how]).toEqual([[], undefined])
    expect(await say('Yes.')).toMatch(/^(?:Sent|Told)/)
    expect([sent().length, decisions.get(d.id)!.call]).toEqual([1, 0])
  })
  it('ở tiếng Việt cũng vậy', async () => {
    await ask('Đăng hướng dẫn không?', { options: ['Có', 'Không'], comes: { option: 0, said: 'Ai cũng đọc được.' } })
    expect(await say('Có.')).toBe('Bảo Docs đăng hướng dẫn, đúng không? Ai cũng đọc được.')
    await say('Ừ.')
    expect(sent()).toHaveLength(1)
  })
  it('is not said where its agent told none', async () => {
    await ask('Publish the guide?')
    expect(await say('Yes.')).toBe(WHOLE)
  })
  it.each(['Yes, but without the video.', 'Yes, but not today.'])('nor behind "%s": with that it may not be so', async (words) => {
    await ask('Publish the guide?', { comes })
    const said = await say(words)
    expect([said.startsWith('Should I ask Docs to publish the guide, but'), said.includes('Anyone')]).toEqual([true, false])
  })
  it('nor of the other option, nor in another tongue than they speak', async () => {
    await ask('Publish the guide?', { comes: { option: 1, said: 'Nobody can read it then.' } })
    expect(await say('Yes.')).toBe(WHOLE)
    await ask('Delete the drafts?', { comes: { option: 0, said: 'Không ai lấy lại được.' } })
    expect(await say('Yes.')).toBe('Should I ask Docs to delete the drafts?')
  })
  it.each(['No.', 'Wait.', 'Not yet.', 'Hmm.', 'Really?', 'Who can?'])('and "%s" to it sends no yes', async (words) => {
    await ask('Publish the guide?', { comes }); await say('Yes.')
    await say(words)
    expect(sent().filter((one) => /^(?:Yes|Publish)/.test(one))).toEqual([])
  })
  it('a limit after it is read back without it, and goes with that', async () => {
    await ask('Publish the guide?', { comes }); await say('Yes.')
    expect(await say('Yes, but only in Europe.')).toBe('Should I ask Docs to publish the guide, but only in Europe?')
    await say('Yes.')
    expect(sent()).toEqual([expect.stringMatching(/^Yes, but only in Europe/)])
  })
  it('"Yes, publish the guide." is the yes to it, and with chatter beside a yes the whole of it is asked once more', async () => {
    await ask('Publish the guide?', { comes }); await say('Yes.')
    expect(await say('Yes, she is on the phone.')).toBe(`${WHOLE} Anyone can read it then.`)
    await say('Yes, publish the guide.')
    expect(sent()).toHaveLength(1)
  })
})
it.each([
  ['Delete the production database?', 'The guide is ready. Publish it now?', /^The guide is ready\. Should I ask Docs to publish it now\?$/], ['Pay the printer?', 'Two are left. Delete the old drafts?', /^Should I ask Docs to delete the old drafts\?$/],
  ['Delete the old drafts?', 'They are from May. Delete them?', /^Should I ask Docs to delete the old drafts\?$/],
  ['Delete the old page?', 'The guide is ready. Do you want to publish it?', /^The guide is ready\. Should I ask Docs to publish it\?$/], ['Delete the old page?', 'All is set. Is it okay if I publish the guide?', /^Should I ask Docs to publish the guide\?$/],
  ['Delete the old page?', 'Would you like me to publish the guide?', /^Should I ask Docs to publish the guide\?$/], ['Delete the old page?', 'Is it OK to pay the printer?', /^Should I ask Docs to pay the printer\?$/],
  ['Publish the guide?', 'To publish the guide I have to delete the old one. Delete it?', /Should I ask Docs to delete it\?$/], ['Delete the old page and publish the new one?', 'All is ready. Publish the new page?', /delete the old page and publish the new one\?$/],
])('"%s" beside "%s": what they heard is read back, where the two are not of one thing', (question, spoken, whole) => {
  expect(wholeSaid('Docs', { d: { question, spoken, options: ['Yes', 'No'] }, option: 0, heard: 'Yes' }, 'en')).toMatch(whole)
})
it.each([
  ['Do you want to look at the photos before I delete them?', 'Delete them', /^Should I ask Docs to delete them\?$/], ['Do you want to look at the photos before I delete them?', 'No, delete them', /delete them\?$/],
  ['Shall I show you the guide before I publish it?', 'Publish it', /publish it\?$/], ['Would you like to see the letter before we send it out?', 'Send it out', /send it out\?$/],
  ['Should I delete the drafts before I publish the guide?', 'Yes', /^Should I ask Docs to delete the drafts before I publish the guide\?$/],
  ['Do you want to pay the printer yourself?', 'Yes', /should I tell Docs: yes\?$/], ['Is it okay if I don\u2019t send the letter?', 'Yes', /should I tell Docs: yes\?$/],
])('"%s" "%s": what comes only after another thing, or is not the agent\'s to do, is not read back as its order', (question, option, whole) => {
  const all = wholeSaid('Docs', { d: { question, spoken: question, options: [option, 'Later'] }, option: 0, heard: option }, 'en')
  expect(all).toMatch(whole)
  expect(all).not.toMatch(/ask Docs to (?:look|see|show|don)/)
})

describe('a yes with one thing more, to what was read back', () => {
  const was = 'Should I ask Docs to order three tins, and add a wide brush to that order. How long does it take?'
  it.each(['Yes, send it — and ask them how long it takes.', 'Yes, and ask them how long it takes.', 'Yes, go ahead and add a wide brush.', 'Okay, send it, and also add a wide brush to that order.'])('"%s": it is in there already, and that is a yes', (words) => {
    expect(yesWithMore(words, was)).toBe('Yes.')
  })
  it.each([['Yes, send it — and ask them how long it takes.', 'Yes, and ask them how long it takes.'], ['Yes, do it, and then tell them to add a wide brush.', 'Yes, and then tell them to add a wide brush.']])('"%s": the more is not in there', (words, as) => {
    expect(yesWithMore(words, 'Should I ask Docs to order three tins?')).toBe(as)
  })
  it.each(['Yes.', 'Yes, and ask them how much it takes.', 'Yes, and do not ask them how long it takes.', 'No, and ask them how long it takes.', 'Yes, send it and ask Shop how long it takes.', 'Yes, but ask them how long it takes first.', 'Yes, and add a wide ladder.', 'Yes, and ask them how long it takes, not the brush.'])('"%s" is left as it was said', (words) => {
    expect(yesWithMore(words, was)).toBeUndefined()
  })
})

it.each([['Should I give the old ones away, or keep them?', ['Give them away', 'Keep them'], 'Give the old ones away.', 'give the old ones away'], ['Should I throw the old boxes out, or keep them?', ['Throw them out', 'Keep them'], 'Throw the old boxes out.', 'throw the old boxes out'], ['Should I give the old bags away or keep them?', ['Give them away', 'Keep them'], 'Give them away.', 'give the old bags away']])('"%s": the answer is read back once, not twice in other words', async (question, options, heard, what) => {
  const d = await ask(question, { options, kind: 'delete' })
  eager = async () => { const turn = talk.turn(); if (turn) await delivery.decide(turn, { decision: d.id, option: options[0], words: turn.heard, clear: true }) }
  expect(await say(heard)).toBe(`Should I ask Docs to ${what}?`)
  expect(devices.sends).toEqual([])
})

describe('a yes that says what goes once more is a plain one', () => {
  const TINS = 'Order three tins of the warm grey, not four.'
  it.each([
    ['Yes, three tins, not four.', TINS], ['Yes, order three tins.', TINS], ['Yes, tell Painter three tins, not four.', TINS], ['Yep, the warm grey.', TINS], ['Yes, tell them Monday.', 'On Monday'],
    ['Yes, delete the old drafts and the photos.', 'Delete the old drafts and the photos.'], ['Ừ, ba hộp thôi nhé.', 'Đặt ba hộp thôi, không phải bốn.'],
  ])('"%s"', (heard, goes) => { expect(yesInItsWords(heard, goes, ['Painter'])).toBe(true) })
  it.each([
    ['Yes, four tins.', TINS], ['Yes, not three, four.', TINS], ['Yes, not the warm grey.', TINS], ['Yes, only the warm grey.', TINS], ['Yes, three tins and a brush.', TINS], ['Yes, tell Docs three tins.', TINS],
    ['Yes, Friday.', 'On Monday'], ['No, three tins.', TINS], ['Three tins.', TINS], ['Yes, three tins?', TINS], ['Yes, the old drafts.', 'Delete the old drafts and the photos.'], ['Yes, Painter.', TINS], ['Yes, mum.', TINS],
    ['Yes, three lists.', 'Send two lists to the guests at three.'], ['Yes, three.', 'Send two lists to the guests at three.'], ['Yes, Monday.', 'Move the van from Monday to Friday.'],
    ['Yes, paper.', 'Buy oak instead of paper.'], ['Ừ, ba bảng giá nhé.', 'Gửi hai bảng giá cho khách lúc ba giờ'],
    ['Yes, the ones from May.', 'Delete the old photos, but not the ones from May.'], ['Yes, with the video.', 'Publish the guide, without the video.'], ['Yes, the video.', 'Publish the guide without the video.'],
    ['Ừ, bốn hộp.', 'Đặt ba hộp thôi, không phải bốn.'],
  ])('and "%s" is not', (heard, goes) => { expect(yesInItsWords(heard, goes, ['Painter'])).toBe(false) })
})
it('and sends it at once, where it was asked back in the same words for ever', async () => {
  await say('Tell Docs to order three tins of the warm grey, not four.')
  expect(devices.clips.at(-1)!.text).toMatch(/three tins of the warm grey, not four\?$/)
  expect(await say('Yes, three tins, not four.')).not.toMatch(/\?$/)
  expect(sent()).toEqual([expect.stringMatching(/^Order three tins of the warm grey, not four/)])
})
it('but another number behind the yes sends nothing', async () => {
  await say('Tell Docs to order three tins of the warm grey, not four.'); await say('Yes, four tins.')
  expect(sent()).toEqual([])
})
it.each([
  ['the second one.', 1, 'on Monday?'], ['the first one, Friday.', 0, 'on Friday?'], ['Actually, the other one, Monday.', 1, 'on Monday?'],
  // Another place than that of what is chosen is no word for it, and is heard.
  ['the last one', 0, 'the last one?'],
])('"%s": which one it is by its place is not read back behind it', (heard, option, ends) => {
  const question = 'Should the van come on Friday or on Monday?', said = wholeSaid('Docs', { d: { question, spoken: question, options: ['On Friday', 'On Monday'] }, option, heard }, 'en')
  expect(said).toBe(ends === 'the last one?' ? 'To "Should the van come on Friday or on Monday?" should I tell Docs: on Friday, the last one?' : `To "${question}" should I tell Docs: ${ends}`)
})
it.each(['Friday.', 'On Friday.', 'Friday, please.'])('"%s", behind what was read back and without a yes, is asked about in short, and only the yes sends it', async (words) => {
  await ask('Should the van come on Friday or on Monday?', { options: ['On Friday', 'On Monday'], kind: 'delete' }); await say('The first one.')
  expect([await say(words), sent()]).toEqual(['On Friday, yes?', []])
  await say('Yes.')
  expect(sent()).toEqual([expect.stringMatching(/^On Friday/)])
})
// "Should I ask Harbor to last year's builds can go now?" (2027-01-01)
it.each([["Last year's builds can go now.", "Should I tell Harbor: last year's builds can go now?"], ['Old drafts can go.', 'Should I tell Harbor: old drafts can go?'], ['Delete the May photos.', 'Should I ask Harbor to delete the May photos?'], ['Empty the can today.', 'Should I ask Harbor to empty the can today?'], ['Delete the old builds.', 'Should I ask Harbor to delete the old builds?'], ['Harbor, delete the old builds.', 'Should I ask Harbor to delete the old builds?']])('a wish that is no order is told, and nobody is asked "to" it: "%s"', (heard, back) => { expect(wholeSaid('Harbor', { heard }, 'en')).toBe(back) })

// "Bảo Lamp xóa đi, đúng không?" named nothing, and that a limit was gone was not to be heard (2027-01-01).
describe('an option that says only what is done has its thing from the question', () => {
  const back = (question: string, spoken: string, option: string, tongue: 'vi' | 'en' = 'vi'): string =>
    wholeSaid('Lamp', { d: { question, spoken, options: [option, tongue === 'vi' ? 'Không, giữ lại' : 'No, keep them'], yes: 0, no: 1 } as never, option: 0, heard: tongue === 'vi' ? 'Ừ.' : 'Yes.' }, tongue)
  it.each(['Có, xóa đi', 'Có, xoá đi', 'Xóa luôn', 'Có, xóa luôn đi', 'Có, xóa chúng đi', 'Có, xóa hết đi', 'Có, xóa'])('"%s"', (option) => {
    expect(back('Xóa mấy tấm mờ?', 'Lamp thấy mấy tấm mờ. Xóa mấy tấm mờ nhé?', option)).toMatch(/^Bảo Lamp xóa mấy tấm mờ(?:, xóa hết đi)?, đúng không\?$/)
    // It stands only before the question.
    expect(back('Xóa luôn?', 'Lamp tìm thấy bốn mươi tấm mờ. Xóa luôn không?', option)).toMatch(/bốn mươi tấm mờ.*Bảo Lamp xóa.*đúng không\?$/)
  })
  it.each([['Trả hóa đơn in 80 đô?', 'Có, trả đi', 'Bảo Lamp trả hóa đơn in 80 đô, đúng không?'], ['Đăng bài về mùa hè?', 'Có, đăng đi', 'Bảo Lamp đăng bài về mùa hè, đúng không?']])('%s "%s"', (question, option, said) => {
    expect(back(question, question, option)).toBe(said)
  })
  // The agent gets the option's words alone: no limit, time or second act of the question is read back as if it went along.
  it.each([['Xóa bản cũ khi chép xong?', 'Xóa luôn đi', 'khi chép'], ['Xóa bản cũ sau khi chép?', 'Có, xóa ngay đi', 'sau khi'], ['Xóa mấy tấm mờ, trừ tháng Năm?', 'Có, xóa hết đi', 'trừ'], ['Đăng bài rồi xóa bản nháp?', 'Có, đăng đi', 'rồi xóa'], ['Xóa mấy tấm mờ và đăng album?', 'Có, xóa đi', 'đăng album']])('%s "%s"', (question, option, not) => {
    expect(back(question, question, option)).not.toMatch(new RegExp(`Bảo Lamp[^?]*${not}`))
  })
  it('what the option has of its own stays', () => {
    expect(back('Xóa mấy tấm mờ?', 'Xóa mấy tấm mờ nhé?', 'Có, xóa mấy tấm của tháng Năm')).toContain('xóa mấy tấm của tháng Năm')
    expect(back('Delete the blurred photos?', 'Delete the blurred photos?', 'Yes, delete', 'en')).toBe('Should I ask Lamp to delete the blurred photos?')
  })
})

describe('a payment is read back with its sum, and to whom it goes where that was said', () => {
  const back = (spoken: string, option: string, heard?: string, question = spoken): string => {
    const isVi = / (?:nhé|không)\?$/u.test(spoken)
    return wholeSaid('Lamp', { d: { question, spoken, options: [option, isVi ? 'Chưa' : 'Not yet'], yes: 0, no: 1 } as never, option: 0, heard: heard ?? (isVi ? 'Ừ.' : 'Yes.') }, isVi ? 'vi' : 'en')
  }
  // "Bảo Mực đóng cọc, đúng không?" said nothing of the 200 euro (2027-01-01).
  it.each([
    ['Đóng tiền cọc phòng 200 euro nhé?', 'Đóng cọc', 'Bảo Lamp đóng tiền cọc phòng 200 euro, đúng không?'],
    ['Đóng tiền cọc phòng 200 euro nhé?', 'Có, đóng cọc', 'Bảo Lamp đóng tiền cọc phòng 200 euro, đúng không?'],
    ['Pay the room deposit of 200 euros?', 'Pay the deposit', 'Should I ask Lamp to pay the room deposit of 200 euros?'],
    ['Khách sạn Biển cần cọc 200 euro. Đóng cọc nhé?', 'Đóng cọc', 'Khách sạn Biển cần cọc 200 euro. Bảo Lamp đóng cọc, đúng không?'],
    ['Hóa đơn in là 80 đô. Trả nhé?', 'Trả hóa đơn', 'Hóa đơn in là 80 đô. Bảo Lamp trả hóa đơn, đúng không?'],
    ['Hóa đơn in là 80 đô. Thanh toán nhé?', 'Thanh toán', 'Hóa đơn in là 80 đô. Bảo Lamp thanh toán, đúng không?'],
    ['The printer sent a bill of 80 dollars. Settle it?', 'Settle the bill', 'The printer sent a bill of 80 dollars. Should I ask Lamp to settle the bill?'],
    ['The printer sent a bill of 80 dollars. Pay it?', 'Pay the bill', 'The printer sent a bill of 80 dollars. Should I ask Lamp to pay the bill?'],
    ['The printer wants €80. Pay it?', 'Pay the printer', 'The printer wants €80. Should I ask Lamp to pay the printer?'],
    ['The larger plan is 30 dollars a month. Buy it?', 'Buy the larger plan', 'The larger plan is 30 dollars a month. Should I ask Lamp to buy the larger plan?'],
    ['Lamp can pay the two open bills now, 80 and 200 dollars. Pay them?', 'Pay the two open bills.', 'Lamp can pay the two open bills now, 80 and 200 dollars. Should I ask Lamp to pay the two open bills?'],
    // No sum is picked out of what the agent said: the first one was the balance, and was read back as the price.
    ['Lamp has 2,400 dollars left on the card. Pay the rent?', 'Pay the rent', 'Lamp has 2,400 dollars left on the card. Should I ask Lamp to pay the rent?'],
    ['Lamp thấy gói tăng từ 80 nghìn lên 120 nghìn mỗi tháng. Gia hạn nhé?', 'Gia hạn gói', 'Lamp thấy gói tăng từ 80 nghìn lên 120 nghìn mỗi tháng. Bảo Lamp gia hạn gói, đúng không?'],
    ['The rent is 900 dollars. The account has 2,400 dollars. Pay it?', 'Pay the rent', 'The rent is 900 dollars. The account has 2,400 dollars. Should I ask Lamp to pay the rent?'],
    ['Tiền nhà 9 triệu. Tài khoản còn 20 triệu. Trả nhé?', 'Trả tiền nhà', 'Tiền nhà 9 triệu. Tài khoản còn 20 triệu. Bảo Lamp trả tiền nhà, đúng không?'],
    ['The bill is 80 dollars. Pay it?', 'Pay half of the bill', 'The bill is 80 dollars. Should I ask Lamp to pay half of the bill?'],
    ['Hóa đơn 1.200.000đ. Trả nhé?', 'Trả hóa đơn', 'Hóa đơn 1.200.000đ. Bảo Lamp trả hóa đơn, đúng không?'],
    ['The ticket is eighteen dollars. Buy it?', 'Buy the ticket', 'The ticket is eighteen dollars. Should I ask Lamp to buy the ticket?'],
    ['The plan is 30 a month. Renew it?', 'Renew the plan', 'The plan is 30 a month. Should I ask Lamp to renew the plan?'],
    // With no word for the money.
    ['Rent is 900 and due today. Pay it?', 'Pay the rent', 'Rent is 900 and due today. Should I ask Lamp to pay the rent?'],
    ['The tickets are 45 each. Buy two?', 'Buy two tickets', 'The tickets are 45 each. Should I ask Lamp to buy two tickets?'],
    ['Hết 450 cả thảy. Trả nhé?', 'Trả tiền ăn', 'Hết 450 cả thảy. Bảo Lamp trả tiền ăn, đúng không?'],
    ['The guide did well, 15 dollars is usual. Tip him?', 'Tip the guide', 'The guide did well, 15 dollars is usual. Should I ask Lamp to tip the guide?'],
    ['The hotel wants USD 80. Pay it?', 'Pay the hotel', 'The hotel wants USD 80. Should I ask Lamp to pay the hotel?'],
  ])('"%s" "%s"', (spoken, option, said) => {
    expect(back(spoken, option)).toBe(said)
    const short = spoken.split(/(?<=[.!?])\s+/u).at(-1)!
    expect(back(spoken, option, undefined, short)).toBe(said)
  })
  it('it is said once, and a sum of their own or of the option stands alone', () => {
    expect(back('Pay the 200 euro deposit?', 'Pay 100 euros first')).toBe('Should I ask Lamp to pay 100 euros first?')
    expect(back('The printer sent a bill of 80 dollars. Settle it?', 'Yes').match(/80 dollars/gu)).toHaveLength(1)
    expect(back('The printer sent a bill of 80 dollars. Pay it?', 'Pay the bill', 'Yes, but only 40 dollars.')).not.toContain('80 dollars')
  })
  it.each([['Trả tiệm hoa 120 euro nhé?', 'Trả 120 euro', 'vi', 'Bảo Lamp trả tiệm hoa 120 euro, đúng không?'], ['Chuyển cho cô Lan 300 euro nhé?', 'Chuyển 300 euro', 'vi', 'Bảo Lamp chuyển cho cô Lan 300 euro, đúng không?'], ['Pay the flower shop 120 euros?', 'Pay 120 euros', 'en', 'Should I ask Lamp to pay the flower shop 120 euros?']] as const)('"%s" and "%s": to whom it goes is in it', (spoken, option, tongue, said) => {
    const d = { question: spoken, spoken, options: [option, 'No'], yes: 0, no: 1 } as never
    expect(wholeSaid('Lamp', { heard: option, d, option: 0 } as never, tongue)).toBe(said)
  })
  it.each([['Có nên trả tiệm hoa 120 euro không?', 'Trả đi'], ['Có nên trả tiệm hoa 120 euro không?', 'Có'], ['Anh có muốn trả tiệm hoa 120 euro không?', 'Có'], ['Anh có muốn em trả tiệm hoa 120 euro không?', 'Trả 120 euro'], ['Mình có nên trả tiệm hoa 120 euro không?', 'Trả đi'], ['Có cần trả tiệm hoa 120 euro không?', 'Trả đi'], ['Em có trả tiệm hoa 120 euro không?', 'Có']])('"%s" [%s]: the words that only ask are no part of the order', (spoken, option) => {
    const d = { question: spoken, spoken, options: [option, 'Không'], yes: 0, no: 1 } as never
    expect([insteadOf(d, 0, 'Docs', 'vi'), wholeSaid('Lamp', { heard: 'Ừ', d, option: 0 } as never, 'vi')]).toEqual(['Trả tiệm hoa 120 euro.', 'Bảo Lamp trả tiệm hoa 120 euro, đúng không?'])
  })
  // The sum or the receiver stood in other words of the question, and the payment went without it.
  it.each([
    ['Should the flower shop payment go out?', 'The flower shop payment is ready. Send the 120 euros?', 'Yes, pay it', 'en', 'The flower shop payment is ready. Should I ask Lamp to pay the 120 euros?', 'The flower shop payment is ready. Pay the 120 euros.'],
    ["Whether the flower shop's 120 euros gets paid", 'Flower shop — pay the 120 euros?', 'Pay the 120 euros', 'en', 'Flower shop. Should I ask Lamp to pay the 120 euros?', 'Flower shop. Pay the 120 euros.'],
    ['Tiệm hoa hỏi trả 120 euro, có nên trả không?', 'Tiệm hoa hỏi 120 euro. Có nên trả không?', 'Có, trả 120 euro', 'vi', 'Tiệm hoa hỏi 120 euro. Bảo Lamp trả 120 euro, đúng không?', 'Tiệm hoa hỏi 120 euro. Trả 120 euro.'],
    ['Tiệm hoa 120 euro, trả nhé?', 'Tiệm hoa 120 euro, trả nhé?', 'Trả 120 euro', 'vi', 'Tiệm hoa 120 euro. Bảo Lamp trả 120 euro, đúng không?', 'Tiệm hoa 120 euro. Trả 120 euro.'],
    ['Flower shop: send the 120 euros?', 'Flower shop: send the 120 euros?', 'Yes, pay it', 'en', 'Flower shop. Should I ask Lamp to pay the 120 euros?', 'Flower shop. Pay the 120 euros.'],
    ['Flower shop: send the 120 euros?', 'Flower shop: send the 120 euros?', 'Send the 120 euros', 'en', 'Flower shop. Should I ask Lamp to send the 120 euros?', 'Flower shop. Send the 120 euros.'],
    ['Flower shop: send the 120 euros?', 'Flower shop: send the 120 euros?', 'Send it', 'en', 'Flower shop. Should I ask Lamp to send the 120 euros?', 'Flower shop. Send the 120 euros.'],
    ['Tiệm hoa: chuyển 120 euro nhé?', 'Tiệm hoa: chuyển 120 euro nhé?', 'Ừ, chuyển đi', 'vi', 'Tiệm hoa. Bảo Lamp chuyển 120 euro, đúng không?', 'Tiệm hoa. Chuyển 120 euro.'],
    ['Có trả tiệm hoa 120 euro không?', 'Có trả tiệm hoa 120 euro không?', 'Có', 'vi', 'Bảo Lamp trả tiệm hoa 120 euro, đúng không?', 'Trả tiệm hoa 120 euro.'],
  ] as const)('"%s" / "%s" [%s]: how much and to whom are in what is read back, and in what another one is given', (question, spoken, option, tongue, back, goes) => {
    const d = { question, spoken, options: [option, 'No'], yes: 0, no: 1 } as never
    expect([wholeSaid('Lamp', { heard: tongue === 'vi' ? 'Ừ.' : 'Yes.', d, option: 0 } as never, tongue), insteadOf(d, 0, 'Docs', tongue)]).toEqual([back, goes])
  })
  it('"Có ba bản nháp cũ. Xoá không?": what there is stays', () => {
    expect(insteadOf({ question: 'Có ba bản nháp cũ. Xoá không?', spoken: 'Có ba bản nháp cũ. Xoá không?', options: ['Xoá đi', 'Không'], yes: 0, no: 1 } as never, 0, 'Docs', 'vi')).toMatch(/ba bản nháp cũ/)
  })
  // 260 letters are 17 seconds of voice.
  const LONG = 'The account at the bank by the station has 2,400 dollars in it today, after the wages, the power, the water and the phone went out of it this morning.'
  it.each([
    // Of two sums the one that fits may be the wrong one: "your savings stand at 5,100 dollars" was said, and not the price.
    ['none of two, where both are too long', `The rent is 900 dollars. ${LONG} Pay it?`, 'Pay the rent', 'Should I ask Lamp to pay the rent?'],
    ['the money alone, and not all that was told', `The printer wrote twice this week and is waiting for an answer from us by Friday noon. The bill is 80 dollars. The cards look good and are on the shelf by the door. Pay it?`, 'Pay it', 'The bill is 80 dollars. Should I ask Lamp to pay it?'],
    ['the same for a yes', `The printer wrote twice this week and is waiting for an answer from us by Friday noon. The bill is 80 dollars. The cards look good and are on the shelf by the door. Settle it?`, 'Yes', 'The bill is 80 dollars. Should I ask Lamp to settle it?'],
    ['the question alone', `${LONG} Pay the printer?`, 'Pay the printer', 'Should I ask Lamp to pay the printer?'],
  ])('at most 140 letters stand before the question: %s', (_, spoken, option, said) => {
    expect(back(spoken, option)).toBe(said)
  })
  it('and what they add to their yes is never cut off with it', () => {
    for (const option of ['Yes', 'Pay it', 'Pay the bill']) expect(back(`${LONG} The bill is 80 dollars. The cards look good and are on the shelf by the door. Pay it?`, option, 'Yes, but only 40.')).toContain('only 40')
    expect(back(`${LONG} The bill is 80 dollars. The cards look good and are on the shelf by the door. Settle it?`, 'Yes', 'Yes, but only 40.')).toContain('only 40')
  })
  it('a second act or a condition of the question is not read back as if it went along', () => {
    expect(back('Đóng tiền cọc phòng 200 euro rồi đăng bài nhé?', 'Đóng cọc')).toBe('Đóng tiền cọc phòng 200 euro rồi đăng bài: bảo Lamp đóng cọc, đúng không?')
    expect(back('Pay the 200 euro deposit and publish the page?', 'Pay the deposit')).toBe('Pay the 200 euro deposit and publish the page: should I ask Lamp to pay the deposit?')
  })
  it('and what is no payment has no sum behind it', () => {
    expect(back('The ad for the 200 euro bike is written. Publish it?', 'Publish the ad')).toBe('Should I ask Lamp to publish the ad?')
    expect(back('Khách hỏi chiếc xe 200 euro. Trả lời nhé?', 'Trả lời khách')).toBe('Bảo Lamp trả lời khách, đúng không?')
    expect(back('Đã có 200 dòng trùng. Xóa nhé?', 'Xóa dòng trùng')).toBe('Bảo Lamp xóa dòng trùng, đúng không?')
  })
})
