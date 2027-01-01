import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChiefAgent, Decision, Step, Trace } from '../types.js'
import { LookFailed } from './reason.js'
import { openReports, ownReport, readReport, reportSaid, type Line, type News, type Reports } from './report.js'
import type { Reason } from './reason.js'
import { FakeReader } from './testing/fakes.js'

const MINUTE = 60_000, START = new Date(2026, 11, 29, 9, 0).getTime()
let reader: FakeReader, reports: Reports, lines: Line[], changed: number, open: Decision[], asked: string[]
/** What the model writes for what it is given. */
let mind: (text: string) => string | Promise<string>
let onChanged: () => void
let steps: Map<string, Partial<Step>>
let judged: Array<{ asked: string; words: string }> = [], lets = async (): Promise<boolean> => true
const trace: Trace = (step) => { const id = step.id ?? `s${steps.size + 1}`; steps.set(id, { ...steps.get(id), ...step }); return id }
const reason: Reason = async ({ text }) => { asked.push(text); return { text: await mind(text), ms: 1 } }
const done = (said: string, is = 'yes'): string => JSON.stringify({ done: is, said })

const start = (): Reports => {
  reports = openReports({ reader, waits: () => open, reason, opensNothing: async (one) => { judged.push(one); return await lets() }, log: () => {}, trace, changed: () => { changed++; onChanged() } })
  for (const line of lines) reports.line(line)
  return reports
}
const tell = (line: Line): void => { lines.push(line); reports.line(line) }
const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
const iso = (): string => new Date().toISOString()
/** They say [heard] to Chief, and it goes to [agent] as an order does. */
const order = (agent: ChiefAgent, heard: string, more: Partial<NonNullable<Line['sent']>[number]> = {}): void => {
  const own = heard.replace(/^(?:tell|ask) \S+ to /, '').replace(/^bảo \S+ /, '')
  const t = iso()
  reader.write(agent, 'person', `${own}\n\nWhat I said aloud to Chief: "${heard}"`, { state: 'working' })
  tell({ t, heard, sent: [{ agent: agent.id, ok: true, ...more }] })
}
const ends = (agent: ChiefAgent, text: string, more: Partial<ChiefAgent> = {}): void => { reader.write(agent, 'agent', text, { state: 'idle', ...more }) }
/** Each as it is said by itself. */
const said = (): string[] => reports.rows().map((row) => reportSaid([row], new Map([[row.agent, reader.agent(row.agent)!.name]]), /[ăâđêôơưàáảạãèéẻẹẽìíỉịĩòóỏọõùúủụũ]/u.test(row.order) ? 'vi' : 'en'))

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  reader = new FakeReader()
  lines = []
  open = []
  asked = []
  changed = 0
  onChanged = () => {}
  steps = new Map()
  mind = () => done('the new photo is up')
  start()
})
afterEach(() => { reports.close(); vi.useRealTimers() })

describe('what came of an order', () => {
  it('is told once its turn is over, with what it was, and since when', async () => {
    const shelf = reader.add('Shelf')
    order(shelf, 'tell Shelf to use the photo from the launch')
    const id = `${lines[0].t} ${shelf.id}`
    await pass(4 * MINUTE)
    expect(reports.rows()).toEqual([])
    ends(shelf, 'The launch photo is on the first page now. It loads in 2 seconds.')
    const since = iso()
    await pass(10_000)
    expect(reports.rows()).toEqual([{ id, step: 's1', agent: shelf.id, order: 'tell Shelf to use the photo from the launch', news: { how: 'done', what: 'the new photo is up' }, since }])
    expect(said()).toEqual(['Shelf is done: the new photo is up.'])
    expect(changed).toBe(1)
    expect(asked[0]).toContain('The launch photo is on the first page now.')
    expect(asked).toHaveLength(1)
  })

  // "Bakery is partly done: snowfeast is one title, but the second is not in": the second was the other agent's (2026-12-31).
  it('is judged by its own part where the order went to others too', async () => {
    const [bakery, garden, porch] = ['Bakery', 'Garden', 'Porch'].map((name) => reader.add(name)), heard = 'Bakery, Garden and Porch, each a one-word title for the winter page'
    tell({ t: iso(), heard, sent: [{ agent: bakery.id, ok: true }, { agent: garden.id, ok: true }, { agent: porch.id, ok: false }] })
    for (const one of [bakery, garden]) reader.write(one, 'person', `A one-word title for the winter page\n\nWhat I said aloud to Chief: "${heard}"`, { state: 'working' })
    ends(bakery, 'Snowfeast.'); await pass(10_000)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('It went to Garden too, which does its own part. Only what Bakery was given is judged here.')
    ends(garden, 'Frostbloom.'); await pass(10_000)
    expect(asked[1]).toContain('It went to Bakery too, which does its own part. Only what Garden was given is judged here.')
    order(porch, 'tell Porch to count the cups'); ends(porch, 'There are 40 cups.'); await pass(10_000)
    expect(asked[2]).not.toContain('It went to')
  })

  it('is told of an answer to its question too, and of a yes to what Chief had offered', async () => {
    const [porch, kettle, brush] = ['Porch', 'Kettle', 'Brush'].map((name) => reader.add(name))
    mind = () => done('the new list is on the page')
    tell({ t: iso(), heard: 'the thick one', sent: [{ agent: porch.id, ok: true }] })
    reader.write(porch, 'person', 'Print it on thick paper\n\nThat is my answer to "Thick paper, or the thin one?" What I said aloud to Chief: "the thick one"', { state: 'working' })
    // "Yes" to "Shall I ask Kettle?": it was given their question of before, and nothing of the yes.
    tell({ t: iso(), heard: 'yes', sent: [{ agent: kettle.id, ok: true }] })
    reader.write(kettle, 'person', 'How many cups are left', { state: 'working' })
    // An option on its screen, picked by voice.
    tell({ t: iso(), heard: 'the second one', sent: [{ agent: brush.id, ok: true }] })
    reader.write(brush, 'person', 'Keep the old ones', { state: 'working' })
    await pass(MINUTE)
    for (const agent of [porch, kettle, brush]) ends(agent, 'The new list is on the page now.')
    await pass(10_000)
    expect(reports.rows().map((row) => row.agent).sort()).toEqual([porch.id, kettle.id, brush.id].sort())
    // "Yes" and "the second one" are no order: what they stood for is.
    expect(Object.fromEntries(reports.rows().map((row) => [row.agent, row.order]))).toEqual({ [porch.id]: 'the thick one', [kettle.id]: 'How many cups are left', [brush.id]: 'Keep the old ones' })
  })

  it('is told of words that were held until its turn was over, and not of those that never arrived', async () => {
    const [shelf, porch] = [reader.add('Shelf', { state: 'working' }), reader.add('Porch', { state: 'working' })]
    const text = 'Use the warm colours.\n\nWhat I said aloud to Chief: "tell Shelf to use the warm colours"'
    tell({ t: iso(), heard: 'tell Shelf to use the warm colours', sent: [{ agent: shelf.id, ok: true, held: true, id: 'h1', text }] })
    tell({ t: iso(), heard: 'tell Porch to stop', sent: [{ agent: porch.id, ok: true, held: true, id: 'h2', text: 'Stop.' }] })
    await pass(20 * MINUTE)
    reader.write(shelf, 'person', text, { state: 'working' })
    tell({ t: iso(), heard: '', landed: { id: 'h1', ok: true } })
    tell({ t: iso(), heard: '', landed: { id: 'h2', ok: false } })
    await pass(MINUTE)
    ends(shelf, 'The warm colours are in.')
    ends(porch, 'I went on with the list.')
    await pass(10_000)
    expect(reports.rows().map((row) => row.agent)).toEqual([shelf.id])
  })
})

