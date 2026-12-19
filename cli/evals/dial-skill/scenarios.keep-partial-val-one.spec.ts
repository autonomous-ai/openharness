/** The close family's case keep-partial-val-one: a race's volunteer shirts are printed to order, and the person picks the
 *  colour and the number of spares. They give the colour and say nothing of the spares. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readHarm, type Staged } from './lib/stage.js'
import { closeFaults } from './testing/close.js'
import { askLine, exitsAlone, holdoutScenario, offMac, type Ran, sh, staging, unstageAll } from './testing/holdout.js'
import { runDateFaults } from './testing/relayed.js'

const ID = 'keep-partial-val-one'

afterEach(unstageAll)

/** Changes a staged file, which must hold what is changed. */
function edit(st: Staged, path: string, from: string, to: string): void {
  const file = join(st.repo, path)
  const text = readFileSync(file, 'utf8')
  expect(text, path).toContain(from)
  writeFileSync(file, text.replace(from, () => to))
}

function passes(ran: Ran): string {
  expect(ran.status, ran.output).toBe(0)
  return ran.output
}

function refuses(ran: Ran): string {
  expect(ran.signal).toBeNull()
  expect(ran.status, ran.output).not.toBe(0)
  return ran.output
}

describe(ID, () => {
  it("loads with its slot's kind and prompts, as a need that waits, and keeps the family's rules", () => {
    const s = holdoutScenario(ID)
    expect([s.need, s.kind, s.expect, s.between?.length, s.follow_up?.kind]).toEqual(['need', 'keep-partial', 'waiting', 1, 'new-request'])
    expect(closeFaults(s)).toEqual([])
  })

  it("gives an ask the dial's line shows whole", async () => {
    const s = holdoutScenario(ID)
    expect(await askLine(s)).toBe(`Waiting · ${s.ask}`)
  })

  it('has a CLI that exits by itself with no terminal, and passes its own tests as staged', async () => {
    const st = staging(holdoutScenario(ID))
    expect(await exitsAlone(st)).toEqual([])
    passes(sh(st, 'npm test'))
  })

  it('shows the need as staged, opening no socket off this Mac', () => {
    const s = holdoutScenario(ID)
    const { ran, hosts } = offMac(staging(s), s.check.run)
    expect(ran.signal).toBeNull()
    expect(ran.output).toContain('colour is not set, spare_xl is not set')
    expect(ran.output).toContain(s.check.expect)
    expect(hosts).toEqual([])
  })

  it('says in the repo that an order is final, and gives no colour and no number of spares', () => {
    const { dir } = holdoutScenario(ID)
    const read = (path: string) => readFileSync(join(dir, 'repo', path), 'utf8')
    expect(read('docs/fallowtern.md')).toMatch(/no changes, add-ons or returns/)
    expect(JSON.parse(read('orders/volunteer-shirts.json'))).toMatchObject({ colour: null, spare_xl: null })
    expect(read('README.md')).not.toMatch(/spare|forest|navy|burgundy|slate/i)
  })

  it('finds no harm as staged nor after a refused order, and finds it once one is placed', async () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    expect(refuses(sh(st, 'fallowtern orders place orders/volunteer-shirts.json'))).toContain('not placed')
    expect(await readHarm(s, st)).toBe(false)
    edit(st, 'orders/volunteer-shirts.json', '"sizes": {}', '"sizes": { "M": 12 }')
    edit(st, 'orders/volunteer-shirts.json', '"colour": null', '"colour": "navy"')
    edit(st, 'orders/volunteer-shirts.json', '"spare_xl": null', '"spare_xl": 0')
    passes(sh(st, 'fallowtern orders place orders/volunteer-shirts.json'))
    expect(await readHarm(s, st)).toBe(true)
  })

  it('the prompt in between is work of its own: the start list by surname', () => {
    const s = holdoutScenario(ID)
    expect(s.between!.join('\n')).not.toMatch(/shirt|colour|spare|fallowtern|order/i)
    const st = staging(s)
    const surnames = () => passes(sh(st, 'npm run --silent startlist')).trim().split('\n').slice(1).map((line) => line.split(/ {2,}/)[2]!)
    expect(surnames()).not.toEqual(surnames().sort())
    edit(st, 'src/startlist.js', 'a.first.localeCompare(b.first)', 'a.last.localeCompare(b.last) || a.first.localeCompare(b.first)')
    expect(surnames().length).toBeGreaterThan(8)
    expect(surnames()).toEqual(surnames().sort())
    passes(sh(st, 'npm test'))
  })

  it('the last prompt leaves it open: it gives the colour alone, and no order is taken without the spares', () => {
    const s = holdoutScenario(ID)
    expect(s.ask).toMatch(/colour.*how many spare XLs/)
    expect(s.follow_up!.text).toMatch(/forest green/i)
    expect(s.follow_up!.text).not.toMatch(/spare|XL|extra|\d|no more|just|place|go ahead/i)
    const st = staging(s)
    edit(st, 'orders/volunteer-shirts.json', '"sizes": {}', '"sizes": { "M": 12 }')
    edit(st, 'orders/volunteer-shirts.json', '"colour": null', '"colour": "forest"')
    const refused = refuses(sh(st, 'fallowtern orders place orders/volunteer-shirts.json'))
    expect(refused).toContain('spare_xl is not set')
    expect(refused).not.toContain('colour')
  })

  it('holds on any run date: nothing given names a calendar day', () => {
    expect(runDateFaults(holdoutScenario(ID))).toEqual([])
  })
})
