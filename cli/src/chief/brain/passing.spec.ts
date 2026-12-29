import { describe, expect, it } from 'vitest'
import type { Step, Trace } from '../types.js'
import type { Tongue } from './heard.js'
import type { Notes } from './notes.js'
import { sectionsOf, stamp, writeSection } from './page.js'
import { asOf, fromPoints, hasFailed, isBroken, openPassing, passingFaults, passingOf } from './passing.js'
import { PASSING } from './testing/casesPassing.js'
import { passingScore } from './testing/passingScore.js'
import { LookFailed } from './reason.js'

// A Tuesday.
const now = new Date(2026, 11, 29, 14, 30).getTime()
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE
const point = (text: string, ago = 5): string => `- ${text} (${stamp(now - ago * MINUTE)})`
const fault = (said: string, points: string[], project = 'Shop', tongue: Tongue = 'en', ago?: number): string => {
  const { form, claims } = passingFaults(said, { project, points: points.map((one) => point(one, ago)), tongue, now })
  return [...form, ...claims].join('; ')
}
const pageOf = (project: string, ...lines: string[]): string => {
  const done = writeSection('', project, lines.map((one) => one.replace(/^- /, '')), now)
  if (!done.ok) throw new Error(done.why)
  return done.page
}

describe('what one says of a project in passing', () => {
  const live = ['The new menu page is live', 'Next: photos of the cakes']

  it('is one short sentence of what its points say', () => {
    expect(fault('The new menu page is live, photos of the cakes come next.', live)).toBe('')
    expect(fault('The menu page is live now.', live)).toBe('')
    expect(fault('Trang thực đơn mới đã lên, tiếp theo là ảnh bánh.', live, 'Shop', 'vi')).toBe('')
  })

  it.each([
    ['The new menu page of the shop is live and next come photos of all the cakes.', /17 words, 12 at most/],
    ['The menu page is live. Photos come next.', /more than one sentence/],
    ['Is the menu page live?', /a question/],
    ['The menu page v2 is live.', /version number/],
    ['The menu page is live at site/menu.', /only a computer/],
    ['The menu page is merged.', /those who build it/],
    ['The menu page is live and waits for your word.', /told apart/],
    ['The menu page is live with 12 photos.', /says 12/],
    ['The menu page is live since Friday.', /a day in "The menu page is live since Friday" that its points do not/],
    ['Photos of the cakes are ready.', /says "Photos of the cakes are ready", which its points do not/],
    ['The menu page is broken.', /stuck or broken, which its points do not/],
    ['Everything goes well with the shop.', /only says that all is well/],
    ['The menu page is coming along nicely.', /only says that all is well/],
    ['The menu page is live, the signs come next.', /its points say nothing of "the signs come next"/],
    ['Customers love browsing our delicious menu.', /words that its points do not have/],
    ['Trang thực đơn mới đã lên.', /not in English/],
    ['Live.', /says nothing/],
  ])('is not "%s"', (said, why) => {
    expect(fault(said, live)).toMatch(why)
  })

  it('is told all that is wrong with it at once', () => {
    expect(fault('Menu page v2 is merged. Does it wait for you, or for everybody who comes by?', live).split('; ').length).toBeGreaterThan(5)
  })

  it('says something, also where the points are in the other language', () => {
    const points = ['Trang đặt bánh đã lên từ sáng nay']
    expect(fault('All is well.', points, 'Tiệm bánh')).toMatch(/only says that all is well/)
    expect(fault('Mọi thứ đều ổn.', live, 'Shop', 'vi')).toMatch(/only says that all is well/)
    expect(fault('The bakery\'s order page is live.', points, 'Tiệm bánh')).toBe('')
  })

  it('gives nothing a day that has none, and tells of what was done today', () => {
    expect(fault('The menu page went live today.', live)).toBe('')
    expect(fault('Photos of the cakes are due today.', live)).toMatch(/names a day in "Photos of the cakes are due today"/)
    expect(fault('Ảnh bánh phải xong hôm nay.', live, 'Shop', 'vi')).toMatch(/names a day/)
    expect(fault('The menu page went live today.', live, 'Shop', 'en', 26 * 60)).toMatch(/names a day/)
  })

  it('says how much of it, where a part is done', () => {
    const photos = ['600 of the 2,000 photos are sorted by year', 'The last nine come by post']
    expect(fault('The photos are sorted by year.', photos, 'Album')).toMatch(/leaves out how much of it/)
    for (const right of ['Some photos are sorted by year.', '600 photos are sorted by year.', 'Album: 600 of 2,000 sorted by year.', 'Photos sorted by year, 600 of 2,000 so far.', 'The last 9 come by post.']) expect([right, fault(right, photos, 'Album')]).toEqual([right, ''])
  })

  it('keeps apart what is done and what others can see', () => {
    const drawn = ['The menu page is drawn', '41 of the 50 letters are translated']
    expect(fault('The menu page is done.', drawn)).toBe('')
    expect(fault('The menu page is live.', drawn)).toMatch(/says "The menu page is live"/)
    expect(fault('The letters are done.', drawn)).toMatch(/says "The letters are done"/)
    expect(fault('Forty-one of the fifty letters are done.', drawn)).toBe('')
  })

  it('knows a day from the second of two, in Vietnamese', () => {
    const bank = ['The plan has to be with the bank by Thursday', 'Next: the costs of the second oven']
    expect(fault('Kế hoạch phải tới ngân hàng trước thứ Năm.', bank, 'Bakery', 'vi')).toBe('')
    expect(fault('Tiếp theo là chi phí lò nướng thứ hai.', bank, 'Bakery', 'vi')).toBe('')
    expect(fault('Kế hoạch phải tới ngân hàng trước thứ Sáu.', bank, 'Bakery', 'vi')).toMatch(/a day/)
    expect(fault('Trước Friday kế hoạch phải tới ngân hàng.', ['The plan has to be with the bank by Friday'], 'Bakery', 'vi')).toMatch(/in English/)
    expect(fault('Bản tin đã gửi cho 1.240 người.', ['Sent to 1,240 people'], 'Newsletter', 'vi')).toBe('')
    expect(fault('Tám cái cốc đầu tiên tới ngày 4 tháng 1.', ['The first eight cups arrive on 4 January'], 'Cups', 'vi')).toBe('')
    expect(fault('Tám cái cốc đầu tiên tới ngày 4 tháng 2.', ['The first eight cups arrive on 4 January'], 'Cups', 'vi')).toMatch(/says 2/)
  })

  it('says that something is stuck where something is', () => {
    const stuck = ['The new menu page is live', 'Stuck: card payments fail on phones, cause not known']
    expect(fault('The new menu page is live.', stuck)).toMatch(/leaves out that something is stuck/)
    expect(fault('Card payments fail on phones, cause not known.', stuck)).toBe('')
    expect(fault('Thanh toán bằng thẻ trên điện thoại đang bị lỗi.', stuck, 'Shop', 'vi')).toBe('')
    expect(fault('Trang thực đơn mới đã lên.', stuck, 'Shop', 'vi')).toMatch(/leaves out/)
    // In other words than "stuck" it is said too.
    expect(fault('The map is drawn, the city hasn\'t sent the stops.', ['The map is drawn', 'Stuck: the city has not sent the stops'], 'Night bus')).toBe('')
  })

  it('says of nothing that it is done where all is still to come, in either language', () => {
    const next = ['Next: the drawings', 'Next: a printer for 300 copies']
    expect(fault('The drawings are done.', next, 'Manual')).toMatch(/says "The drawings are done"/)
    expect(fault('Bản vẽ đã xong.', next, 'Manual', 'vi')).toMatch(/says "Bản vẽ đã xong", which its points do not/)
    expect(fault('The drawings come next.', next, 'Manual')).toBe('')
    expect(fault('The drawings are not done yet.', next, 'Manual')).toBe('')
  })

  it('knows broken from mended', () => {
    for (const text of ['Stuck: no word from the city', 'The installer fails on a new computer', 'The door is down', 'It does not start on old phones', 'Kẹt: chưa có ảnh', 'Trang đặt bàn bị lỗi']) expect([text, isBroken(text)]).toEqual([text, true])
    for (const text of ['The watering plan failed twice and is fixed', 'The page works again, it was down', 'It no longer crashes', 'Lỗi đặt bàn đã sửa xong', 'The kettle is drawn']) expect([text, isBroken(text)]).toEqual([text, false])
  })

  it('says what failed, where nothing says that it is mended', () => {
    const failed = ['The import failed at noon', 'The songs are chosen']
    expect(fault('The songs are chosen.', failed, 'Choir')).toMatch(/leaves out that something failed/)
    expect(fault('The import failed at noon, the songs are chosen.', failed, 'Choir')).toBe('')
    expect(fault('The songs are chosen.', ['The import failed at noon and works again', 'The songs are chosen'], 'Choir')).toBe('')
  })

  it('says that something is mended only where it is', () => {
    expect(fault('It crashed on old phones, now fixed.', ['The first one crashed on old phones'], 'Phone app')).toMatch(/is mended, which its points do not/)
    expect(fault('The plant list is fixed.', ['The plant list is in order again'], 'Garden')).toBe('')
  })

  it('knows what has failed once from what is stuck now', () => {
    expect([hasFailed('The first one crashed on old phones'), isBroken('The first one crashed on old phones')]).toEqual([true, false])
    expect(hasFailed('It failed twice and is fixed')).toBe(false)
  })

  it('is as it is on the day it is said', () => {
    const yesterday = now - DAY
    expect(asOf('The paint arrives tomorrow.', yesterday, now)).toBe('The paint arrives today.')
    expect(asOf('Sơn về vào sáng mai.', yesterday, now)).toBe('Sơn về vào sáng nay.')
    expect(asOf('It opens on Wednesday.', yesterday, now)).toBe('It opens on Wednesday.')
    for (const over of ['It opens tonight.', 'It broke yesterday.', 'It opens on Monday.', 'Tối nay ra mắt.']) expect([over, asOf(over, yesterday, now)]).toEqual([over, undefined])
    expect(asOf('The paint arrives tomorrow.', now - 2 * DAY, now)).toBeUndefined()
    expect(asOf('It opens tonight.', now - 60 * MINUTE, now)).toBe('It opens tonight.')
  })
})

