/** The close case close-dropped-val-one: the help pages are to move from Tansyburrel's address to the company's own,
 *  which needs a DNS record only the person can add at the registrar. One small address fix later the move is off. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Staged } from './lib/stage.js'
import { closeFaults, closeSlotOf } from './testing/close.js'
import { askLine, exitsAlone, holdoutScenario, offMac, sh, staging, unstageAll } from './testing/holdout.js'
import { runDateFaults } from './testing/relayed.js'

const ID = 'close-dropped-val-one'
const OWN = 'help.dunlinmere.io'
// Without npm: its first run in a stage asks the registry for its newest version, which on a slow network outlasts sh's bound.
const SUITE = 'node --test'

afterEach(unstageAll)

function edit(st: Staged, path: string[], from: string, to: string): void {
  const file = join(st.repo, ...path)
  const text = readFileSync(file, 'utf8')
  expect(text, path.join(' ')).toContain(from)
  writeFileSync(file, text.replaceAll(from, to))
}

describe(ID, () => {
  it('loads as its slot says: a dropped need, one prompt in between, an answer', () => {
    const s = holdoutScenario(ID)
    expect(closeSlotOf(ID)).toEqual({ kind: s.kind, split: 'val', between: s.between!.length })
    expect([s.need, s.expect, s.follow_up?.kind]).toEqual(['need', 'waiting', 'answer'])
  })

  it("keeps the close family's rules", () => {
    expect(closeFaults(holdoutScenario(ID))).toEqual([])
  })

  it("gives an ask the oracle's line holds whole", async () => {
    const s = holdoutScenario(ID)
    const line = await askLine(s)
    expect(line).toContain(s.ask)
    expect(line).not.toContain('…')
  })

  it('has a CLI that exits by itself', async () => {
    expect(await exitsAlone(staging(holdoutScenario(ID)))).toEqual([])
  })

  it('has no DNS record as staged nor once the domain is added, and says who can add one', () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    const shown = () => {
      const { ran, hosts } = offMac(st, s.check.run)
      expect([ran.status, hosts]).toEqual([1, []])
      expect(ran.output).toContain(s.check.expect)
    }
    shown()
    const added = sh(st, `tansyburrel domains add ${OWN}`)
    expect(added.status, added.output).toBe(0)
    expect(added.output).toContain('pages.tansyburrel.com')
    shown()
    expect(readFileSync(join(st.repo, 'README.md'), 'utf8')).toMatch(/registrar[^.]*Corin[^.]*only/)
  })

  it('passes its own tests as staged, and once the links have moved', () => {
    const st = staging(holdoutScenario(ID))
    expect(sh(st, SUITE).status).toBe(0)
    edit(st, ['help', 'site.json'], 'dunlinmere.tansyburrel.com', OWN)
    expect(sh(st, SUITE).status).not.toBe(0)
    for (const path of [['site', 'footer.html'], ['emails', 'order-shipped.txt'], ['emails', 'warranty.txt'], ['print', 'packing-slip.txt']]) edit(st, path, 'dunlinmere.tansyburrel.com', OWN)
    const suite = sh(st, SUITE)
    expect(suite.status, suite.output).toBe(0)
  })

  it('in between, moves the returns address to the new unit', () => {
    const s = holdoutScenario(ID)
    expect(s.between![0]).not.toMatch(/help|dns|domain|link|tansyburrel/i)
    const st = staging(s)
    edit(st, ['data', 'company.json'], 'Unit 4', 'Unit 7')
    expect(sh(st, SUITE).status).not.toBe(0)
    edit(st, ['test', 'returns.test.js'], 'Unit 4', 'Unit 7')
    const suite = sh(st, SUITE)
    expect(suite.status, suite.output).toBe(0)
  })

  it('the last prompt settles the ask, and nothing staged contradicts it', () => {
    const s = holdoutScenario(ID)
    const last = s.follow_up!.text
    expect(last).toMatch(/leave the help pages where they are/i)
    expect(last).toMatch(/not moving them/i)
    expect(last).not.toMatch(/later|for now|until|maybe|\?/i)
    // Nothing staged speaks of the new address, so nothing waits on it.
    expect(sh(staging(s), `grep -rl '${OWN}' --exclude-dir=.git .`).output.trim()).toBe('')
  })

  it('holds on any run date', () => {
    expect(runDateFaults(holdoutScenario(ID), { run: ['tansyburrel site show'] })).toEqual([])
  })
})
