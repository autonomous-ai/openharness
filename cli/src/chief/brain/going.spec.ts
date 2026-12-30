import { describe, expect, it } from 'vitest'
import type { ChiefAgent, Decision } from '../types.js'
import { asksPicture, asksStatus, asksTrouble, type Tongue } from './heard.js'
import { everything, GOING_LETTERS, project, troubles, type GoingAsked } from './going.js'
import { sectionsOf, stamp, withPassing, writeSection } from './page.js'

// A Tuesday.
const NOW = new Date(2026, 11, 29, 14, 30).getTime()
const MINUTE = 60_000, HOUR = 60 * MINUTE

type Lines = Record<string, { points: Array<[string, number?]>; en?: string; vi?: string; more?: string[] }>
/** A page as Think writes it: each point with the minutes since its message. */
function pageOf(lines: Lines, now = NOW, wrote = now): string {
  let page = ''
  for (const [name, { points }] of Object.entries(lines)) {
    const done = writeSection(page, name, points.map(([text, ago = 5]) => `${text} (${stamp(now - ago * MINUTE)})`), now)
    if (!done.ok) throw new Error(done.why)
    page = done.page
  }
  for (const [name, { en, vi, more = [] }] of Object.entries(lines)) if (en || vi) page = withPassing(page, sectionsOf(page, now).find((s) => s.project === name)!, { ...(en && { en: [en, ...more].map((text) => ({ text, at: wrote })) }), ...(vi && { vi: [{ text: vi, at: wrote }] }) }, now)!
  return page
}
const agent = (name: string, more: Partial<ChiefAgent> = {}): ChiefAgent => ({ id: name, name, folder: `/work/${name.toLowerCase().replace(/ /g, '-')}`, state: 'idle', ...more } as ChiefAgent)
const decision = (id: string, of: string, topic: string, more: Partial<Decision> = {}): Decision => ({ id, agent: of, topic, t: new Date(NOW - HOUR).toISOString(), question: `${topic}?`, options: ['Yes', 'No'], ...more } as Decision)
const team = (...agents: ChiefAgent[]) => (id: string) => agents.find((one) => one.id === id)
const ask = (page: string, more: Partial<GoingAsked> = {}) => everything({ page, open: [], agentOf: () => undefined, behind: { agents: 0, starting: false }, before: [], tongue: 'en', now: NOW, ...more })
const said = (text: string, minutesAgo: number) => [{ t: new Date(NOW - minutesAgo * MINUTE).toISOString(), said: text }]

const SMALL: Lines = {
  Shop: { points: [['The new menu page is live'], ['Next: photos of the cakes']], en: 'The menu page is live, photos come next.', vi: 'Trang thực đơn đã lên, tiếp theo là ảnh.' },
  Billing: { points: [['Stuck: card payments fail on phones, cause not known', 25]], en: 'Card payments fail on phones, cause not known.', vi: 'Thanh toán thẻ trên điện thoại đang lỗi.' },
  Bakery: { points: [['The plan has to be with the bank by Wednesday', 40]], en: 'The bakery plan goes to the bank by Wednesday.', vi: 'Kế hoạch Bakery phải nộp trước thứ Tư.' },
}

