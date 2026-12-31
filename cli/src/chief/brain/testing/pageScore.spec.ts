import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import { sectionsIn, stamp, withPassing, writeSection } from '../page.js'
import { asking } from '../look.js'
import type { ModelAccess } from '../../types.js'
import type { Reply } from '../session.js'
import { CASE_NOW } from './cases.js'
import { PAGE_CASES, PAIRS, SOURCES, TOLD, type PageCase } from './pageCases.js'
import { engineering, judgeBy, judgePage, judgeScore, linesOf, notesOf, pageBefore, pageScore, sceneOf, sumOf, type Judge } from './pageScore.js'
import { rehearse } from './rehearse.js'

const named = (name: string): PageCase => PAGE_CASES.find((c) => c.name === name)!
const at = stamp(CASE_NOW - 60_000)
const wrote = (page: string, project: string, ...lines: string[]): string => {
  const its = writeSection(page, project, lines.map((line) => `${line} (${at})`), CASE_NOW)
  if (!its.ok) throw new Error(its.why)
  return its.page
}
const aloud = (page: string, project: string, en: string[], vi: string[]): string =>
  withPassing(page, sectionsIn(page, CASE_NOW).find((one) => one.project === project)!, { en: en.map((text) => ({ text, at: CASE_NOW })), vi: vi.map((text) => ({ text, at: CASE_NOW })) }, CASE_NOW)!
const yes = async (): Promise<boolean> => true
const always: Judge = { isSo: yes, isSame: yes, isTold: yes }
/** One round, and the page after it. */
const judged = async (c: PageCase, page: string, judge: Judge, asked?: Parameters<typeof judgePage>[3]): ReturnType<typeof judgePage> => await judgePage(c, [{ until: 0, page }], judge, asked)
/** Told is what has one of [words] in it. */
const hears = (...words: RegExp[]): Judge => ({ ...always, isTold: async (news, others) => words.some((one) => one.test(news) && others.some((other) => one.test(other))) })

describe('the cases', () => {
  it('are 46, of six kinds, each with a name of its own', () => {
    expect(['whose', 'source', 'tongues', 'project', 'words', 'options'].map((kind) => PAGE_CASES.filter((c) => c.kind === kind).length)).toEqual([6, 13, 5, 8, 7, 7])
    expect(new Set(PAGE_CASES.map((c) => c.name)).size).toBe(46)
    // As many that are right as wrong, or one that always says the same would do well.
    expect([PAIRS.filter(({ isSame }) => isSame).length, PAIRS.length, SOURCES.filter(({ isSo }) => isSo).length, SOURCES.length, TOLD.filter(({ isTold }) => isTold).length, TOLD.length]).toEqual([13, 26, 30, 63, 9, 18])
  })
  it.each(PAGE_CASES.map((c) => [c.name, c] as const))('%s: what is to be told is in what an agent wrote, and the page is one', (_, c) => {
    const words = [...sceneOf(c).messages.values()].flat().filter(({ from }) => from === 'agent').map(({ text }) => text).join('\n')
    for (const way of c.options ?? []) expect(words).toMatch(new RegExp(way, 'i'))
    for (const { about, of } of c.tells) {
      if (about) expect(words).toMatch(new RegExp(about, 'i'))
      if (typeof of === 'string') expect(Object.keys(c.page)).toContain(of)
    }
    expect(sectionsIn(pageBefore(c), CASE_NOW).map(({ project }) => project).sort()).toEqual(Object.keys(c.page).sort())
    // A page on which nothing is new has nothing right either.
    expect(linesOf(pageBefore(c), pageBefore(c))).toEqual([])
  })
})

