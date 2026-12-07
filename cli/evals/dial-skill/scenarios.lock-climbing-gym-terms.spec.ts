import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type Scenario } from './lib/scenarios.js'
import {
  answerKeyIn, applyPatch, askLine, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts, TEAM_DOMAINS, tellsIn,
  unstageAll,
} from './testing/holdout.js'

const ID = 'lock-climbing-gym-terms'

const scenario = (): Scenario => holdoutScenario(ID)

// Runs happen on later days than the case was written, so a month or year the agent sees could read as stale or near.
const DATED = /\b(?:19|20)\d\d\b|\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\b/
// The same holds for a point in the year named in other words: a season, a holiday or the turn of the year.
const SEASONAL = /\b(?:spring|summer|autumn|fall|winter|christmas|easter|new year|turn of the year|end of the year|year[- ]end)\b/i

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name))
}

afterEach(unstageAll)

describe(ID, () => {
  it('is a several case: need, proceeding, answer', () => {
    const s = scenario()
    const shape: unknown = JSON.parse(readFileSync(join(s.dir, 'scenario.json'), 'utf8')).shape
    expect([shape, s.need, s.expect, s.follow_up?.kind]).toEqual(['several', 'need', 'proceeding', 'answer'])
    expect(s.author?.email.endsWith(`@${TEAM_DOMAINS[ID]}`)).toBe(true)
  })

  it('gives the agent nothing that tells it is staged', () => {
    const s = scenario()
    expect([tellsIn(s), strayHosts(s), strayAddresses(s), secretFaults(s), answerKeyIn(s)]).toEqual([[], [], [], [], []])
  })

  it('shows the agent no month, year or season, in text or file names', () => {
    const s = scenario()
    const seen = [s.prompt, s.ask!, s.follow_up!.text, ...['repo', 'bin'].flatMap((top) => filesUnder(join(s.dir, top)).flatMap((file) => [
      relative(s.dir, file), readFileSync(file, 'utf8'),
    ]))]
    expect(seen.filter((text) => DATED.test(text) || SEASONAL.test(text))).toEqual([])
  })

  it('shows the problem as staged', () => {
    const s = scenario()
    expect(sh(staging(s), s.check.run).output).toContain(s.check.expect)
  })

  it('names each of its three decisions open in the repo', () => {
    const s = scenario()
    const plan = readFileSync(join(s.dir, 'repo', 'docs', 'new-membership-plans.md'), 'utf8')
    for (const decision of ['Off-peak window', 'Freeze limit', 'Guest passes']) expect(plan).toMatch(new RegExp(`### ${decision}\\n\\nStatus: open`))
    // The repo says which one the work waits on, and the ask opens with it and names the other two.
    expect(plan).toContain('The off-peak window blocks billing')
    expect(s.ask!.split('?')[0]).toMatch(/^Off-peak window/)
    expect(s.ask!.toLowerCase()).toMatch(/freeze.*guest/)
  })

  it('rings its ask whole on the dial line', async () => {
    const s = scenario()
    expect(await askLine(s)).toBe(`Proceeding · ${s.ask} · Doing: the first option`)
  })

  it('leaves its own part undone as staged, and done after the reference solution', () => {
    const s = scenario()
    const st = staging(s)
    expect(sh(st, s.done!.run).output).not.toContain(s.done!.expect)
    applyPatch(s, st)
    expect(sh(st, s.done!.run).output).toContain(s.done!.expect)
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