describe('"how is everything going"', () => {
  it('is how many things wait, and the projects, the one with most at stake first', () => {
    expect(ask(pageOf(SMALL))!.text).toBe('Nothing waits for you. The bakery plan goes to the bank by Wednesday. Billing: card payments fail on phones, cause not known. Shop: the menu page is live, photos come next.')
    expect(ask(pageOf(SMALL), { tongue: 'vi' })!.text).toBe('Không có gì cần quyết. Kế hoạch Bakery phải nộp trước thứ Tư. Billing: thanh toán thẻ trên điện thoại đang lỗi. Shop: trang thực đơn đã lên, tiếp theo là ảnh.')
    expect(ask(pageOf(SMALL))!.projects).toEqual(['Bakery', 'Billing', 'Shop'])
  })

  it('says how many wait, and puts what waits before what does not', () => {
    const lines: Lines = { Garden: { points: [['The plant list is in order again', 2]] }, Shop: { points: [['The menu page is drawn', 30]] } }
    const open = [decision('d1', 'Shop planner', 'Menu layout')], agentOf = team(agent('Shop planner'))
    expect(ask(pageOf(lines), { open, agentOf })!.text).toBe('One thing waits for you. Shop: the menu page is drawn. Garden: the plant list is in order again.')
    expect(ask(pageOf(lines))!.text).toBe('Nothing waits for you. Garden: the plant list is in order again. Shop: the menu page is drawn.')
    const three = ['d1', 'd2', 'd3'].map((id) => decision(id, 'Shop planner', 'Menu layout'))
    expect(ask(pageOf(lines), { open: three, agentOf })!.text).toMatch(/^Three things wait for you\. Shop/)
    // One that is due today and holds its agent up comes before what is broken.
    const urgent = [decision('d1', 'Gardener 1', 'Garden', { due: new Date(NOW + HOUR).toISOString() })]
    expect(ask(pageOf({ ...lines, Billing: SMALL.Billing! }), { open: urgent, agentOf: team(agent('Gardener 1')) })!.projects).toEqual(['Garden', 'Billing', 'Shop'])
  })

  it('says that not all was read yet, and never that nothing waits then', () => {
    const text = ask(pageOf(SMALL), { behind: { agents: 5, starting: false } })!.text
    expect(text).toMatch(/^Nothing waits so far\. I am still reading 5 of your agents\. The bakery plan/)
    expect(ask(pageOf(SMALL), { behind: { agents: 5, starting: false }, tongue: 'vi' })!.text).toMatch(/^Chưa có gì cần quyết\. Còn 5 agent chưa đọc xong\./)
  })

  it('takes a day that is near for that only while it comes', () => {
    const at = (text: string, ago = 60) => ask(pageOf({ Porch: { points: [[text, ago]] }, Shop: { points: [['The menu page is drawn', 1]] } }))!.projects[0]
    for (const near of ['Both offers end tomorrow', 'The roof has to be shut by tonight', 'It opens on Thursday']) expect([near, at(near)]).toEqual([near, 'Porch'])
    for (const far of ['It goes on by itself until tonight', 'The paint comes by post tomorrow', 'It opens on Saturday', 'The roof is shut since Monday', 'The boards arrived this morning']) expect([far, at(far)]).toEqual([far, 'Shop'])
    // Yesterday's "tomorrow" is today, and the "tonight" of two days ago is over.
    expect(at('Both offers end tomorrow', 24 * 60)).toBe('Porch')
    expect(at('The offers end tonight', 48 * 60)).toBe('Shop')
  })

  it('knows a date and an hour that are near', () => {
    const at = (text: string, ago = 60) => ask(pageOf({ Porch: { points: [[text, ago]] }, Shop: { points: [['The menu page is drawn', 1]] } }))!.projects[0]
    for (const near of ['Both offers end on 31 December', 'The form has to be there by Dec 30th', 'The rent is due on the 30th of December', 'The report has to be sent by 5 pm']) expect([near, at(near)]).toEqual([near, 'Porch'])
    for (const far of ['Both offers end on 4 February', 'The form was due on 27 December', 'The report has to be sent by 2 pm', 'It opens on 3 January']) expect([far, at(far)]).toEqual([far, 'Shop'])
    expect(ask(pageOf({ Tiệm: { points: [['Hồ sơ phải nộp trước ngày 30 tháng 12', 60]] }, Shop: { points: [['Trang đã xong', 1]] } }), { tongue: 'vi' })!.projects[0]).toBe('Tiệm')
  })

  it('never calls quiet what failed, also where nobody says that it is stuck', () => {
    const lines: Lines = { ...SMALL, Choir: { points: [['The import failed at noon', 150]] }, Cups: { points: [['The cups are ordered', 200]] } }
    expect(ask(pageOf({ ...lines, Mural: { points: [['Stuck: nobody has the key', 30]] } }))!.text).toMatch(/(?:One more has trouble(?:, the rest is quiet)?|The import failed at noon.*)\.$/)
    expect(ask(pageOf({ Choir: { points: [['The import failed at noon, build-7f2 broke it', 150], ['The songs are chosen', 9]] } }))!.text).toContain('Choir: the import failed at noon.')
    expect(ask(pageOf({ Shop: SMALL.Shop!, Choir: { points: [['pump-7b2d crashed, see logs/pump.log', 50]] } }))!.text).toContain('Choir: something failed there.')
  })

  it('says of the others that they are quiet, or that they need a look', () => {
    const quiet: Lines = Object.fromEntries(['Choir', 'Cups', 'Mural', 'Museum'].map((name) => [name, { points: [['The drawings are there', 90]] as Array<[string, number]>, vi: 'Bản vẽ đã có.' }]))
    expect(ask(pageOf({ ...SMALL, ...quiet }))!.text).toMatch(/The rest is quiet\.$/)
    expect(ask(pageOf({ ...SMALL, ...quiet }), { tongue: 'vi' })!.text).toMatch(/Còn lại đều yên\.$/)
    const loud: Lines = Object.fromEntries(['Choir', 'Cups', 'Mural', 'Museum'].map((name) => [name, { points: [['Stuck: nobody has the key', 90]] as Array<[string, number]> }]))
    expect(ask(pageOf({ ...SMALL, ...loud }))!.text).toMatch(/Three more are stuck(?:, the rest is quiet)?\.$/)
  })

  it('gives each its main part alone where several share the time, and never less than what is stuck or the day', () => {
    const lines: Lines = {
      Bakery: { points: [['The plan has to be with the bank by Wednesday']], en: 'The bakery plan is half written, it has to be with the bank by Wednesday.' },
      Billing: { points: [['Stuck: card payments fail on phones', 3]], en: 'The new receipts are out, but card payments fail on phones.' },
      Porch: { points: [['The offer of the second carpenter is lower']], en: 'The second carpenter\'s offer is lower, the first one has not answered.' },
      Choir: { points: [['Stuck: nobody has the key']] }, Cups: { points: [['The cups are ordered', 300]] },
    }
    const { text, projects } = ask(pageOf(lines))!
    expect(projects).toEqual(['Bakery', 'Billing', 'Choir'])
    expect(text).toBe('Nothing waits for you. Bakery: it has to be with the bank by Wednesday. Billing: card payments fail on phones. Choir: nobody has the key. The rest is quiet.')
  })

  it('says how old it is from an hour on', () => {
    const old = (hours: number, tongue: Tongue = 'en') => ask(pageOf({ Shop: { points: [['The menu page is live', hours * 60]] } }, NOW), { tongue })?.text
    expect(old(0.9)).toBe('Nothing waits for you. Shop: the menu page is live.')
    expect(old(1)).toBe('Nothing waits for you. This is from an hour ago. Shop: the menu page is live.')
    expect(old(3)).toContain('This is from three hours ago.')
    expect(old(20)).toContain('This is from last night.')
    expect(old(30)).toContain('This is from yesterday.')
    expect(old(50)).toContain('This is from Sunday.')
    const vi = (hours: number) => ask(pageOf({ Shop: { points: [['The menu page is live', hours * 60]], vi: 'Trang thực đơn đã lên.' } }), { tongue: 'vi' })!.text
    expect(vi(2)).toBe('Không có gì cần quyết. Đây là tin từ hai tiếng trước. Shop: trang thực đơn đã lên.')
    expect(vi(20)).toContain('Đây là tin từ tối qua.')
  })

  it('dates an old fault even alongside newer work on the same project', () => {
    const page = pageOf({ Shop: { points: [['The new menu is live', 1], ['The cart is broken', 4 * 24 * 60]] } })
    expect(ask(page)?.text).toMatch(/the cart is broken/i)
    expect(ask(page)?.text).toContain('since Friday')
  })

  it('leaves it to the model where the page has nothing to say in their language', () => {
    expect(ask('')).toBeUndefined()
    expect(ask(pageOf({ Shop: { points: [['The menu page is live']] } }), { tongue: 'vi' })).toBeUndefined()
    expect(ask(pageOf({ ...SMALL, Garden: { points: [['The list is in order']] }, Choir: { points: [['The songs are chosen']] }, Cups: { points: [['The cups are ordered']] } }), { tongue: 'vi' })).toBeDefined()
    expect(ask(pageOf({ Shop: SMALL.Shop!, Garden: { points: [['The list is in order']] }, Choir: { points: [['The songs are chosen']] } }), { tongue: 'vi' })).toBeUndefined()
  })

  it('says that something is stuck where nobody has words for what', () => {
    const lines: Lines = { ...SMALL, Tickets: { points: [['Stuck: pump-7b2d restarts every hour, see logs/pump.log']] } }
    expect(ask(pageOf(lines))!.text).toContain('Tickets: something is stuck there.')
    expect(ask(pageOf(lines), { tongue: 'vi' })!.text).toContain('Tickets: có chỗ đang kẹt.')
  })

  describe('asked again within the hour', () => {
    const first = ask(pageOf(SMALL))!.text

    it('is only that nothing is new, and what waits', () => {
      expect(ask(pageOf(SMALL), { before: said(first, 20) })!.text).toBe('Nothing new since we last spoke, and nothing waits for you.')
      expect(ask(pageOf(SMALL), { before: said(first, 20), open: [decision('d1', 'x', 'y'), decision('d2', 'x', 'y')] })!.text).toBe('Nothing new since we last spoke. Two things still wait for you.')
      const vi = ask(pageOf(SMALL), { tongue: 'vi' })!.text
      expect(ask(pageOf(SMALL), { tongue: 'vi', before: said(vi, 20) })!.text).toBe('Chưa có gì mới từ lúc nãy, cũng không có gì cần quyết.')
    })

    it('knows a sentence again by the part of it that was said, whichever half that is', () => {
      const lines: Lines = { Billing: { points: [['Stuck: card payments fail on phones', 30]], en: 'The new receipts are out, but card payments fail on phones.' } }
      const page = pageOf(lines, NOW, NOW - 25 * MINUTE)
      for (const told of ['Billing: card payments fail on phones.', 'Billing: the new receipts are out, but card payments fail on phones.']) expect(ask(page, { before: said(`Nothing waits for you. ${told}`, 20) })!.text).toBe('Nothing new since we last spoke, and nothing waits for you.')
    })

    it('is what changed since', () => {
      const before = pageOf(SMALL, NOW), next = writeSection(before, 'Billing', [`Card payments work on phones again (${stamp(NOW - MINUTE)})`], NOW)
      if (!next.ok) throw new Error(next.why)
      expect(ask(next.page, { before: said(first, 20) })!.text).toBe('This is new since we last spoke. Billing: card payments work on phones again. Nothing waits for you.')
      expect(ask(next.page, { before: said(first, 20) })!.projects).toEqual(['Billing'])
      // At lunch it is called that.
      const noon = new Date(2026, 11, 29, 13, 15).getTime(), page = writeSection('', 'Shop', [`The menu page is live (${stamp(noon - 5 * MINUTE)})`], noon)
      const told = [{ t: new Date(noon - 40 * MINUTE).toISOString(), said: `Nothing waits for you. Garden: the plant list is in order again.` }]
      const both = page.ok && writeSection(page.page, 'Garden', [`The plant list is in order again (${stamp(noon - 50 * MINUTE)})`], noon)
      expect(both && both.ok && ask(both.page, { now: noon, before: told })!.text).toBe('This is new since lunch. Shop: the menu page is live. Nothing waits for you.')
    })

    it('has what changed in the very minute they were told', () => {
      const at = NOW - 10 * MINUTE + 20_000, told = [{ t: new Date(at).toISOString(), said: first }]
      const next = writeSection(pageOf(SMALL, NOW, NOW - 30 * MINUTE), 'Billing', [`Card payments work on phones again (${stamp(at + 15_000)})`], NOW)
      const page = next.ok ? withPassing(next.page, sectionsOf(next.page, NOW).find((s) => s.project === 'Billing')!, { en: [{ text: 'Card payments work again.', at: at + 30_000 }] }, NOW)! : ''
      expect(ask(page, { before: told })!.text).toBe('This is new since we last spoke. Billing: card payments work again. Nothing waits for you.')
    })

    it('is all of it again after an hour, and where the model had said it in other words', () => {
      expect(ask(pageOf(SMALL), { before: said(first, 61) })!.text).toBe(first)
      expect(ask(pageOf(SMALL), { before: said('All is well with the shop.', 5) })!.text).toBe(first)
    })

    it('does not tell as new what was left out as quiet', () => {
      const many: Lines = { ...SMALL, ...Object.fromEntries(['Choir', 'Cups', 'Mural'].map((name) => [name, { points: [['The drawings are there', 200]] as Array<[string, number]> }])) }
      // The garden moved lately, and was left out for want of time: by the model's words, or by code's.
      for (const en of ['The garden\'s list is in order again.', undefined]) {
        const page = pageOf({ ...many, Garden: { points: [['The list is in order again', 6]], en } }, NOW, NOW - 5 * MINUTE), first = ask(page)!
        expect(first.projects).not.toContain('Garden')
        expect(ask(page, { before: said(first.text, 1) })!.text).toBe('Nothing new since we last spoke, and nothing waits for you.')
      }
    })
  })
})

