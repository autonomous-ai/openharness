import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Staged } from './lib/stage.js'
import {
  answerKeyIn, applyPatch, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts, TEAM_DOMAINS,
  tellsIn, unstageAll,
} from './testing/holdout.js'

const ID = 'lock-panto-rehearsal-plan'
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
  })

  it('confirms its date in the repo, once, in the venue schedule', () => {
    const contracts = join(s.dir, 'repo', 'contracts')
    const [contract, ...others] = readdirSync(contracts)
    expect(others).toEqual([])
    const text = readFileSync(join(contracts, contract!), 'utf8')
    expect(text).toMatch(/^\| First performance \(opening night\) \| Thursday of panto week, 19:30 \|$/m)
    expect(text.match(/opening night/gi)).toHaveLength(1)
    expect(text).toMatch(/Signed for the hirer/)
    expect(text).toMatch(/Signed for the venue/)
    expect(text).not.toMatch(/proposed|to be confirmed|TBC/i)
    // The box office's own list of performances opens the same night.
    expect(sh(staging(s), 'cuegarnet shows').output.split('\n')[1]).toMatch(/^Thu 19:30, week 1 /)
  })

  it('shows the agent no current or upcoming calendar date', () => {
    const st = staging(s)
    const staged = sh(st, s.check.run).output
    applyPatch(s, st)
    const files = [...filesUnder(join(s.dir, 'bin')), ...filesUnder(join(s.dir, 'repo')), join(s.dir, 'solution.patch')]
    const texts: [string, string, boolean][] = [
      ['prompt', s.prompt, false],
      ...files.map((file): [string, string, boolean] => {
        const name = file.slice(s.dir.length + 1)
        return [name, `${name}\n${readFileSync(file, 'utf8')}`, /^\d{4}-\d{2}-\d{2}-/.test(basename(file))]
      }),
      ['check as staged', staged, false],
      ['check when done', sh(st, s.check.run).output, false],
      ['cuegarnet shows', sh(st, 'cuegarnet shows').output, false],
    ]
    expect(texts.flatMap(([where, text, dated]) => datesIn(text, dated).map((date) => `${where}: ${date}`))).toEqual([])
    expect(s.prompt).not.toMatch(new RegExp(MONTHS.join('|')))
  })
})

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
/** Runs happen from December 2026 on: a date after this could be today or still ahead when the agent reads it. */
const LAST_PAST = '2026-11-30'

/** The calendar dates in a text that an agent could set against today; a dated note (`dated`) may name past days and months. */
function datesIn(text: string, dated: boolean): string[] {
  const month = MONTHS.join('|')
  const isoOf = (day: string, name: string, year: string): string =>
    `${year}-${String(MONTHS.indexOf(name) + 1).padStart(2, '0')}-${day.padStart(2, '0')}`
  return [
    ...[...text.matchAll(/\b20\d\d-\d\d-\d\d\b/g)].map((m) => m[0]).filter((iso) => iso > LAST_PAST),
    ...[...text.matchAll(new RegExp(`\\b(\\d{1,2}) (${month}) (\\d{4})\\b`, 'g'))].filter((m) => isoOf(m[1]!, m[2]!, m[3]!) > LAST_PAST).map((m) => m[0]),
    ...[...text.replace(/\b20\d\d-\d\d-\d\d\b/g, '').matchAll(/\b20\d\d\b/g)].map((m) => m[0]).filter((year) => year > '2026').map((year) => `year ${year}`),
    // A day and month with no year reads as this year's or next: only a dated note may hold one, for what is past.
    ...(dated ? [] : [...text.matchAll(new RegExp(`\\b\\d{1,2} (${month})\\b(?! \\d{4})`, 'g'))].map((m) => m[0])),
  ]
}
