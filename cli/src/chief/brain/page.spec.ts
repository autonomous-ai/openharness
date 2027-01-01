import { describe, expect, it } from 'vitest'
import { bare, freshPage, leftBehind, lineTime, noMoreIn, PAGE_BYTES, PAGE_MOST, partsNoMoreIn, sectionsOf, stamp, writeSection } from './page.js'

const now = new Date(2026, 11, 29, 14, 30).getTime()
const HOUR = 60 * 60_000
const projects = (text: string): string[] => [...text.matchAll(/^## (.*)$/gm)].map(([, name]) => name!)
const page = (at: number, ...lines: string[]) => lines.map((l) => `${l} (${stamp(at)})`).join('\n')
const written = (...args: Parameters<typeof writeSection>) => {
  const done = writeSection(...args)
  if (!done.ok) throw new Error(done.why)
  return done.page
}

describe('the points of a project that are given no more', () => {
  const none = (had: string[], now: string[]): string[] => noMoreIn(had.map((one) => `- ${one} (29 Dec 13:00)`), now.map((one) => `${one} (29 Dec 14:00)`)).map(bare)
  it.each<[string, string[], string[], string[]]>([
    ['none where each is told anew', ['The sign-in is broken', 'The cart is being built'], ['The sign-in works', 'The cart is built'], []],
    ['one new point tells of one old, the nearest', ['The cart shows a picture', 'The cart shows prices in euros'], ['The cart shows prices in dollars'], ['The cart shows a picture']],
    ['one with no word of its own, unless it stands there', ['It is out now', 'Done'], ['It is out now', 'A new boat came'], ['Done']],
    ['in Vietnamese', ['Giỏ hàng có hình', 'Thuyền trả bằng thẻ'], ['Giỏ hàng có hai hình'], ['Thuyền trả bằng thẻ']],
    ['none where there is no room for it', ['Berths are paid by card'], ['One boat', 'Two lamps', 'Three piers', 'Four ropes', 'Five sails', 'Six oars'], []],
  ])('%s', (_, had, now, gone) => { expect(none(had, now)).toEqual(gone) })
})

describe('the parts of a point that are told no more where it is told anew', () => {
  const none = (had: string[], now: string[]): string[] => partsNoMoreIn(had.map((one) => `${one} (29 Dec 13:00)`), now.map((one) => `${one} (29 Dec 14:00)`))
  const guides = 'All twelve guides go out charged each morning; three changes are being made: the small rooms, the stop button and the long pause'
  it.each<[string, string[], string[], string[]]>([
    ['with the time of its point', [guides], ['The three changes are made: the small rooms, the stop button and the long pause'], ['All twelve guides go out charged each morning (29 Dec 13:00)']],
    ['also where the rest of it is told by one with few of its words', [guides], ['Made and checked, not in use yet: a stop button, a pause that is not so long, and the small rooms, where whoever stands nearest is heard'], ['All twelve guides go out charged each morning (29 Dec 13:00)']],
    ['none where another point tells it', [guides], ['The three changes are made: the small rooms, the stop button and the long pause', 'Every morning all twelve guides go out charged'], []],
    ['none that is told in other words, or is short', ['The blue boat cannot sail to the island today, and the cause is not known'], ['The blue boat sails to the island again'], []],
    ['whole where a name or a number has a dot', ['The boat is mended. Tickets are sold by phone with Mrs. Harper in the office within approx. 3 days'], ['The boat is mended and sails'], ['Tickets are sold by phone with Mrs. Harper in the office within approx. 3 days (29 Dec 13:00)']],
    ['none of a point of one part', ['The blue boat sails to the island at noon'], ['The blue boat sails at nine'], []],
    ['none of a point that is gone whole, or stands as it was', [guides, 'Boats are blue; the harbour master sleeps until noon'], [guides, 'Petrol is sold out'], []],
  ])('%s', (_, had, now, gone) => { expect(none(had, now)).toEqual(gone) })
})

describe('the page', () => {
  it('writes one project and leaves the others as they are', () => {
    const first = written('', 'Coral', page(now - HOUR, 'The login works'), now)
    const both = written(first, 'Harness Pro', page(now, '- The speaker plays long answers', 'Next: the test on the device'), now)
    expect(both).toBe('## Harness Pro\n- The speaker plays long answers (29 Dec 14:30)\n- Next: the test on the device (29 Dec 14:30)\n\n## Coral\n- The login works (29 Dec 13:30)\n')
    expect(written(both, 'harness pro', page(now, 'Done'), now)).toBe('## harness pro\n- Done (29 Dec 14:30)\n\n## Coral\n- The login works (29 Dec 13:30)\n')
    expect(projects(both)).toEqual(['Harness Pro', 'Coral'])
  })

  it('takes its lines as a list, a text, or a list written as a text', () => {
    const lines = ['The login works (29 Dec 14:30)', '- Next: the profile (29 Dec 14:30)']
    for (const said of [lines, lines.join('\n'), JSON.stringify(lines)]) {
      expect(written('', 'Coral', said, now)).toBe('## Coral\n- The login works (29 Dec 14:30)\n- Next: the profile (29 Dec 14:30)\n')
    }
  })

  it('takes a project off when nothing is written for it', () => {
    for (const nothing of ['', [], '[]']) expect(written(written('', 'Coral', page(now, 'Done'), now), 'Coral', nothing, now)).toBe('')
  })

  it('refuses a line with no time, or one that has not come yet', () => {
    expect(writeSection('', 'Coral', 'The login works', now)).toMatchObject({ ok: false, why: expect.stringContaining('(29 Dec 14:30)') })
    expect(writeSection('', 'Coral', page(now + HOUR, 'The login works'), now)).toMatchObject({ ok: false, why: expect.stringContaining('not come yet') })
    expect(writeSection('', ' ', page(now, 'The login works'), now).ok).toBe(false)
  })

  it('refuses a list of everything', () => {
    expect(writeSection('', 'Coral', page(now, ...Array.from({ length: 7 }, (_, i) => `Line ${i}`)), now).ok).toBe(false)
    expect(writeSection('', 'Coral', page(now, 'x'.repeat(300)), now).ok).toBe(false)
  })

  it('drops old news, line by line and then the project', () => {
    const old = `## Coral\n- Old (${stamp(now - 73 * HOUR)})\n- New (${stamp(now)})\n\n## Gone\n- Old (${stamp(now - 100 * HOUR)})\n- No time at all\n`
    expect(freshPage(old, now)).toBe('## Coral\n- New (29 Dec 14:30)\n')
  })

  it('keeps the oldest project by name and one sentence when the page is full', () => {
    let text = ''
    for (let i = 0; i < 40; i++) text = written(text, `Project ${i}`, page(now - (40 - i) * 60_000, 'The guide is ready. ' + 'word '.repeat(36).trim()), now)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(PAGE_BYTES)
    expect(projects(text)[0]).toBe('Project 39')
    expect(projects(text)).toHaveLength(40)
    expect(sectionsOf(text, now).at(-1)).toMatchObject({ project: 'Project 0', lines: ['- The guide is ready. (' + stamp(now - 40 * 60_000) + ')'] })
  })

  it('keeps a dated line even when every project has only one long sentence', () => {
    let text = ''
    for (let i = 0; i < 30; i++) {
      const at = now - (30 - i) * 60_000
      text = written(text, 'Cửa hàng ' + i, page(at, 'Đã giao hàng ' + 'cho khách ở phố cổ '.repeat(10).trim()), now)
    }
    const all = sectionsOf(text, now)
    expect(all).toHaveLength(30)
    expect(all.every(s => s.lines.length === 1 && lineTime(s.lines[0]!, now) !== undefined)).toBe(true)
    expect(Buffer.byteLength(freshPage(text, now))).toBeLessThanOrEqual(PAGE_BYTES)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(PAGE_MOST)
    expect(freshPage(text, now)).toBe(text)
  })

  it('keeps the problem and its original day when a project loses a longer line', () => {
    const at = now - 96 * HOUR
    let text = written('', 'Payments', page(at, 'The cart is broken. ' + 'word '.repeat(35).trim()), now)
    for (let i = 0; i < 40; i++) text = written(text, 'Project ' + i, page(now, 'Stuck: the login fails. ' + 'word '.repeat(36).trim()), now)
    expect(text).toContain('## Payments\n- The cart is broken. (' + stamp(at) + ')')
    expect(projects(text)).toHaveLength(41)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(PAGE_BYTES)
  })

  it('fits long names and keeps the warning at the end of a line', () => {
    const at = now - 96 * HOUR
    const lines = Array.from({ length: 30 }, (_, i) => '## ' + 'ộ'.repeat(58) + i + '\n- ' + page(at, 'Khách hàng ' + 'ở phố cổ '.repeat(18) + 'bị lỗi'))
    const text = freshPage(lines.join('\n\n'), now)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(PAGE_BYTES)
    expect(projects(text)).toHaveLength(30)
    expect(sectionsOf(text, now).every(s => s.lines[0]!.includes('bị lỗi') && lineTime(s.lines[0]!, now) === at)).toBe(true)
  })

  it('keeps the stalled and waiting work past three days, until Think replaces it', () => {
    const then = now - 96 * HOUR
    const old = written('', 'Payments', page(then, 'The cart is broken', 'The refund waits for your approval', 'The receipt is ready'), then)
    const view = freshPage(old, now)
    expect(view).toContain('The cart is broken (' + stamp(then) + ')')
    expect(view).toContain('The refund waits for your approval (' + stamp(then) + ')')
    expect(view).not.toContain('The receipt is ready')
    const fixed = written(old, 'Payments', page(now, 'The cart works again', 'The refund is done'), now)
    expect(freshPage(fixed, now + 73 * HOUR)).toBe('')
    expect(leftBehind(old, fixed, now).map(one => one.text)).toEqual(['The cart is broken', 'The refund waits for your approval', 'The receipt is ready'])
  })

  it('drops done work first even where it is newer and in the same project as unfinished work', () => {
    const old = now - 2 * HOUR, done = 'Done: the receipt is ready. ' + 'word '.repeat(35).trim()
    const before = written('', 'Payments', [page(old, 'Stuck: the cart fails on phones'), page(now, done)], now)
    let full = before
    for (let i = 0; i < 30; i++) full = written(full, 'Project ' + i, page(old + i * 60_000, 'Next: ' + 'word '.repeat(38).trim()), now)
    const more = written(full, 'New', page(now, ...Array.from({ length: 6 }, (_, n) => 'Next: ' + n + ' ' + 'word '.repeat(40).trim())), now)
    expect(Buffer.byteLength(freshPage(more, now))).toBeLessThanOrEqual(PAGE_BYTES)
    expect(Buffer.byteLength(more)).toBeLessThanOrEqual(PAGE_MOST)
    expect(more).toContain('Stuck: the cart fails on phones')
    expect(more).not.toContain(done)
    expect(leftBehind(full, more, now).map(one => one.text)).toContain(done)
  })

  it('leaves all 30 project names when only broken or waiting work fills the page', () => {
    let full = ''
    for (let i = 0; i < 30; i++) {
      const at = now - (30 - i) * 60_000
      full = written(full, 'Project ' + i, page(at, 'Stuck: the login fails. ' + 'word '.repeat(29), 'The checkout waits for your decision. ' + 'word '.repeat(28)), now)
    }
    expect(projects(full)).toHaveLength(30)
    expect(sectionsOf(full, now).every(s => s.lines.length > 0)).toBe(true)
    expect(Buffer.byteLength(freshPage(full, now))).toBeLessThanOrEqual(PAGE_BYTES)
    expect(Buffer.byteLength(full)).toBeLessThanOrEqual(PAGE_MOST)
  })

  it('reads a time of last December in January', () => {
    const january = new Date(2027, 0, 1, 9, 0).getTime()
    expect(lineTime('Shipped (31 Dec 18:00)', january)).toBe(new Date(2026, 11, 31, 18, 0).getTime())
    expect(lineTime('Shipped', january)).toBeUndefined()
  })
})

describe('what leaves the page', () => {
  const at = (h: number) => now - h * HOUR
  const left = (old: string, next: string) => leftBehind(old, next, now).map(({ project, text }) => `${project}: ${text}`)

  it('is each line that is on it no more: too old, for want of room, written anew, or its project taken off', () => {
    const first = written(written('', 'Coral', page(at(60), 'The login works'), at(60)), 'Shop', [page(at(1), 'The cart is broken'), page(at(1), 'Billing waits')], at(1))
    expect(left(first, written(first, 'Shop', [page(now, 'The cart is fixed'), page(now, 'Billing waits')], now))).toEqual(['Shop: The cart is broken'])
    expect(left(first, written(first, 'Shop', '', now))).toEqual(['Shop: The cart is broken', 'Shop: Billing waits'])
    const later = at(1) + 73 * HOUR, old = written(first, 'Pumps', `Three run (${stamp(later)})`, later)
    expect(old).toContain('The cart is broken (' + stamp(at(1)) + ')')
    expect(leftBehind(first, old, later).map(({ text }) => text)).toEqual(['Billing waits', 'The login works'])
    let full = ''
    for (let i = 0; i < 8; i++) full = written(full, `Project ${i}`, page(at(8 - i), ...Array.from({ length: 6 }, (_, n) => `${n} ${'long '.repeat(40)}`)), now)
    const more = written(full, 'Another', page(now, ...Array.from({ length: 6 }, (_, n) => `${n} ${'long '.repeat(40)}`)), now)
    expect(projects(more)).toEqual(['Another', ...projects(full)])
    const remaining = new Map(sectionsOf(more, now).map(s => [s.project, s.lines]))
    const removed = sectionsOf(full, now).flatMap(s => s.lines.filter(line => !remaining.get(s.project)?.includes(line)).map(line => s.project + ': ' + bare(line)))
    expect(removed.length).toBeGreaterThan(0)
    expect(left(full, more)).toEqual(removed)
  })

  it('has the time of its fact with its year, and nothing of what is said aloud', () => {
    const old = '## Shop\n> The shop is nearly there. (31 Dec 23:50)\n- The cart is broken (31 Dec 23:50)\n', morning = new Date(2027, 0, 1, 9).getTime()
    expect(leftBehind(old, '', morning)).toEqual([{ project: 'Shop', text: 'The cart is broken', at: new Date(2026, 11, 31, 23, 50).toISOString() }])
  })

  it('is nothing where the page says the same, at whatever time', () => {
    const old = written('', 'Shop', page(at(3), 'The cart is broken'), now)
    expect(left(old, written(old, 'shop', page(now, 'The cart is broken'), now))).toEqual([])
    expect(left('', old)).toEqual([])
  })
})