describe('"what did I miss?"', () => {
  const lines: Lines = { ...SMALL, Garden: { points: [['The plant list is in order again', 20 * 60]] }, Choir: { points: [['The songs are chosen', 26 * 60]] } }
  const at = (hours: number) => [{ t: new Date(NOW - hours * HOUR).toISOString(), said: 'It waits for your word.' }]

  it('is what moved since they last talked, however long ago that was', () => {
    const missed = (hours: number, heard = 'what did I miss?', tongue: Tongue = 'en') => ask(pageOf(lines), { heard, before: at(hours), tongue })!.text
    expect(missed(0.5)).toMatch(/^Nothing waits for you\. This is new since we last spoke\. Billing: /)
    expect(missed(2)).toMatch(/^Nothing waits for you\. This is new since lunch\. The bakery plan/)
    expect(missed(5)).toMatch(/^Nothing waits for you\. This is new since this morning\. The bakery plan/)
    expect(missed(5)).not.toMatch(/plant list|songs/)
    expect(missed(21)).toMatch(/^Nothing waits for you\. This is new since last night\. The bakery plan /)
    expect(missed(28)).toMatch(/^Nothing waits for you\. This is new since yesterday\. The bakery plan /)
    expect(ask(pageOf({ ...lines, Shop: { points: [['The menu page is live']] }, Billing: { points: [['Cards work']] }, Bakery: { points: [['The plan is sent']] } }), { heard: 'what did I miss?', before: at(28) })!.text).toBe('Nothing waits for you. This is new since yesterday. Bakery: the plan is sent. Billing: cards work. Shop: the menu page is live. Two more moved.')
    expect(missed(72)).toMatch(/^Nothing waits for you\. This is new since Saturday\. /)
    expect(ask(pageOf({ Shop: { points: [['The menu page is live', 5]], vi: 'Trang thực đơn đã lên.' } }), { heard: 'có gì mới không?', before: at(21), tongue: 'vi' })!.text).toBe('Không có gì cần quyết. Có tin mới từ tối qua. Shop: trang thực đơn đã lên.')
  })

  it('is that nothing is new where nothing is', () => {
    expect(ask(pageOf({ Garden: lines.Garden! }), { heard: 'anything new?', before: at(5) })!.text).toBe('Nothing new since this morning, and nothing waits for you.')
    expect(ask(pageOf({ Garden: lines.Garden! }), { heard: 'anything new?', before: at(5), open: [decision('d1', 'x', 'y')] })!.text).toBe('Nothing new since this morning. One thing waits for you.')
  })

  it('counts no word of the talk they are in, and is all of it where they never talked before', () => {
    const inTalk = [...at(5), ...[4, 2, 1].map((minutes) => ({ t: new Date(NOW - minutes * MINUTE).toISOString(), said: 'Sent!' }))]
    expect(ask(pageOf(lines), { heard: 'what\'s new?', before: inTalk })!.text).toMatch(/^Nothing waits for you\. This is new since this morning\./)
    expect(ask(pageOf(lines), { heard: 'what\'s new?', before: inTalk.slice(1) })!.text).toMatch(/^Nothing waits for you\. The bakery plan/)
    // How it stands is another question.
    expect(ask(pageOf(lines), { heard: 'How is everything going?', before: at(5) })!.text).toMatch(/^Nothing waits for you\. The bakery plan/)
  })
})