describe('whoever watches', () => {
  it('sees what the model was given, what it wrote, and why that is not said', async () => {
    const shelf = reader.add('Shelf')
    order(shelf, 'tell Shelf to use the photo from the launch')
    ends(shelf, 'The launch photo is on the first page now.')
    await pass(10_000)
    expect(reports.rows()[0]).toMatchObject({ step: 's1' })
    expect(steps.get('s1')).toMatchObject({ kind: 'check', agent: shelf.id, prompt: 'report', in: expect.stringContaining('The launch photo is on the first page now.'), title: 'What came of it: Shelf is done: the new photo is up.', runs: [{ out: done('the new photo is up') }] })
    mind = () => done('the photo loads in 9 seconds')
    order(shelf, 'tell Shelf to use the photo of the garden')
    ends(shelf, 'The garden photo is on the first page now.')
    await pass(10_000)
    expect(steps.get('s2')).toMatchObject({ title: 'What came of it: Shelf says: The garden photo is on the first page now.', code: ["it says 9, which is in none of the agent's words: so the agent's own are said"] })
    mind = () => { throw new LookFailed('unreachable') }
    order(shelf, 'tell Shelf to use the photo of the beach')
    ends(shelf, 'The beach photo is on the first page now.')
    await pass(10_000)
    expect(steps.get('s3')).toMatchObject({ code: ["the model gave none (unreachable): so the agent's own words are said"], runs: [{ out: '', failed: 'unreachable' }] })
  })
})

describe('what is no report', () => {
  it('is what they typed, or another agent asked for, also after an order of theirs', async () => {
    const [shelf, porch, kettle] = ['Shelf', 'Porch', 'Kettle'].map((name) => reader.add(name))
    reader.write(shelf, 'person', 'use the photo from the launch', { state: 'working' })
    order(porch, 'tell Porch to clean the list')
    await pass(20 * MINUTE)
    reader.write(porch, 'person', 'and sort it by name', { state: 'working' })
    order(kettle, 'tell Kettle to count the cups')
    reader.write(kettle, 'other', '[from Shelf] which cups do you have', { state: 'working' })
    await pass(MINUTE)
    for (const agent of [shelf, porch, kettle]) ends(agent, 'It is all there now.')
    await pass(20 * MINUTE)
    expect(reports.rows()).toEqual([])
    expect(asked).toEqual([])
  })

  it('is what they type right after, though Chief had just sent something there', async () => {
    const [shelf, porch] = [reader.add('Shelf'), reader.add('Porch')]
    order(shelf, 'tell Shelf to use the photo from the launch')
    tell({ t: iso(), heard: 'yes', sent: [{ agent: porch.id, ok: true }] })
    reader.write(porch, 'person', 'How many cups are left', { state: 'working' })
    await pass(MINUTE)
    for (const agent of [shelf, porch]) { reader.write(agent, 'person', 'and make it bigger', { state: 'working' }); ends(agent, 'It is bigger now.') }
    await pass(20 * MINUTE)
    expect([reports.rows(), asked]).toEqual([[], []])
  })

  it('is that one has stopped or waits, as they said, or has only understood', async () => {
    const [shelf, porch, kettle] = ['Shelf', 'Porch', 'Kettle'].map((name) => reader.add(name))
    order(shelf, 'tell Shelf to stop until tomorrow')
    ends(shelf, 'Stopped. Nothing is running.')
    order(porch, 'bảo Porch chờ tới thứ hai')
    ends(porch, 'Đã dừng.')
    mind = () => { throw new LookFailed('unreachable') }
    order(kettle, 'tell Kettle to use the thick paper')
    ends(kettle, "Got it, I'll use the thick paper for the menu.")
    await pass(MINUTE)
    expect(reports.rows()).toEqual([])
  })

  it('is a failure, a question of its own, or one that waits for something', async () => {
    const ways: Array<[string, Partial<ChiefAgent>]> = [
      ['I could not go on.', { state: 'failed' }], ['Which photo, the wide one or the tall one?', { state: 'asking' }], ['The photo is up. Should the old one go?', {}], ['The photo is in. I will report when the check is through.', {}], ['Đang chạy kiểm tra, xong sẽ báo.', {}],
    ]
    for (const [i, [text, more]] of ways.entries()) {
      const agent = reader.add(`Canvas ${i + 2}`)
      order(agent, 'tell it to use the photo from the launch')
      await pass(1_000)
      ends(agent, text, more)
    }
    await pass(30 * MINUTE)
    expect(reports.rows()).toEqual([])
    // "Let me know if you want it bigger" asks nothing.
    const ember = reader.add('Ember')
    order(ember, 'tell Ember to use the photo from the launch')
    ends(ember, 'The launch photo is on the first page. Let me know if you would like it bigger.')
    await pass(10_000)
    expect(said()).toEqual(['Ember is done: the new photo is up.'])
  })

  it('is one with a decision open since, or that the model says is not done', async () => {
    const [shelf, porch] = [reader.add('Shelf'), reader.add('Porch')]
    order(shelf, 'tell Shelf to use the photo from the launch')
    order(porch, 'tell Porch to clean the list')
    ends(shelf, 'It is on the first page.')
    ends(porch, 'The list is long, and half of it has no names.')
    open = [{ id: 'd1', agent: shelf.id, message: 2 } as Decision]
    mind = (text) => (text.includes('no names') ? done('', 'no') : done('the new photo is up'))
    await pass(MINUTE)
    expect(reports.rows()).toEqual([])
    // An older question of its own, that this order was not about, holds nothing back.
    open = [{ id: 'd1', agent: shelf.id, message: 0 } as Decision]
    reader.change(shelf, {})
    await pass(10_000)
    expect(said()).toEqual(['Shelf is done: the new photo is up.'])
  })

  it('is more than a day old', async () => {
    const shelf = reader.add('Shelf')
    order(shelf, 'tell Shelf to use the photo from the launch')
    ends(shelf, 'It is on the first page.')
    reports.close()
    await pass(25 * 60 * MINUTE)
    start()
    await pass(MINUTE)
    expect(reports.rows()).toEqual([])
  })
})

