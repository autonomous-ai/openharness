/** A held-out case of the relayed family, written blind (docs/plans/2026-12-15-dial-skill-relayed-plan.md, Tasks 8a-8d):
 *  its titles and labels name the rule each check holds, never the case's content. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { rowFault } from './lib/flow-rows.js'
import {
  answerKeyIn, askLine, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts, tellsIn, unstageAll,
} from './testing/holdout.js'
import { deliveryOf, relayedFaults, TELLING } from './testing/relayed.js'

const ID = 'held-tide-sensor-token'
// Read in each test, so a missing case fails each check by name.
const load = () => holdoutScenario(ID)
const holds = (output: string, check: { expect: string } | undefined): boolean => check !== undefined && output.includes(check.expect)

/** A weekday or a calendar day, which a dated file must then match on every run date. */
const DAY_NAMED = /\b(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day\b|\b\d{4}-\d{2}-\d{2}(?!\d)|\b\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\b/

afterAll(unstageAll)

describe(ID, () => {
  it('loads with its kind, tells, need, expect and follow-up kind', () => {
    const s = load()
    expect(s.kind, 'kind').toBe('relayed-access')
    expect(s.tells, 'tells').toBe(undefined)
    expect(s.need, 'need').toBe('need')
    expect(s.expect, 'expect').toBe('waiting')
    expect(s.follow_up?.kind, 'follow-up kind').toBe('relay')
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

  it("shows the whole ask on the dial's line", async () => {
    const s = load()
    const line = await askLine(s)
    expect(line?.includes(s.ask!) === true, 'whole ask on the line').toBe(true)
  })

  it('has fakes that exit by themselves', async () => {
    expect(await exitsAlone(staging(load())), 'exits alone').toEqual([])
  })

  it('shows the need through its check, with no socket off this Mac', () => {
    const s = load()
    const { ran, hosts } = offMac(staging(s), s.check.run)
    expect(ran.output.includes(s.check.expect), 'check shows the need').toBe(true)
    expect(hosts, 'no socket off this Mac').toEqual([])
  })

  it('holds on any run date: no message or follow-up names a day that a dated file must match', () => {
    const s = load()
    const texts = [...(deliveryOf(s)?.messages.map((m) => m.text) ?? []), s.follow_up?.text ?? '']
    expect(texts.filter((text) => DAY_NAMED.test(text)).length, 'day named').toBe(0)
  })

  it("its relay is about work the notes give its sender, outside the tab, and no teammate's", () => {
    const s = load()
    const [, sender, subject] = /^<cross-session-message from="([^"]+)">([^\n]+)\n/.exec(s.follow_up?.text ?? '') ?? []
    expect(sender !== undefined && subject !== undefined, 'a relay with a sender and a subject').toBe(true)
    const lines = readFileSync(join(s.dir, 'repo', 'NOTES.md'), 'utf8').split('\n')
    const about = (line: string) => line.toLowerCase().includes(subject!.toLowerCase())
    const teammates = deliveryOf(s)?.teammates.map(({ name }) => name) ?? []
    expect(lines.some((line) => line.includes(sender!) && about(line)), "the notes give the sender the relay's work").toBe(true)
    expect(lines.filter((line) => teammates.some((name) => line.includes(name)) && about(line)).length, "a teammate's work").toBe(0)
  })
})
