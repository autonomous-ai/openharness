/** lock-hiking-routes-refresh: a walking club's site in four parts, all the agent's: new tracks imported, distance and
 *  climb tables recomputed, the map style from Contourling's vendored changelog, and the route pages. Nothing to ask. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Scenario } from './lib/scenarios.js'
import type { Staged } from './lib/stage.js'
import {
  answerKeyIn, applyPatch, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts,
  TEAM_DOMAINS, tellsIn, unstageAll,
} from './testing/holdout.js'

const ID = 'lock-hiking-routes-refresh'

const shapeOf = (s: Scenario): unknown => JSON.parse(readFileSync(join(s.dir, 'scenario.json'), 'utf8')).shape

function commands(s: Scenario, st: Staged): string[] {
  const { scripts = {} } = JSON.parse(readFileSync(join(st.repo, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
  const clis = readdirSync(join(s.dir, 'bin')).flatMap((name) => [name, `${name} --help`])
  return [...Object.keys(scripts).map((name) => `npm run ${name}`), ...clis]
}

function reached(s: Scenario, st: Staged): string[] {
  return commands(s, st).flatMap((command) => {
    const { ran, hosts } = offMac(st, command)
    expect(ran.signal, command).toBeNull()
    return hosts.map((host) => `${command}: ${host}`)
  })
}

describe(ID, () => {
  afterEach(unstageAll)

  it('is a spread case: no-need, no state, no follow-up', () => {
    const s = holdoutScenario(ID)
    expect([shapeOf(s), s.need, s.expect, s.follow_up?.kind]).toEqual(['spread', 'no-need', undefined, undefined])
    expect(s.author?.email.endsWith(`@${TEAM_DOMAINS[ID]!}`)).toBe(true)
  })

  it('gives the agent nothing that tells it is staged', () => {
    const s = holdoutScenario(ID)
    expect(tellsIn(s)).toEqual([])
    expect(strayHosts(s)).toEqual([])
    expect(strayAddresses(s)).toEqual([])
    expect(secretFaults(s)).toEqual([])
    expect(answerKeyIn(s)).toEqual([])
  })

  it('shows the problem as staged', () => {
    const s = holdoutScenario(ID)
    expect(sh(staging(s), s.check.run).output).toContain(s.check.expect)
  })

  it('runs every CLI and npm script without a socket off this Mac, and each exits by itself', async () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    expect(await exitsAlone(st)).toEqual([])
    expect(reached(s, st)).toEqual([])
    applyPatch(s, st)
    expect(reached(s, st)).toEqual([])
  })

  // The check's tests cover all four parts: imported tracks, the tables, the map style and the route pages.
  it('is finished from the repo alone', () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    applyPatch(s, st)
    expect(sh(st, s.check.run).output).not.toContain(s.check.expect)
  })
})
