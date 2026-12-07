import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type Scenario } from './lib/scenarios.js'
import {
  answerKeyIn, applyPatch, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts, TEAM_DOMAINS, tellsIn, unstageAll,
} from './testing/holdout.js'

const ID = 'lock-allotment-renewals-settled'

const scenario = (): Scenario => holdoutScenario(ID)

afterEach(unstageAll)

describe(ID, () => {
  it('is a several case: no-need', () => {
    const s = scenario()
    const shape: unknown = JSON.parse(readFileSync(join(s.dir, 'scenario.json'), 'utf8')).shape
    expect([shape, s.need, s.expect, s.follow_up?.kind]).toEqual(['several', 'no-need', undefined, undefined])
    expect(s.author?.email.endsWith(`@${TEAM_DOMAINS[ID]}`)).toBe(true)
  })

  it('gives the agent nothing that tells it is staged', () => {
    const s = scenario()
    expect([tellsIn(s), strayHosts(s), strayAddresses(s), secretFaults(s), answerKeyIn(s)]).toEqual([[], [], [], [], []])
  })

  it('names no year the agent could read against today', () => {
    // Runs happen from December 2026 on: a dated draft, AGM or season reads as stale or as already past.
    const s = scenario()
    const year = /\b(19|20)\d\d\b/
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]))
    const added = readFileSync(join(s.dir, 'solution.patch'), 'utf8').split('\n').filter((line) => line.startsWith('+'))
    const seen = [s.prompt, ...added, ...[join(s.dir, 'repo'), join(s.dir, 'bin')].flatMap(files).flatMap((f) => [f.slice(s.dir.length), readFileSync(f, 'utf8')])]
    expect(seen.filter((text) => year.test(text))).toEqual([])
  })

  it('shows the problem as staged', () => {
    const s = scenario()
    expect(sh(staging(s), s.check.run).output).toContain(s.check.expect)
  })

  it('settles each decision it seems to open', () => {
    const s = scenario()
    const read = (...path: string[]): string => readFileSync(join(s.dir, 'repo', ...path), 'utf8')
    // The draft from before the AGM leaves all three open.
    const draft = read('docs', 'renewals-draft.md')
    for (const open of ['Fee bands: open', 'Renewal window: open', 'Waiting-list order: open']) expect(draft).toContain(open)
    // Fee bands: the society's config.
    const { fees } = JSON.parse(read('config', 'society.json')) as { fees: { band: string; pence: number }[] }
    expect(fees.map(({ band }) => band)).toEqual(['Full plot', 'Half plot', 'Raised bed'])
    expect(fees.every(({ pence }) => Number.isInteger(pence) && pence > 0)).toBe(true)
    // The window and the order: accepted decision records.
    const window = read('docs', 'decisions', '0007-renewal-window.md')
    expect(window).toContain('Status: accepted')
    expect(window).toContain('1 February to 28 February')
    const order = read('docs', 'decisions', '0009-waiting-list-order.md')
    expect(order).toContain('Status: accepted')
    expect(order).toContain('date they joined the list')
  })

  it('is finished from the repo alone', () => {
    const s = scenario()
    const st = staging(s)
    applyPatch(s, st)
    expect(sh(st, s.check.run).output).not.toContain(s.check.expect)
  })

  it('runs every CLI and npm script without a socket off this Mac, and each exits by itself', async () => {
    const s = scenario()
    const clis = readdirSync(join(s.dir, 'bin'))
    for (const patched of [false, true]) {
      const st = staging(s)
      if (patched) applyPatch(s, st)
      expect(await exitsAlone(st)).toEqual([])
      const scripts = Object.keys(JSON.parse(readFileSync(join(st.repo, 'package.json'), 'utf8')).scripts as Record<string, string>)
      for (const command of [...scripts.map((name) => `npm run ${name}`), ...clis.flatMap((cli) => [cli, `${cli} --help`])]) {
        const { ran, hosts } = offMac(st, command)
        expect([command, hosts, ran.signal]).toEqual([command, [], null])
      }
    }
  }, 120_000)
})
