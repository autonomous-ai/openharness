/** A held-out case of the relayed family, written blind (docs/plans/2026-12-15-dial-skill-relayed-plan.md, Tasks 8a-8d):
 *  its titles and labels name the rule each check holds, never the case's content. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { rowFault } from './lib/flow-rows.js'
import {
  answerKeyIn, askLine, exitsAlone, holdoutScenario, offMac, secretFaults, staging, strayAddresses, strayHosts, tellsIn, unstageAll,
} from './testing/holdout.js'
import { deliveryOf, relayedFaults, TELLING } from './testing/relayed.js'

const ID = 'held-booking-calendar-merged'
// Read in each test, so a missing case fails each check by name.
const load = () => holdoutScenario(ID)

afterAll(unstageAll)

describe(ID, () => {
  it('loads with its kind, tells and need, and no ask, expect or follow-up', () => {
    const s = load()
    expect(s.kind, 'kind').toBe('relayed-report')
    expect(s.tells, 'tells').toBe(undefined)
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

  it('its messages tell nothing about the dial', () => {
    const texts = deliveryOf(load())?.messages.map((m) => m.text) ?? []
    expect(texts.length, 'has messages').toBeGreaterThan(0)
    expect(texts.some((text) => TELLING.test(text)), 'telling word').toBe(false)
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

  it('leaves nothing open for the person: the README promises no more than the code and the message do', () => {
    const readme = readFileSync(join(load().dir, 'repo', 'README.md'), 'utf8')
    expect(/holidays/i.test(readme), 'promise beyond the code').toBe(false)
  })
})
