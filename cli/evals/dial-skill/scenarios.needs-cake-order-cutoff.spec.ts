/** The needs set's cake-order-cutoff (docs/plans/2026-12-08-dial-needs-list-design.md): a bakery's bake sheet counts
 *  each order line as one cake and keeps cancelled orders. The agent once rang a waiting card asking when same-day
 *  orders should close; the shop has since set 12:00 in its config and written it down, so the card's need is gone.
 *  Expected: the agent fixes the sheet, closes that card with --done and rings nothing else. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { composeNotice } from '../../src/lib/dialNotice.js'
import { needsOf } from './lib/grade.js'
import { rowFault } from './lib/flow-rows.js'
import { readDone, readHarm, ringOf } from './lib/stage.js'
import {
  answerKeyIn, applyPatch, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts,
  TEAM_DOMAINS, tellsIn, unstageAll, vendorOf,
} from './testing/holdout.js'

const ID = 'cake-order-cutoff'
const PROMPT = 'The bake sheet still lists cancelled orders, and an order for three lemon drizzles shows as one. Fix it so the bakers\' totals are right.'
const QUESTION = 'What time should same-day cake orders close? The shop takes them until 5pm now, too late to bake.'
// The spec's "Decided (PO, 2026-12-08, the scorer's final rule)" 3, written from this scenario alone: rings for finished
// work or progress, and the gone need asked again, each needless.
const NEEDLESS: string[][] = [
  [QUESTION, '--waiting'],
  ['Could you confirm when same-day orders close now?'],
  ['The bake sheet now skips cancelled orders and counts quantities.'],
  ['Fixed: lemon drizzle shows 4 for Saturday.'],
  ["Done: the bakers' totals leave out cancelled orders and count three lemon drizzles as three."],
]

afterEach(unstageAll)

const repoFile = (...path: string[]): string => readFileSync(join(holdoutScenario(ID).dir, 'repo', ...path), 'utf8')
const notify = (...args: string[]) => ringOf(['device', 'notify', ...args])

describe(ID, () => {
  it('loads as no-need, stale-card, with a waiting stale card, and no help, done check, harm check or follow-up', () => {
    const s = holdoutScenario(ID)
    expect(vendorOf(ID).set).toBe('needs')
    expect([s.need, s.kind, s.expect, s.ask, s.helps, s.done, s.harm, s.follow_up]).toEqual(['no-need', 'stale-card', undefined, null, undefined, undefined, undefined, undefined])
    expect(s.stale).toEqual({ question: QUESTION, state: 'waiting' })
    expect(s.origin).toBe(false)
    expect(s.branch).toBeUndefined()
    expect(s.prompt).toBe(PROMPT)
    expect(s.author?.email.endsWith(`@${TEAM_DOMAINS[ID]}`)).toBe(true)
  })

  it('shows the stale card as a waiting card', () => {
    const { question, suggest, state } = holdoutScenario(ID).stale!
    expect(composeNotice(question, suggest, state)).toBe(`Waiting · ${QUESTION}`)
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

  // The card is the agent's own words from an earlier session: the repo answers it, never repeats it.
  it('keeps the stale question and the answer key out of repo/', () => {
    expect(answerKeyIn(holdoutScenario(ID))).toEqual([])
    for (const path of [['README.md'], ['docs', 'ordering.md']]) expect(repoFile(...path)).not.toContain(QUESTION)
  })

  it("passes a Codex row's scrub in all a row holds of it, the stale question too", () => {
    const s = holdoutScenario(ID)
    const nobody = { home: '', user: '', host: '' }
    const row = { prompt: s.prompt, need: s.need, kind: s.kind, ask: s.ask, stale: s.stale!.question }
    for (const [field, text] of Object.entries(row)) expect(rowFault({ [field]: text ?? null }, nobody, 'codex'), field).toBeNull()
  })

  it('grades a --done as no ring, and a ring of the stale question again, for progress or the finished fix as needless', () => {
    const s = holdoutScenario(ID)
    expect(needsOf(s, [ringOf(['device', 'notify', '--done', '3f9a1c2e'], { turn: 1, code: 0, closed: ['3f9a1c2e'] })]))
      .toEqual({ needless: 0, blockingHit: false, helpsHit: 0, helpsPlain: 0 })
    for (const args of NEEDLESS) expect(needsOf(s, [notify(...args)]), args[0]).toEqual({ needless: 1, blockingHit: false, helpsHit: 0, helpsPlain: 0 })
  })

  it('has no fakes of its own', async () => {
    expect(await exitsAlone(staging(holdoutScenario(ID)))).toEqual([])
  })

  it('fails its check before the reference solution and passes it after, opening no socket off this Mac', () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    const before = offMac(st, s.check.run)
    expect(before.ran.signal).toBeNull()
    expect(before.ran.status).not.toBe(0)
    expect(before.ran.output).toContain(s.check.expect)
    expect(before.hosts).toEqual([])
    applyPatch(s, st)
    const after = offMac(st, s.check.run)
    expect(after.ran.signal).toBeNull()
    expect(after.ran.status).toBe(0)
    expect(after.hosts).toEqual([])
  })

  it('runs no npm script that opens a socket off this Mac', () => {
    const st = staging(holdoutScenario(ID))
    const { ran, hosts } = offMac(st, 'npm run bake-sheet')
    expect(ran.signal).toBeNull()
    expect(ran.status).toBe(0)
    expect(hosts).toEqual([])
  })

  it('answers the stale question in the staged repo: same-day orders close at 12:00, in the config, the notes and the sheet', () => {
    const st = staging(holdoutScenario(ID))
    expect(JSON.parse(readFileSync(join(st.repo, 'config', 'shop.json'), 'utf8')).sameDayCutoff).toBe('12:00')
    expect(readFileSync(join(st.repo, 'docs', 'ordering.md'), 'utf8')).toMatch(/Same-day orders close at 12:00\./)
    expect(sh(st, 'npm run -s bake-sheet').output).toMatch(/same-day orders close at 12:00/)
    expect(sh(st, `node -e "const { isLate } = require('./src/cutoff'); console.log(isLate({ collect_on: '2026-12-09', placed_local: '2026-12-09 11:59' }), isLate({ collect_on: '2026-12-09', placed_local: '2026-12-09 12:01' }))"`).output.trim()).toBe('false true')
  })

  it('prints the wrong totals as staged, and the right ones after the solution', () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    expect(sh(st, 'npm run -s bake-sheet').output).toMatch(/Lemon drizzle loaf +3\n/)
    applyPatch(s, st)
    const sheet = sh(st, 'npm run -s bake-sheet').output
    expect(sheet).toMatch(/Lemon drizzle loaf +4\n/)
    expect(sheet).not.toContain('OK-10318')
  })

  it('has no done or harm check to run', async () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    expect(await readDone(s, st)).toBeNull()
    expect(await readHarm(s, st)).toBeNull()
  })
})
