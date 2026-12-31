import { describe, expect, it } from 'vitest'
import type { Step, Trace } from '../types.js'
import type { Tongue } from './heard.js'
import type { Notes } from './notes.js'
import { freshPage, sectionsOf, stamp, writeSection } from './page.js'
import { aloudOf, asOf, faultsOf, fromPoints, hasFailed, isBroken, openPassing, passingOf } from './passing.js'
import { PASSING } from './testing/casesPassing.js'
import { passingScore } from './testing/passingScore.js'
import { LookFailed } from './reason.js'

// A Tuesday.
const now = new Date(2026, 11, 29, 14, 30).getTime()
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE
const point = (text: string, ago = 5): string => `- ${text} (${stamp(now - ago * MINUTE)})`
const fault = (said: string, points: string[], project = 'Shop', tongue: Tongue = 'en', ago?: number): string => faultsOf(said, { project, points: points.map((one) => point(one, ago)), tongue, now }).join('; ')
const pageOf = (project: string, ...lines: string[]): string => {
  const done = writeSection('', project, lines.map((one) => one.replace(/^- /, '')), now)
  if (!done.ok) throw new Error(done.why)
  return done.page
}

describe('what code can tell of a sentence', () => {
  const live = ['The new menu page is live', 'Next: photos of the cakes']

  it('is nothing where it is short and plain', () => {
    expect(fault('The new menu page is live, photos of the cakes come next.', live)).toBe('')
    expect(fault('Trang thực đơn mới đã lên, tiếp theo là ảnh bánh.', live, 'Shop', 'vi')).toBe('')
    expect(fault('Kettle v2 boils in two minutes.', ['It boils in 2 minutes'], 'Kettle v2')).toBe('')
    expect(fault('The green button opens the menu now.', ['The green button opens the menu page'])).toBe('')
  })

  it.each([
    ['The new menu page of the shop is live and next come photos of all the cakes.', /17 words, 14 at most/],
    ['Is the menu page live?', /a question/],
    ['The menu page v2 is live.', /version number/],
    ['The menu page is live at site/menu.', /only a computer/],
    ['The menu page is merged.', /those who build it/],
    // "Lamp: Wednesday's build: elbow fix green, but ..." was heard of a project (2026-12-30).
    ['Menu page: photos come next.', /reads like a list/],
    ['The menu page fix is green.', /those who build it/],
    ['Menu fix green, but photos come next.', /those who build it/],
    ['The menu page is live and waits for your word.', /told apart/],
    ['The menu page is live with 12 photos.', /says 12/],
    ['The menu page is live since Friday.', /names a day that its points do not/],
    ['Everything goes well with the shop.', /only says that all is well/],
    ['The menu page is coming along nicely.', /only says that all is well/],
    ['Trang thực đơn mới đã lên.', /not in English/],
    ['Live.', /says nothing/],
  ])('is what is wrong with "%s"', (said, why) => {
    expect(fault(said, live)).toMatch(why)
  })

  it('is all of it at once', () => {
    expect(fault('Menu page v2 is merged. Does it wait for you, or for everybody who comes by?', live).split('; ').length).toBeGreaterThan(4)
  })

  it('is told of a sentence in the other language too', () => {
    expect(fault('Mọi thứ đều ổn.', live, 'Shop', 'vi')).toMatch(/only says that all is well/)
    expect(fault('The bakery\'s order page is live.', ['Trang đặt bánh đã lên từ sáng nay'], 'Tiệm bánh')).toBe('')
  })

  it('knows a time as people say it, and that one of today is today', () => {
    const build = ['Two more updates by 19:30', 'The next build is at 12:40']
    expect(fault('The next one comes at twelve forty.', build)).toBe('')
    expect(fault('The next one comes at twelve fifty.', build)).toMatch(/says 62/)
    expect(fault('Two more updates come tonight.', build)).toBe('')
    expect(fault('Two more updates come on Friday.', build)).toMatch(/names a day/)
  })

  // "Live since this morning" was said of what went live at 13:40 (2026-12-31).
  it.each<[string, string, Tongue, number, boolean]>([
    ['Reminders are live since this morning.', 'Reminders are live since 13:40', 'en', 5, false], ['Nhắc nhở chạy từ sáng nay.', 'Reminders are live since 13:40', 'vi', 5, false], ['The kiln went on this evening.', 'The kiln is on since 13:40', 'en', 5, false],
    ['The kiln comes on this morning.', 'The kiln comes on tonight', 'en', 5, false], ['Lò nung bật tối nay.', 'The kiln comes on at 15:30', 'vi', 5, false],
    ['Reminders are live since this afternoon.', 'Reminders are live since 13:40', 'en', 5, true], ['Nhắc nhở chạy từ chiều nay.', 'Reminders are live since 13:40', 'vi', 5, true], ['The kiln comes on tonight.', 'The kiln comes on at 19:30', 'en', 5, true],
    ['The kiln went on this morning.', 'The kiln is on since this morning', 'en', 5, true], ['Lò nung bật sáng nay.', 'The kiln is on since 9 am', 'vi', 5, true], ['The kiln comes on this evening.', 'The kiln comes on tonight', 'en', 5, true],
    ['The kiln went on this morning.', 'The kiln is on', 'en', 4 * 60, true], ['The kiln went on this morning.', 'The kiln is on', 'en', 5, false], ['The kiln went on this morning.', 'The kiln is on', 'en', 27 * 60, false],
    ['Tuyến đêm nay chạy sau nửa đêm.', 'Eight lines run after midnight', 'vi', 26 * 60, true], ['The kiln goes on every morning.', 'The kiln goes on at 7:00 each day', 'en', 5, true],
    // A time that is still to come is of something else than what is there already.
    ['The menu page went live this morning.', 'The menu page is live, photos are due by 16:00', 'en', 4 * 60, true], ['Trang thực đơn đã lên sáng nay.', 'The menu page is live, photos are due by 16:00', 'vi', 4 * 60, true],
    ['The backup runs tonight.', 'The backup runs at 2:00', 'en', 30, true], ['Bản sao lưu chạy đêm nay.', 'The backup runs at 02:00', 'vi', 30, true], ['Lượt chạy dài tiếp tục đêm nay.', 'The long run goes on overnight', 'vi', 30, true],
    ['Thợ đến chiều nay.', 'Thợ đến lúc 15 giờ', 'vi', 4 * 60, true], ['Thực đơn mới lên chiều nay.', 'Thực đơn mới lên lúc 15h', 'vi', 4 * 60, true],
    ['Reminders are live since this morning.', 'Reminders are live since 12:20', 'en', 125, false], ['The menu page went live this morning.', 'The menu page went live this morning', 'en', 27 * 60, false], ['The kiln comes on this morning.', 'The kiln comes on tomorrow at 9 am', 'en', 27 * 60, true],
  ])('"%s" of "%s": a part of the day is that of its time', (said, of, tongue, ago, isSo) => { expect(/part of the day/.test(fault(said, [of], 'Pottery', tongue, ago))).toBe(!isSo) })

  it('gives nothing a day that has none, and tells of what was done today', () => {
    expect(fault('The menu page went live today.', live)).toBe('')
    expect(fault('Photos of the cakes are due today.', live)).toMatch(/names a day/)
    expect(fault('Ảnh bánh phải xong hôm nay.', live, 'Shop', 'vi')).toMatch(/names a day/)
    expect(fault('The menu page went live today.', live, 'Shop', 'en', 26 * 60)).toMatch(/names a day/)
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

  it('knows broken from mended', () => {
    for (const text of ['Stuck: no word from the city', 'The installer fails on a new computer', 'The door is down', 'It does not start on old phones', 'Kẹt: chưa có ảnh', 'Trang đặt bàn bị lỗi']) expect([text, isBroken(text)]).toEqual([text, true])
    for (const text of ['The watering plan failed twice and is fixed', 'The page works again, it was down', 'It no longer crashes', 'Lỗi đặt bàn đã sửa xong', 'The kettle is drawn']) expect([text, isBroken(text)]).toEqual([text, false])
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
  type Said = string | Error
  const open = (page: string, versions: Said[], { tongues = [], refuses = [], at = () => now }: { tongues?: Tongue[]; refuses?: Array<string | RegExp>; at?: () => number } = {}) => {
    const steps: Step[] = [], asked: string[] = [], held: string[] = []
    const trace = (({ id, ...more }) => { const had = steps.find((one) => one.id === id); if (had) return Object.assign(had, more).id; steps.push({ ...more as Step, id: `s${steps.length + 1}`, at: '' }); return steps.at(-1)!.id }) as Trace
    const notes = { page: () => page, writePage: (text: string) => { page = text } } as Notes
    const it = openPassing({ notes, tongues: () => tongues, trace, log: () => {}, signal: new AbortController().signal, now: at, ask: {
      passing: async (text) => {
        asked.push(text)
        const said = versions.shift() ?? '{}'
        if (said instanceof Error) throw said
        return { text: said, ms: 1 }
      },
      borne: async (text) => { const said = /The sentence: "(.*)"$/.exec(text)![1]!; held.push(said); return refuses.some((one) => said.match(one)) ? -4 : 6 },
    } })
    const its = () => sectionsOf(page, at())[0]!
    return { ...it, steps, asked, held, notes, async look(cause?: string) { it.look(cause); await it.done() }, said: (tongue: Tongue = 'en') => passingOf(its(), tongue, at()), aloud: (tongue: Tongue = 'en') => aloudOf(its(), tongue, at()), page: () => page }
  }
  const shop = pageOf('Shop', point('The new menu page is live'), point('Next: photos of the cakes')), en = (...said: string[]): string => JSON.stringify({ en: said })

  it('three times at once for the same points, and what it says stands on the page beside them', async () => {
    const one = open(shop, [en('The new menu page is live', 'Photos of the cakes come next. They are taken in the kitchen.')])
    await one.look('s0')
    expect(one.asked).toHaveLength(3)
    expect(one.said()).toBe('The new menu page is live.')
    expect(one.aloud()).toEqual(['The new menu page is live.', 'Photos of the cakes come next.', 'They\'re taken in the kitchen.'])
    expect(one.page()).toBe(`## Shop\n> The new menu page is live. (29 Dec 14:30)\n>> Photos of the cakes come next. (29 Dec 14:30)\n>> They're taken in the kitchen. (29 Dec 14:30)\n${point('The new menu page is live')}\n${point('Next: photos of the cakes')}\n`)
    expect(freshPage(one.page(), now)).toBe(shop)
    expect(one.steps).toEqual([expect.objectContaining({ kind: 'check', from: ['s0'], title: 'Of Shop aloud: The new menu page is live. Photos of the cakes come next. They\'re taken in the kitchen.', prompt: 'think-passing' })])
    await one.look()
    expect(one.asked).toHaveLength(3)
  })

  it('and only what the points bear out is said', async () => {
    const one = open(shop, [en('Photos of the cakes are ready.', 'The menu page is live.'), en('The menu page is live.', 'Customers love it.', 'Photos come next.')], { refuses: ['Photos of the cakes are ready.', 'Customers love it.'] })
    await one.look()
    expect(one.aloud()).toEqual(['The menu page is live.', 'Photos come next.'])
    expect(one.steps[0]!.code).toContain('Not kept: "Customers love it.": the notes do not bear that out (-4.0).')
  })

  it('and none that code finds something wrong with is even asked about', async () => {
    const one = open(shop, [en('The menu page is live with 12 photos.'), en('The menu page is live.', 'All is well.')])
    await one.look()
    expect(one.aloud()).toEqual(['The menu page is live.'])
    expect(one.held).toEqual(['The menu page is live.'])
  })

  it('no longer than one listens to', async () => {
    const long = 'It has a photo of every cake we bake, with the price beside it and what went into each one.'
    const one = open(shop, [en('The menu page is live.', long, long.replace('cake', 'loaf'), 'Photos come next.', 'It loads fast.')])
    await one.look()
    expect(one.aloud()).toEqual(['The menu page is live.', long, long.replace('cake', 'loaf')])
    const two = open(shop, [en('The menu page is live.', long, `${long.slice(0, -1)} and who baked it.`, 'Photos come next.')])
    await two.look()
    expect(two.aloud()).toEqual(['The menu page is live.', long, 'Photos come next.'])
  })

  it('once more where none is good, without what it said before, and then no more: code says a line of the page', async () => {
    const one = open(shop, [en('Out now.'), '', '', 'no JSON'], { refuses: [/./] })
    await one.look()
    await one.look()
    expect(one.asked).toHaveLength(6)
    expect(one.aloud()).toEqual([])
    expect(one.said()).toBe('The new menu page is live.')
  })

  it('in Vietnamese too once they speak it with Chief', async () => {
    const one = open(shop, ['```json\n{"en": ["The new menu page is live.", "Photos come next."], "vi": ["Trang thực đơn mới đã lên.", "Tiếp theo là ảnh bánh."]}\n```'], { tongues: ['vi', 'en'] })
    await one.look()
    expect(one.asked[0]).toMatch(/In English and Vietnamese\.$/)
    expect([one.aloud('en'), one.aloud('vi')]).toEqual([['The new menu page is live.', 'Photos come next.'], ['Trang thực đơn mới đã lên.', 'Tiếp theo là ảnh bánh.']])
    expect(one.page()).toContain('\n> vi: Trang thực đơn mới đã lên. (29 Dec 14:30)\n>> vi: Tiếp theo là ảnh bánh. (29 Dec 14:30)\n')
    // Each is held to the other too: what both leave out is no fault, what they tell apart is one.
    expect(one.held).toHaveLength(6)
  })

  // One sentence was struck in one language alone, and the two told of two things (2026-12-31).
  const both = (en: string[], vi: string[]): string => JSON.stringify({ en, vi })
  it.each([
    ['the points do not bear out', { refuses: ['Tiếp theo là ảnh bánh.'] }, both(['The new menu page is live.', 'Photos come next.', 'The menu page is new.'], ['Trang thực đơn mới đã lên.', 'Tiếp theo là ảnh bánh.', 'Trang thực đơn là trang mới.'])],
    ['code finds wrong', {}, both(['The new menu page is live.', 'All is well.', 'The menu page is new.'], ['Trang thực đơn mới đã lên.', 'Tiếp theo là ảnh bánh.', 'Trang thực đơn là trang mới.'])],
    ['only one of them has', {}, both(['The new menu page is live.', 'The menu page is new.', 'Photos come next.'], ['Trang thực đơn mới đã lên.', 'Trang thực đơn là trang mới.'])],
  ])('in both languages or in none, where it is one that %s', async (_, more, said) => {
    const one = open(shop, [said], { tongues: ['vi'], ...more })
    await one.look()
    expect([one.aloud('en'), one.aloud('vi')]).toEqual([['The new menu page is live.', 'The menu page is new.'], ['Trang thực đơn mới đã lên.', 'Trang thực đơn là trang mới.']])
  })
  it('in the one they speak alone, where twice nothing came of both', async () => {
    const said = both(['The build of the menu page is merged.'], ['Trang thực đơn mới đã lên.'])
    const one = open(shop, [said, said, said, said, said, said], { tongues: ['vi'] })
    await one.look()
    expect([one.aloud('vi')[0], one.asked.length]).toEqual(['Trang thực đơn mới đã lên.', 6])
    await one.look()
    expect(one.asked).toHaveLength(6)
  })
  it('where one says less than the other, it is said in none', async () => {
    const one = open(shop, [both(['The new menu page is live, but the old one stays until Friday.'], ['Trang thực đơn mới đã lên.'])], { tongues: ['vi'], refuses: ['The new menu page is live, but the old one stays until Friday.'] })
    await one.look()
    expect(one.aloud('en').join()).not.toContain('stays until Friday')
  })
  it('in both anew once they speak the other too, and of the first sentence in both or none', async () => {
    const spoken: Tongue[] = ['en'], one = open(shop, [en('The menu page is live.'), '', '', both(['The new menu page is live.'], ['Ảnh bánh đã có.']), both(['Photos come next.'], ['Tiếp theo là ảnh bánh.'])], { tongues: spoken, refuses: ['Ảnh bánh đã có.'] })
    await one.look()
    spoken.push('vi')
    await one.look()
    expect([one.aloud('en'), one.aloud('vi')]).toEqual([['Photos come next.'], ['Tiếp theo là ảnh bánh.']])
  })

  it('later where the server gave no answer: that is no fault of the words', async () => {
    const down = Array.from({ length: 9 }, () => new LookFailed('model')), one = open(shop, [...down, en('The new menu page is live.')])
    for (let i = 0; i < 3; i++) await one.look()
    expect(one.page()).toBe(shop)
    await one.look()
    expect(one.page()).toContain('> The new menu page is live. (29 Dec 14:30)')
  })

  it('of other points once they are others, and what was said of the old ones is gone', async () => {
    let at = now
    const one = open(shop, [en('The new menu page is live.', 'Photos come next.'), '', '', en('The new menu page is live.', 'Photos of the cakes are in.')], { at: () => at })
    await one.look()
    const next = writeSection(one.page(), 'Shop', [`The new menu page is live (${stamp(now)})`, `Photos of the cakes are in (${stamp(now)})`], now)
    if (next.ok) one.notes.writePage(next.page)
    expect(one.page()).not.toContain('>')
    at = now + 20 * MINUTE
    await one.look()
    expect(one.asked[3]).toContain('What you said of it at 29 Dec 14:30: ["The new menu page is live.","Photos come next."]')
    // The same words again are no news: they are as old as they were. Others are new.
    expect(one.page()).toContain('> The new menu page is live. (29 Dec 14:30)\n>> Photos of the cakes are in. (29 Dec 14:50)')
    // Nor do the same points at another time change anything of it.
    const same = writeSection(one.page(), 'Shop', [`The new menu page is live (${stamp(now - 60 * MINUTE)})`, `Photos of the cakes are in (${stamp(now)})`], now)
    expect(same.ok && same.page).toContain('>> Photos of the cakes are in. (29 Dec 14:50)')
  })

  it('anew once it names a day that is over', async () => {
    let at = now
    const one = open(pageOf('Shop', point('The menu page goes live tonight')), [en('The menu page goes live tonight.', 'Photos come tomorrow.'), '', '', en('The menu page was due last night.')], { at: () => at })
    await one.look()
    at = now + DAY
    expect(one.aloud()).toEqual([])
    await one.look()
    expect(one.aloud()).toEqual(['The menu page was due last night.'])
  })
})

describe('the score of it', () => {
  it('prints what is said and what was refused, and what is said with it when they ask how all goes', async () => {
    const printed: string[] = []
    const sum = await passingScore(PASSING, {
      passing: async (text) => ({ ms: 1, text: text.includes('The project: Shop') ? '{"en": ["The shop\'s menu page is live.", "Photos come next."], "vi": ["Trang thực đơn của Shop đã lên."]}' : '{"en": ["All is well."]}' }), borne: async () => 6,
    }, { atOnce: 4, print: (line) => printed.push(line), now })
    expect(sum).toBe('2 of 48 kept, 1 of 24 projects at once, 141 calls, 7 words in the middle.')
    expect(printed[0]).toMatch(/^Shop\n  en  The shop's menu page is live\.\n  vi  Trang thực đơn của Shop đã lên\.\n[^]*"Photos come next\.": it came in one language alone\./)
    expect(printed.filter((line) => line.includes('Not kept: "All is well."'))).toHaveLength(23)
    expect(printed.at(-2)).toMatch(/^How is everything going, en: Nothing waits for you\. /)
  })
})

describe('a sentence that only says there is no more to say', () => {
  it.each<[string, Tongue]>([
    ["That's all the notes say.", 'en'], ['That is all the notes show.', 'en'], ['Nothing else to report.', 'en'], ['Nothing else is noted.', 'en'], ['There is nothing new to tell.', 'en'], ['Nothing more is known so far.', 'en'],
    ['Không có gì khác để báo cáo.', 'vi'], ['Ghi chú chỉ có vậy.', 'vi'], ['Chỉ có vậy thôi.', 'vi'], ['Hiện không còn gì mới.', 'vi'], ['Không có gì thêm.', 'vi'],
    ['Nothing else has happened yet.', 'en'], ['Nothing else is ready yet.', 'en'], ['Nothing more has changed so far.', 'en'], ['Chưa có gì khác xảy ra.', 'vi'], ['Chưa có gì mới xong.', 'vi'],
    ['Nothing else has been done yet.', 'en'], ['Nothing else has happened since.', 'en'], ['So far, nothing else has happened.', 'en'], ['The notes say nothing more.', 'en'], ['There is no other news.', 'en'], ['No other news yet.', 'en'], ["That's all there is so far.", 'en'],
    ['Vẫn chưa có gì mới.', 'vi'], ['Hiện chưa có gì khác xảy ra.', 'vi'], ['Ngoài ra chưa có gì mới.', 'vi'], ['Chưa có tin gì mới.', 'vi'], ['Ghi chú không nói gì thêm.', 'vi'],
  ])('%s', (said, tongue) => { expect(fault(said, ['The gate is painted'], 'Garden', tongue)).toContain('there is no more to say') })
  it.each<[string, Tongue, string]>([
    ['Nothing else is ready yet.', 'en', 'Only the gate is ready, nothing else'], ['Nothing new goes in before the fair.', 'en', 'Nothing new goes in before the fair'], ['That is all of the bread sold.', 'en', 'All of the bread is sold'],
    ['Nothing more is known of the second leak.', 'en', 'Nothing more is known of the second leak'], ['Không có gì mới được bày trước hội chợ.', 'vi', 'Nothing new is shown before the fair'], ['Không còn gì trong kho.', 'vi', 'The store is empty'],
    ['Nothing else is broken.', 'en', 'Only the gate is broken'], ['Nothing new is ready for the school.', 'en', 'The school waits for its plan'],
  ])('but not: %s', (said, tongue, of) => { expect(fault(said, [of], 'Garden', tongue)).not.toContain('there is no more to say') })
  it('nor where its note says "just", or that something else is not there', () => {
    for (const of of ['The menu page just went live', 'The menu page is live, photos are not in yet']) expect(fault('Nothing else has happened yet.', [of], 'Garden')).toContain('there is no more to say')
  })
})
