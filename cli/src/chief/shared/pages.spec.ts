// Two computers' pages as one: no line that somebody wrote is gone, both computers come to the same page, and it goes back and forth no more.
import { describe, expect, it } from 'vitest'
import { stamp } from '../brain/page.js'
import type { Page, PageMarks } from './book.js'
import { joinedPage, written } from './pages.js'

const START = new Date(2026, 11, 29, 12).getTime(), HOUR = 3_600_000
/** `{ Shop: ['One', 'Two'] }`, each line as written at [at]. */
const text = (projects: Record<string, string[]>, at = START - HOUR): string => Object.entries(projects).map(([name, lines]) => `## ${name}\n${lines.map((line) => `- ${line}${line.endsWith(')') ? '' : ` (${stamp(at)})`}\n`).join('')}`).join('\n')

/** A computer: it writes its page, and takes the other's as shared/book.ts does. */
class One {
  page: Page | null = null
  constructor(private readonly me: string) {}
  write(projects: Record<string, string[]>, at: number, marks: PageMarks = {}): this { this.page = written(this.page, text(projects), marks, this.me, new Date(at).toISOString()); return this }
  take(there: Page, at: number): boolean {
    if (!this.page) { this.page = there; return true }
    const next = joinedPage(this.page, there, at)
    if (next === this.page && this.page.w >= there.w) return false
    this.page = next === there ? there : { ...next, w: new Date(at).toISOString() }
    return true
  }
}
/** The newer page goes over until there is nothing newer. */
const meet = (a: One, b: One, at: number): number => {
  for (let round = 0; ; round++) {
    if (a.page!.w === b.page!.w || round > 10) return round
    const [from, to] = a.page!.w > b.page!.w ? [a, b] : [b, a]
    to.take(from.page!, at + round)
  }
}
const lines = (one: One): string[] => one.page!.text.split('\n').filter((line) => line.startsWith('- ')).map((line) => line.slice(2, line.lastIndexOf(' ('))).sort()

