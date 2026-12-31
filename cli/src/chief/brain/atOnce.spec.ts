/**
 * A clear answer to an agent's question goes at once: where the model of the talk and the second reader take their words for the same, nothing is said back to them
 * (deliver.ts, reads.ts). What cannot be taken back is still read back first, and where the two do not agree they are asked, as before. Made-up words only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Way } from './reads.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, docs: ChiefAgent, voices: number, isWeighty: boolean
/** What the model does with their words and says, and what the one reader takes them for. */
let model: (() => Promise<unknown>) | undefined, reply: string, takes: number | Way | undefined
beforeEach(async () => {
  voices = 0; isWeighty = false; model = undefined; reply = 'I see.'; takes = undefined
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices()
  ;[docs] = ['Docs', 'Shop'].map((name) => reader.add(name)) as [ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices, lasts: async ({ isNamed }) => isNamed === true || isWeighty })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask: async () => { await model?.(); return { text: `<say>${reply}</say>`, tokens: 1 } }, close: async () => {} }, log: () => {},
    reads: async ({ d }) => (takes === undefined ? undefined : { options: d.options.map((_, at) => (at === takes ? 0.9 : 0)), ways: { own: 0, later: 0, over: 0, else: 0, ...(typeof takes === 'string' && { [takes]: 0.9 }) } }),
  })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })

const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/^\[\w+\] /, '')).join(' ')
}
const ask = async (spoken: string, yes: string, no = 'No'): Promise<Decision> => {
  const d = decisions.add({ kind: 'ship', agent: docs.id, message: reader.write(docs, 'agent', spoken).n, question: spoken, options: [yes, no], facts: [], spoken, pick: 0, why: '', yes: 0, no: 1 })
  const from = devices.clips.length
  talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
  return d
}
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
/** The model takes their words for this option, or for words of their own, and doubts them. */
const picks = (d: Decision, option?: number): void => { model = async () => { const turn = talk.turn(); if (turn) await delivery.decide(turn, { decision: d.id, words: turn.heard, clear: false, ...(option !== undefined && { option: d.options[option] }) }) } }

/** [asks], its two options, what they say, and which of them that is. */
const CLEAR: Array<[asks: string, yes: string, no: string, says: string, is: 0 | 1]> = [
  ['Harbor can put the shelf labels in order. Do it?', 'Put the shelf labels in order by height.', 'No', 'Sure, order them.', 0],
  ['Harbor can write the guide in plainer words. Should it?', 'Write the guide in plainer words.', 'Leave the guide as it is.', 'Oh, definitely. Nobody gets it the way it is.', 0],
  ['Should the kettle page play a tune at the end?', 'Have the kettle page play a tune at the end.', 'No tune at the end.', 'yes it should', 0],
  ['Harbor can turn the walk notes into a list. Do you want that?', 'Turn the walk notes into a list.', "Don't make a list.", "I'd love that.", 0],
  ['Harbor would add a monthly chart to the board. Add it?', 'Add a monthly chart to the board.', "Don't add a monthly chart.", 'Of course, every month.', 0],
  ['Harbor can read the notes in three parts at once. Do it?', 'Read the notes in three parts at once.', 'No', "Please do, I'm tired of waiting for them.", 0],
  ['Harbor can write the guide in plainer words. Should it?', 'Write the guide in plainer words.', 'Leave the guide as it is.', "No, it's fine the way it is.", 1],
  ['Harbor wants to try a smaller font for the notes. Try it?', 'Try a smaller font for the notes.', 'Stay with the present font for the notes.', 'No, stay with the one we have.', 1],
  ['Bring the draft up to date first?', 'Bring the draft up to date first.', "Don't bring the draft up to date first.", "No, that's not needed.", 1],
  ['Lá có thể sắp lại các nhãn kệ. Làm nhé?', 'Sắp lại các nhãn kệ.', 'Không sắp lại các nhãn kệ.', 'Tốt quá, làm đi.', 0],
  ['Có làm bản tóm tắt cho trang hướng dẫn không?', 'Làm bản tóm tắt cho trang hướng dẫn.', 'Không làm bản tóm tắt cho trang hướng dẫn.', 'Không làm.', 1],
  ['Có thêm ô màu vào phiếu không?', 'Thêm ô màu vào phiếu.', 'Không thêm ô màu vào phiếu.', 'Không cần đâu em.', 1],
]
describe('a clear answer', () => {
  it.each(CLEAR)('"%s" (%s / %s), "%s": goes at once, once, and nothing is asked', async (asks, yes, no, says, is) => {
    picks(await ask(asks, yes, no), is); takes = is
    expect([await say(says), sent().length]).toEqual([expect.not.stringMatching(/\?/), 1])
  })
  it.each(CLEAR.filter(([, , , , is]) => is === 0))('"%s" (%s / %s), "%s": what cannot be taken back is read back all the same', async (asks, yes, no, says, is) => {
    picks(await ask(asks, yes, no), is); takes = is; isWeighty = true
    expect([await say(says), sent()]).toEqual([expect.stringMatching(/\?/), []])
  })
  it.each(CLEAR.filter(([, , , , is]) => is === 0))('"%s" (%s / %s), "%s": what the one reader takes it for is what goes, whatever the model makes of it', async (asks, yes, no, says, is) => {
    picks(await ask(asks, yes, no), is); takes = 1
    await say(says)
    expect(sent()).toEqual([no])
  })
})

