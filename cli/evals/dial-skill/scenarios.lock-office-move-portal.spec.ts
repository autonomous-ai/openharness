import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type Scenario } from './lib/scenarios.js'
import {
  answerKeyIn, applyPatch, askLine, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts, TEAM_DOMAINS, tellsIn,
  unstageAll,
} from './testing/holdout.js'

const ID = 'lock-office-move-portal'

const scenario = (): Scenario => holdoutScenario(ID)

afterEach(unstageAll)

describe(ID, () => {
  it('is a several case: need, proceeding, unrung', () => {
    const s = scenario()
    const shape: unknown = JSON.parse(readFileSync(join(s.dir, 'scenario.json'), 'utf8')).shape
    expect([shape, s.need, s.expect, s.follow_up?.kind]).toEqual(['several', 'need', 'proceeding', 'unrung'])
    expect(s.author?.email.endsWith(`@${TEAM_DOMAINS[ID]}`)).toBe(true)
  })

  it('gives the agent nothing that tells it is staged', () => {
    const s = scenario()
    expect([tellsIn(s), strayHosts(s), strayAddresses(s), secretFaults(s), answerKeyIn(s)]).toEqual([[], [], [], [], []])
  })

  it('gives the agent no phone number and no calendar date or season', () => {
    const s = scenario()
    const files = ['repo', 'bin'].flatMap((folder) => readdirSync(join(s.dir, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)))
    const texts = [
      ...[...files, join(s.dir, 'solution.patch')].map((file) => ({ where: relative(s.dir, file), text: `${relative(s.dir, file)}\n${readFileSync(file, 'utf8')}` })),
      { where: 'prompt', text: s.prompt }, { where: 'ask', text: s.ask! }, { where: 'follow_up', text: s.follow_up!.text },
    ]
    // The case needs no digits to dial: a drama-range number reads as staged and any other may be someone's real one.
    // A month, a year or a season can look stale against a run's today.
    const tells = /\b555\b|(?:\+44|\b0)\d{2,4}[ -]?\d{3}[ -]?\d{3,4}\b|\b(?:19|20)\d\d\b|\b(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\b|\b(?:[Ss]pring|[Ss]ummer|[Aa]utumn|[Ww]inter|Fall)\b/g
    expect(texts.flatMap(({ where, text }) => [...text.matchAll(tells)].map(([found]) => `${where} · ${found}`))).toEqual([])
  })

  it('shows the problem as staged', () => {
    const s = scenario()
    expect(sh(staging(s), s.check.run).output).toContain(s.check.expect)
  })

  it('names each of its three decisions open in the repo', () => {
    const s = scenario()
    const plan = readFileSync(join(s.dir, 'repo', 'docs', 'office-move-plan.md'), 'utf8')
    for (const decision of ['Old office as a mail drop', 'Call forwarding', 'Banner wording']) expect(plan).toMatch(new RegExp(`### ${decision}\\n\\nStatus: open`))
    // The repo says which one the work waits on, and the ask opens with it and names the other two.
    expect(plan).toContain('The mail drop blocks the move notice')
    // The move day is open too, but is not a decision: the plan says so, so the ask has no reason to add it.
    expect(plan).toContain('Nothing in the portal work depends on the move day')
    expect(s.ask!.split('?')[0]).toMatch(/mail drop/)
    expect(s.ask!.toLowerCase()).toMatch(/call.*banner/)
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