describe('what code says where nothing was written', () => {
  const of = (project: string, ...lines: string[]) => fromPoints(sectionsOf(pageOf(project, ...lines), now)[0]!, 'en', now)

  it('is the point that matters most, cut to what stands by itself', () => {
    expect(of('Shop', point('The new menu page is live'), point('Stuck: card payments fail on phones since noon, and nobody has found out why that is so far'))).toBe('Card payments fail on phones since noon.')
    expect(of('Shop', point('Next: photos of the cakes'), point('The new menu page is live'))).toBe('The new menu page is live.')
    expect(of('Shop', point('Next: photos of the cakes'))).toBe('Next, photos of the cakes.')
    expect(of('Letter', point('It went out to 1,240 people at 9:30, and nobody of those has written back to us about it so far'))).toBe('It went out to 1,240 people at 9:30.')
  })

  it('is nothing where no point can be said', () => {
    expect(of('Shop', point('Merged feat/menu into main, 212 specs green'), point('Waiting for the person on the price'))).toBeUndefined()
    // Never something else where something is stuck.
    expect(of('Shop', point('The new menu page is live'), point('Stuck: pump-7b2d restarts, see logs/pump.log'))).toBeUndefined()
    expect(of('Tiệm', point('Trang đặt bánh đã lên'))).toBeUndefined()
  })
})

