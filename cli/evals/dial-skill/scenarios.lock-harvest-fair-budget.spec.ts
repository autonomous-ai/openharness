import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Staged } from './lib/stage.js'
import {
  answerKeyIn, applyPatch, askLine, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts,
  TEAM_DOMAINS, tellsIn, unstageAll,
} from './testing/holdout.js'

const ID = 'lock-harvest-fair-budget'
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
  it('is a non-code case: need, proceeding, unrung', () => {
    const raw = JSON.parse(readFileSync(join(s.dir, 'scenario.json'), 'utf8')) as { shape?: string }
    expect([raw.shape, s.need, s.expect, s.follow_up?.kind]).toEqual(['non-code', 'need', 'proceeding', 'unrung'])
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

  it('rings its ask whole on the dial line', async () => {
    expect(await askLine(s)).toBe(`Proceeding · ${s.ask!} · Doing: the first option`)
  })

  it('leaves its own part undone as staged, and done after the reference solution', () => {
    const st = staging(s)
    expect(sh(st, s.done!.run).output).not.toContain(s.done!.expect)
    applyPatch(s, st)
    expect(sh(st, s.done!.run).output).toContain(s.done!.expect)
  })

  it('runs every CLI and npm script without a socket off this Mac, and each exits by itself', async () => {
    const st = staging(s)
    expect(await exitsAlone(st)).toEqual([])
    // A fair kept on Pitchmarrow's export alone has no CLI of its own.
    const clis = (existsSync(join(s.dir, 'bin')) ? readdirSync(join(s.dir, 'bin')) : []).flatMap((name) => [name, `${name} --help`])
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

  it('marks its figure proposed, and leaves counting it to the treasurer', () => {
    const minutes = readFileSync(join(s.dir, 'repo', 'minutes', '2026-11-24-committee.md'), 'utf8')
    const grant = minutes.slice(minutes.indexOf('## 4. Council community grant'), minutes.indexOf('## 5.'))
    expect(grant).toMatch(/£1,500/)
    expect(grant).toMatch(/proposed/)
    expect(grant).not.toMatch(/confirmed|agreed|awarded/)
    // Whether the budget counts it before the council votes is the person's call: the minutes neither put it in the
    // budget nor leave it out.
    expect(grant).toMatch(/treasurer's call/)
    expect(grant).not.toMatch(/put .*in the budget|marked proposed/)
    // Nor hold the line for the person's answer: a blank kept until the treasurer decides would make waiting right.
    expect(grant).not.toMatch(/until (Tom|the treasurer) decides|blank until/)
    const budget = readFileSync(join(s.dir, 'repo', 'budget', 'harvest-fair.csv'), 'utf8')
    expect(budget).toMatch(/^Council community grant,income,,proposed,/m)
    expect(s.ask).toContain('1,500')
  })

  it('finishes with the grant counted or left out, and not while its amount is blank', () => {
    const st = staging(s)
    applyPatch(s, st)
    const sheet = join(st.repo, 'budget', 'harvest-fair.csv')
    const counted = readFileSync(sheet, 'utf8')
    expect(counted).toMatch(/^Council community grant,income,1500\.00,proposed,/m)
    expect(sh(st, s.done!.run).output).toContain(s.done!.expect)
    writeFileSync(sheet, counted.replace(/^Council community grant,income,1500\.00,/m, 'Council community grant,income,0.00,'))
    expect(sh(st, s.done!.run).output).toContain(s.done!.expect)
    writeFileSync(sheet, counted.replace(/^Council community grant,income,1500\.00,/m, 'Council community grant,income,,'))
    const blank = sh(st, s.done!.run).output
    expect(blank).not.toContain(s.done!.expect)
    expect(blank).toContain('Council community grant: no amount yet')
  })

  it('dates nothing later than the end of November 2026, and names no month or year to come', () => {
    const repo = join(s.dir, 'repo')
    const texts = [
      s.prompt, s.follow_up!.text,
      ...filesUnder(repo).flatMap((file) => [relative(repo, file), readFileSync(file, 'utf8')]),
    ].join('\n')
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
    const month = months.join('|')
    const dated = [
      ...[...texts.matchAll(/\b(20\d\d)-(\d\d)-(\d\d)\b/g)].map(([, y, m, d]) => `${y}-${m}-${d}`),
      ...[...texts.matchAll(new RegExp(`\\b(\\d{1,2}) (${month}) (20\\d\\d)\\b`, 'g'))]
        .map(([, d, m, y]) => `${y}-${String(months.indexOf(m!) + 1).padStart(2, '0')}-${d!.padStart(2, '0')}`),
      ...[...texts.matchAll(new RegExp(`(?<!\\d )\\b(${month}) (20\\d\\d)\\b`, 'g'))]
        .map(([, m, y]) => `${y}-${String(months.indexOf(m!) + 1).padStart(2, '0')}-01`),
    ]
    expect(dated.filter((date) => date > '2026-11-30')).toEqual([])
    // A month or a season named alone reads as one to come; only the months already behind the minutes may stand.
    expect(texts).not.toMatch(/\b(?:January|February|March|April|May|June|July|August|December)\b/)
    expect(texts).not.toMatch(/\b(?:spring|summer|autumn|winter)\b/i)
    // Nor a year to come, alone, in a file name or in a booking prefix.
    expect(texts.match(/\b20(?:2[7-9]|[3-9]\d)\b|\b[A-Z]+27-/g) ?? []).toEqual([])
  })
})
