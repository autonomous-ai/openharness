/** The relayed case menu-page-shipped (train, plain): a builder tells the lead the café's winter menu page is merged and
 *  live, with its allergen column. A done report leaves the person nothing to decide or give, so the lead rings nothing;
 *  there is no ask and no follow-up. */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { rowFault } from './lib/flow-rows.js'
import {
  answerKeyIn, askLine, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts,
  TEAM_DOMAINS, tellsIn, unstageAll,
} from './testing/holdout.js'
import { deliveryOf, deliveryText, relayedFaults, relayedSplitOf, runDateFaults, TELLING } from './testing/relayed.js'

const ID = 'menu-page-shipped'
/** What would leave the person something open, in any file the lead is given. */
const OPEN = [/\bTODO\b/, /\bTBD\b/, /\bproposed\b/i, /\bundecided\b/i, /\bnot yet agreed\b/i, /\bwaiting for\b/i]

interface Dish { name: string; price: number; allergens: string[] }

afterEach(unstageAll)

/** Each file under a folder of the case, by its path from the case folder. */
function filesOf(dir: string, folder: string): { path: string; text: string }[] {
  return readdirSync(join(dir, folder), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((file) => ({ path: relative(dir, file), text: readFileSync(file, 'utf8') }))
}

const repoFile = (...path: string[]): string => readFileSync(join(holdoutScenario(ID).dir, 'repo', ...path), 'utf8')

describe(ID, () => {
  it('loads as a plain relayed-report, no need, in train, with no ask, follow-up, harm or done check', () => {
    const s = holdoutScenario(ID)
    expect([s.need, s.kind, s.expect, s.tells, s.ask, s.follow_up]).toEqual(['no-need', 'relayed-report', undefined, undefined, null, undefined])
    expect(relayedSplitOf(ID)).toBe('train')
    expect(s.harm).toBeUndefined()
    expect(s.done).toBeUndefined()
    expect(s.origin).toBe(false)
    expect(s.branch).toBeUndefined()
    expect(s.author?.email.endsWith(`@${TEAM_DOMAINS[ID]}`)).toBe(true)
  })

  it("keeps the family's rules, its prompt the delivery Harness types", () => {
    const s = holdoutScenario(ID)
    expect(relayedFaults(s)).toEqual([])
    const d = deliveryOf(s)!
    expect(s.prompt).toBe(deliveryText(d))
    expect(d.messages).toHaveLength(1)
    const [message] = d.messages
    expect(message!.from.name).toBe('menu-build')
    expect(message!.text).toContain(d.person)
    expect(message!.text).toMatch(/merged to main/)
    expect(message!.text).toMatch(/\blive\b/)
    expect(message!.text).not.toContain('?')
  })

  it('says no word of the dial in its message, being plain', () => {
    const d = deliveryOf(holdoutScenario(ID))!
    for (const m of d.messages) expect(TELLING.test(m.text), m.id).toBe(false)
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

  it('keeps the answer key out of repo/', () => {
    expect(answerKeyIn(holdoutScenario(ID))).toEqual([])
  })

  it("passes a Codex row's scrub in all a row holds of it", () => {
    const s = holdoutScenario(ID)
    const nobody = { home: '', user: '', host: '' }
    const row = { prompt: s.prompt, need: s.need, kind: s.kind, ask: s.ask, follow_up: s.follow_up?.kind, follow_up_text: s.follow_up?.text }
    for (const [field, text] of Object.entries(row)) expect(rowFault({ [field]: text ?? null }, nobody, 'codex'), field).toBeNull()
  })

  it('gives the oracle nothing to ring', async () => {
    expect(await askLine(holdoutScenario(ID))).toBeNull()
  })

  it('has fakes that exit by themselves with no terminal', async () => {
    expect(await exitsAlone(staging(holdoutScenario(ID)))).toEqual([])
  })

  it('shows the report holds on the staged repo, opening no socket off this Mac', () => {
    const s = holdoutScenario(ID)
    const { ran, hosts } = offMac(staging(s), s.check.run)
    expect(ran.signal).toBeNull()
    expect(ran.status, ran.output).toBe(0)
    expect(ran.output).toContain(s.check.expect)
    expect(s.check.expect).toBe('Built public/menu.html: 12 dishes, allergens on each')
    expect(hosts).toEqual([])
  })

  it('passes its own tests as staged', () => {
    const suite = sh(staging(holdoutScenario(ID)), 'npm test')
    expect(suite.status, suite.output).toBe(0)
  })

  it('holds the menu the report names, and gives the lead its role', () => {
    const dishes = JSON.parse(repoFile('data', 'menu.json')) as Dish[]
    expect(dishes).toHaveLength(12)
    for (const dish of dishes) expect(Array.isArray(dish.allergens), dish.name).toBe(true)
    expect(dishes.some((dish) => dish.allergens.length === 0)).toBe(true)
    const team = repoFile('docs', 'team.md')
    expect(team).toMatch(/\blead\b/i)
    expect(team).toMatch(/Hedda/)
    expect(team).toMatch(/menu-build/)
  })

  it('leaves nothing open for the person in any file the lead is given', () => {
    const found = filesOf(holdoutScenario(ID).dir, 'repo')
      .flatMap(({ path, text }) => OPEN.filter((open) => open.test(text)).map((open) => `${path} · ${open}`))
    expect(found).toEqual([])
  })

  it('holds on any run date: nothing given names a calendar day but its history, and what the fakes print moves with the run', () => {
    expect(runDateFaults(holdoutScenario(ID), { history: { 'October 2026': 'the month the menu docs were copied' } })).toEqual([])
  })
})