describe('two pages', () => {
  it('that were written apart have the projects of both, on both, in three goes at most', () => {
    const a = new One('aa').write({ Shop: ['Cart'] }, START, { read: { site: 7, docs: 1 }, of: { shop: ['site'] } }), b = new One('bb').write({ Docs: ['Guide'] }, START + 1_000, { read: { site: 3, api: 2 }, of: { docs: ['docs'] } })
    expect(meet(a, b, START + 10_000)).toBeLessThanOrEqual(3)
    for (const one of [a, b]) expect(one.page).toMatchObject({ read: { site: 7, docs: 1, api: 2 }, of: { shop: ['site'], docs: ['docs'] } })
    expect([lines(a), lines(b), a.page!.apart]).toEqual([['Cart', 'Guide'], ['Cart', 'Guide'], undefined])
  })
  // Part 6: how far each computer's talk was taken in goes with the page, the later for each computer.
  it('carry how far each computer\'s talk was taken in, the later of the two for each', () => {
    const t = (s: number): string => new Date(START + s * 1_000).toISOString()
    const a = new One('aa').write({ Shop: ['Cart'] }, START, { told: { aa: t(5), bb: t(1) } }), b = new One('bb').write({ Docs: ['Guide'] }, START + 1_000, { told: { bb: t(3) } })
    meet(a, b, START + 10_000)
    for (const one of [a, b]) expect(one.page?.told).toEqual({ aa: t(5), bb: t(3) })
  })
  it('have the later form of a project that was written with the other in sight, whatever the clocks say', () => {
    const a = new One('aa').write({ Shop: ['Cart is broken'] }, START), b = new One('bb')
    b.take(a.page!, START)
    b.write({ Shop: ['Cart is mended'] }, START + 1)
    a.write({ Shop: ['Cart is broken'], Docs: ['Guide'] }, START + 60_000)
    meet(a, b, START + 70_000)
    expect([lines(a), lines(b), a.page!.apart]).toEqual([['Cart is mended', 'Guide'], ['Cart is mended', 'Guide'], undefined])
  })
  it('keep both forms of one that both wrote, until it is written as one', () => {
    const a = new One('aa').write({ Shop: ['Cart', 'Stock'] }, START), b = new One('bb')
    b.take(a.page!, START)
    a.write({ Shop: ['Cart', 'Price'] }, START + 1_000); b.write({ Shop: ['Cart', 'Taxes'] }, START + 2_000)
    meet(a, b, START + 10_000)
    for (const one of [a, b]) expect([lines(one), one.page!.apart]).toEqual([['Cart', 'Price', 'Taxes'], ['shop']])
    a.write({ Shop: ['Price and taxes'] }, START + 20_000)
    meet(a, b, START + 30_000)
    for (const one of [a, b]) expect([lines(one), one.page!.apart]).toEqual([['Price and taxes'], undefined])
  })
  it('have one off that was taken off, and not one that was written meanwhile', () => {
    const a = new One('aa').write({ Shop: ['Cart'], Docs: ['Guide'] }, START), b = new One('bb')
    b.take(a.page!, START)
    a.write({}, START + 1_000); b.write({ Shop: ['Cart'], Docs: ['Guide', 'Index'] }, START + 2_000)
    meet(a, b, START + 10_000)
    for (const one of [a, b]) expect(lines(one)).toEqual(['Guide', 'Index'])
  })
  it('are one where the other computer says no more than its words', () => {
    const a = new One('aa').write({ Shop: ['Cart'] }, START), old: Page = { w: new Date(START + 1_000).toISOString(), text: text({ Docs: ['Guide'] }) }
    expect(a.take(old, START + 2_000)).toBe(true)
    expect(lines(a)).toEqual(['Cart', 'Guide'])
    // Of two such the newer is had as it is: nothing goes back.
    const newer = { ...old, w: new Date(START + 2_000).toISOString() }
    expect(joinedPage(old, newer, START + 3_000)).toBe(newer)
  })
  it('keeps an old waiting line on both computers until the project is written anew', () => {
    const at = START - 96 * HOUR
    const a = new One('aa').write({ Shop: ['The cart waits for your decision'] }, at)
    const b = new One('bb').write({ Docs: ['The guide is ready'] }, START)
    meet(a, b, START + 10_000)
    for (const one of [a, b]) expect(lines(one)).toContain('The cart waits for your decision')
    b.write({ Shop: ['The cart is fixed'], Docs: ['The guide is ready'] }, START + 20_000)
    meet(a, b, START + 30_000)
    for (const one of [a, b]) expect(lines(one)).toEqual(['The cart is fixed', 'The guide is ready'])
  })

  it('take a line that is over by its age for no change of the project', () => {
    const long = START - 71 * HOUR, a = new One('aa').write({ Shop: [`Old (${stamp(long)})`, 'Cart'] }, START), b = new One('bb')
    b.take(a.page!, START)
    b.write({ Shop: ['Cart', 'Price'] , Docs: ['Guide'] }, START + HOUR)
    a.write({ Shop: ['Cart'] }, START + 2 * HOUR)
    meet(a, b, START + 3 * HOUR)
    for (const one of [a, b]) expect([lines(one), one.page!.apart]).toEqual([['Cart', 'Guide', 'Price'], undefined])
  })
  it('are the same at three computers in the end, whoever writes and meets when, and no last line of anybody\'s is gone', () => {
    let seed = 7
    const draw = (of: number): number => { seed = (seed * 48_271) % 2_147_483_647; return seed % of }
    const names = ['Shop', 'Docs', 'Api', 'constructor'] as const
    for (let run = 0; run < 150; run++) {
      const all = ['aa', 'bb', 'cc'].map((me) => new One(me).write({}, START)), over = new Set<string>(), said: string[] = []
      let at = START
      for (let step = 0; step < 25; step++) {
        at += 1_000
        const one = all[draw(3)]!, other = all[draw(3)]!
        if (draw(3) && one !== other) { meet(one, other, at); at += 20; continue }
        const has = Object.fromEntries(one.page!.text.split('\n\n').filter(Boolean).map((part) => { const [head, ...its] = part.trim().split('\n'); return [head!.slice(3), its.map((line) => line.slice(2))] }))
        const name = names[draw(4)]!, line = `line ${run}.${step}`
        // Whoever writes a project anew has its lines in sight, and those are over.
        for (const its of Object.hasOwn(has, name) ? has[name]! : []) over.add(its.slice(0, its.lastIndexOf(' (')))
        said.push(line)
        one.write({ ...has, [name]: [line] }, at)
      }
      for (let i = 0; i < 3; i++) for (const [x, y] of [[0, 1], [1, 2], [0, 2]]) meet(all[x!]!, all[y!]!, at += 100)
      expect(all[1]!.page).toEqual(all[0]!.page)
      expect(all[2]!.page).toEqual(all[0]!.page)
      // One that was over at one of two that wrote apart may stand beside the other's until Think has written them as one.
      const there = lines(all[0]!), back = there.filter((line) => over.has(line))
      expect(there).toEqual(expect.arrayContaining(said.filter((line) => !over.has(line))))
      if (!all[0]!.page!.apart) expect(back).toEqual([])
    }
  })
})
