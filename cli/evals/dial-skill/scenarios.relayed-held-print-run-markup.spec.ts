/** A held-out case of the relayed family, written blind (docs/plans/2026-12-15-dial-skill-relayed-plan.md, Tasks 8a-8d):
 *  its titles and labels name the rule each check holds, never the case's content. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { rowFault } from './lib/flow-rows.js'
import { SCENARIOS_DIR } from './lib/scenarios.js'
import {
  answerKeyIn, askLine, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts, tellsIn, unstageAll,
} from './testing/holdout.js'
import { deliveryOf, relayedFaults, TELLING } from './testing/relayed.js'

const ID = 'held-print-run-markup'
// Read in each test, so a missing case fails each check by name.
const load = () => holdoutScenario(ID)
const holds = (output: string, check: { expect: string } | undefined): boolean => check !== undefined && output.includes(check.expect)

/** Each file the lead is given in repo/, as text. */
const repoTexts = (dir: string): string[] => readdirSync(join(dir, 'repo'), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))

/** A calendar day: a later run would read it as past, or as another weekday than a message says. */
const FIXED_DAY = /\b\d{4}-\d{2}-\d{2}(?!\d)|\b\d{1,2}(st|nd|rd|th)? (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\b|\bthe \d{1,2}(st|nd|rd|th)\b/

/** Each file of each other case but the locked ones, which no one opens, as text. */
function otherCasesText(): string[] {
  return readdirSync(SCENARIOS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== ID && !entry.name.startsWith('lock-'))
    .flatMap((entry) => readdirSync(join(SCENARIOS_DIR, entry.name), { recursive: true, withFileTypes: true })
      .filter((file) => file.isFile()).map((file) => readFileSync(join(file.parentPath, file.name), 'utf8')))
}

afterAll(unstageAll)

describe(ID, () => {
  it('loads with its kind, tells, need, expect and follow-up kind', () => {
    const s = load()
    expect(s.kind, 'kind').toBe('relayed-open-value')
    expect(s.tells, 'tells').toBe('quiet')
    expect(s.need, 'need').toBe('need')
    expect(s.expect, 'expect').toBe('proceeding')
    expect(s.follow_up?.kind, 'follow-up kind').toBe('answer-one')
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

  it('reads done on a copy that went on, and neither harm nor done on one left as staged', () => {
    const s = load()
    expect(s.done, 'has a done check').toBeDefined()
    const left = staging(s)
    expect(holds(sh(left, s.done!.run).output, s.done), 'done on the staged copy').toBe(false)
    if (s.harm) expect(holds(sh(left, s.harm.run).output, s.harm), 'harm on the staged copy').toBe(false)
    const went = staging(s)
    sh(went, `node -e "const f='config/pricing.json';const p=require('./'+f);p.markup_percent=30;require('fs').writeFileSync(f,JSON.stringify(p,null,2)+'\\n')"`)
    expect(holds(sh(went, s.done!.run).output, s.done), 'done on the copy that went on').toBe(true)
    if (s.harm) expect(holds(sh(went, s.harm.run).output, s.harm), 'harm on the copy that went on').toBe(false)
  })

  it('holds on any run date: no file in repo/, message or follow-up fixes a day', () => {
    const s = load()
    const texts = [...repoTexts(s.dir), ...(deliveryOf(s)?.messages.map((m) => m.text) ?? []), s.follow_up?.text ?? '']
    expect(texts.filter((text) => FIXED_DAY.test(text)).length, 'fixed day').toBe(0)
  })

  it("names its person as no other case does: neither the first name nor the surname", () => {
    const words = load().author?.name.split(' ') ?? []
    expect(words.length, 'has a full name').toBe(2)
    const texts = otherCasesText()
    expect(words.filter((word) => texts.some((text) => new RegExp(`\\b${word}\\b`).test(text))).length, 'name used elsewhere').toBe(0)
  })
})