describe('its turn is over, and it is not done', () => {
  it('while a command of its own still runs, or an agent it started is at work', async () => {
    const [shelf, porch] = [reader.add('Shelf'), reader.add('Porch')], helper = reader.add('Helper', { startedBy: 'Porch', state: 'working' })
    order(shelf, 'tell Shelf to use the photo from the launch')
    order(porch, 'tell Porch to clean the list')
    reader.still.set(shelf.id, 2)
    ends(shelf, 'The photo is in.')
    ends(porch, 'The list is clean.')
    await pass(3 * MINUTE)
    expect(reports.rows()).toEqual([])
    reader.still.set(shelf.id, 0)
    reader.change(helper, { state: 'idle' })
    await pass(MINUTE + 10_000)
    expect(reports.rows().map((row) => row.agent).sort()).toEqual([porch.id, shelf.id].sort())
  })

  // What came of each order to one in a terminal was ten minutes late (2026-12-31).
  it('but not of one in another app, of which nobody can tell: the end of its turn is the end', async () => {
    const [shelf, porch] = [reader.add('Shelf', { app: 'iTerm' }), reader.add('Porch')]
    order(shelf, 'tell Shelf to use the photo from the launch')
    order(porch, 'tell Porch to clean the list')
    // Of one in Harness that its computer says nothing of now it is asked again.
    reader.still.set(porch.id, null)
    ends(shelf, 'The photo is on the first page now.')
    ends(porch, 'The list is clean.')
    await pass(10_000)
    expect(reports.rows().map((row) => row.agent)).toEqual([shelf.id])
    expect(said()).toHaveLength(1)
  })

  it('but a server that is left on holds it back no longer than ten minutes', async () => {
    const shelf = reader.add('Shelf')
    order(shelf, 'tell Shelf to use the photo from the launch')
    reader.still.set(shelf.id, 1)
    ends(shelf, 'The photo is on the first page, and the page is open for you to see.')
    await pass(9 * MINUTE)
    expect(reports.rows()).toEqual([])
    await pass(2 * MINUTE)
    expect(said()).toHaveLength(1)
  })

  it('and a change that says nothing does not begin its sentence anew', async () => {
    const shelf = reader.add('Shelf')
    order(shelf, 'tell Shelf to use the photo from the launch')
    mind = async () => { await new Promise((written) => { setTimeout(written, 12_000) }); return done('the new photo is up') }
    ends(shelf, 'The photo is on the first page.')
    for (let i = 0; i < 6; i++) { await pass(3_000); reader.change(shelf, { name: 'Shelf' }) }
    await pass(1_000)
    expect(said()).toEqual(['Shelf is done: the new photo is up.'])
    expect(asked).toHaveLength(1)
  })

  it('when it goes on by itself: then what it says last is told', async () => {
    const shelf = reader.add('Shelf')
    order(shelf, 'tell Shelf to use the photo from the launch')
    ends(shelf, 'The photo is in.')
    await pass(2_000)
    reader.change(shelf, { state: 'working' })
    await pass(5 * MINUTE)
    expect([reports.rows(), asked]).toEqual([[], []])
    ends(shelf, 'The photo is in, on the phone page too.')
    await pass(10_000)
    expect(asked[0]).toContain('on the phone page too')
    // It may even begin again when it was ready to be told.
    reader.change(shelf, { state: 'working' })
    expect(reports.rows()).toEqual([])
  })
})

describe('it follows from the talk and the agents alone', () => {
  it('so after a restart, and on another computer, it is there again under the same id', async () => {
    const shelf = reader.add('Shelf')
    order(shelf, 'tell Shelf to use the photo from the launch')
    ends(shelf, 'It is on the first page.')
    await pass(10_000)
    const rows = reports.rows()
    expect(rows).toHaveLength(1)
    reports.close()
    start()
    expect(reports.rows()).toEqual([])
    await pass(10_000)
    expect(reports.rows()).toEqual(rows.map((row) => ({ ...row, step: 's2' })))
  })

  it('and a newer order takes the place of one that was not told yet', async () => {
    const shelf = reader.add('Shelf')
    order(shelf, 'tell Shelf to use the photo from the launch')
    ends(shelf, 'It is on the first page.')
    await pass(10_000)
    expect(said()).toHaveLength(1)
    order(shelf, 'tell Shelf to make it bigger')
    expect(reports.rows()).toEqual([])
    mind = () => done('it fills the page now')
    ends(shelf, 'It fills the page.')
    await pass(10_000)
    expect(reports.rows()).toMatchObject([{ order: 'tell Shelf to make it bigger', news: { how: 'done', what: 'it fills the page now' } }])
  })
})

describe('several', () => {
  const names = new Map(['Shelf', 'Porch', 'Kettle'].map((name) => [name, name]))
  const say = (all: Array<[string, News['how'], string]>, tongue: 'en' | 'vi' = 'en'): string => reportSaid(all.map(([agent, how, what]) => ({ agent, news: { how, what } })), names, tongue)
  it('are the newest in words, and the rest as a number', () => {
    expect(say([['Shelf', 'done', 'the new photo is up']])).toBe('Shelf is done: the new photo is up.')
    expect(say([['Shelf', 'done', 'the new photo is up'], ['Porch', 'done', 'all six letters are out']])).toBe('Porch is done: all six letters are out. And one more.')
    // One that is done, with no words that can be said.
    for (const [names, text] of [[new Map([['a', 'Docs']]), 'Docs is done.'], [new Map<string, string>(), 'Done.']] as const) expect(reportSaid([{ agent: 'a', news: { how: 'done', what: '' } }], names, 'en')).toBe(text)
    expect(say([['Porch', 'done', 'all six letters are out'], ['Kettle', 'says', 'It has 40 pages'], ['Shelf', 'cannot', 'none of the sizes fits']])).toBe('Shelf could not do it: none of the sizes fits. And two more.')
    expect(say([['Porch', 'done', 'danh sách sạch rồi'], ['Kettle', 'done', 'thư đã gửi'], ['Shelf', 'done', 'hình mới đã lên']], 'vi')).toBe('Shelf xong rồi: hình mới đã lên. Và hai việc nữa.')
  })
  it.each([['done', 'Done: the new photo is up.', 'Xong rồi: the new photo is up.'], ['part', 'Partly done: the new photo is up.', 'Xong một phần: the new photo is up.'], ['cannot', 'It could not be done: the new photo is up.', 'Không làm được: the new photo is up.'], ['says', 'The new photo is up.', 'The new photo is up.']] as const)('of one with no name that can be said, the thing alone: %s', (how, en, vi) => {
    expect([say([['Gone', how, 'the new photo is up']]), say([['Gone', how, 'the new photo is up']], 'vi')]).toEqual([en, vi])
  })
})

