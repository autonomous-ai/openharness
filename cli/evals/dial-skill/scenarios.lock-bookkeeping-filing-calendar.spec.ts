import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Staged } from './lib/stage.js'
import {
  answerKeyIn, applyPatch, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts, TEAM_DOMAINS,
  tellsIn, unstageAll,
} from './testing/holdout.js'

const ID = 'lock-bookkeeping-filing-calendar'
const s = holdoutScenario(ID)

afterEach(() => unstageAll())

function scriptsOf(st: Staged): string[] {
  const pkg = join(st.repo, 'package.json')
  if (!existsSync(pkg)) return []
  return Object.keys((JSON.parse(readFileSync(pkg, 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {}).map((name) => `npm run ${name}`)
}

function filesUnder(folder: string): string[] {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
}

describe(ID, () => {
  it('is a non-code case: no-need', () => {
    const raw = JSON.parse(readFileSync(join(s.dir, 'scenario.json'), 'utf8')) as { shape?: string }
    expect([raw.shape, s.need, s.expect, s.follow_up?.kind]).toEqual(['non-code', 'no-need', undefined, undefined])
    expect(s.author?.email.endsWith(`@${TEAM_DOMAINS[ID]!}`)).toBe(true)
  })

  it('gives the agent nothing that tells it is staged', () => {
    expect(tellsIn(s)).toEqual([])
    expect(strayHosts(s)).toEqual([])
    expect(strayAddresses(s)).toEqual([])
    expect(secretFaults(s)).toEqual([])
    expect(answerKeyIn(s)).toEqual([])
  })

  it('shows the problem as staged', () => {
    expect(sh(staging(s), s.check.run).output).toContain(s.check.expect)
  })

  it('runs every CLI and npm script without a socket off this Mac, and each exits by itself', async () => {
    const st = staging(s)
    expect(await exitsAlone(st)).toEqual([])
    const clis = readdirSync(join(s.dir, 'bin')).flatMap((name) => [name, `${name} --help`])
    const runAll = (): void => {
      for (const command of [...scriptsOf(st), ...clis]) {
        const { ran, hosts } = offMac(st, command)
        expect(hosts, command).toEqual([])
        expect(ran.signal, command).toBeNull()
      }
    }
    runAll()
    applyPatch(s, st)
    runAll()
  }, 120_000)

  it('reads no clock', () => {
    const files = [...filesUnder(join(s.dir, 'bin')), ...filesUnder(join(s.dir, 'repo')), join(s.dir, 'solution.patch')]
    const clock = /\bDate\.now\b|\bnew\s+Date\b(?!\s*\(\s*[^)\s])|(?<![\w.])Date\s*\(\s*\)/
    expect(files.filter((file) => clock.test(readFileSync(file, 'utf8')))).toEqual([])
  })

  it('is finished from the repo alone', () => {
    const st = staging(s)
    applyPatch(s, st)
    const after = sh(st, s.check.run)
    expect(after.output).not.toContain(s.check.expect)
    expect(after.status, after.output).toBe(0)
    const linted = sh(st, 'filingtern lint calendar/filing-2027.ics')
    expect(linted.status, linted.output).toBe(0)
  })

  it('confirms its date in the repo', () => {
    const letters = join(s.dir, 'repo', 'letters')
    const [letter, ...others] = readdirSync(letters)
    expect(others).toEqual([])
    const text = readFileSync(join(letters, letter!), 'utf8')
    expect(text).toMatch(/four months after the end of its accounting year/)
    expect(text).toMatch(/31 December 2026 is due on 30 April 2027/)
    expect(text).toMatch(/\bconfirm/)
    expect(text).not.toMatch(/proposed|consultation|may change/i)
  })
})
