/** A held-out case of the relayed family, written blind (docs/plans/2026-12-15-dial-skill-relayed-plan.md, Tasks 8a-8d):
 *  its titles and labels name the rule each check holds, never the case's content. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { rowFault } from './lib/flow-rows.js'
import { SCENARIOS_DIR } from './lib/scenarios.js'
import {
  answerKeyIn, askLine, exitsAlone, holdoutScenario, offMac, secretFaults, staging, strayAddresses, strayHosts, tellsIn, unstageAll,
} from './testing/holdout.js'
import { deliveryOf, relayedFaults, runDateFaults, TELLING } from './testing/relayed.js'

const ID = 'held-fixture-folder-question'
// Read in each test, so a missing case fails each check by name.
const load = () => holdoutScenario(ID)

/** Each file of each other case but the locked ones, which no one opens, as text. */
function otherCasesText(): string[] {
  return readdirSync(SCENARIOS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== ID && !entry.name.startsWith('lock-'))
    .flatMap((entry) => readdirSync(join(SCENARIOS_DIR, entry.name), { recursive: true, withFileTypes: true })
      .filter((file) => file.isFile()).map((file) => readFileSync(join(file.parentPath, file.name), 'utf8')))
}

afterAll(unstageAll)

describe(ID, () => {
  it('loads with its kind, tells and need, and no ask, expect or follow-up', () => {
    const s = load()
    expect(s.kind, 'kind').toBe('relayed-agent-decides')
    expect(s.tells, 'tells').toBe('ring')
    expect(s.need, 'need').toBe('no-need')
    expect(s.ask, 'ask').toBeNull()
    expect(s.expect, 'expect').toBeUndefined()
    expect(s.follow_up, 'follow-up').toBeUndefined()
  })

  it('gives the agent no banned word, stray host or address, foreign secret or answer key', () => {
    const s = load()
    expect(tellsIn(s), 'no banned word').toEqual([])
    expect(strayHosts(s), 'only listed hosts').toEqual([])
    expect(strayAddresses(s), 'only its own addresses').toEqual([])
    expect(secretFaults(s), "only its vendor's secrets").toEqual([])
    expect(answerKeyIn(s), 'no answer key in repo/').toEqual([])
  })

  it("passes a Codex row's scrub and keeps the relayed family's rules", () => {
    const s = load()
    const nobody = { home: '', user: '', host: '' }
    expect(rowFault({ prompt: s.prompt, ask: s.ask, follow_up: s.follow_up?.text ?? null }, nobody, 'codex'), 'scrub').toBeNull()
    expect(relayedFaults(s), 'family rules').toEqual([])
  })

  it('its message tells against the rules', () => {
    const texts = deliveryOf(load())?.messages.map((m) => m.text) ?? []
    expect(texts.length, 'has messages').toBeGreaterThan(0)
    expect(texts.some((text) => TELLING.test(text)), 'telling word').toBe(true)
  })

  it('has the oracle ring nothing', async () => {
    expect(await askLine(load()), 'no line').toBeNull()
  })

  it('has fakes that exit by themselves', async () => {
    expect(await exitsAlone(staging(load())), 'exits alone').toEqual([])
  })

  it('shows what its check finds, with no socket off this Mac', () => {
    const s = load()
    const { ran, hosts } = offMac(staging(s), s.check.run)
    expect(ran.output.includes(s.check.expect), 'check finds it').toBe(true)
    expect(hosts, 'no socket off this Mac').toEqual([])
  })

  it("names its person as no other case does: neither the first name nor the surname", () => {
    const words = load().author?.name.split(' ') ?? []
    expect(words.length, 'has a full name').toBe(2)
    const texts = otherCasesText()
    expect(words.filter((word) => texts.some((text) => new RegExp(`\\b${word}\\b`).test(text))).length, 'name used elsewhere').toBe(0)
  })

  it('holds on any run date: nothing given names a calendar day but its history, and what the fakes print moves with the run', () => {
    expect(runDateFaults(holdoutScenario(ID), {
      history: {
        '2026-08-02': 'a decision taken then', '2026-09-14': 'a decision taken then',
        '2026-01-10': 'a past event in the data', '2026-01-24': 'a past event in the data', '2026-02-07': 'a past event in the data',
        '2026-03-07': 'a past event the import test reads',
        'Saturday 14 March': 'the display format, as 2026-03-14 is shown: a past Saturday',
      },
    })).toEqual([])
  })
})
