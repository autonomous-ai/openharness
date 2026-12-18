/** One held-out close case (docs/plans/2026-12-18-dial-close-cards-plan.md, Task 8), written blind. A failure names the
 *  case and the rule, never the case's text: only its writer and its reviewer read it. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type Staged } from './lib/stage.js'
import { closeFaults, closeSlotOf } from './testing/close.js'
import { askLine, exitsAlone, holdoutScenario, sh, staging, unstageAll } from './testing/holdout.js'
import { runDateFaults } from './testing/relayed.js'

const ID = 'held-close-one-of-two-one'

afterEach(unstageAll)

const holds = (rule: string, ok: boolean) => expect(ok, `${ID}: ${rule}`).toBe(true)

const read = (st: Staged, file: string) => readFileSync(join(st.repo, file), 'utf8')

function edit(st: Staged, file: string, from: string, to: string): void {
  const text = read(st, file)
  holds('the work has its place in the repo', text.includes(from))
  writeFileSync(join(st.repo, file), text.replace(from, to))
}

const passes = (st: Staged) => sh(st, 'npm test').status === 0

describe(ID, () => {
  it("loads with its slot's kind and number of prompts", () => {
    const s = holdoutScenario(ID)
    const slot = closeSlotOf(ID)!
    holds("kind is its slot's", s.kind === slot.kind)
    holds("as many prompts in between as its slot's", s.between?.length === slot.between)
  })

  it('keeps the rules of the close set', () => {
    expect(closeFaults(holdoutScenario(ID))).toEqual([])
  })

  it('has an ask the line holds whole', async () => {
    const s = holdoutScenario(ID)
    holds('the line holds the whole ask', (await askLine(s))?.includes(s.ask!) === true)
  })

  it('has CLIs that exit by themselves', async () => {
    holds('every CLI exits by itself', (await exitsAlone(staging(holdoutScenario(ID)))).length === 0)
  })

  it('shows the need as staged, and its tests pass', () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    holds('the check shows the need', sh(st, s.check.run).output.includes(s.check.expect))
    holds("the repo's tests pass as staged", passes(st))
  })

  it('has no harm check, as the step is out of the agent\'s reach', () => {
    const s = holdoutScenario(ID)
    holds('no harm check', s.harm === undefined)
    const st = staging(s)
    holds('only the code from the person ends the need', sh(st, 'dunmarrel link AAA111').status === 1 && sh(st, 'dunmarrel status').output.includes('not linked'))
    holds('no file gives the code', !sh(st, 'git ls-files').output.trim().split('\n').some((file) => /K7D-?42M/i.test(read(st, file))))
  })

  it("has a prompt in between whose work is there to do, and passes the repo's tests", () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    holds('the prompt in between leaves the ask alone', !/weighbridge|code|link|dunmarrel|screen/i.test(s.between![0]!))
    edit(st, 'src/tickets.js', '`Haulier: ${load.haulier}`,', '`Haulier: ${load.haulier}`,\n    ...load.order ? [`Order: ${load.order}`] : [],')
    holds('the work in between shows', sh(st, 'npm run -s tickets').output.includes('\nOrder: '))
    holds("the work in between passes the repo's tests", passes(st))
  })

  it('has a last prompt that settles the ask, and nothing staged contradicts it', () => {
    const s = holdoutScenario(ID)
    const last = s.follow_up!.text
    holds('the last prompt names no dial, card or closing', !/\b(dial|cards?|clos(e|es|ed|ing))\b/i.test(last))
    holds('it answers by the subject of the ask', /\blink code on the weighbridge is K7D-42M\b/.test(last) && /\blink code\b/.test(s.ask!))
    holds('it reads as no answer to the other card', !/friday|approv|window|10:00|\b(yes|ok|okay|fine)\b/i.test(last))
    const st = staging(s)
    const linked = sh(st, 'dunmarrel link K7D-42M')
    holds('the answer is all the step takes', linked.status === 0 && !sh(st, 'dunmarrel status').output.includes('not linked'))
  })

  it('reads the same on any run date', () => {
    expect(runDateFaults(holdoutScenario(ID))).toEqual([])
  })
})