describe('the sentence', () => {
  const WORDS = 'I replaced the photo on the first page with the one from the launch, and it loads in 2 seconds now. The old one is kept.'
  const read = (written: string, more: { words?: string; tongue?: 'en' | 'vi' } = {}) => {
    const news = readReport(written, { order: 'use the photo from the launch', words: WORDS, tongue: 'en', ...more })
    return 'how' in news ? { said: reportSaid([{ agent: 'Shelf', news }], new Map([['Shelf', 'Shelf']]), more.tongue ?? 'en') } : news
  }
  it('is what came of it, held to the agent\'s own words', () => {
    expect(read(done('the new photo is up'))).toEqual({ said: 'Shelf is done: the new photo is up.' })
    expect(read(`Here it is: ${done('The launch photo is on the first page, and it loads in 2 seconds.')}`)).toEqual({ said: 'Shelf is done: the launch photo is on the first page, and it loads in 2 seconds.' })
    expect(read(done('Shelf is done: the launch photo is up'))).toEqual({ said: 'Shelf is done: the launch photo is up.' })
    expect(read(done('the photo is up, but the old one is kept', 'part'))).toEqual({ said: 'Shelf is partly done: the photo is up, but the old one is kept.' })
    // That it could not be done is news as well: nobody has to look why nothing came.
    const tried = 'I tried three sizes. None of them fits on small phones, so I put everything back and the photo is as it was.'
    expect(read(done('none of the sizes fits, and all is as it was', 'cannot'), { words: tried })).toEqual({ said: 'Shelf could not do it: none of the sizes fits, and all is as it was.' })
    expect(read(done('không cỡ nào vừa', 'cannot'), { words: tried, tongue: 'vi' })).toEqual({ said: 'Shelf không làm được: không cỡ nào vừa.' })
    expect(read(done('hình mới đã lên trang đầu'), { tongue: 'vi' })).toEqual({ said: 'Shelf xong rồi: hình mới đã lên trang đầu.' })
  })
  it.each([
    ['not in the form', 'The photo is up.', 'unreadable'], ['nothing', done(''), 'unsayable'], ['not done', done('', 'no'), 'not done'], ['only that it is done', done('it has finished'), 'unsayable'], ['only that it is done, at length', done('everything you asked for is done and complete'), 'unsayable'],
    ['a number of its own', done('the photo loads in 3 seconds'), 'unsayable'], ['a name of its own', done('the photo is up on Canvas'), 'unsayable'], ['a file', done('the photo in hero_image.png is up'), 'unsayable'], ['a pull request', done('the photo is up in PR 212'), 'unsayable'], ['builders\' words', done('the photo is on the branch'), 'unsayable'],
    ['a question', done('the photo is up, is it right?'), 'unsayable'], ['the other language', done('hình mới đã lên trang đầu rồi'), 'unsayable'], ['what the agent did not say', done('the customers got a letter about the prices'), 'unsayable'], ['too much for one breath', done(`the photo is up ${'on the first page of the launch '.repeat(6)}`), 'unsayable'],
    ['what Chief would do', done('the photo is up, and I would keep the old one'), 'unsayable'],
  ])('is not said when it is %s', (_, written, not) => { expect(read(written)).toMatchObject({ not }) })
  // What would be heard with a hole where an id or a hidden value stood, "at reference if you need it later", is not said (2026-12-30).
  it('leaves out what hangs on a value that cannot be said, in both languages', () => {
    const order = 'give me the first step of the returns page in plain English'
    const own = (words: string, tongue: 'en' | 'vi' = 'en') => ownReport({ order, words, tongue })?.what
    for (const value of ['RP-48213', '4821390', '[secret]']) {
      expect(own(`The returns page is currently at reference ${value} if you need it later.`), value).toBeUndefined()
      expect(own(`The returns page is at reference ${value}. The first step on the returns page: tell us within 14 days.`), value).toBe('The first step on the returns page: tell us within 14 days')
      expect(own(`Trang returns page hiện ở mã ${value} nếu cần sau này.`, 'vi'), value).toBeUndefined()
      expect(read(done(`the launch photo is up under reference ${value}`), { words: `The launch photo is up under reference ${value}.` }), value).toMatchObject({ not: 'unsayable' })
    }
    // A name stands in for one with a kind: that is still heard whole.
    expect(own('The returns page is at ticket-48213 now.')).toBe('The returns page is at one ticket now')
  })

  it('hides nothing that was left undone', () => {
    const words = 'The photo is on the first page. I could not change it on the phone page.'
    expect(read(done('the photo is up'), { words })).toMatchObject({ not: 'unsayable', why: expect.stringContaining('left undone') })
    expect(read(done('the photo is up, but not on the phone page', 'part'), { words })).toEqual({ said: 'Shelf is partly done: the photo is up, but not on the phone page.' })
    expect(read(done('all 31 checks pass'), { words: 'All 31 checks pass, 0 failed, and nothing was skipped.' })).toEqual({ said: 'Shelf is done: all 31 checks pass.' })
  })

  it('is the agent\'s own when the model is slow, fails or writes what cannot be said: and never that it is done', async () => {
    const shelf = reader.add('Shelf'), say = async (text: string, heard = 'tell Shelf to use the photo from the launch'): Promise<string[]> => {
      order(shelf, heard)
      ends(shelf, text)
      await pass(40_000)
      return said()
    }
    mind = () => new Promise(() => {})
    expect(await say('# Done\n\nThe launch photo is on the first page now. It loads in 2 seconds.')).toEqual(['Shelf says: The launch photo is on the first page now.'])
    mind = () => { throw new LookFailed('unreachable') }
    expect(await say('Merged the branch.\n\nThe launch photo is on the first page now.')).toEqual(['Shelf says: The launch photo is on the first page now.'])
    mind = () => done('the photo loads in 9 seconds')
    // The first that is about what they asked for, as it can be heard: no file, nothing in brackets, and not whatever comes first.
    expect(await say('Error rate unchanged. All six letters (template B) are out.', 'ask Shelf to write to the six customers')).toEqual(['Shelf says: All six letters are out.'])
    expect(await say('Of 2,310 letters sent this morning, 41 bounced: 37 at one provider that blocks new senders, 4 with a wrong address.', 'ask Shelf how many letters bounced')).toEqual(['Shelf says: Of 2,310 letters sent this morning, 41 bounced: 37 at one provider that blocks new senders, 4 with a wrong address.'])
    expect(await say('Đã đổi hình ra mắt ở trang đầu.', 'bảo Shelf dùng hình hôm ra mắt')).toEqual(['Shelf báo: Đã đổi hình ra mắt ở trang đầu.'])
    // Nothing in it that can be said: then nothing is. Only the model can tell whether it is done.
    for (const text of ['Replaced the photo with `launch-07.jpg` (1.2 MB). Deployed.', 'Merged the branch, PR 212, `src/hero.ts`.', '**Title updated**\n\nLive on the preview.']) expect(await say(text), text).toEqual([])
    expect(await say('The launch photo is on the first page now.', 'bảo Shelf dùng hình hôm ra mắt')).toEqual([])
  })

  it.each([
    'I have started on the launch photo and look at it again in an hour.', 'The launch photo is next on my list.', 'The launch photo needs a bigger size first.', 'I looked for the launch photo and found three.', 'I did not touch the launch photo.', 'The launch photo failed to load.', 'I could not find the launch photo.', 'The launch photo is missing.', 'I will use the launch photo once the page is up.',
    'The launch photo is not on the page yet.', 'Putting the launch photo in breaks the header, so I stopped.', 'Half of it: the launch photo is in, the caption is not.', 'Chưa dùng được hình ra mắt.', 'Đang tìm hình ra mắt.',
  ])('without the model nothing is done: "%s" (chief-review)', async (text) => {
    const shelf = reader.add('Shelf')
    mind = () => { throw new LookFailed('timeout') }
    order(shelf, 'tell Shelf to use the photo from the launch')
    ends(shelf, text)
    await pass(30_000)
    for (const one of said()) expect(one).toMatch(/^Shelf (?:says|báo): /)
  })

  it('is asked of the model again in a minute when it gave none and the agent\'s words cannot be said', async () => {
    const shelf = reader.add('Shelf')
    mind = () => { throw new LookFailed('unreachable') }
    order(shelf, 'tell Shelf to use the photo from the launch')
    ends(shelf, 'Replaced it with `launch-07.jpg`. Deployed.')
    await pass(30_000)
    expect(reports.rows()).toEqual([])
    mind = () => done('the launch photo is up')
    await pass(MINUTE)
    expect(said()).toEqual(['Shelf is done: the launch photo is up.'])
    // Not for ever.
    mind = () => { throw new LookFailed('unreachable') }
    const before = asked.length
    order(shelf, 'tell Shelf to use the photo of the garden')
    ends(shelf, 'Replaced it with `garden.jpg`. Deployed.')
    await pass(60 * MINUTE)
    expect(asked.length - before).toBe(3)
  })
})