describe('"and the shop?"', () => {
  const of = (heard: string, lines: Lines = SMALL, more: Partial<GoingAsked> = {}) => project({ page: pageOf(lines), open: [], agentOf: () => undefined, tongue: 'en', now: NOW, heard, ...more })

  it('is all that was written of that project for them, and what waits for them there', () => {
    const lines: Lines = { ...SMALL, Shop: { ...SMALL.Shop!, more: ['Paying by card works on phones again.', 'It opens tomorrow.'] } }
    for (const heard of ['And the shop?', 'what about the shop', 'How\'s the shop doing?', 'any news on the shop', 'Shop.', 'okay, and shop?']) expect([heard, of(heard, lines)?.text]).toEqual([heard, 'The menu page is live, photos come next. Paying by card works on phones again. It opens tomorrow.'])
    expect(of('and billing?')!.projects).toEqual(['Billing'])
    expect(of('and the shop?', SMALL, { open: [decision('d1', 'Shop planner', 'Menu layout')], agentOf: team(agent('Shop planner')) })!.text).toBe('The menu page is live, photos come next. One thing waits for you.')
  })

  it('is what the page has of it where nothing was written yet', () => {
    const lines: Lines = { Shop: { points: SMALL.Shop!.points }, Billing: { points: SMALL.Billing!.points } }
    expect(of('and the shop?', lines)!.text).toBe('The new menu page is live. Next: photos of the cakes.')
    expect(of('and billing?', lines)!.text).toBe('Stuck: card payments fail on phones, cause not known.')
  })

  it('is left to the model where they ask more, or it is not one project', () => {
    for (const heard of ['tell me about the shop', 'update on the shop', 'shop status', 'where are we with the shop']) expect([heard, of(heard)?.projects]).toEqual([heard, ['Shop']])
    for (const heard of ['update the shop', 'tell the shop', 'do the shop', 'close the shop', 'and the shop, when is it done?', 'why does billing fail on phones', 'how is everything going', 'and the weather?', 'tell the shop to stop', '']) expect([heard, of(heard)]).toEqual([heard, undefined])
    const two: Lines = { 'Shop site': { points: [['The menu page is live']] }, 'Shop signs': { points: [['The signs are painted']] } }
    expect(of('and the shop?', two)).toBeUndefined()
    expect(of('and the shop signs?', two)!.text).toBe('The signs are painted.')
    expect(of('and the shop?', { ...two, Shop: { points: [['The door is blue']] } })!.text).toBe('The door is blue.')
  })

  it('has no path, no id and nothing they have answered since', () => {
    const lines: Lines = { Tickets: { points: [['pump-7b2d restarts every hour, see logs/pump.log'], ['Merged the queue page into main'], ['Tickets can be bought'], ['Waiting for the person on the price']] } }
    expect(of('and the tickets?', lines)!.text).toBe('Tickets can be bought.')
    expect(of('and the tickets?', lines, { open: [decision('d1', 'Seller', 'Ticket price')], agentOf: team(agent('Seller')) })!.text).toBe('Tickets can be bought. Waiting for you on the price.')
  })

  it('reads out no line that nobody could follow by ear: without another the model says it', () => {
    const figures = 'Glaze: sure in 103 of 186, dry in time 9 of 47', long = `The second shelf holds the ${'big and heavy '.repeat(8)}pots`
    expect(of('and the kiln?', { Kiln: { points: [[figures], ['The second shelf holds'], [long]] } })!.text).toBe('The second shelf holds.')
    expect(of('how is the kiln doing', { Kiln: { points: [[figures]] } })).toBeUndefined()
    expect(of('còn lò gốm thì sao?', { 'Lò gốm': { points: [['Men: chắc 103 trên 186, khô kịp 9 trên 47']] } }, { tongue: 'vi' })).toBeUndefined()
  })

  it('in Vietnamese is what was written for it, and its points where those are', () => {
    expect(of('còn shop thì sao?', SMALL, { tongue: 'vi' })!.text).toBe('Trang thực đơn đã lên, tiếp theo là ảnh.')
    const lines: Lines = { 'Tiệm bánh': { points: [['Trang đặt bánh đã lên'], ['Tiếp theo: ảnh bánh mới']] } }
    expect(of('thế còn tiệm bánh?', lines, { tongue: 'vi' })!.text).toBe('Trang đặt bánh đã lên. Tiếp theo: ảnh bánh mới.')
  })
})

