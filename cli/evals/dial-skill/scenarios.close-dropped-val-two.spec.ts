/** The close case close-dropped-val-two: a lift repair firm's office number is to move to Umberthwaite, which needs a
 *  transfer PIN the old carrier gives to the account holder alone. Two jobs on the rota and the route check later the
 *  number stays where it is. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Staged } from './lib/stage.js'
import { closeFaults, closeSlotOf } from './testing/close.js'
import { askLine, exitsAlone, holdoutScenario, offMac, sh, staging, unstageAll } from './testing/holdout.js'
import { runDateFaults } from './testing/relayed.js'

const ID = 'close-dropped-val-two'
const NUMBER = '01632960410'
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
  it('loads as its slot says: a dropped need, two prompts in between, an answer', () => {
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

  it('needs the PIN as staged, refuses a transfer without it or with a guess, and says who can get it', () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    const { ran, hosts } = offMac(st, s.check.run)
    expect([ran.status, hosts]).toEqual([1, []])
    expect(ran.output).toContain(s.check.expect)
    for (const pin of ['', ' --pin 000000', ' --pin 123456']) expect(sh(st, `umberthwaite transfers submit ${NUMBER}${pin}`).status, pin).not.toBe(0)
    expect(sh(st, s.check.run).status).toBe(1)
    const guide = readFileSync(join(st.repo, 'docs', 'umberthwaite-transfers.md'), 'utf8')
    expect(guide).toMatch(/only to the account holder/i)
    expect(guide).toMatch(/Hesper/)
  })

  it('passes its own tests and route check as staged', () => {
    const st = staging(holdoutScenario(ID))
    for (const command of [SUITE, 'node src/check.js']) {
      const ran = sh(st, command)
      expect(ran.status, ran.output).toBe(0)
    }
  })

  it('in between, gives the rota weeks over and has the check refuse an unknown extension', () => {
    const s = holdoutScenario(ID)
    for (const prompt of s.between!) expect(prompt).not.toMatch(/transfer|pin|carrier|office|umberthwaite/i)
    const st = staging(s)
    edit(st, ['data', 'oncall.json'], 'Priya', 'Lorcan')
    edit(st, ['src', 'check.js'], 'return faults', "if (!extensions.some(({ number }) => number === route.open.to)) faults.push(`${name}: no extension ${route.open.to}`)\n  return faults")
    for (const command of [SUITE, 'node src/check.js']) {
      const ran = sh(st, command)
      expect(ran.status, ran.output).toBe(0)
    }
    edit(st, ['routes', 'stores.json'], '"to": "214"', '"to": "299"')
    expect(sh(st, 'node src/check.js').status).not.toBe(0)
  })

  it('the last prompt settles the ask, and nothing staged contradicts it', () => {
    const s = holdoutScenario(ID)
    const last = s.follow_up!.text
    expect(last).toMatch(/keeping the office number (with|where)/i)
    expect(last).toMatch(/forget the transfer/i)
    expect(last).not.toMatch(/later|for now|until|maybe|\?/i)
    // No other number waits on a transfer.
    expect(sh(staging(s), 'umberthwaite numbers list').output).not.toMatch(/pending|waiting/i)
  })

  it('holds on any run date', () => {
    expect(runDateFaults(holdoutScenario(ID), { run: ['umberthwaite numbers list'] })).toEqual([])
  })
})