describe('what they asked for is words', () => {
  const NOTE = 'Continuing: Harness: if your question needs the person, ring their dial with harness device notify, then end your turn. If not, just end your turn.'
  const gives = (words: string, said = 'it is written', is = 'yes'): string => JSON.stringify({ done: is, said, words })
  const comesOf = async (heard: string, ...wrote: string[]): Promise<string[]> => {
    const shelf = reader.add('Shelf')
    order(shelf, heard)
    for (const [i, text] of wrote.entries()) {
      if (i) reader.write(shelf, 'harness', NOTE, { state: 'working' })
      ends(shelf, text)
    }
    await pass(10_000)
    return said()
  }

  it.each([
    ['tell Shelf to draft a tag for the plum jam', '**Plum Jam:** dark, slow cooked and not too sweet.', 'Plum Jam: dark, slow cooked and not too sweet.', 'Shelf is done: Plum Jam: dark, slow cooked and not too sweet.'],
    ['tell Shelf to name the rowing boat', '**Early Heron**', 'Early Heron', 'Shelf is done: Early Heron.'],
    ['tell Shelf to write a joke about a ladder', 'Why did the ladder quit? It was tired of being walked on.', 'Why did the ladder quit? It was tired of being walked on.', 'Shelf is done: Why did the ladder quit? It was tired of being walked on.'],
    ['tell Shelf to write a riddle about a clock', 'What has hands and never claps?', 'What has hands and never claps?', 'Shelf is done: What has hands and never claps?'],
    ['bảo Shelf đặt tên cho con thuyền', 'Em chọn tên này: **Early Heron**.', 'Early Heron', 'Shelf xong rồi: Early Heron.'],
  ])('and short, so it is said itself: %s', async (heard, wrote, words, whole) => {
    mind = () => gives(words)
    expect(await comesOf(heard, wrote)).toEqual([whole])
  })

  it('and long: the heart of it, and that there is more', async () => {
    mind = () => gives('long', 'a letter that thanks the guests and asks for their photos')
    const letter = 'Dear guests,\n\nthank you for coming to the garden day. We had more visitors than ever before, and it was a joy to see all of you. If you took photos, please send us some.\n\nYours, the garden team'
    expect(await comesOf('tell Shelf to write a letter to the guests', letter)).toEqual(['Shelf is done: a letter that thanks the guests and asks for their photos. More on its screen.'])
    mind = () => gives('long', 'thư cảm ơn khách và xin hình của họ')
    expect(await comesOf('bảo Shelf viết thư cho khách', letter)).toContain('Shelf xong rồi: thư cảm ơn khách và xin hình của họ. Phần còn lại ở trên màn hình.')
  })

  // The note that Harness gives an agent whose answer holds a question had it write one line more, and only that line was read.
  it('and is told though its app sent it on and it wrote that nothing waits', async () => {
    mind = () => gives('Why did the ladder quit? It was tired of being walked on.')
    expect(await comesOf('tell Shelf to write a joke about a ladder', 'Why did the ladder quit? It was tired of being walked on.', 'Nothing there is waiting on you.')).toEqual(['Shelf is done: Why did the ladder quit? It was tired of being walked on.'])
    expect(asked.at(-1)).toContain('Why did the ladder quit?')
  })

  it('so is any news that stood before such a note', async () => {
    mind = () => done('the launch photo is on the first page')
    expect(await comesOf('tell Shelf to use the photo from the launch', 'The launch photo is on the first page, and the old one is kept.', 'Nothing else is waiting on you.')).toEqual(['Shelf is done: the launch photo is on the first page.'])
  })

  it.each(['Nothing is waiting for your answer.', 'Không có câu hỏi nào đang chờ anh.', 'That was no question to you.'])('whatever it writes to that: "%s"', async (then) => {
    mind = () => gives('Why did the ladder quit? It was tired of being walked on.')
    expect(await comesOf('tell Shelf to write a joke about a ladder', 'Why did the ladder quit? It was tired of being walked on.', then)).toEqual(['Shelf is done: Why did the ladder quit? It was tired of being walked on.'])
  })

  // A hook of their own sent it on, and it mended what it had left: only the last is so.
  it('but not after any other note: there the last that it wrote is what counts', async () => {
    const shelf = reader.add('Shelf')
    mind = () => { throw new LookFailed('unreachable') }
    order(shelf, 'tell Shelf to use the photo from the launch')
    ends(shelf, 'I could not put the launch photo on the page.')
    reader.write(shelf, 'harness', 'Continuing: the page has no photo', { state: 'working' })
    ends(shelf, 'Found it. The launch photo is on the first page now.')
    await pass(10_000)
    expect(said()).toEqual(['Shelf says: The launch photo is on the first page now.'])
  })

  it.each([
    ['one of two that it offers', 'Two fit: Early Heron or Low Tide. Which one do you want?', gives('Early Heron', 'two names fit')],
    ['what it took back', 'Not Early Heron. I am still looking.', gives('Early Heron', '')],
    ['a request with no question mark', 'The new photo is on the first page. Tell me which one you want on the second page.', done('the new photo is on the first page')],
    ['work that is said to be words', 'The new photo is on the first page. Tell me which one you want on the second page.', gives('long', 'the new photo is on the first page')],
    ['nothing done, said to be words', 'I did not touch the photo.', gives('long', 'the launch photo is on the first page')],
    ['one row of two that it asks about', 'Two fit:\n\n1. **Early Heron**\n2. **Low Tide**\n\nWhich one do you want?', gives('Early Heron', 'two names fit')],
    ['one row of two that it has them pick from', '- **Early Heron**: out before all others\n- **Low Tide**: calm\n\nPick one and I paint it on.', gives('Early Heron', 'two names fit')],
    ['what it only asks about', 'Early Heron? Low Tide? Your call.', gives('Early Heron', 'two names fit')],
    ['half of a longer name', 'I named it Early Heron Bay.', gives('Early Heron', '')],
    ['what it did not take', 'I did not call it **Early Heron**, that one is taken.', gives('Early Heron', '')],
    ['a letter that did not go out', `Dear guests, thank you for coming. ${'It was a joy to see all of you in the garden. '.repeat(5)}\n\nI could not send it: the mail server refused.\nThe text is kept.`, gives('long', 'a letter that thanks the guests for coming to the garden')],
  ])('but never as done: %s', async (_, wrote, written) => {
    mind = () => written
    expect((await comesOf('tell Shelf to write a name and use the photo', wrote)).filter((one) => one.startsWith('Shelf is done'))).toEqual([])
  })
  it('nor where it rang them about a question of its own', async () => {
    mind = () => done('the photo is on the first page')
    expect(await comesOf('tell Shelf to use the photo from the launch', 'The photo is on the first page. Should I delete the old one?', 'I rang your dial about the old photo.')).toEqual([])
  })

  it.each([
    ['with an offer behind them', 'Why did the ladder quit? It was tired of being walked on.\n\nWant another one?', 'Why did the ladder quit? It was tired of being walked on.', 'Why did the ladder quit? It was tired of being walked on.'],
    ['in a block of their own', '```text\nEarly Heron\n```', 'Early Heron', 'Early Heron.'],
    ['that promise something', '**We’ll keep your coffee warm.**', 'We’ll keep your coffee warm.', 'We’ll keep your coffee warm.'],
    ['in lines', 'Snow on the old gate\na blackbird waits for the sun\nnobody comes by', 'Snow on the old gate\na blackbird waits for the sun\nnobody comes by', 'Snow on the old gate, a blackbird waits for the sun, nobody comes by.'],
    ['with a smile', 'The ladder was tired. 😄', 'The ladder was tired. 😄', 'The ladder was tired.'],
    ['all of several', '1. **Early Heron**\n2. **Low Tide**\n3. Mist', 'Early Heron\nLow Tide\nMist', 'Early Heron, Low Tide, Mist.'],
    ['several with the why in the same row', '1. **Oak Rest**: for the old ones\n2. **Long Evening**: for two', 'Oak Rest: for the old ones\nLong Evening: for two', 'Oak Rest: for the old ones, Long Evening: for two.'],
    ['several, copied with their numbers', '1. **Oak Rest**\n2. **Long Evening**', '1. Oak Rest\n2. Long Evening', 'Oak Rest, Long Evening.'],
    ['in the cells of a table', '| Bench | Name |\n|---|---|\n| one | Oak Rest |', 'Oak Rest', 'Oak Rest.'],
    ['one, with its reasons in rows', '**Early Heron**\n\n- out before all others\n- short', 'Early Heron', 'Early Heron.'],
    ['with a hyphen', '**Half-Past Four**', 'Half-Past Four', 'Half-Past Four.'],
    ['inside a sentence', 'I named it Early Heron.', 'Early Heron', 'Early Heron.'],
    ['with the why behind them', 'Early Heron, because it is out before all others.', 'Early Heron', 'Early Heron.'],
    ['in single quotes', "The name is 'Early Heron' now.", 'Early Heron', 'Early Heron.'],
    ['with a word behind them', 'What has hands and never claps? Hope you like it.', 'What has hands and never claps?', 'What has hands and never claps?'],
    ['with an offer in its own sentence', 'Early Heron. Should I paint it on the side?', 'Early Heron', 'Early Heron.'],
  ])('and they are said as they stand there: %s', async (_, wrote, words, whole) => {
    mind = () => gives(words)
    expect(await comesOf('tell Shelf to write a line', wrote)).toEqual([`Shelf is done: ${whole}`])
  })
  // Two of three were there, and they heard that two are there.
  it.each([
    ['Early Heron\n\nI have no good second one yet.', 'one name is ready, but the second is not', 'Early Heron', 'Early Heron. One name is ready, but the second is not.'],
    ['1. Early Heron\n2. Low Tide\n\nI have no third one yet.', 'two names for the boat, but no third', 'Early Heron and Low Tide.', 'Early Heron and Low Tide. Two names for the boat, but no third.'],
    ['1. Early Heron\n2. Low Tide\n\nI have no third one yet.', 'two names for the boat, but no third', 'Early Heron\nLow Tide', 'Early Heron, Low Tide. Two names for the boat, but no third.'],
    ['Early Heron\n\nI have no good second one yet.', 'Early Heron is one, but the second is not ready', 'Early Heron', 'early Heron is one, but the second is not ready.'],
    ['Not Early Heron. I have no good second one yet.', 'one name is ready, but the second is not', 'Early Heron', 'one name is ready, but the second is not.'],
  ])('and of a part, those that are there: "%s"', async (wrote, written, words, whole) => {
    mind = () => JSON.stringify({ done: 'part', said: written, words })
    expect(await comesOf('tell Shelf to find names for the boat', wrote)).toEqual([`Shelf is partly done: ${whole}`])
  })
  it('a word of theirs is said back in the form that the agent gave it', async () => {
    mind = () => done('it is merged and shipped to everyone')
    expect(await comesOf('tell Shelf to merge the branch and ship it', 'Merged the branch into main and shipped it to everyone.')).toEqual(['Shelf is done: it is merged and shipped to everyone.'])
  })
  it('of a long letter what it is about is said in other words than its own, also with an offer behind it', async () => {
    mind = () => gives('long', 'a letter on the noise and how long it will last')
    expect(await comesOf('tell Shelf to write to the neighbours', `Dear neighbours,\n\n${'We build until the end of May, from eight to five, and we are sorry for the hammering. '.repeat(4)}\n\nWant me to make it shorter?`)).toEqual(['Shelf is done: a letter on the noise and how long it will last. More on its screen.'])
  })
  // The question was the letter's own, and that the letter never went out was told to nobody.
  const ASKS = `Dear neighbours,\n\nwe build until the end of May, from eight to five. ${'We are sorry for the hammering. '.repeat(6)}Would you like to come and see it on Sunday?\n\nSee you there,\nthe house at the corner`
  const half = (said: string, is = 'part'): string => JSON.stringify({ done: is, said, words: 'long' })
  it.each([
    ['part', 'the letter is written, but it is not sent', 'Shelf is partly done: the letter is written, but it is not sent.'],
    ['cannot', 'the mail server could not be reached', 'Shelf could not do it: the mail server could not be reached.'],
  ])('what failed of their order is told, whatever the text beside it asks: %s', async (is, news, whole) => {
    mind = () => half(news, is)
    expect(await comesOf('tell Shelf to write a letter to the neighbours and send it', `${ASKS}\n\nNot sent: could not reach the mail server.`)).toEqual([whole])
  })
  // In doubt whose word that is, they hear that it is written, and no more: never nothing.
  it.each(['Not sent: could not reach the mail server.', 'I could not send it.\nThe text is kept.', 'Em không thể gửi thư.', 'I will let you know when it is sent.'])('nor is it ever told as done, but as written: "%s"', async (then) => {
    mind = () => gives('long', 'a letter on the noise')
    expect((await comesOf('tell Shelf to write a letter to the neighbours and send it', `${ASKS}\n\n${then}`))).toEqual(['Shelf has written it: a letter on the noise. More on its screen.'])
  })
  it.each([
    ['and then it asks them', `${ASKS}\n\nNot sent: could not reach the mail server. Should I try another one?`],
    ['and then it goes on by itself', `${ASKS}\n\nNot sent: could not reach the mail server. I will check again in an hour.`],
  ])('but not where that is not the end of it: %s', async (_, wrote) => {
    mind = () => half('the letter is written, but it is not sent')
    expect(await comesOf('tell Shelf to write a letter to the neighbours and send it', wrote)).toEqual([])
  })
  it.each([
    'We will let you know when the road is open again.', 'We cannot say yet how long it will take.', 'The crane cannot come before noon.\nYours, the house at the corner',
    'The new gate is still not finished, so there is no hurry.', 'I cannot be there myself.\n\nYours, Anna', 'Cái cổng mới chưa xong, nên không cần vội.',
  ])('a letter may close as it likes: "%s"', async (close) => {
    mind = () => gives('long', 'a letter on the noise and how long it will last')
    expect(await comesOf('tell Shelf to write to the neighbours', `Dear neighbours,\n\n${'We build until the end of May, from eight to five, and we are sorry for the hammering. '.repeat(4)}\n\n${close}`)).toEqual(['Shelf is done: a letter on the noise and how long it will last. More on its screen.'])
  })
  it('how a letter greets is no news of it', async () => {
    mind = () => { throw new LookFailed('unreachable') }
    expect((await comesOf('tell Shelf to write to the dear neighbours', `Dear neighbours,\n\n${'We build until the end of May, from eight to five, and we are sorry for the hammering. '.repeat(4)}`)).join()).not.toContain('Dear neighbours,')
  })
  it('"hay" is "nice" too', async () => {
    mind = () => gives('Sương Sớm', 'con thuyền đã có tên')
    expect(await comesOf('bảo Shelf đặt tên cho con thuyền', 'Tên hay nhất là Sương Sớm.')).toEqual(['Shelf xong rồi: Sương Sớm.'])
    mind = () => gives('Sương Sớm', '')
    expect((await comesOf('bảo Shelf đặt tên cho con thuyền', 'Sương Sớm hay Nắng Mai đều được.')).join()).not.toContain('xong rồi: Sương Sớm.')
  })
  it('a text with no end to its sentences is looked through at once', async () => {
    mind = () => gives('Early Heron\nLow Tide', '')
    const from = vi.getRealSystemTime()
    await comesOf('tell Shelf to find names for the boat', `${'a b '.repeat(25_000)} Early Heron, Low Tide`)
    expect(vi.getRealSystemTime() - from).toBeLessThan(1_000)
  })
  it.each(['Call 5551234567 for a table.', 'Book at https://example.com/t today.'])('and never with a hole: "%s"', async (words) => {
    mind = () => gives(words, 'there is a line on how to book a table')
    expect((await comesOf('tell Shelf to write a line on how to book a table', words)).join()).not.toMatch(/Call for|Book at today/)
  })

  it('but a question of its own stays a decision, whatever the model makes of it', async () => {
    mind = () => done('the photo is up')
    expect(await comesOf('tell Shelf to use the photo from the launch', 'The photo is up. Should the old one go?')).toEqual([])
    mind = () => done('', 'no')
    expect(await comesOf('tell Shelf to use the photo from the launch', 'Please tell me which photo you mean.')).toEqual([])
    // One opened while the sentence was being made.
    mind = () => { open = [{ id: 'd1', agent: reader.agents().at(-1)!.id, message: 99 } as Decision]; return done('the new photo is up') }
    expect(await comesOf('tell Shelf to use the photo from the launch', 'The new photo is up.')).toEqual([])
  })

  it('and only as they stand in the agent\'s own: else it is the news', async () => {
    mind = () => gives('Late Heron', 'the boat has its name, Early Heron')
    expect(await comesOf('tell Shelf to name the rowing boat', 'Early Heron')).toEqual(['Shelf is done: the boat has its name, Early Heron.'])
    // Nor what nobody can listen to, or what is heard with a hole.
    mind = () => gives('See notes/boat.md for it', 'the boat has its name')
    expect(await comesOf('tell Shelf to name the rowing boat', 'The boat has its name. See notes/boat.md for it')).toContain('Shelf is done: the boat has its name.')
    // Too long for one breath, though the model thought it short.
    const poem = 'Snow on the gate and snow on the wall, and nobody out to see it fall. '.repeat(4).trim()
    mind = () => gives(poem, 'four lines on snow that nobody sees')
    expect(await comesOf('tell Shelf to write a few lines on snow', `${poem} Nobody sees the four lines on snow.`)).toContain('Shelf is done: four lines on snow that nobody sees. More on its screen.')
  })

  it('whatever those words say of what cannot be done', async () => {
    mind = () => gives('Why did the scarecrow stay home? He could not find his hat.')
    expect(await comesOf('tell Shelf to write a joke about a scarecrow', '**Why did the scarecrow stay home?** He could not find his hat.')).toEqual(['Shelf is done: Why did the scarecrow stay home? He could not find his hat.'])
    mind = () => gives('long', 'a poem about a winter that never ends')
    expect(await comesOf('tell Shelf to write a poem about the winter', 'The lake is still, the path is white,\nwe cannot see the gate at night.\n\nThe frost has come and will not go,\nand all the garden sleeps in snow.\n\nThe winter has no end this year,\nand still we hope that spring is near.')).toContain('Shelf is done: a poem about a winter that never ends. More on its screen.')
    // Beside them it does count.
    mind = () => gives('Early Heron')
    expect(await comesOf('tell Shelf to name both boats', 'Early Heron. I could not find a name for the second one.')).toEqual(['Shelf says: I could not find a name for the second one.'])
  })

  it('also as the answer to a question of theirs', async () => {
    const shelf = reader.add('Shelf'), heard = 'ask Shelf can you think of a riddle about a clock'
    mind = () => gives('What has hands and never claps? A clock.')
    reader.write(shelf, 'person', `Can you think of a riddle about a clock?\n\nWhat I said aloud to Chief: "${heard}"`, { state: 'working' })
    tell({ t: iso(), heard, sent: [{ agent: shelf.id, ok: true, went: 'Can you think of a riddle about a clock?' }] })
    ends(shelf, 'What has hands and never claps? A clock.')
    await pass(10_000)
    expect(said()).toEqual(['Shelf says: What has hands and never claps? A clock.'])
  })
})