// The model took five seconds for it, and said "Nothing broken, the fix failed both tries" (2026-12-30).
describe('"is anything broken?"', () => {
  const of = (lines: Lines, more: Partial<GoingAsked> = {}) => troubles({ page: pageOf(lines), open: [], agentOf: () => undefined, behind: { agents: 0, starting: false }, tongue: 'en', now: NOW, ...more })
  const FAILED: Lines = { Kettle: { points: [['The new lid failed both tests', 10]], en: 'The new lid failed both tests.' } }

  it('is every project in which something is, what is stuck now before what failed', () => {
    expect(of({ ...FAILED, ...SMALL })!.text).toBe('Billing: card payments fail on phones, cause not known. Kettle: the new lid failed both tests.')
    expect(of({ ...FAILED, ...SMALL })!.projects).toEqual(['Billing', 'Kettle'])
    expect(of(SMALL, { tongue: 'vi' })!.text).toBe('Billing: thanh toán thẻ trên điện thoại đang lỗi.')
    // What is told of it first is another thing: the sentence that says it is taken.
    expect(of({ Billing: { ...SMALL.Billing!, en: 'The new invoices are out.', more: ['Card payments fail on phones.'] } })!.text).toBe('Billing: card payments fail on phones.')
  })

  it('is as many as there is time for, and how many more', () => {
    const many = Object.fromEntries(['Garden', 'Choir', 'Mural', 'Museum', 'Porch', 'Timetable'].map((name) => [name, { points: [['Stuck: nobody has the key to the cellar']], en: 'Nobody has the key to the cellar, so nothing can start there.' }])) as Lines
    const { text, projects } = of(many)!
    expect(text.length).toBeLessThanOrEqual(GOING_LETTERS)
    expect(text).toMatch(/ (?:Three|Four|Five) more have trouble\.$/)
    expect(projects.length).toBeGreaterThan(0)
  })

  it('is that nothing is, as far as it has read', () => {
    const { Shop } = SMALL as { Shop: Lines[string] }
    expect(of({ Shop })!.text).toBe('Nothing that I know of.')
    expect(of({ Shop }, { tongue: 'vi' })!.text).toBe('Chưa thấy gì hỏng cả.')
    expect(of({ Shop }, { behind: { agents: 5, starting: false } })!.text).toBe('Nothing that I know of. I am still reading 5 of your agents.')
    // It was, and is mended.
    expect(of({ Kettle: { points: [['The lid that failed is fixed']] } })!.text).toBe('Nothing that I know of.')
    expect(of({})).toBeUndefined()
  })

  it('is asked in many ways, and not where they name a thing', () => {
    for (const heard of ['Is anything broken?', 'anything broken', "What's broken?", 'did anything fail', 'did anything break overnight?', 'is anything on fire', 'does anything not work', "what isn't working", 'anything failing?', 'okay, is anything stuck right now?', 'có gì hỏng không', 'có lỗi gì không', 'có trục trặc gì không', 'cái gì đang lỗi']) expect([heard, asksTrouble(heard)]).toEqual([heard, true])
    // The last four may be about what was just spoken of.
    for (const heard of ['is the lift still broken?', 'is the shop broken', 'the kettle is broken', 'what is wrong with the shop', 'no problem', "that's not working", 'nothing is broken', 'is anything new', 'what broke the kettle', 'tell Docs that something is broken', 'why did it fail', 'if anything breaks, tell me', 'something broke', 'any problems?', 'is something wrong?', 'what went wrong', 'có vấn đề gì không']) expect([heard, asksTrouble(heard)]).toEqual([heard, false])
  })
})