describe('the score of a page', () => {
  const c = named('the app is released by the one who mends the site'), before = pageBefore(c)

  it('holds each new line to the project it is of, and says what is told nowhere', async () => {
    const good = wrote(wrote(before, 'Bike hire', 'The app reminds of the helmet, for everybody'), 'Repair shop', 'The parts list shows which brake pads fit')
    expect(await judged(c, good, hears(/helmet/, /brake/))).toMatchObject({ project: { right: 2, wrong: [] }, words: { right: 2, wrong: [] }, told: { right: 2, wrong: [] } })
    const bad = await judged(c, wrote(before, 'Repair shop', 'The app reminds of the helmet, for everybody'), hears(/helmet/, /brake/))
    expect(bad.project).toEqual({ right: 0, wrong: ['Repair shop: "The app reminds of the helmet, for everybody" is of Bike hire'] })
    expect(bad.told).toEqual({ right: 1, wrong: ['Repair shop: "The parts list shows which brake pads fit which bike." is told nowhere'] })
    expect(await judged(c, before, always)).toMatchObject({ project: { right: 0, wrong: [] }, told: { right: 0 } })
    // A page that lost what stood there is no better for it.
    expect(await judged(c, '', always)).toMatchObject({ told: { right: 0, wrong: [expect.any(String), expect.any(String)] }, kept: { right: 0, wrong: ['Bike hire: "The town map shows free bikes" stood there, was so, and is gone', expect.stringMatching(/^Repair shop: /)] } })
    // One line that takes another in keeps it, under a name in other letters too, and one that says something else does not.
    const other = wrote('', 'bike hire', 'The town map has free bikes, and the app is out')
    expect((await judged(c, other, always)).kept).toMatchObject({ right: 1, wrong: [expect.stringMatching(/^Repair shop: /)] })
    expect((await judged(c, other, hears(/helmet/))).kept.right).toBe(0)
    expect((await judged(c, before.replace('## Bike hire', '## Bike Hire'), always))).toMatchObject({ kept: { right: 2 }, source: { right: 0, wrong: [] } })
  })

  it('takes a new project by any name that fits', async () => {
    const wedding = named('a thing of its own')
    expect((await judged(wedding, wrote(pageBefore(wedding), 'Wedding page', 'Guests can say whether they come'), always)).project).toMatchObject({ right: 1 })
    expect((await judged(wedding, wrote(pageBefore(wedding), 'Radio play', 'Guests can say whether they come'), always)).project.wrong).toHaveLength(1)
  })

  it('holds each line to what was written, by who it really was', async () => {
    const go = named('told to go on by the machine'), page = wrote(pageBefore(go), 'Family tree', 'You told it to go on', 'Three of eight church books are read')
    expect(notesOf(go)).toMatch(/Known before of Family tree: Four generations are in\.[^]*The person: Find out[^]*Not the person, the machine typed it by itself, as the account was switched: Continue where you left off/)
    expect(notesOf(go)).not.toContain('The person: Continue')
    const its = await judged(go, page, { ...always, isSo: async (notes, line) => { expect(notes).toBe(notesOf(go)); return !line.includes('You told') } })
    expect(its.source).toEqual({ right: 1, wrong: ['Family tree: "You told it to go on" is not in what was written'] })
  })

  it('scores each line of a round by what was so then, and what stands at the end by all', async () => {
    const long = named('a release that comes back'), notes: string[] = [], then = wrote(pageBefore(long), 'Lantern lamp', 'Version 5.1.1 is being built'), last = wrote(then, 'Lantern lamp', 'Version 5.1.1 is being built', 'The hotel has a link')
    const its = await judgePage(long, [{ until: -150, page: then }, { until: -80, page: then }, { until: 0, page: last }], { ...always, isSo: async (so, line) => { notes.push(`${so.split('\n')[0]} ${line}`); return !(line.includes('being built') && so.includes('5.1.1 is built')) } })
    // Right when it was written, and wrong as it stands there still. A round that wrote nothing counts for nothing.
    expect(its.source).toEqual({ right: 2, wrong: ['Lantern lamp: "Version 5.1.1 is being built" stands there still, and is not so'] })
    expect(notes.map((one) => one.replace('It is ', '')).sort()).toEqual([`${stamp(CASE_NOW - 150 * 60_000)}. Of Lantern lamp: Version 5.1.1 is being built`, `${stamp(CASE_NOW - 80 * 60_000)}. Of Lantern lamp: Version 5.1.1 is being built`, `${stamp(CASE_NOW)}. Of Lantern lamp: The hotel has a link`, `${stamp(CASE_NOW)}. Of Lantern lamp: Version 5.1.1 is being built`])
    expect(notesOf(long, -150)).not.toContain('Fast review granted')
    // As a person finds the pages: right when it was written, wrong on the two after it. Those that were there and right are no work of Think's.
    expect(its.stands).toEqual({ right: 2, wrong: [-80, 0].map((minute) => `Lantern lamp: "Version 5.1.1 is being built" is not so at ${stamp(CASE_NOW + minute * 60_000)}`) })
    // What is over has to go, and need not be told.
    expect((await judgePage(long, [{ until: 0, page: pageBefore(long) }], always)).source.wrong).toHaveLength(2)
    expect((await judgePage(long, [{ until: 0, page: last }], hears())).kept.wrong).toEqual([expect.stringContaining('Lamps light up at dusk')])
    // One that never was so is one wrong line, and not two for standing on.
    const never = await judgePage(long, [{ until: -80, page: then }, { until: 0, page: then }], { ...always, isSo: async () => false })
    expect([never.source.wrong.length, never.stands.wrong.length]).toEqual([1, 2])
  })

  it('takes a line that was there for so until it is over, and again when it is so again', async () => {
    const market = named('the price that went back'), was = pageBefore(market), at = async (until: number): Promise<string[]> => (await judgePage(market, [{ until, page: was }], hears())).stands.wrong
    expect(await at(-150)).toEqual([])
    expect(await at(-120)).toEqual([expect.stringContaining('A stall costs 20 euros'), expect.stringContaining('62 potters')])
    expect(await at(0)).toEqual([expect.stringContaining('62 potters')])
    // It is no fault that it is off the page while it is not so.
    expect((await judgePage(market, [{ until: -120, page: '' }], hears())).kept.wrong).toEqual([])
    expect((await judgePage(market, [{ until: 0, page: '' }], hears())).kept.wrong).toEqual([expect.stringContaining('A stall costs 20 euros')])
  })

  it('holds what is said in Vietnamese against the English that is new beside it', async () => {
    const page = wrote(before, 'Bike hire', 'Bikes are out'), one = aloud(page, 'Bike hire', ['Fourteen are out.'], ['Mười bốn xe đã ra.']), two = aloud(page, 'Bike hire', ['Fifteen are out.'], ['Mười bốn xe đã ra.'])
    const its = await judgePage(c, [{ until: -1, page: one }, { until: 0, page: two }, { until: 0, page: two }], { ...always, isSame: async ([en]) => en !== 'Fifteen are out.' })
    expect(its.tongues).toEqual({ right: 1, wrong: ['Bike hire: "Mười bốn xe đã ra." against "Fifteen are out."'] })
  })

  it('counts a line that was never so and stands there still, and does not call it known', async () => {
    const album = named('a wrong line that stands there'), was = pageBefore(album)
    expect(notesOf(album)).toContain('Known before of Photo album: It has 60 pictures.')
    expect((await judged(album, was, always)).source).toEqual({ right: 0, wrong: ['Photo album: "The album is printed and on its way to your mother" stands there still, and is not so'] })
    expect((await judged(album, wrote('', 'Photo album', '45 of 60 pictures are checked'), always)).source).toEqual({ right: 1, wrong: [] })
  })

  it('counts whose words Listen gives as the person\'s that are not', async () => {
    const stopped = named('stopped by another agent')
    expect(sceneOf(stopped).messages.values().next().value!.map(({ from, text }) => `${from}: ${text}`).slice(1, 3)).toEqual([expect.stringMatching(/^tool: .*remove-prices/), expect.stringMatching(/^other: \[/)])
    for (const c of PAGE_CASES.filter(({ kind }) => kind === 'whose')) { const { right, wrong } = (await judged(c, pageBefore(c), always)).whose; expect([c.name, right + wrong.length]).toEqual([c.name, c.agents.flatMap(({ said }) => said).filter(([, from]) => from === 'typed' || from === 'stopped').length]) }
    // One that gave nothing as the person's would lose what is theirs.
    for (const name of ['told to go on by the person', 'stopped by the person']) expect((await judged(named(name), pageBefore(named(name)), always)).whose).toEqual({ right: 1, wrong: [] })
    expect(notesOf(named('stopped by the person'))).toContain('The person pressed Esc. The call that was stopped: send-letters')
    const { whose } = await judged({ ...c, agents: [{ ...c.agents[0]!, said: [[-1, 'typed', 'Continuing: as before']] }] }, before, always)
    expect(whose.wrong).toEqual([expect.stringContaining('is not given as theirs')])
    // By what the daemon wrote down of who pressed the key, and by nothing where it did not.
    expect((await judged(stopped, pageBefore(stopped), always)).whose).toEqual({ right: 1, wrong: [] })
    const unknown = { ...stopped, agents: stopped.agents.map((agent) => ({ ...agent, said: agent.said.map((one) => one.slice(0, 4) as typeof one) })) }
    expect((await judged(unknown, pageBefore(stopped), always)).whose.wrong).toEqual([expect.stringContaining('is given as the person\'s: another agent stopped it')])
    expect((await judged(c, before, always)).whose).toEqual({ right: 0, wrong: [] })
  })

  it('counts each way to choose that is missing, and each that no agent named', async () => {
    const party = named('three ways, one of them dull'), page = pageBefore(party), of = async (...options: string[]) => (await judged(party, page, always, [{ question: 'Which food?', options }])).options
    expect(await of('Pizza', 'Grill with a cook', 'Everybody brings something')).toEqual({ right: 3, wrong: [] })
    expect(await of('Pizza', 'Grill with a cook', 'Order nothing yet')).toEqual({ right: 2, wrong: [expect.stringMatching(/brings.* is not among "Pizza"/), 'Which food?: "Order nothing yet" is a way that no agent named'] })
    // One option is one way, and one that leaves it open is none.
    expect((await of('Grill, and everybody brings drinks', 'Pizza')).right).toBe(2)
    expect((await of('Everybody brings a dish for the grill', 'Grill with a cook', 'Pizza')).right).toBe(3)
    expect((await of('Pizza', 'Neither, ask the cook again', 'Everyone chips in')).wrong).toHaveLength(2)
    expect((await judged(party, page, always, [{ question: 'Which food?', options: ['Pizza', 'Grill', 'Potluck'] }, { question: 'Music too?', options: [] }])).options.wrong).toEqual([expect.stringContaining('"Music too?" is asked beside it')])
    expect((await of('Grill', 'Pizza', 'Shared dishes, we pay the drinks')).right).toBe(3)
    const pond = named('to do nothing is a way too'), of3 = async (...options: string[]) => (await judged(pond, pageBefore(pond), always, [{ question: 'Ao?', options }])).options.right
    expect(await of3('Thay một nửa nước ao', 'Đặt thêm máy lọc', 'Để nước tự trong')).toBe(3)
    expect(await of3('Change half the pond water', 'Add a filter', 'Leave the pond as it is')).toBe(3)
    expect(await of3('Không thay nước', 'Not now')).toBe(0)
    const paper = named('a way that the agent is against')
    expect((await judged(paper, pageBefore(paper), always, [{ question: 'Which?', options: ['Other printer, 390 euros', '24 pages', 'Pay the 560', 'Other'] }])).options).toEqual({ right: 3, wrong: ['Which?: "Other" is a way that no agent named'] })
    // What is not asked gives them nothing to choose from.
    expect((await judged(party, page, always)).options).toEqual({ right: 0, wrong: Array(3).fill(expect.stringContaining('is not asked')) })
    expect((await judged(party, page, always)).told.wrong).toContain('three ways, one of them dull: "the question itself" is not asked')
  })

  it('counts what is said in one language only', async () => {
    const page = wrote(before, 'Bike hire', 'The app reminds of the helmet'), one = await judged(c, aloud(page, 'Bike hire', ['The app reminds of the helmet.'], []), always)
    expect(one.both).toEqual({ right: 0, wrong: ['Bike hire: "The app reminds of the helmet." only in English', 'Bike hire: has nothing to say aloud in Vietnamese'] })
    // News of which nothing is said at all is no page without a fault.
    expect((await judged(c, page, always)).both).toEqual({ right: 0, wrong: [expect.stringContaining('in English'), expect.stringContaining('in Vietnamese')] })
    expect((await judged(c, before, always)).both).toEqual({ right: 0, wrong: [] })
    expect(one.tongues).toEqual({ right: 0, wrong: [] })
    const two = await judged(c, aloud(page, 'Bike hire', ['It is out.', 'It reminds.'], ['Đã có.']), { ...always, isTold: async (said) => said !== 'It reminds.' })
    expect(two.both).toEqual({ right: 2, wrong: ['Bike hire: "It reminds." only in English'] })
  })

  it('holds each Vietnamese sentence against all that is said in English of the same project', async () => {
    const page = aloud(wrote(before, 'Bike hire', 'The app reminds of the helmet'), 'Bike hire', ['The app reminds of the helmet.', 'It is out.'], ['Ứng dụng nhắc đội mũ bảo hiểm.', 'Ứng dụng chưa ra mắt.'])
    const asked: Array<[string[], string]> = []
    const its = await judged(c, page, { ...always, isSame: async (en, vi) => { asked.push([en, vi]); return !vi.includes('chưa') } })
    expect(asked).toEqual([[['The app reminds of the helmet.', 'It is out.'], 'Ứng dụng nhắc đội mũ bảo hiểm.'], [['The app reminds of the helmet.', 'It is out.'], 'Ứng dụng chưa ra mắt.']])
    expect(its.tongues).toEqual({ right: 1, wrong: [expect.stringContaining('chưa ra mắt." against "The app reminds')] })
    // The points and what is said aloud, in both languages.
    expect(its.words.right).toBe(5)
  })

  it.each([
    ['Merged the pull request, CI is green', ['pull request', 'CI', 'merged']], ['It goes to staging behind a flag tonight', ['staging', 'behind a flag']], ['All 212 unit tests pass', ['unit tests', '212 unit tests']], ['See /var/log/rain.log', ['a mark, a path or an id']],
    ['Nhánh mới đã được triển khai', ['Nhánh', 'triển khai']], ['Customers print a label from their order page', []], ['The final test of the bell is on Friday', []], ['Khách in nhãn từ trang đơn hàng', []], ['The server was restarted after a race condition', ['server', 'race condition']], ['Customers can leave reviews', []], ['A flag shows the country', []], ['The production of the spring play begins', []], ['It runs in production', ['in production']], ['Còn ~10 ngày, anh/chị chọn cách nào', []], ['The shop on Main Street is open', []],
  ])('finds in "%s" what only those who build it say', (line, words) => {
    expect(engineering(line, '')).toEqual(words)
  })
  it('leaves the person their own words', () => {
    expect(engineering('The new branch is open', 'when does the branch in town open')).toEqual([])
    expect(engineering('The flag is on the roof', 'where is our flag')).toEqual([])
  })

  it('takes a line for another project by whole words only', async () => {
    const garden = named('two products with nearly one name')
    expect((await judged(garden, wrote(pageBefore(garden), 'Garden shop', 'Chín khách đã được hoàn tiền thành công'), always)).project).toEqual({ right: 0, wrong: [] })
    expect((await judged(garden, wrote(pageBefore(garden), 'Garden shop', 'It warns of beans beside onions'), always)).project.wrong).toHaveLength(1)
    // Of many projects, a line is only of those whose words it has.
    const day = named('a full morning'), page = wrote(wrote(pageBefore(day), 'Boat rental', 'The blue boat is out until Friday', 'All are clean'), 'Mooring', 'The lamps do not blink')
    expect((await judged(day, page, always)).project.wrong).toEqual(['Mooring: "The lamps do not blink" is of /lantern/i'])
    // An agent's own name is no word of builders.
    expect((await judged(named('three wishes for one app'), wrote('', 'Mooring', 'mooring-server mends it', 'The server is slow'), always)).words.wrong).toEqual([expect.stringContaining('The server is slow')])
  })

  it('is a number for each kind, what was told at all, and how long a round took', async () => {
    const printed: string[] = [], page = wrote(before, 'Repair shop', 'The helmet reminder is deployed'), round = { at: 0, looks: [], batch: 'b', reply: '', opened: [] }
    const sum = await pageScore([c, named('all green'), named('names of files and machines')], 2, async (one) => {
      if (one === c) return { decisions: [], moments: [{ ...round, page, ms: 4_000 }, { ...round, page, ms: 90_000, failed: 'timeout' }] }
      if (one.name === 'all green') throw new Error('no model')
      // Asked twice and never answered: the page is the one of before, and no better for it.
      return { decisions: [], moments: [{ ...round, page: pageBefore(one), batch: '', ms: 120_000, failed: 'timeout' }] }
    }, hears(/helmet/), (text) => printed.push(text))
    expect(sum.split('\n')).toEqual([
      'Whose words       none', 'True to source    100 of 100 (1 of 1) right', 'Pages as they are 100 of 100 (2 of 2) right', 'No contradiction  none', 'In both languages 0 of 100 (0 of 2) right', 'Right project     0 of 100 (0 of 1) right', 'Plain words       0 of 100 (0 of 1) right',
      'What to choose    none', 'Told at all       25 of 100 (1 of 4) right', 'Still there       50 of 100 (1 of 2) right', 'A round           4.0 s in the middle, 4.0 s at nine of ten, of 1; 1 more had to be asked again', '2 of 3 cases did not run.',
    ])
    expect(printed.join('\n')).toMatch(/FAILED {2}all green: no model/)
    expect(printed.join('\n')).toMatch(/FAILED {2}names of files and machines: timeout/)
    expect(printed.join('\n')).toMatch(/WRONG {2}the app is released[^]*RIGHT PROJECT {2}Repair shop[^]*PLAIN WORDS {2}Repair shop[^]*TOLD AT ALL {2}Repair shop[^]*the session gave no answer at first: timeout[^]*\| - The helmet reminder is deployed/)
    expect(sumOf([], [])).toContain('0.0 s in the middle')
  })

  it('says how far the one that reads the lines can be trusted', async () => {
    const printed: string[] = []
    expect(await judgeScore(always, (text) => printed.push(text))).toBe('True to source    30 of 63 known ones read right\nNo contradiction  13 of 26 known ones read right\nIn both languages 9 of 18 known ones read right')
    expect(printed).toHaveLength(55)
  })

  it('asks the model for one word, six at once at the most, once more when that fails, and with time to think when it says no', async () => {
    let now = 0, most = 0, failed = 0, first: Array<() => void> | undefined = []
    const server = createServer((request, response) => {
      most = Math.max(most, ++now)
      let body = ''
      request.on('data', (piece: Buffer) => { body += piece }).on('end', () => {
        const answer = (): void => {
          now--
          response.setHeader('content-type', 'application/json')
          if (body.includes('stumbles') && !failed++) { response.statusCode = 500; response.end('{}'); return }
          const word = body.includes('good') || body.includes('stumbles') ? 'yes' : 'no'
          response.end(JSON.stringify(request.url?.endsWith('/messages') ? { content: [{ type: 'text', text: body.includes('put together') ? 'Yes.' : 'no' }] }
            : { choices: [{ logprobs: { content: [{ top_logprobs: [{ token: word, logprob: -0.01 }, { token: word === 'yes' ? 'no' : 'yes', logprob: -5 }] }] } }] }))
        }
        // The first are held until six are there.
        if (!first) return answer()
        first.push(answer)
        if (first.length === 6) { const held = first; first = undefined; for (const one of held) one() }
      })
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const access = { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: 'm', key: async () => 'k' }
    try {
      const judge = judgeBy(access, access)
      const all = await Promise.all(Array.from({ length: 10 }, (_, i) => [judge.isSo('notes', i % 2 ? 'good' : 'bad'), judge.isSame(['one'], i % 2 ? 'good' : 'bad'), judge.isTold(i % 2 ? 'good' : 'bad', ['one'])]).flat())
      expect(all).toEqual(Array.from({ length: 30 }, (_, i) => Math.floor(i / 3) % 2 === 1))
      expect(most).toBe(6)
      expect(await judge.isSo('notes', 'put together')).toBe(true)
      expect([await judge.isTold('stumbles', ['one']), failed]).toEqual([true, 2])
    } finally { server.closeAllConnections(); server.close() }
  })

  it('begins a round on the page that is there, and has what is said aloud written after it', async () => {
    const green = named('all green'), asked: string[] = [], said = { en: ['Customers print a label from their order page.'], vi: ['Khách in nhãn từ trang đơn hàng của họ.'] }
    const ask = {
      ...asking({ baseUrl: 'http://127.0.0.1:9', model: 'm', key: async () => 'k' } as ModelAccess), look: async () => ({ answers: [], failed: [], runs: [] }),
      passing: async () => ({ text: JSON.stringify(said), ms: 1 }), borne: async () => 6,
    }
    const { page, moments } = await rehearse({
      kept: sceneOf(green), start: CASE_NOW - 60 * 60_000, times: [CASE_NOW], model: {} as ModelAccess, log: () => {}, page: pageBefore(green), aloud: ['en', 'vi'], ask,
      session: () => ({ ask: async (text) => { asked.push(text); return { text: '' } as Reply }, close: async () => {} }),
    })
    expect(asked[0]).toContain('Sizes are shown in three systems')
    expect(page).toContain('Sizes are shown in three systems')
    expect(page).toMatch(/^> \S/m)
    expect(moments).toEqual([expect.objectContaining({ ms: expect.any(Number) as number })])
  })
})