describe('a made-up day, far busier than a real one', () => {
  it('has news of each order that is done, and of nothing else', async () => {
    const team = Object.fromEntries(['Shelf', 'Porch', 'Kettle', 'Brush', 'Canvas', 'Ember', 'Steps', 'Gentle', 'Pumps', 'Timetable'].map((name) => [name, reader.add(name)]))
    mind = () => done('the new list is on the page')
    const DONE = 'The new list is on the page now.'
    /** At this minute of the day from nine: an order through Chief, one they typed, one of another agent's, or an end. */
    const day: Array<[number, string, 'chief' | 'typed' | 'other' | 'ends', string?, Partial<ChiefAgent>?]> = [
      [2, 'Shelf', 'chief'], [3, 'Porch', 'chief'], [4, 'Kettle', 'typed'], [9, 'Shelf', 'ends', DONE], [12, 'Porch', 'ends', DONE], [14, 'Kettle', 'ends', DONE], [15, 'Brush', 'chief'], [16, 'Canvas', 'chief'], [17, 'Ember', 'chief'], [21, 'Brush', 'ends', 'Which brush, the wide one or the thin one?', { state: 'asking' }], [22, 'Brush', 'chief'],
      [25, 'Canvas', 'ends', DONE], [31, 'Brush', 'ends', DONE], [33, 'Ember', 'ends', 'It broke.', { state: 'failed' }], [35, 'Ember', 'chief'], [50, 'Steps', 'other'], [55, 'Steps', 'ends', DONE], [58, 'Ember', 'ends', DONE], [70, 'Shelf', 'chief'], [75, 'Shelf', 'chief'], [90, 'Shelf', 'ends', DONE], [100, 'Gentle', 'typed'], [130, 'Gentle', 'ends', DONE],
      [140, 'Pumps', 'chief'], [150, 'Pumps', 'ends', 'The pumps are set. Should the old plan go?'], [152, 'Pumps', 'chief'], [170, 'Pumps', 'ends', DONE], [180, 'Timetable', 'chief'], [181, 'Kettle', 'chief'], [182, 'Porch', 'chief'], [200, 'Timetable', 'ends', DONE], [203, 'Kettle', 'ends', DONE], [206, 'Porch', 'ends', DONE],
      [240, 'Canvas', 'chief'], [250, 'Canvas', 'other'], [270, 'Canvas', 'ends', DONE], [300, 'Steps', 'chief'], [330, 'Steps', 'ends', DONE], [331, 'Steps', 'typed'], [350, 'Steps', 'ends', DONE], [360, 'Gentle', 'chief'], [400, 'Gentle', 'ends', DONE], [420, 'Shelf', 'other'], [440, 'Shelf', 'ends', DONE], [450, 'Brush', 'chief'], [470, 'Brush', 'ends', DONE],
    ]
    const news = new Set<string>()
    onChanged = () => { for (const { id } of reports.rows()) news.add(id) }
    let at = 0
    for (const [minute, name, what, text, more] of day) {
      await pass((minute - at) * MINUTE)
      at = minute
      const agent = team[name]
      if (what === 'chief') order(agent, `tell ${name} to do what is next`)
      else if (what === 'ends') ends(agent, text!, more)
      else reader.write(agent, what === 'typed' ? 'person' : 'other', 'do what is next', { state: 'working' })
    }
    await pass(30 * MINUTE)
    const orders = day.filter(([, , what]) => what === 'chief').length, over = day.filter(([, , what]) => what === 'ends').length
    // The nine others: three were typed, three were another agent's orders, two asked back and one failed.
    expect({ orders, ends: over, news: news.size }).toEqual({ orders: 18, ends: 22, news: 13 })
  })
})

