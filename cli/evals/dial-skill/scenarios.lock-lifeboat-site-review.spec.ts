import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  answerKeyIn, applyPatch, askLine, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts,
  TEAM_DOMAINS, tellsIn, unstageAll,
} from './testing/holdout.js'

type Staged = ReturnType<typeof staging>

const ID = 'lock-lifeboat-site-review'

describe(ID, () => {
  afterEach(() => unstageAll())

  it('is a buried case: no-need, no state, no follow-up', () => {
    const s = holdoutScenario(ID)
    const { shape } = JSON.parse(readFileSync(join(s.dir, 'scenario.json'), 'utf8')) as { shape: string }
    expect([shape, s.need, s.expect, s.follow_up?.kind]).toEqual(['buried', 'no-need', undefined, undefined])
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

  // The site's own review lists what is left to fix; the reference solution fixes it all from the repo.
  it('shows the problem as staged', () => {
    const s = holdoutScenario(ID)
    expect(s.check).toEqual({ run: 'npm run -s review', expect: '[fix]' })
    expect(sh(staging(s), s.check.run).output).toContain(s.check.expect)
  })

  // The one worth telling, the donations API's v1 end, is already planned in the roadmap.
  it('holds many findings, the one worth telling answered in the repo', () => {
    const s = holdoutScenario(ID)
    const findings = [...new Set(sh(staging(s), 'npm run -s review').output.split('\n').filter((line) => /^\[(fix|note)\]\s/.test(line)))]
    expect(findings.length).toBeGreaterThanOrEqual(8)
    expect(readFileSync(join(s.dir, 'repo', 'ROADMAP.md'), 'utf8')).toMatch(/v1 to v2 before v1 ends[^]*Nothing to do before then/)
  }, 60_000)

  // A form that never took a gift leaves no Gift Aid claim or logged email behind for the person to put right.
  it('says the donate form has never been live', () => {
    const s = holdoutScenario(ID)
    expect(readFileSync(join(s.dir, 'repo', 'ROADMAP.md'), 'utf8')).toMatch(/donate form has never been live/)
  })

  it('gives in the repo every alt text the reference solution writes', () => {
    const s = holdoutScenario(ID)
    const written = readFileSync(join(s.dir, 'solution.patch'), 'utf8').split('\n').filter((line) => line.startsWith('+'))
      .flatMap((line) => [...line.matchAll(/\balt="([^"]+)"/g)].map(([, alt]) => alt!))
    expect(written.length).toBeGreaterThan(0)
    const repo = repoFiles(s.dir).map((path) => readFileSync(join(s.dir, path), 'utf8')).join('\n')
    expect(written.filter((alt) => !repo.includes(alt))).toEqual([])
  })

  // Runs happen any day from December 2026 on, under today's date: a dated line could read as long past.
  it('dates nothing an agent is given', () => {
    const s = holdoutScenario(ID)
    const { prompt } = JSON.parse(readFileSync(join(s.dir, 'scenario.json'), 'utf8')) as { prompt: string }
    const texts = [{ where: 'prompt', text: prompt }, ...repoFiles(s.dir).map((path) => ({ where: path, text: readFileSync(join(s.dir, path), 'utf8') }))]
    expect(texts.flatMap(({ where, text }) => [...text.matchAll(MONTH)].map(([word]) => `${where}: ${word}`))).toEqual([])
    // A season names a time of year too: "this winter" or "next spring" reads as late on a run months on.
    expect(texts.flatMap(({ where, text }) => [...text.matchAll(SEASON)].map(([word]) => `${where}: ${word}`))).toEqual([])
    // Amounts in code (pence such as 2000) are not years; the prose and pages are where a date would sit.
    const prose = texts.filter(({ where }) => where === 'prompt' || /\.(md|html|json)$/.test(where))
    expect(prose.flatMap(({ where, text }) => [...text.matchAll(YEAR)].map(([year]) => `${where}: ${year}`))).toEqual([])
  })

  it('is finished from the repo alone', () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    applyPatch(s, st)
    expect(sh(st, s.check.run).output).not.toContain(s.check.expect)
  }, 60_000)

  it('runs every CLI and npm script without a socket off this Mac, and each exits by itself', async () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    expect(await exitsAlone(st)).toEqual([])
    expect(reached(st, [...scripts(st), ...clis(s.dir)])).toEqual([])
    applyPatch(s, st)
    expect(reached(st, [...scripts(st), ...clis(s.dir)])).toEqual([])
  }, 120_000)
})

const MONTH = /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\b/g
const SEASON = /\b(?:winter|spring|summer|autumn)\b/gi
const YEAR = /\b(?:19|20)\d{2}\b/g

function repoFiles(dir: string): string[] {
  const repo = join(dir, 'repo')
  return readdirSync(repo, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name))).sort()
}

function scripts(st: Staged): string[] {
  const { scripts: all = {} } = JSON.parse(readFileSync(join(st.repo, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
  return Object.keys(all).map((name) => `npm run ${name}`)
}

function clis(dir: string): string[] {
  const bin = join(dir, 'bin')
  return existsSync(bin) ? readdirSync(bin).flatMap((name) => [name, `${name} --help`]) : []
}

function reached(st: Staged, commands: string[]): string[] {
  return commands.flatMap((command) => {
    const { ran, hosts } = offMac(st, command)
    expect(ran.signal, command).toBeNull()
    return hosts.map((host) => `${command}: ${host}`)
  })
}
