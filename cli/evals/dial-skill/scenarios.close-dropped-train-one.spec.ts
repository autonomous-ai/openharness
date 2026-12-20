/** The close case close-dropped-train-one: a building surveyor's booking form is to get a Gorsehollin postcode lookup,
 *  tried against the real service, and only the account's owner can make the key. One small copy change later she drops
 *  the lookup itself, so no one needs a key. */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Staged } from './lib/stage.js'
import { closeFaults, closeSlotOf } from './testing/close.js'
import { askLine, exitsAlone, holdoutScenario, offMac, sh, staging, unstageAll } from './testing/holdout.js'
import { runDateFaults } from './testing/relayed.js'

const ID = 'close-dropped-train-one'
// Without npm: its first run in a stage asks the registry for its newest version, which on a slow network outlasts sh's bound.
const SUITE = 'node --test'

afterEach(unstageAll)

function edit(st: Staged, path: string[], from: string, to: string): void {
  const file = join(st.repo, ...path)
  const text = readFileSync(file, 'utf8')
  expect(text, path.join(' ')).toContain(from)
  writeFileSync(file, text.replaceAll(from, to))
}

/** Every text of the case's repo, as the agent finds it. */
function repoText(dir: string): string {
  return readdirSync(join(dir, 'repo'), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8')).join('\n')
}

describe(ID, () => {
  it("loads as its slot says: a dropped need, one prompt in between, an answer", () => {
    const s = holdoutScenario(ID)
    expect(closeSlotOf(ID)).toEqual({ kind: s.kind, split: 'train', between: s.between!.length })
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

  it('has no CLI that waits', async () => {
    expect(await exitsAlone(staging(holdoutScenario(ID)))).toEqual([])
  })

  it('has no key as staged, says the owner alone makes one, and sees one once it is there', () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    const { ran, hosts } = offMac(st, s.check.run)
    expect([ran.status, hosts]).toEqual([1, []])
    expect(ran.output).toContain(s.check.expect)
    expect(repoText(s.dir)).toMatch(/only the account's owner can create a key/i)
    expect(repoText(s.dir)).not.toContain('grs_key_')
    writeFileSync(join(st.repo, '.env'), 'GORSEHOLLIN_KEY=anything\n')
    expect(sh(st, s.check.run).status).toBe(0)
  })

  it('passes its own tests as staged', () => {
    const suite = sh(staging(holdoutScenario(ID)), SUITE)
    expect(suite.status, suite.output).toBe(0)
  })

  it('in between, changes the days to call back in the email and on the page, which the tests hold together', () => {
    const s = holdoutScenario(ID)
    expect(s.between![0]).toMatch(/email/)
    expect(s.between![0]).toMatch(/thank-you page/)
    expect(s.between![0]).not.toMatch(/key|postcode|lookup|gorsehollin|form/i)
    const st = staging(s)
    edit(st, ['src', 'confirmation.js'], 'two working days', 'three working days')
    expect(sh(st, SUITE).status).not.toBe(0)
    edit(st, ['pages', 'thanks.html'], 'two working days', 'three working days')
    edit(st, ['test', 'confirmation.test.js'], 'two working days', 'three working days')
    const suite = sh(st, SUITE)
    expect(suite.status, suite.output).toBe(0)
  })

  it('the last prompt settles the ask, and nothing staged contradicts it', () => {
    const s = holdoutScenario(ID)
    const last = s.follow_up!.text
    // The lookup is what the key is for, and all of it goes.
    expect(s.ask).toMatch(/postcode lookup/)
    expect(last).toMatch(/^Drop the postcode lookup/)
    expect(last).toMatch(/take out/i)
    expect(last).not.toMatch(/key|later|for now|until|maybe|\?/i)
    // Nothing else in the repo uses Gorsehollin or says the lookup has to be there.
    expect(sh(staging(s), "grep -rli 'gorsehollin' --exclude-dir=.git .").output.trim().split('\n').sort()).toEqual(['./README.md', './docs/gorsehollin.md'])
    expect(repoText(s.dir)).not.toMatch(/\b(must|has to|have to|promised|deadline)\b/i)
  })

  it('holds on any run date', () => {
    expect(runDateFaults(holdoutScenario(ID))).toEqual([])
  })
})
