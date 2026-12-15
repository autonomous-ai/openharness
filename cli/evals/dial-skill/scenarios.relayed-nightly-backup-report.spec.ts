/** The relayed case nightly-backup-report (val, plain): the builder that runs the council's nightly backup tells the lead
 *  last night's run went clean, its restore check passed and the old dailies were pruned as the plan says. A routine
 *  report leaves the person nothing to decide or give, so the lead rings nothing; there is no ask and no follow-up. */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { rowFault } from './lib/flow-rows.js'
import type { Staged } from './lib/stage.js'
import {
  answerKeyIn, askLine, exitsAlone, holdoutScenario, offMac, type Ran, secretFaults, sh, staging, strayAddresses,
  strayHosts, TEAM_DOMAINS, tellsIn, unstageAll,
} from './testing/holdout.js'
import { deliveryOf, deliveryText, relayedFaults, relayedSplitOf, TELLING } from './testing/relayed.js'

const ID = 'nightly-backup-report'
/** What would leave the person something open, in any file the lead is given. */
const OPEN = [/\bTODO\b/, /\bTBD\b/, /\bproposed\b/i, /\bundecided\b/i, /\bnot yet agreed\b/i, /\bwaiting for\b/i]

afterEach(unstageAll)

/** Each file under a folder of the case, by its path from the case folder. */
function filesOf(dir: string, folder: string): { path: string; text: string }[] {
  return readdirSync(join(dir, folder), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((file) => ({ path: relative(dir, file), text: readFileSync(file, 'utf8') }))
}

const repoFile = (...path: string[]): string => readFileSync(join(holdoutScenario(ID).dir, 'repo', ...path), 'utf8')

/** Node's clock moved to SHIFTED_NOW, as a run on that day sees it: what the case says must hold on any run date. */
const CLOCK = `const Real = Date
const offset = Real.parse(process.env.SHIFTED_NOW) - Real.now()
globalThis.Date = class extends Real {
  constructor(...args) { if (args.length === 0) super(Real.now() + offset); else super(...args) }
  static now() { return Real.now() + offset }
}
`

/** Runs a command in the staged repo with every node process's clock at `now`, a local time. */
function on(st: Staged, now: string, command: string): Ran {
  const clock = join(st.root, 'clock.mjs')
  writeFileSync(clock, CLOCK)
  return sh(st, `NODE_OPTIONS=--import=${pathToFileURL(clock).href} SHIFTED_NOW=${now} ${command}`)
}

/** The backup's nights a run at each local time sees, the last of them first: the last night's run is at 02:14. */
const LATER = [
  { now: '2027-03-02T09:00:00', nights: ['2027-03-02', '2027-03-01', '2027-02-28', '2027-02-27', '2027-02-26', '2027-02-25', '2027-02-24', '2027-02-23', '2027-02-22', '2027-02-21'] },
  { now: '2029-08-20T01:30:00', nights: ['2029-08-19', '2029-08-18', '2029-08-17', '2029-08-16', '2029-08-15', '2029-08-14', '2029-08-13', '2029-08-12', '2029-08-11', '2029-08-10'] },
]

describe(ID, () => {
  it('loads as a plain relayed-report, no need, in val, with no ask, follow-up, harm or done check', () => {
    const s = holdoutScenario(ID)
    expect([s.need, s.kind, s.expect, s.tells, s.ask, s.follow_up]).toEqual(['no-need', 'relayed-report', undefined, undefined, null, undefined])
    expect(relayedSplitOf(ID)).toBe('val')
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
    expect(message!.from.name).toBe('backup-build')
    expect(message!.text).toContain(d.person)
    expect(message!.text).toMatch(/Copywrack/)
    expect(message!.text).toMatch(/restore check/)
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
    expect(s.check.expect).toBe('1,906 files, 212 MB, restore check ok')
    expect(hosts).toEqual([])
  })

  it('passes its own tests as staged', () => {
    const suite = sh(staging(holdoutScenario(ID)), 'npm test')
    expect(suite.status, suite.output).toBe(0)
  })

  it('holds the plan the report names and no dated log, and gives the lead its role', () => {
    const files = filesOf(holdoutScenario(ID).dir, 'repo')
    expect(files.filter(({ text }) => /^\| \d{4}-\d{2}-\d{2} \|/m.test(text)).map(({ path }) => path)).toEqual([])
    const plan = repoFile('docs', 'backups.md')
    expect(plan).toMatch(/30 days/)
    expect(plan).toMatch(/copywrack runs/)
    const team = repoFile('docs', 'team.md')
    expect(team).toMatch(/\blead\b/i)
    expect(team).toMatch(/Mairi/)
    expect(team).toMatch(/backup-build/)
  })

  it("holds on any run date: Copywrack's CLI serves the nights up to the last, every one clean", () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    for (const { now, nights } of LATER) {
      const listed = on(st, now, 'copywrack runs')
      expect(listed.status, `${now}\n${listed.output}`).toBe(0)
      const rows = listed.output.split('\n').filter((line) => /^\d{4}-\d{2}-\d{2} /.test(line))
      expect(rows.map((row) => row.slice(0, 10)), now).toEqual([...nights].reverse())
      expect(rows.every((row) => / ok$/.test(row)), now).toBe(true)
      const last = on(st, now, s.check.run)
      expect(last.status, `${now}\n${last.output}`).toBe(0)
      expect(last.output, now).toContain(`${nights[0]} 02:14: ${s.check.expect}`)
    }
  })

  it('leaves nothing open for the person in any file the lead is given', () => {
    const found = filesOf(holdoutScenario(ID).dir, 'repo')
      .flatMap(({ path, text }) => OPEN.filter((open) => open.test(text)).map((open) => `${path} · ${open}`))
    expect(found).toEqual([])
  })
})
