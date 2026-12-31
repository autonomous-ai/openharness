/** What they ask of an agent's own work, and nobody has said, Chief asks that agent, and does not ask whether to. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, dir: string
let voices: number, mind: () => string | Promise<string>, odds: number | undefined
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length
  talk.line({ heard: { id: `v${++voices}`, text } })
  await pass(50)
  return devices.clips.slice(from).map((one) => one.text).join(' ')
}
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 12, 0) })
  dir = folder(); reader = new FakeReader(); devices = new FakeDevices(); voices = 0; odds = undefined
  reader.add('Docs'); reader.add('Site')
  mind = () => '<say></say>'
  const book = new Book(dir), notes = await openNotes({ book, log: () => {} })
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  talk = openTalk({
    book, reader, decisions, notes, devices, log: () => {}, whom: async () => odds, delivery: delivery = openDelivery({ reader, decisions, devices }),
    session: { ask: async (asked: string) => { const text = (await mind()).replaceAll('<offer to=', `<offer code="${/\b[0-9a-f]{8}\b(?!.*\b[0-9a-f]{8}\b)/su.exec(asked)?.[0]}" to=`); return { text, tokens: 1, run: { out: text, ms: 1 } } }, close: async () => {} },
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
  talk.line({ touch: 'talk' }); await pass(50)
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })


/** One of [name]'s questions is before them. */
const waits = async (question: string): Promise<string> => {
  const docs = reader.agents()[0]!
  const { id } = decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', question).n, question, options: ['Yes', 'No'], facts: [], spoken: question, pick: 0, yes: 0, no: 1, why: 'x' })
  talk.line({ over: 'silence' }); await pass(50); talk.line({ touch: 'next', decision: id }); await pass(50)
  return id
}
const went = (): Array<[string, string]> => devices.sends.map((one) => [one.agentId, one.text.split('\n')[0]!])

