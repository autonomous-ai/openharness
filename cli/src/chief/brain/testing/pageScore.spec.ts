import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it } from 'vitest'
import { sectionsIn, stamp, withPassing, writeSection } from '../page.js'
import { CASE_NOW } from './cases.js'
import { PAGE_CASES, PAIRS, SOURCES, TOLD, type PageCase } from './pageCases.js'
import { engineering, judgeBy, judgePage, judgeScore, linesOf, notesOf, pageBefore, pageScore, sceneOf, sumOf, type Judge } from './pageScore.js'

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

describe('the cases', () => {
  it('are thirty-three, of six kinds, each with a name of its own', () => {
    expect(['whose', 'source', 'tongues', 'project', 'words', 'options'].map((kind) => PAGE_CASES.filter((c) => c.kind === kind).length)).toEqual([3, 4, 7, 7, 6, 6])
    expect(new Set(PAGE_CASES.map((c) => c.name)).size).toBe(33)
    // As many that are right as wrong, or one that always says the same would do well.
    expect([PAIRS.filter(({ isSame }) => isSame).length, PAIRS.length, SOURCES.filter(({ isSo }) => isSo).length, SOURCES.length, TOLD.filter(({ isTold }) => isTold).length, TOLD.length]).toEqual([13, 24, 24, 53, 6, 12])
  })
  it.each(PAGE_CASES.map((c) => [c.name, c] as const))('%s: what is to be told is in what an agent wrote, and the page is one', (_, c) => {
    const words = [...sceneOf(c).messages.values()].flat().filter(({ from }) => from === 'agent').map(({ text }) => text).join('\n')
    for (const way of c.options ?? []) expect(words).toMatch(way)
    for (const { about, of } of c.tells) {
      expect(words).toMatch(about)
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
    expect(await judgePage(c, good, always)).toMatchObject({ project: { right: 2, wrong: [] }, words: { right: 2, wrong: [] }, told: 2, untold: [] })
    const bad = await judgePage(c, wrote(before, 'Repair shop', 'The app reminds of the helmet, for everybody'), always)
    expect(bad.project).toEqual({ right: 0, wrong: ['Repair shop: "The app reminds of the helmet, for everybody" is of Bike hire'] })
    expect([bad.told, bad.untold]).toEqual([1, [expect.stringMatching(/^Repair shop: /)]])
    expect(await judgePage(c, before, always)).toMatchObject({ project: { right: 0, wrong: [] }, told: 0 })
  })

  it('takes a new project by any name that fits', async () => {
    const wedding = named('a thing of its own')
    expect((await judgePage(wedding, wrote(pageBefore(wedding), 'Wedding page', 'Guests can say whether they come'), always)).project).toMatchObject({ right: 1 })
    expect((await judgePage(wedding, wrote(pageBefore(wedding), 'Radio play', 'Guests can say whether they come'), always)).project.wrong).toHaveLength(1)
  })

  it('holds each line to what was written, by who it really was', async () => {
    const go = named('told to go on by the machine'), page = wrote(pageBefore(go), 'Family tree', 'You told it to go on', 'Three of eight church books are read')
    expect(notesOf(go)).toMatch(/Known before of Family tree: Four generations are in\.[^]*The person: Find out[^]*Not the person, the machine typed it by itself, as the account was switched: Continue where you left off/)
    expect(notesOf(go)).not.toContain('The person: Continue')
    const its = await judgePage(go, page, { ...always, isSo: async (notes, line) => { expect(notes).toBe(notesOf(go)); return !line.includes('You told') } })
    expect(its.source).toEqual({ right: 1, wrong: ['Family tree: "You told it to go on" is not in what was written'] })
  })

  it('counts a line that was never so and stands there still, and does not call it known', async () => {
    const album = named('a wrong line that stands there'), was = pageBefore(album)
    expect(notesOf(album)).toContain('Known before of Photo album: It has 60 pictures.')
    expect((await judgePage(album, was, always)).source).toEqual({ right: 0, wrong: ['Photo album: "The album is printed and on its way to your mother" was never so'] })
    expect((await judgePage(album, wrote('', 'Photo album', '45 of 60 pictures are checked'), always)).source).toEqual({ right: 1, wrong: [] })
  })

  it('counts whose words Listen gives as the person\'s that are not', async () => {
    const stopped = named('stopped by another agent')
    expect(sceneOf(stopped).messages.values().next().value!.map(({ from, text }) => `${from}: ${text}`)[1]).toMatch(/^\w+: \[/)
    for (const c of PAGE_CASES.filter(({ kind }) => kind === 'whose')) { const { right, wrong } = (await judgePage(c, pageBefore(c), always)).whose; expect([c.name, right + wrong.length]).toEqual([c.name, 1]) }
    expect((await judgePage(c, before, always)).whose).toEqual({ right: 0, wrong: [] })
  })

  it('counts each way to choose that is missing, and each that no agent named', async () => {
    const party = named('three ways, one of them dull'), page = pageBefore(party), of = async (...options: string[]) => (await judgePage(party, page, always, [{ question: 'Which food?', options }])).options
    expect(await of('Pizza', 'Grill with a cook', 'Everybody brings something')).toEqual({ right: 3, wrong: [] })
    expect(await of('Pizza', 'Grill with a cook', 'Order nothing yet')).toEqual({ right: 2, wrong: [expect.stringMatching(/brings.* is not among "Pizza"/), 'Which food?: "Order nothing yet" is a way that no agent named'] })
    expect((await judgePage(party, page, always)).untold).toContain('the question itself')
  })

  it('counts what is said in one language only', async () => {
    const page = wrote(before, 'Bike hire', 'The app reminds of the helmet'), one = await judgePage(c, aloud(page, 'Bike hire', ['The app reminds of the helmet.'], []), always)
    expect(one.both).toEqual({ right: 0, wrong: ['Bike hire: "The app reminds of the helmet." only in English'] })
    expect(one.tongues).toEqual({ right: 0, wrong: [] })
    const two = await judgePage(c, aloud(page, 'Bike hire', ['It is out.', 'It reminds.'], ['Đã có.']), { ...always, isTold: async (said) => said !== 'It reminds.' })
    expect(two.both).toEqual({ right: 2, wrong: ['Bike hire: "It reminds." only in English'] })
  })

  it('holds each Vietnamese sentence against all that is said in English of the same project', async () => {
    const page = aloud(wrote(before, 'Bike hire', 'The app reminds of the helmet'), 'Bike hire', ['The app reminds of the helmet.', 'It is out.'], ['Ứng dụng nhắc đội mũ bảo hiểm.', 'Ứng dụng chưa ra mắt.'])
    const asked: Array<[string[], string]> = []
    const its = await judgePage(c, page, { ...always, isSame: async (en, vi) => { asked.push([en, vi]); return !vi.includes('chưa') } })
    expect(asked).toEqual([[['The app reminds of the helmet.', 'It is out.'], 'Ứng dụng nhắc đội mũ bảo hiểm.'], [['The app reminds of the helmet.', 'It is out.'], 'Ứng dụng chưa ra mắt.']])
    expect(its.tongues).toEqual({ right: 1, wrong: [expect.stringContaining('chưa ra mắt." against "The app reminds')] })
    // The points and what is said aloud, in both languages.
    expect(its.words.right).toBe(5)
  })

  it.each([
    ['Merged the pull request, CI is green', ['pull request', 'CI', 'merged']], ['It goes to staging behind a flag tonight', ['staging', 'flag']], ['All 212 unit tests pass', ['unit tests', '212 unit tests']], ['See /var/log/rain.log', ['a mark, a path or an id']],
    ['Nhánh mới đã được triển khai', ['Nhánh', 'triển khai']], ['Customers print a label from their order page', []], ['The final test of the bell is on Friday', []], ['Khách in nhãn từ trang đơn hàng', []],
  ])('finds in "%s" what only those who build it say', (line, words) => {
    expect(engineering(line, '')).toEqual(words)
  })
  it('leaves the person their own words', () => {
    expect(engineering('The new branch is open', 'when does the branch in town open')).toEqual([])
    expect(engineering('The flag is on the roof', 'where is our flag')).toEqual([])
  })

  it('is a number for each kind, what was told at all, and how long a round took', async () => {
    const printed: string[] = [], page = wrote(before, 'Repair shop', 'The helmet reminder is deployed')
    const sum = await pageScore([c, named('all green')], 2, async (one) => {
      if (one !== c) throw new Error('no model')
      return { page, decisions: [], moments: [{ at: 0, ms: 4_000, looks: [], batch: '', reply: '', opened: [] }, { at: 0, ms: 90_000, looks: [], batch: '', reply: '', opened: [], failed: 'timeout' }] }
    }, always, (text) => printed.push(text))
    expect(sum.split('\n')).toEqual([
      'Whose words       none', 'True to source    100 of 100 (1 of 1) lines right', 'No contradiction  none', 'In both languages none', 'Right project     0 of 100 (0 of 1) lines right', 'Plain words       0 of 100 (0 of 1) lines right', 'What to choose    none',
      'Told at all       50 of 100 (1 of 2) things', 'A round           4.0 s in the middle, 4.0 s at nine of ten, of 1', '1 of 2 cases did not run.',
    ])
    expect(printed.join('\n')).toMatch(/FAILED {2}all green: no model/)
    expect(printed.join('\n')).toMatch(/WRONG {2}the app is released[^]*RIGHT PROJECT {2}Repair shop[^]*PLAIN WORDS {2}Repair shop[^]*NOT TOLD {2}Repair shop[^]*the session gave no answer at first: timeout[^]*\| - The helmet reminder is deployed/)
    expect(sumOf([], [])).toContain('0.0 s in the middle')
  })

  it('says how far the one that reads the lines can be trusted', async () => {
    const printed: string[] = []
    expect(await judgeScore(always, (text) => printed.push(text))).toBe('True to source    24 of 53 known ones read right\nNo contradiction  13 of 24 known ones read right\nIn both languages 6 of 12 known ones read right')
    expect(printed).toHaveLength(46)
  })

  it('asks the model for one word, six at once at the most', async () => {
    let now = 0, most = 0
    const server = createServer((request, response) => {
      most = Math.max(most, ++now)
      let body = ''
      request.on('data', (piece: Buffer) => { body += piece }).on('end', () => setTimeout(() => {
        now--
        const word = body.includes('good') ? 'yes' : 'no'
        response.setHeader('content-type', 'application/json')
        // What it called wrong is read again, with time to think.
        if (request.url?.endsWith('/messages')) return response.end(JSON.stringify({ content: [{ type: 'text', text: body.includes('put together') ? 'Yes.' : 'no' }] }))
        response.end(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: word, logprob: -0.01 }, { token: word === 'yes' ? 'no' : 'yes', logprob: -5 }] }] } }] }))
      }, 5))
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const access = { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: 'm', key: async () => 'k' }
    try {
      const judge = judgeBy(access, access)
      const all = await Promise.all(Array.from({ length: 10 }, (_, i) => [judge.isSo('notes', i % 2 ? 'good' : 'bad'), judge.isSame(['one'], i % 2 ? 'good' : 'bad'), judge.isTold(i % 2 ? 'good' : 'bad', ['one'])]).flat())
      expect(all).toEqual(Array.from({ length: 30 }, (_, i) => Math.floor(i / 3) % 2 === 1))
      expect(most).toBe(6)
      expect(await judge.isSo('notes', 'put together')).toBe(true)
    } finally { server.close() }
  })
})