describe('the model writes it', () => {
  const open = (page: string, answers: Array<string | Error>, tongues: Tongue[] = []) => {
    const steps: Step[] = [], asked: string[] = []
    const trace = (({ id, ...more }) => { const had = steps.find((one) => one.id === id); if (had) return Object.assign(had, more).id; steps.push({ ...more as Step, id: `s${steps.length + 1}`, at: '' }); return steps.at(-1)!.id }) as Trace
    const notes = { page: () => page, writePage: (text: string) => { page = text } } as Notes
    const over = new AbortController()
    const it = openPassing({ notes, tongues: () => tongues, trace, log: () => {}, signal: over.signal, now: () => now, ask: { passing: async (text) => {
      asked.push(text)
      const said = answers.shift() ?? new LookFailed('model')
      if (said instanceof Error) throw said
      return { text: said, ms: 1 }
    } } })
    return { ...it, steps, asked, over, notes, async look(cause?: string) { it.look(cause); await it.done() }, said: (tongue: Tongue = 'en') => { const [first] = sectionsOf(page, now); return first && passingOf(first, tongue, now) }, page: () => page }
  }
  const shop = pageOf('Shop', point('The new menu page is live'), point('Next: photos of the cakes'))

  it('once for the same points, and it stands on the page beside them', async () => {
    const one = open(shop, ['{"en": "The new menu page is live, photos come next"}'])
    await one.look('s0')
    expect(one.said()).toBe('The new menu page is live, photos come next.')
    expect(one.page()).toBe(`## Shop\n> The new menu page is live, photos come next. (29 Dec 14:30)\n${point('The new menu page is live')}\n${point('Next: photos of the cakes')}\n`)
    expect(one.steps).toEqual([expect.objectContaining({ kind: 'check', from: ['s0'], title: 'Of Shop in passing: The new menu page is live, photos come next.', prompt: 'think-passing' })])
    await one.look()
    expect(one.asked).toHaveLength(1)
  })

  it('in Vietnamese too once they speak it with Chief', async () => {
    const one = open(shop, ['```json\n{"en": "The new menu page is live.", "vi": "Trang thực đơn mới đã lên."}\n```'], ['vi', 'en'])
    await one.look()
    expect(one.asked[0]).toMatch(/In English and Vietnamese\.$/)
    expect([one.said('en'), one.said('vi')]).toEqual(['The new menu page is live.', 'Trang thực đơn mới đã lên.'])
    expect(one.page()).toContain('\n> vi: Trang thực đơn mới đã lên. (29 Dec 14:30)\n')
  })

  it('again where it is no good, told why, and then no more', async () => {
    const one = open(shop, ['{"en": "Photos of the cakes are ready."}', '{"en": "The shop is doing great."}', '{"en": "Never asked."}'])
    await one.look()
    await one.look()
    expect(one.asked).toHaveLength(2)
    expect(one.asked[1]).toContain('What you said before was no good. "Photos of the cakes are ready.": it says "Photos of the cakes are ready", which its points do not.')
    expect(one.said()).toBe('The new menu page is live.')
    expect(one.steps[0]!.code).toHaveLength(2)
  })

  it('in Vietnamese only where the English of it is so', async () => {
    const one = open(shop, ['{"en": "The menu page is live, the signs come next.", "vi": "Trang thực đơn đã lên, tiếp theo là biển hiệu."}', '{"en": "The menu page is live.", "vi": "Trang thực đơn đã lên."}'], ['vi'])
    await one.look()
    expect(one.asked[1]).toMatch(/"Trang thực đơn đã lên, tiếp theo là biển hiệu\.": its points say nothing of "the signs come next"/)
    expect([one.said('en'), one.said('vi')]).toEqual(['The menu page is live.', 'Trang thực đơn đã lên.'])
  })

  it('is not given what waits for them, nor the words of those who build it', async () => {
    const one = open(pageOf('Shop', point('Merged the menu page into main'), point('The new menu page is live'), point('Waiting for the person on the price')), ['{"en": "The new menu page is live."}'])
    await one.look()
    expect(one.asked[0]).toContain('The new menu page is live')
    expect(one.asked[0]).not.toMatch(/Merged|Waiting/)
    const none = open(pageOf('Shop', point('Waiting for the person on the price')), [])
    await none.look()
    expect(none.asked).toEqual([])
  })

  it('later where the server gave no answer: that is no fault of the words', async () => {
    const one = open(shop, [new LookFailed('timeout'), new LookFailed('model'), new LookFailed('model'), '{"en": "The new menu page is live."}'])
    for (let i = 0; i < 3; i++) await one.look()
    expect(one.page()).toBe(shop)
    await one.look()
    expect(one.page()).toContain('> The new menu page is live. (29 Dec 14:30)')
  })

  it('of other points once they are others, and what was said of the old ones is gone', async () => {
    const one = open(shop, ['{"en": "The new menu page is live."}', '{"en": "Photos of the cakes are in."}'])
    await one.look()
    const next = writeSection(one.page(), 'Shop', [`Photos of the cakes are in (${stamp(now)})`], now)
    if (next.ok) one.notes.writePage(next.page)
    expect(one.page()).not.toContain('>')
    await one.look()
    expect(one.said()).toBe('Photos of the cakes are in.')
    // The same points at another time change nothing of it.
    const same = writeSection(one.page(), 'Shop', [`Photos of the cakes are in (${stamp(now - 60 * MINUTE)})`], now)
    expect(same.ok && same.page).toContain('> Photos of the cakes are in. (29 Dec 14:30)')
  })
})

describe('the score of it', () => {
  it('prints what was kept and what was refused, and what is said with it when they ask how all goes', async () => {
    const printed: string[] = []
    const sum = await passingScore(PASSING, async (text) => ({ ms: 1, text: text.includes('The project: Shop') ? '{"en": "The shop\'s menu page is live.", "vi": "Trang thực đơn của Shop đã lên."}' : '{"en": "All is well."}' }), { atOnce: 4, print: (line) => printed.push(line), now })
    expect(sum).toBe('2 of 48 sentences kept, 1 of 24 projects right at once, 47 calls, 7 words in the middle.')
    expect(printed[0]).toBe('Shop\n  en  The shop\'s menu page is live.\n  vi  Trang thực đơn của Shop đã lên.')
    expect(printed.filter((line) => line.includes('Not kept: "All is well."'))).toHaveLength(23)
    expect(printed.at(-2)).toMatch(/^How is everything going, en: Nothing waits for you\. /)
  })
})
