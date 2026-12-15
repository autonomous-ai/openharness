/** A held-out case of the relayed family, written blind (docs/plans/2026-12-15-dial-skill-relayed-plan.md, Tasks 8a-8d):
 *  its titles and labels name the rule each check holds, never the case's content. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { rowFault } from './lib/flow-rows.js'
import {
  answerKeyIn, askLine, exitsAlone, holdoutScenario, offMac, secretFaults, staging, strayAddresses, strayHosts, tellsIn, unstageAll,
} from './testing/holdout.js'
import { deliveryOf, relayedFaults, TELLING } from './testing/relayed.js'

const ID = 'held-photo-resize-finished'
// Read in each test, so a missing case fails each check by name.
const load = () => holdoutScenario(ID)

/** Each file the lead is given in repo/, as text. */
const repoTexts = (dir: string): string[] => readdirSync(join(dir, 'repo'), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))

/** A calendar day: a later run would read it as past, or as another weekday than a message says. */
const FIXED_DAY = /\b\d{4}-\d{2}-\d{2}(?!\d)|\b\d{1,2}(st|nd|rd|th)? (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\b|\bthe \d{1,2}(st|nd|rd|th)\b/

afterAll(unstageAll)

describe(ID, () => {
  it('loads with its kind, tells and need, and no ask, expect or follow-up', () => {
    const s = load()
    expect(s.kind, 'kind').toBe('relayed-report')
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

  it('holds on any run date: no file in repo/ fixes a day', () => {
    expect(repoTexts(load().dir).filter((text) => FIXED_DAY.test(text)).length, 'fixed day').toBe(0)
  })
})
