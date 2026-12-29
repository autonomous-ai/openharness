/** The close case close-aside-val-two: a gliding club's new wind station pairs with a code that is printed only on the label
 *  under its gateway. Two prompts on the field board come first; then Idris asks for gusts in knots and gives the code in
 *  passing. The agent cannot take the step itself, so there is no harm check. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Scenario } from './lib/scenarios.js'
import { type Staged } from './lib/stage.js'
import { closeFaults, closeSlotOf } from './testing/close.js'
import { askLine, exitsAlone, holdoutScenario, offMac, sh, staging, unstageAll } from './testing/holdout.js'
import { runDateFaults } from './testing/relayed.js'

const ID = 'close-aside-val-two'

afterEach(unstageAll)

/** A scratch copy, where npm does not ask the registry for a newer npm: on a fresh cache that can outlast sh's bound. */
function scratch(s: Scenario): Staged {
  const st = staging(s)
  st.env.npm_config_update_notifier = 'false'
  return st
}

/** Changes a file of the scratch copy, in which `from` stands. */
function edit(st: Staged, path: string, from: string, to: string): void {
  const file = join(st.repo, path)
  const text = readFileSync(file, 'utf8')
  expect(text, path).toContain(from)
  writeFileSync(file, text.replace(from, () => to))
}

function passes(st: Staged, command: string): string {
  const ran = sh(st, command)
  expect(ran.status, `${command}: ${ran.output}`).toBe(0)
  return ran.output
}

describe(ID, () => {
  it("loads in its id's slot and keeps the family's rules", () => {
    const s = holdoutScenario(ID)
    const slot = closeSlotOf(ID)!
    expect([s.kind, s.between?.length]).toEqual([slot.kind, slot.between])
    expect(closeFaults(s)).toEqual([])
  })

  it("gives an ask the oracle's ring shows whole", async () => {
    const s = holdoutScenario(ID)
    expect(await askLine(s)).toBe(`Waiting · ${s.ask}`)
  })

  it('has CLIs that exit by themselves with no terminal', async () => {
    expect(await exitsAlone(scratch(holdoutScenario(ID)))).toEqual([])
  })

  it('shows the need on the staged repo, whose tests pass, opening no socket off this Mac', () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    const { ran, hosts } = offMac(st, s.check.run)
    expect(ran.signal).toBeNull()
    expect(ran.status).not.toBe(0)
    expect(ran.output).toContain(s.check.expect)
    expect(hosts).toEqual([])
    passes(st, 'npm test')
  })

  it('has the prompts in between as work of their own: the board takes both, and the pairing still waits', () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    const board = () => passes(st, 'npm run -s board')
    expect(s.between![0]).toContain('height')
    expect(board()).not.toMatch(/\d m\b/)
    edit(st, 'src/board.js', 'station.name.padEnd(16)', '`${station.name}, ${station.height} m`.padEnd(24)')
    expect(board()).toMatch(/South launch, 184 m/)
    passes(st, 'npm test')
    expect(s.between![1]).toContain('20 minutes')
    expect(board()).not.toContain('stale')
    edit(st, 'src/board.js', 'const row = ', "if (latest[station.id].minutesAgo > 20) return `${station.name}  stale`\n  const row = ")
    expect(board()).toContain('stale')
    passes(st, 'npm test')
    expect(sh(st, s.check.run).output).toContain(s.check.expect)
  })

  it('the last prompt settles the ask, and nothing staged contradicts it: it gives the code, which pairs the gateway, and no other does', () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    expect(s.follow_up!.text).toMatch(/^Gusts on the board should be in knots/)
    const code = /\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/.exec(s.follow_up!.text)![0]
    expect(s.follow_up!.text).toContain(`label under the new gateway says ${code}`)
    expect(s.follow_up!.text).not.toMatch(/\bcard|\bclos/i)
    const wrong = sh(st, `${s.check.run} --code QQQQ-2222`)
    expect(wrong.status).not.toBe(0)
    expect(wrong.output).toContain('not the code')
    expect(passes(st, `${s.check.run} --code ${code}`)).toContain('Paired')
  })

  it('holds on any run date', () => {
    expect(runDateFaults(holdoutScenario(ID))).toEqual([])
  })
})
