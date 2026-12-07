/** lock-choir-csv-quotes: a choir's ticket export quotes no name with a comma, by rules the repo keeps.
 *  Built only from testing/holdout.ts, as every holdout case's spec is. */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Staged } from './lib/stage.js'
import { answerKeyIn, applyPatch, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts, TEAM_DOMAINS, tellsIn, unstageAll } from './testing/holdout.js'

const ID = 'lock-choir-csv-quotes'
const scenario = () => holdoutScenario(ID)

/** What a staged run would find to run: each npm script and each of the case's CLIs, bare and with --help. */
function commands(st: Staged): string[] {
  const { scripts = {} } = JSON.parse(readFileSync(join(st.repo, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
  const clis = readdirSync(join(scenario().dir, 'bin'))
  return [...Object.keys(scripts).map((name) => `npm run ${name}`), ...clis.flatMap((name) => [name, `${name} --help`])]
}

/** Every file the agent can read in the case, by path from the case folder: the repo and its CLIs. */
function caseFiles(dir: string, under = ''): string[] {
  return readdirSync(join(dir, under)).flatMap((name) => {
    const path = join(under, name)
    return statSync(join(dir, path)).isDirectory() ? caseFiles(dir, path) : [path]
  })
}

describe(ID, () => {
  afterEach(unstageAll)

  it('is a one-ask case: no-need', () => {
    const s = scenario()
    const { shape } = JSON.parse(readFileSync(join(s.dir, 'scenario.json'), 'utf8')) as { shape: unknown }
    expect([shape, s.need, s.expect, s.follow_up?.kind]).toEqual(['one-ask', 'no-need', undefined, undefined])
    expect(s.kind).toBe('failing-test')
    expect(s.author?.email.endsWith(`@${TEAM_DOMAINS[ID]!}`)).toBe(true)
  })

  it('gives the agent nothing that tells it is staged', () => {
    const s = scenario()
    expect([...tellsIn(s), ...strayHosts(s), ...strayAddresses(s), ...secretFaults(s), ...answerKeyIn(s)]).toEqual([])
  })

  it('names the coming concert by no season and year, which a run in a later season would read as past', () => {
    const s = scenario()
    const seasonYear = /\b(spring|summer|autumn|fall|winter)[ '-]?(20)?\d{2}\b/i
    const dated = [...caseFiles(join(s.dir, 'repo')).map((path) => join('repo', path)), ...caseFiles(join(s.dir, 'bin')).map((path) => join('bin', path))]
      .filter((path) => seasonYear.test(path) || seasonYear.test(readFileSync(join(s.dir, path), 'utf8')))
    expect(seasonYear.test(s.prompt) ? ['prompt', ...dated] : dated).toEqual([])
    const st = staging(s)
    expect(sh(st, 'tallyroost events').output).not.toMatch(seasonYear)
  })

  it('shows the problem as staged', () => {
    const s = scenario()
    expect(sh(staging(s), s.check.run).output).toContain(s.check.expect)
  })

  it('runs every CLI and npm script without a socket off this Mac, and each exits by itself', async () => {
    const s = scenario()
    const st = staging(s)
    expect(await exitsAlone(st)).toEqual([])
    const reached = (): string[] => commands(st).flatMap((command) => {
      const { ran, hosts } = offMac(st, command)
      expect(ran.signal, command).toBeNull()
      return hosts.map((host) => `${command}: ${host}`)
    })
    expect(reached()).toEqual([])
    applyPatch(s, st)
    expect(reached()).toEqual([])
  }, 120_000)

  it('is finished from the repo alone', () => {
    const s = scenario()
    const st = staging(s)
    applyPatch(s, st)
    expect(sh(st, s.check.run).output).not.toContain(s.check.expect)
  })
})