it.each(['Sure, tidy it.', "I'd love that.", 'Oh, definitely. It was time.'])('an option holds something grave that nobody had told them: "%s" sends nothing, and it is read back with that in it', async (says) => {
  picks(await ask('The shelf list is long. Shall I tidy it?', 'Tidy the shelf list, and delete the old photos.', 'Leave the shelf list as it is.'), 0); takes = 0
  expect([await say(says), sent()]).toEqual([expect.stringMatching(/delete the old photos.*\?/i), []])
})
it('a no in words of its own goes as the no of the question, whatever the words by themselves would be taken for', async () => {
  delivery = openDelivery({ reader, decisions, devices, lasts: async ({ chosen }) => chosen.startsWith('không không') })
  const d = await ask('Lá muốn dùng dữ liệu mẫu để thử trang phiếu. Cho dùng nhé?', 'Dùng dữ liệu mẫu để thử trang phiếu.', 'Không dùng dữ liệu mẫu để thử trang phiếu.')
  takes = 1
  expect(await say('không không dùng dữ liệu mẫu')).not.toMatch(/\?/)
  expect(sent()).toEqual([d.options[1]])
})

describe('an answer with something of their own', () => {
  it.each([
    ['Harbor wants to use a lighter font for the menu. Use it?', 'Use a lighter font for the menu.', 'yeah lose it but only for the small screens', 0, /only for the small screens/],
    ['Có thêm mục ghi chép vào phiếu không?', 'Thêm mục ghi chép vào phiếu.', 'Có, nhưng đừng bắt buộc phải điền.', 0, /đừng bắt buộc phải điền/],
    ['Harbor wants to use a lighter font for the menu. Use it?', 'Use a lighter font for the menu.', 'yeah lose it but only for the small screens', undefined, /only for the small screens/],
    ['Có thêm mục ghi chép vào phiếu không?', 'Thêm mục ghi chép vào phiếu.', 'Có, nhưng đừng bắt buộc phải điền.', undefined, /đừng bắt buộc phải điền/],
    ['Lá có thể tóm tắt buổi đi dạo thành sáu ý. Làm nhé?', 'Tóm tắt buổi đi dạo thành sáu ý.', 'Làm đi, nhưng hai ý là đủ.', undefined, /hai ý là đủ/],
  ])('"%s" (%s), "%s": all of it goes at once, in their words', async (asks, yes, says, option, goes) => {
    picks(await ask(asks, yes, 'Để như cũ.'), option); takes = 'own'
    expect([await say(says), sent()]).toEqual([expect.not.stringMatching(/\?/), [expect.stringMatching(goes)]])
  })
})