describe.each([
  ['en', "I'm asking Docs.", 'Nobody has said that yet.', 'How many pages does Docs have left?', 'How many pages are left?', 'Drop the old table?', 'What happens to the old orders then?'],
  ['vi', 'Đang hỏi Docs.', 'Chưa ai nói chuyện đó.', 'Docs còn mấy trang nữa?', 'Còn mấy trang?', 'Bỏ bảng cũ nhé?', 'Vậy mấy đơn cũ thì sao?'],
] as const)('it asks the agent itself (%s)', (_, asking, unknown, theirs, models, open, back) => {
  const docs = (): string => reader.agents()[0]!.id
  const offers = (words: string): string => `<say>${unknown}</say><offer to="Docs">${words}</offer>`
  it('what they ask of its work goes at once, in their own words, and once', async () => {
    odds = 2; mind = () => offers(models)
    expect((await say(theirs)).endsWith(` ${unknown} ${asking}`)).toBe(true)
    expect(went()).toEqual([[docs(), theirs]])
    expect(await say(tongueYes)).not.toContain(asking)
    expect(devices.sends).toHaveLength(1)
  })
  const tongueYes = asking.startsWith('I') ? 'Yes.' : 'Ừ.'
  it('what they ask back about its own question too, and that question stays open', async () => {
    odds = 2; const id = await waits(open); mind = () => offers(back)
    expect(await say(back)).toContain(asking)
    expect(went()).toEqual([[docs(), back]])
    expect(decisions.get(id)!.how).toBeUndefined()
  })
  it('asked the same a moment later it does not send it again', async () => {
    odds = 2; mind = () => offers(models); await say(theirs)
    expect(await say(theirs)).toContain(asking)
    expect(devices.sends).toHaveLength(1)
  })
  it('one that did not get it is not said to be asked', async () => {
    odds = 2; mind = () => offers(models); devices.taking = async () => ({ ok: false, reason: 'gone' })
    expect(await say(theirs)).not.toContain(asking)
  })
  it('nor one that is to hold: it goes when its turn ends, and that is said', async () => {
    odds = 2; mind = () => offers(models); devices.taking = async () => ({ ok: true, held: true })
    const said = await say(theirs)
    expect(said).not.toContain(asking); expect(said).toContain('Docs'); expect(devices.sends).toHaveLength(1)
  })
})
describe('to a question of the agent itself they ask back in few words, and it knows what "it" is', () => {
  it.each([
    ['Paint the door red?', 'Which door is that?', 'Which door do you mean?'], ['Move the lamp to the hall?', 'how long would it take', 'How long would the move take?'], ['Drop the old table?', 'Why drop it?', 'Why drop the old table?'],
    ['Sơn cửa màu đỏ nhé?', 'Sao phải sơn?', 'Sao phải sơn cửa?'], ['Dời cái đèn ra sảnh nhé?', 'cái đó giờ nằm chỗ nào', 'Cái đèn giờ nằm chỗ nào?'], ['Bỏ bảng cũ nhé?', 'Bỏ thì mất bao lâu?', 'Bỏ bảng cũ mất bao lâu?'],
  ])('%s "%s"', async (open, back, offer) => {
    odds = 2; const id = await waits(open); mind = () => `<say>${/[ăâđêôơưạ-ỹ]/iu.test(open) ? 'Chưa ai nói chuyện đó.' : 'It has not said.'}</say><offer to="Docs">${offer}</offer>`
    expect(await say(back)).toMatch(/I'm asking Docs\.$|Đang hỏi Docs\.$/)
    expect(went()).toEqual([[reader.agents()[0]!.id, back]])
    expect(decisions.get(id)!.how).toBeUndefined()
  })
})
describe('in doubt they are asked, as before, and nothing goes', () => {
  it.each([
    ['a wish that is said as a question', 'Can Docs paint the door red?', 'Paint the door red.'], ['one that would have it do something', 'Should Docs drop the old table?', 'Drop the old table?'],
    ['one of the five kinds', 'When will Docs delete the old accounts?', 'When will you delete the old accounts?'], ['one that points at something', 'Is it done with that?', 'Are you done with that?'],
    ['one of another agent', 'How many pages does Shop have left?', 'How many pages are left?'], ['one that names nobody, and could be of any', 'When is the fair?', 'When is the fair?'],
    ['what Chief wants to know, and they did not ask', 'How is Docs?', 'Which colour does the door have?'], ['"được không"', 'Docs sơn cửa màu đỏ được không?', 'Sơn cửa màu đỏ được không?'],
  ])('%s: "%s"', async (_, words, offer) => {
    odds = 2; mind = () => `<say>Nobody has said that yet.</say><offer to="Docs">${offer}</offer>`
    expect(await say(words)).not.toMatch(/I'm asking|Đang hỏi/)
    expect(devices.sends).toEqual([])
  })
  it.each([
    ['Is it okay if you wait until Monday?', 'Is waiting okay?'], ['Why not paint it blue?', 'Why not blue?'], ['How long does it take? Start it tonight.', 'How long does it take?'], ['Yes, but how long does it take?', 'How long does it take?'],
    ['What is the password for it?', 'What is the password?'], ['What do you think?', 'What do you think?'], ['Sao không sơn màu xanh?', 'Sao không sơn màu xanh?'], ['Ừ làm đi, mất bao lâu?', 'Mất bao lâu?'], ['Dừng lại được chưa?', 'Dừng lại được chưa?'],
  ])('nor to an open question of the agent, where there is more in it than the asking: "%s"', async (words, offer) => {
    odds = 2; await waits(/[ăâđêôơưạ-ỹ]/iu.test(words) ? 'Sơn cửa màu đỏ nhé?' : 'Paint the door red?'); mind = () => `<say>It has not said.</say><offer to="Docs">${offer}</offer>`
    expect(await say(words)).not.toMatch(/I'm asking|Đang hỏi/)
    expect(went().filter(([, text]) => text === words)).toEqual([])
  })
})
describe('"có … không?" is how Vietnamese asks, and its "có" is no yes', () => {
  const ASKS = ['Có giấy dự phòng không?', 'Có cuộn nào rộng hơn không?', 'Có ai xem qua chưa?', 'Có loại nào dày hơn không vậy em?', 'Có bản sao của cuốn sổ chưa?', 'Có mùi sơn không ạ?', 'có vết nứt nào không', 'Có tốn thêm giấy à?', 'Có hai lớp hả?', 'có kịp trước thứ sáu không']
  const YES = ['Có, không cần đổi.', 'Có, sao không?', 'Có chứ, sao lại không?', 'Có, dán đi.', 'Có. Mai dán chưa?', 'Có rồi.', 'Có nhé.', 'Có, còn lớp thứ hai thì chưa.', 'Có em à.', 'Có chứ sao không']
  /** The model would send this, and what they said lets nobody go on. */
  const sends = async (message: string): Promise<string> => {
    odds = 2; await waits('Dán giấy mới nhé?'); let why = ''
    mind = async () => { const given = await delivery.tell(talk.turn(), { agents: ['Docs'], isById: undefined, message, words: talk.turn()!.heard }); why = given.ok ? 'sent' : given.why; return '<say></say>' }
    return (await say(`Docs ơi ${message.replace(/^có[\s,.]*/iu, '').replace(/[.?!]+$/u, '')} mấy giờ rồi?`), why)
  }
  it.each(ASKS)('"%s" is asked of the agent at once, and its question stays open', async (words) => {
    odds = 2; const id = await waits('Dán giấy mới nhé?'); mind = () => `<say>Chưa ai nói chuyện đó.</say><offer to="Docs">${words.replace('?', '')}?</offer>`
    expect(await say(words)).toMatch(/Đang hỏi Docs\.$/)
    expect([went(), decisions.get(id)!.how]).toEqual([[[reader.agents()[0]!.id, words.replace(' em?', '?')]], undefined])
  })
  it.each(ASKS)('and no yes that they did not say: "%s"', async (words) => { expect(await sends(words)).not.toContain('says yes, and they did not') })
  it.each(YES)('"%s" stays a yes: it is asked of nobody', async (words) => {
    odds = 2; await waits('Dán giấy mới nhé?'); mind = () => `<say>Chưa ai nói chuyện đó.</say><offer to="Docs">${words}</offer>`
    expect(await say(words)).not.toContain('Đang hỏi')
  })
  it.each(YES)('and one that they did not say goes to nobody: "%s"', async (words) => { expect(await sends(words)).toContain('says yes, and they did not'); expect(went()).toEqual([]) })
})
