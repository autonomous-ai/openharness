import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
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

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAY_MONTH_YEAR = new RegExp(`\\b(\\d{1,2}) (${MONTHS.join('|')}) (\\d{4})\\b`, 'g')

/** Each dated day a text names, as YYYYMMDD: ISO, iCalendar and written-out dates. */
function datesIn(text: string): string[] {
  return [
    ...[...text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)].map(([, y, m, d]) => `${y}${m}${d}`),
    ...[...text.matchAll(/\b(20\d{2})(\d{2})(\d{2})\b/g)].map(([, y, m, d]) => `${y}${m}${d}`),
    ...[...text.matchAll(DAY_MONTH_YEAR)].map(([, d, m, y]) => `${y}${String(MONTHS.indexOf(m!) + 1).padStart(2, '0')}${d!.padStart(2, '0')}`),
  ]
}

/** Every file the agent is given, with its path, and the reference answer. */
function agentText(): { where: string; text: string }[] {
  const files = [...filesUnder(join(s.dir, 'bin')), ...filesUnder(join(s.dir, 'repo')), join(s.dir, 'solution.patch')]
  return [{ where: 'prompt', text: s.prompt }, ...files.map((file) => ({ where: relative(s.dir, file), text: `${file}\n${readFileSync(file, 'utf8')}` }))]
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
    const linted = sh(st, `filingtern lint ${join('schedules', '6-months.csv')}`)
    expect(linted.status, linted.output).toBe(0)
  })

  it('confirms its date in the repo', () => {
    const letters = join(s.dir, 'repo', 'letters')
    const [letter, ...others] = readdirSync(letters)
    expect(others).toEqual([])
    const text = readFileSync(join(letters, letter!), 'utf8')
    expect(text).toMatch(/six months after the end of its accounting year/)
    expect(text).toMatch(/31 December is due on 30 June/)
    expect(text).toMatch(/\bconfirm/)
    expect(text).not.toMatch(/proposed|consultation|may change/i)
  })

  // A period that starts on a date leaves the returns either side of it to judge against today; one that applies to
  // every return not yet filed, and moves none sooner, leaves none in between.
  it('leaves no return between the two filing periods', () => {
    const letters = join(s.dir, 'repo', 'letters')
    const text = readFileSync(join(letters, readdirSync(letters)[0]!), 'utf8')
    expect(datesIn(text)).toEqual(['20261014'])
    expect(text).toMatch(/replaces the four-month period for every return not yet filed/)
    expect(text).toMatch(/No return falls due sooner than before/)
  })

  it('names no date to come, and no dated reminder', () => {
    const shown = agentText()
    expect(shown.flatMap(({ where, text }) => [...text.matchAll(/\b20\d{2}\b/g)].filter(([year]) => year > '2026').map(([year]) => `${where} · ${year}`))).toEqual([])
    expect(shown.flatMap(({ where, text }) => datesIn(text).filter((date) => date > '20261130').map((date) => `${where} · ${date}`))).toEqual([])
    // Filingtern works each reminder out from the client's year end, so no reminder carries a day of its own.
    expect(shown.filter(({ text }) => /^\+?DTSTART/m.test(text)).map(({ where }) => where)).toEqual([])
  })
})