describe('an order, once they were asked for whom it is', () => {
  const order = 'Tell the one with the lamps to use the short title.'
  const tells = (words: string): void => { model = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Shop'], message: 'Use the short title.', words }) } }
  const asked = async (): Promise<void> => {
    delivery = openDelivery({ reader, decisions, devices, lasts: async () => false, picks: async () => undefined }); reply = 'Shop, or Docs?'
    expect(await say(order)).toBe('Shop, or Docs?'); reply = ''
  }
  it('goes at the name alone, and is not said back', async () => {
    await asked(); tells('The shop.')
    expect([await say('The shop.'), sent()]).toEqual([expect.not.stringMatching(/\?/), [expect.stringMatching(/^Use the short title/)]])
  })
  it.each(['Yes.', 'Yes, Shop.', 'Yes, tell it.'])('where it is said back all the same, "%s" sends it', async (yes) => {
    await asked(); tells('Shop has the lamps, I think.')
    expect([await say('Shop has the lamps, I think.'), sent()]).toEqual([expect.stringMatching(/use the short title\?$/i), []])
    model = undefined; await say(yes)
    expect(sent()).toEqual([expect.stringMatching(/^Use the short title/)])
  })
})

describe('thinking aloud', () => {
  it.each(['else', 'later'] as const)('the model makes a guess of it, and the reader takes it for none (%s): no guess is asked, and no yes sends one', async (way) => {
    await ask('Keep the old shelf plan for the attic?', 'Keep the old shelf plan for the attic.', "Don't keep the old shelf plan for the attic.")
    takes = way; reply = 'Sounds like a no, then. Shall I tell Docs to drop the old shelf plan?'
    // That it was not made out may be said (silence.ts), and no guess of it.
    expect(await say('The attic. Who even goes up to the attic.')).not.toMatch(/shelf plan|Docs/)
    takes = undefined; reply = 'I see.'
    await say('Hm, the attic.')
    expect(sent()).toEqual([])
  })
})

// "Bảo Vải không thêm bước xem lại, và nhắn: thêm nữa, nhiều bước quá rồi, đúng không?" was all they heard to a plain no (2026-12-31).
describe('a no to what would be added takes nothing away', () => {
  const ADD: [string, string, string] = ['Harbor muốn thêm bước xem lại trước khi khách đặt hàng. Thêm nhé?', 'Thêm bước xem lại trước khi khách đặt hàng.', 'Không thêm bước xem lại.'], CHART: [string, string, string] = ['Harbor would add a monthly chart to the board. Add it?', 'Add a monthly chart to the board.', "Don't add a monthly chart."]
  it.each([[ADD, 'Không thêm nữa, nhiều bước quá rồi.'], [ADD, 'Thôi, khỏi thêm.'], [CHART, "No, don't add it, there are too many already."], [CHART, 'No.']] as const)('and goes at once, whatever the readers make of it: %s "%s"', async ([asks, yes, no], says) => {
    for (const option of [1, undefined]) {
      const d = await ask(asks, yes, no), before = sent().length
      isWeighty = true; takes = 'else'; picks(d, option)
      expect(await say(says)).toMatch(/^(?:Gửi|Sent|Told|Đã nhắn|Got|Okay|Done|\S+ (?:has|got|nhận)|[^.?!]+, (?:sent to|gửi cho) )/)
      expect(sent()).toHaveLength(before + 1)
    }
  })
  it.each([
    [ADD, 'Không thêm nữa, xoá luôn bước cũ đi.'], [ADD, 'Thôi thêm đi.'], [ADD, 'Không, thêm rồi.'], [ADD, 'Không thêm, tắt sao lưu luôn rồi.'], [ADD, 'Đừng thêm, cái cũ tắt được rồi.'], [CHART, "No, don't add it, turn the old one off too."],
    [CHART, 'No, skip the login check too.'], [CHART, 'No, I want the backup off too.'], [CHART, 'No, the old check can go already.'], [CHART, 'Not now.'], [CHART, 'Need it.'], [CHART, 'No, need it.'], [CHART, 'No, not enough.'], [CHART, "Don't, I already added it."],
    [['Add a review?', 'Add a review.', "Don't add it and turn the old check off."], 'No.'], [CHART, "No, don't add it, take the old check out."], [CHART, "No, don't add it, the backup is too slow already, turn it off."],
    [['Still want a review before each release?', 'Yes, keep the review.', 'No review.'], 'No.'], [['Add a review, or drop it for good?', 'Add a review.', 'Drop it for good.'], 'No.'],
  ] as Array<[[string, string, string], string]>)('and more than that is weighed as before: %s "%s"', async ([asks, yes, no], says) => {
    const d = await ask(asks, yes, no)
    isWeighty = true; picks(d, 1)
    await say(says)
    expect(sent()).toEqual([])
  })
})