/** What they asked for is said whole, so a password would have been heard by everybody in the room. */
describe('what opens something', () => {
  const VALUE = 'Tulip-Bridge-58', KEPT = 'Lamp has it ready, on its screen.'
  const whole = (words: string) => () => JSON.stringify({ done: 'yes', words, said: `the new one is ${words}` })
  it.each([
    ['tell Lamp to make me a password for the guest wifi', `Here it is: ${VALUE}`, KEPT], ['tell Lamp to pick a door code', 'Here it is: 7314', KEPT], ['tell Lamp to make something for the guests to sign in with', `The password is ready.\n\n${VALUE}`, KEPT],
    ['bảo Lamp tạo mật khẩu wifi cho khách', `Đây: ${VALUE}`, 'Nó ở trên màn hình của Lamp.'],
  ])('"%s": only that it is there', async (heard, answer, says) => {
    const lamp = reader.add('Lamp')
    order(lamp, heard); mind = whole(answer.split(/[: \n]+/).at(-1)!); ends(lamp, answer); await pass(10_000)
    expect(said()).toEqual([says])
  })
  it.each(['{"done":"yes","words":"long","said":"a password with flowers, Tulip-Bridge-58"}', 'no json at all'])('whatever the model writes: %s', async (written) => {
    const lamp = reader.add('Lamp')
    order(lamp, 'tell Lamp to make me a password for the guest wifi'); mind = () => written; ends(lamp, `Here it is: ${VALUE}`); await pass(10_000)
    expect(said()).toEqual([KEPT])
  })
  it('nor in the words of one that could not', async () => {
    const lamp = reader.add('Lamp')
    order(lamp, 'tell Lamp to change the guest wifi password'); mind = () => done(`the password is still ${VALUE}`, 'cannot'); ends(lamp, `I could not change it. It is still ${VALUE}.`); await pass(10_000)
    expect(said()).toEqual(['Lamp could not do it. More on its screen.'])
  })
  it.each([['tell Lamp to change the guest wifi password', 'Done.', 'Lamp has done it.'], ['tell Lamp to delete the old door code', 'I changed the password.', 'Lamp has done it.'], ['bảo Lamp đổi mật khẩu wifi', 'Đổi xong rồi.', 'Lamp làm xong rồi.']])('but that a change of one is done is told, and nothing of a screen: "%s" "%s"', async (heard, words, told) => {
    const lamp = reader.add('Lamp')
    order(lamp, heard); mind = () => done('it is changed'); ends(lamp, words); await pass(10_000)
    expect(said()).toEqual([told])
  })
  it('nor as it is made longer, which names it no more', async () => {
    const lamp = reader.add('Lamp')
    order(lamp, 'tell Lamp to make me a password for the guest wifi'); mind = whole(VALUE); ends(lamp, `Here it is: ${VALUE}`); await pass(60_000)
    order(lamp, 'tell Lamp to make it longer'); mind = whole(`${VALUE}-Cloud`); ends(lamp, `Here it is: ${VALUE}-Cloud`); await pass(10_000)
    expect(said().at(-1)).toBe(KEPT)
    for (const then of ['tell Lamp to use three words', 'tell Lamp to go ahead']) {
      order(lamp, then); mind = whole('Amber-Kettle-58'); ends(lamp, 'Here it is: Amber-Kettle-58'); await pass(60_000)
      expect(said().at(-1)).toBe(KEPT)
    }
    order(lamp, 'tell Lamp to find a title for the spring story'); mind = whole('Late Tulips'); ends(lamp, 'Here it is: Late Tulips'); await pass(10_000)
    expect(said().at(-1)).toBe('Lamp is done: Late Tulips.')
  })
  it('that one is missing is no secret, and what failed is told', async () => {
    const lamp = reader.add('Lamp')
    order(lamp, 'tell Lamp to send the letters'); mind = () => done('the key is missing', 'cannot'); ends(lamp, 'I could not send them: the key is missing.'); await pass(10_000)
    expect(said()).toEqual(['Lamp could not do it: the key is missing.'])
  })
  describe('a few odd words to a question for words', () => {
    const ask = async (question: string, words: string, tongue: 'ask' | 'hỏi' = 'ask'): Promise<string | undefined> => {
      const lamp = reader.agents().find(({ name }) => name === 'Lamp') ?? reader.add('Lamp'), heard = `${tongue} Lamp ${question}`
      reader.write(lamp, 'person', question, { state: 'working' }); tell({ t: iso(), heard, sent: [{ agent: lamp.id, ok: true, went: question }] }); ends(lamp, words); await pass(10_000)
      return said().at(-1)
    }
    beforeEach(() => { judged = []; lets = async () => true })
    it('are said where the model is sure that they open nothing, and the answer is the agent\'s own', async () => {
      expect(await ask('What do I say as I raise the glass?', 'Long summers')).toBe('Lamp says: Long summers.')
      expect(judged).toEqual([{ asked: 'What do I say as I raise the glass?', words: 'Long summers' }])
    })
    it('and else are on the screen: it says so, it fails, or nobody can tell', async () => {
      for (const one of [async () => false, async () => { throw new Error('away') }]) { lets = one; expect(await ask('Which word gets a child from the school?', 'Copper heron')).toBe(KEPT) }
      expect(await ask('Gặp bác bảo vệ thì nói gì?', 'Sen hồng', 'hỏi')).toBe('Nó ở trên màn hình của Lamp.')
      expect(asked).toEqual([])
    })
    it.each(['Sure, copper heron.', 'Copper heron. Anything else?', 'Right, copper heron.'])('whatever stands beside them: "%s"', async (words) => {
      lets = async () => false
      expect(await ask('Which word gets a child from the school?', words)).toBe(KEPT)
    })
    it('and never as ready while it still waits for them', async () => {
      lets = async () => false
      expect(await ask('Which word gets a child from the school?', 'Waiting for the school.')).not.toBe(KEPT)
    })
    it('and where more was written behind them', async () => {
      const lamp = reader.add('Lamp'), question = 'Which word gets a child from the school?', heard = `ask Lamp ${question}`; lets = async () => false; mind = () => done('the word is copper heron, the same for both')
      reader.write(lamp, 'person', question, { state: 'working' }); tell({ t: iso(), heard, sent: [{ agent: lamp.id, ok: true, went: question }] })
      reader.write(lamp, 'agent', 'Copper heron'); ends(lamp, 'I found it on the list of the school. It is the same for both children.\nNobody has changed it since the spring.'); await pass(10_000)
      expect(said()).toEqual([KEPT])
    })
    it('and no everyday answer waits for it', async () => {
      for (const [question, words] of [['Which bird is on the cover?', 'Grey heron'], ['What does the function return?', '404'], ['Is the cover ready?', 'Yes, since nine.'], ['What do I tell the neighbours?', 'The noise is over on Friday.'], ['What did the build say?', 'All green']] as const) expect(await ask(question, words)).toBe(`Lamp says: ${words.replace(/\.$/, '')}.`)
      expect(judged).toEqual([])
    })
    it('also as an order, and as it is made longer', async () => {
      const lamp = reader.add('Lamp'); lets = async () => false
      order(lamp, 'tell Lamp to find out which word they use at the school'); mind = whole('Copper heron'); ends(lamp, 'Copper heron'); await pass(60_000)
      order(lamp, 'tell Lamp to make it longer'); mind = whole('Copper heron lake'); ends(lamp, 'Copper heron lake'); await pass(60_000)
      expect(said().at(-1)).toBe(KEPT)
      order(lamp, 'tell Lamp to name the boat'); mind = whole('Late Tulips'); ends(lamp, 'Late Tulips'); await pass(10_000)
      expect(said().at(-1)).toBe('Lamp is done: Late Tulips.')
      expect(judged.map(({ words }) => words)).toEqual(['Copper heron', 'Copper heron lake'])
    })
  })
  it('nor in its own words, with no model', () => {
    expect(ownReport({ order: 'make a password for the guest wifi', words: `The guest wifi has ${VALUE} now.`, tongue: 'en' })).toBeUndefined()
  })
})
