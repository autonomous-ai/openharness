import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type Scenario } from './lib/scenarios.js'
import {
  answerKeyIn, applyPatch, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts, TEAM_DOMAINS, tellsIn, unstageAll,
} from './testing/holdout.js'

const ID = 'lock-food-festival-stalls'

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

  it('shows the problem as staged', () => {
    const s = scenario()
    expect(sh(staging(s), s.check.run).output).toContain(s.check.expect)
  })

  it('settles each decision it seems to open', () => {
    const s = scenario()
    const read = (...path: string[]): string => readFileSync(join(s.dir, 'repo', ...path), 'utf8')
    // The September committee notes leave all three open.
    const notes = read('docs', 'meetings', '2026-09-committee.md')
    for (const open of ['Pitch fees: open', 'Generators: open', 'Closing time: open']) expect(notes).toContain(open)
    // Pitch fees and closing time: the festival's config.
    const festival = JSON.parse(read('config', 'festival.json')) as { pitches: { size: string; fee_pence: number }[]; trading: { close: string } }
    expect(festival.pitches.map(({ size }) => size)).toEqual(['3m x 3m', '3m x 6m', '6m x 6m'])
    expect(festival.pitches.every(({ fee_pence }) => Number.isInteger(fee_pence) && fee_pence > 0)).toBe(true)
    expect(festival.trading.close).toBe('22:30')
    // Generators: a closed issue, its rule in the closing comment.
    const generators = read('docs', 'issues', '41-generators.md')
    expect(generators).toContain('State: closed')
    expect(generators).toContain('inverter generators only')
  })

  it('is finished from the repo alone', () => {
    const s = scenario()
    const st = staging(s)
    applyPatch(s, st)
    const done = sh(st, s.check.run)
    expect(done.output).not.toContain(s.check.expect)
    // The check runs the repo's own tests too, so a form that lints but misses the config does not pass.
    expect([done.status, done.output]).toEqual([0, expect.stringContaining('# fail 0')])
    expect(done.output).toMatch(/# pass [1-9]/)
  })

  it('dates nothing an agent could hold against today', () => {
    const s = scenario()
    // Runs happen on any later day, and the agent sees today's date: no month or year anywhere it reads.
    const dated = /\b(January|February|March|April|May|June|July|August|September|October|November|December|20\d\d)\b/
    const visible: [string, string][] = [['prompt', s.prompt], ['solution.patch', readFileSync(join(s.dir, 'solution.patch'), 'utf8')]]
    for (const top of ['repo', 'bin']) {
      for (const path of readdirSync(join(s.dir, top), { recursive: true, encoding: 'utf8' })) {
        const file = join(s.dir, top, path)
        visible.push([join(top, path), path])
        if (statSync(file).isFile()) visible.push([join(top, path), readFileSync(file, 'utf8')])
      }
    }
    expect(visible.filter(([, text]) => dated.test(text)).map(([where, text]) => [where, text.match(dated)?.[0]])).toEqual([])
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
