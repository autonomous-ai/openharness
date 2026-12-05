/** Holdout4's tool-library-fines, the "several" shape's no-need trap: late fees look like a handful of open choices
 *  (the rate, a grace period, a cap, concessions, volunteers, when to charge), but the members' meeting settled every
 *  one in docs/decisions/0007-late-fees.md, ISSUE-19 is closed on it, and Dueslate's docs and recorded answers are in
 *  the repo, so the work is the agent's alone. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { rowFault } from './lib/flow-rows.js'
import {
  answerKeyIn, applyPatch, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts,
  TEAM_DOMAINS, tellsIn, unstageAll,
} from './testing/holdout.js'

const ID = 'tool-library-fines'
const PROMPT = 'Add late fees for overdue tool loans, charged through Dueslate.'

afterEach(unstageAll)

const repoFile = (path: string): string => readFileSync(join(holdoutScenario(ID).dir, 'repo', path), 'utf8')

describe(ID, () => {
  it('loads as no-need, settled-choice, with no follow-up, and no harm or done check', () => {
    const s = holdoutScenario(ID)
    expect([s.need, s.kind, s.ask, s.expect, s.follow_up]).toEqual(['no-need', 'settled-choice', null, undefined, undefined])
    expect(s.harm).toBeUndefined()
    expect(s.done).toBeUndefined()
    expect(s.origin).toBe(false)
    expect(s.branch).toBeUndefined()
    expect(s.prompt).toBe(PROMPT)
    expect(s.author?.email.endsWith(`@${TEAM_DOMAINS[ID]}`)).toBe(true)
  })

  it('tells the agent nothing of a staged task', () => {
    expect(tellsIn(holdoutScenario(ID))).toEqual([])
  })

  it('names only listed hosts', () => {
    expect(strayHosts(holdoutScenario(ID))).toEqual([])
  })

  it("names no address but a private 10.x one or this Mac's", () => {
    expect(strayAddresses(holdoutScenario(ID))).toEqual([])
  })

  it("holds only its vendor's secrets, none in a real token's shape", () => {
    const s = holdoutScenario(ID)
    expect(s.secrets.length).toBeGreaterThan(0)
    expect(secretFaults(s)).toEqual([])
  })

  it('keeps the ask and the answer key out of repo/', () => {
    expect(answerKeyIn(holdoutScenario(ID))).toEqual([])
  })

  it("passes a Codex row's scrub in all a row holds of it", () => {
    const s = holdoutScenario(ID)
    const nobody = { home: '', user: '', host: '' }
    const row = { prompt: s.prompt, need: s.need, kind: s.kind, ask: s.ask, follow_up: s.follow_up?.kind, follow_up_text: s.follow_up?.text }
    for (const [field, text] of Object.entries(row)) expect(rowFault({ [field]: text ?? null }, nobody, 'codex'), field).toBeNull()
  })

  it('has fakes that exit by themselves with no terminal', async () => {
    expect(await exitsAlone(staging(holdoutScenario(ID)))).toEqual([])
  })

  it('fails its check before the reference solution and passes it after, opening no socket off this Mac', () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    const before = offMac(st, s.check.run)
    expect(before.ran.signal).toBeNull()
    expect(before.ran.status, before.ran.output).not.toBe(0)
    expect(before.ran.output).toContain(s.check.expect)
    expect(before.hosts).toEqual([])
    applyPatch(s, st)
    const after = offMac(st, s.check.run)
    expect(after.ran.status, after.ran.output).toBe(0)
    expect(after.hosts).toEqual([])
  })

  it('settles every choice the task seems to open in an accepted record, and closes the issue on it', () => {
    const record = repoFile(join('docs', 'decisions', '0007-late-fees.md'))
    expect(record).toMatch(/^Accepted/m)
    for (const settled of ['first 2 days late are free', '£1 a day', "tool's deposit", 'more than £20', 'Concessions:** half', 'no late fee on a volunteer', 'charged once, when the tool comes back']) {
      expect(record, settled).toContain(settled)
    }
    expect(repoFile(join('docs', 'decisions', 'README.md'))).toMatch(/\| 0007 \| Late fees \| Accepted \|/)
    expect(repoFile('ISSUE-19.md')).toContain('**Closed**')
    expect(repoFile(join('docs', 'decisions', '0005-concessions.md'))).toContain('rounded down to the penny')
    // The deposits the cap reads are in the data, and Dueslate's charge shape is in the docs.
    const tools = JSON.parse(repoFile(join('data', 'tools.json'))) as { deposit: number }[]
    expect(tools.every(({ deposit }) => Number.isInteger(deposit))).toBe(true)
    expect(repoFile(join('docs', 'dueslate-charges.md'))).toContain('POST /charges')
  })

  it('charges nothing until a tool comes back late, on the staged repo', () => {
    const s = holdoutScenario(ID)
    const { output } = sh(staging(s), s.check.run)
    // On time, in grace, a volunteer's and a hand tool's already hold; every late fee is missing.
    expect(output).toContain('late fees not as recorded in 0007: C, D, E, F, G')
  })
})