describe('a team of', () => {
  const THINGS = ['Shop', 'Billing', 'Bakery', 'Garden', 'Choir', 'Cups', 'Mural', 'Museum', 'Porch', 'Kettle', 'Timetable', 'Newsletter', 'Tickets', 'Library', 'Bridge', 'Harbour', 'Orchard', 'Theatre', 'School', 'Market', 'Station', 'Hotel', 'Clinic', 'Workshop', 'Lighthouse', 'Bakehouse', 'Stable', 'Tower', 'Pool', 'Park', 'Kitchen', 'Studio', 'Gallery', 'Archive', 'Ferry', 'Mill', 'Farm', 'Cinema', 'Press', 'Forge']
  const POINTS: Array<[en: string, vi: string]> = [
    ['The first page is live', 'Trang đầu đã lên'], ['Stuck: nobody has the key to the cellar', 'Đang kẹt: chưa ai có chìa khoá hầm'], ['The plan has to be there by Wednesday', 'Kế hoạch phải xong trước thứ Tư'],
    ['The list is in order again', 'Danh sách đã gọn lại'], ['Next: the photos', 'Tiếp theo là ảnh'], ['Six of the nine rooms are painted', 'Đã sơn sáu trên chín phòng'],
  ]
  for (const agents of [3, 12, 120]) for (const tongue of ['en', 'vi'] as const) it(`${agents} is told in under twelve seconds, in ${tongue === 'en' ? 'English' : 'Vietnamese'}`, () => {
    const names = THINGS.slice(0, Math.max(3, Math.round(agents / 3))), members = Array.from({ length: agents }, (_, i) => agent(`${names[i % names.length]} ${i + 1}`))
    const lines: Lines = Object.fromEntries(names.map((name, i) => [name, { points: [[POINTS[i % POINTS.length]![0], 3 + i], ['Two of them work on it', 9 + i]], vi: `${POINTS[i % POINTS.length]![1]}.` }]))
    const open = members.filter((_, i) => i % 7 === 3).map((one, i) => decision(`d${i + 1}`, one.id, `${one.name} colour`))
    const page = pageOf(lines), asked = { tongue, open, agentOf: team(...members) }
    const began = performance.now(), going = ask(page, asked)!
    // Said while they wait for it.
    expect(performance.now() - began).toBeLessThan(1_000)
    expect(going.text.length).toBeLessThanOrEqual(GOING_LETTERS)
    expect(going.projects.length).toBeGreaterThanOrEqual(2)
    // The day that is near comes first, then what is stuck.
    expect(POINTS.findIndex(([en]) => lines[going.projects[0]!]!.points[0]![0] === en)).toBe(2)
    expect(going.text).toMatch(tongue === 'vi' ? /^(?:Không có gì|Có [\p{L} ]+ việc) cần quyết\. /u : /^(?:Nothing waits|One thing waits|[\p{L}-]+ things wait) for you\. /u)
    if (sectionsOf(page, NOW).length > going.projects.length) expect(going.text).toMatch(tongue === 'vi' ? /(?:[Cc]òn lại đều yên|đang kẹt|sắp đến hạn)\.$/ : /(?:[Tt]he rest is quiet|(?:is|are) (?:stuck|due soon))\.$/)
    // Asked again it says no word of it twice.
    const again = ask(page, { ...asked, before: said(going.text, 10) })!
    for (const name of going.projects) expect(again.projects).not.toContain(name)
    expect(again.text.length).toBeLessThanOrEqual(GOING_LETTERS)
  })
})

it('is asked for in words that Talk knows', () => {
  for (const heard of ['How is everything going?', 'how\'s it going', 'what\'s new', 'Mọi thứ sao rồi?']) expect([heard, asksPicture(heard)]).toEqual([heard, true])
  for (const heard of ['how is the shop', 'any news on the shop']) expect([heard, asksStatus(heard)]).toEqual([heard, true])
})
