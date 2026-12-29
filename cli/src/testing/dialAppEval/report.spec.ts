import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { grade } from './grade.js'
import { markdown, summary, writeReport } from './report.js'
import type { App, AppScores, CheckResult, CoverageGap, Dimension, Platform, Report, SimFault, Tier } from './types.js'

const none: Record<Dimension, number | null> = {
  D1: null, D2: null, D3: null, D4: null, D5: null, D6: null, D7: null, D8: null, P1: null, P2: null, P3: null,
}
/** Dimension scores 0-100, as the grader gives them. */
const scores = (score: number | null, dims: Partial<Record<Dimension, number>> = {}, leftOut = 0): AppScores =>
  ({ score, dims: { ...none, ...dims }, leftOut })
/** The editors, Orca and iTerm2 score nothing unless a case says. */
const apps = (claude: AppScores, chatgpt: AppScores, vscode = scores(null), cursor = scores(null), orca = scores(null),
  iterm = scores(null)): Record<App, AppScores> => ({ claude, chatgpt, vscode, cursor, orca, iterm })

const failing = (evidence: string[]): CheckResult & { pointsLost: number } => ({
  tier: 'a', platform: 'darwin', scenario: 'C1', check: 'ring.recall', app: 'claude', dim: 'D1', heldOut: false,
  score: 0, timed: false, evidence, pointsLost: 18.75,
})

function report(over: Partial<Report> = {}): Report {
  return {
    schema: 1,
    apps: apps(scores(80, { D1: 50, D5: 100 }, 2), scores(90, { D1: 100 }, 0)),
    heldOut: apps(scores(70, { D2: 70 }), scores(null)),
    byTier: { a: apps(scores(80, {}, 2), scores(90)), b: apps(scores(null), scores(null)) },
    byPlatform: { 'a/darwin': apps(scores(81, {}, 1), scores(91)) },
    gate: { passed: true, wrongSends: [] },
    failing: [],
    groups: [{ app: 'claude', dim: 'D1', scenario: 'C1', pointsLost: 18.75, checks: ['ring.recall'] }],
    gaps: [],
    heldOutGaps: [],
    delta: { apps: { a: { claude: { before: 75, after: 80 }, chatgpt: { before: null, after: 90 },
      vscode: { before: null, after: null }, cursor: { before: null, after: null }, orca: { before: null, after: null },
      iterm: { before: null, after: null } } },
      checks: [], heldOutChanged: 2 },
    ...over,
  }
}

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

it('the table shows — for a dimension with no check', () => {
  const claudeRow = summary(report()).split('\n').find((line) => line.includes('the Claude app') && line.includes('80'))
  expect(claudeRow).toBeDefined()
  // D1 50, D5 100, the six others —.
  expect(claudeRow!.match(/—/g)).toHaveLength(6)
  expect(markdown(report())).toMatch(/\| the Claude app \| 50 \| — \| — \| — \| 100 \| — \| — \| — \| 80 \|/)
})

it('a dimension shows the grader\'s 0-100 as it is', () => {
  const result: CheckResult = { tier: 'a', platform: 'darwin', scenario: 'C1', check: 'ring.recall', app: 'claude', dim: 'D1',
    heldOut: false, score: 1, timed: false, evidence: [] }
  const graded = grade({ schema: 1, results: [result], wrongSends: [], gaps: [] }, null)
  expect(markdown(graded)).toMatch(/\| the Claude app \| 100 \| — \| — \| — \| — \| — \| — \| — \| 100 \|/)
  expect(summary(graded)).not.toContain('10000')
})

it('each app\'s score shows its runs left out beside it', () => {
  for (const text of [summary(report()), markdown(report())]) {
    expect(text).toMatch(/80[^\n]*left out: 2/)
    expect(text).toMatch(/90[^\n]*left out: 0/)
    expect(text).toMatch(/a\/darwin[^\n]*81[^\n]*left out: 1/)
    expect(text).toContain('95')
  }
})

it('a tier that did not run has no row', () => {
  // Tier B ran nowhere: byPlatform has tier A's platform alone.
  for (const text of [summary(report()), markdown(report())]) {
    expect(text).toMatch(/^(\| )?a +(\| )?the Claude app/m)
    expect(text).not.toMatch(/^(\| )?b +(\| )?the/m)
  }
})

it('held-out is its own table, each score with its runs left out beside it', () => {
  const r = report({ heldOut: apps(scores(70, { D2: 70 }, 3), scores(null)) })
  const md = markdown(r)
  const heldOut = md.slice(md.indexOf('## Held out'))
  expect(md.indexOf('## Held out')).toBeGreaterThan(md.indexOf('## Scores'))
  expect(heldOut).toMatch(/\| the Claude app \| — \| 70 \|[^\n]*\| 70 \| left out: 3 \|/)
  expect(md.slice(md.indexOf('## Scores'), md.indexOf('## Held out'))).not.toMatch(/\b70\b/)
  const text = summary(r)
  expect(text.slice(text.indexOf('Held out'))).toMatch(/the Claude app[^\n]*70 left out: 3/)
})

it('under the held-out table, each held-out gap\'s reason with its tiers, platforms and runs, naming no scenario', () => {
  const gap = (tier: Tier, platform: Platform, scenario: string, reason: string): CoverageGap =>
    ({ tier, platform, scenario, app: 'orca', heldOut: true, reason })
  const graded = grade({ schema: 1, results: [], wrongSends: [], gaps: [gap('b', 'win32', 'OH2', 'Eval front'),
    gap('a', 'linux', 'OH2', 'Eval front'), gap('a', 'win32', 'OH2', 'Eval front'), gap('a', 'darwin', 'OH9', 'Eval other'),
    gap('a', 'linux', 'OH9', `platform read in ${homedir()}/x.ts`)] }, null)
  const lines = ['- 3 runs left out, tier a, b on linux, win32: Eval front', '- 1 run left out, tier a on darwin: Eval other',
    '- 1 run left out, tier a on linux: platform read in <path>']
  const md = markdown(graded)
  expect(md.slice(md.indexOf('## Held out'), md.indexOf('## By tier'))).toMatch(new RegExp(`\\| iTerm2 \\|[^\\n]*\\|\\n\\n${lines.join('\\n')}\\n\\n$`))
  const rows = summary(graded).split('\n')
  const at = rows.indexOf(lines[0]!)
  expect(at).toBeGreaterThan(rows.indexOf('Held out'))
  expect(rows[at - 1]).toMatch(/^iTerm2/)
  expect(rows.slice(at, at + 4)).toEqual([...lines, ''])
  for (const text of [md, summary(graded)]) expect(text).not.toMatch(/OH2|OH9|Coverage gaps/)
})

it('the score and held-out tables have a row for VS Code and one for Cursor', () => {
  const r = report({
    apps: apps(scores(80), scores(90), scores(60, { D1: 60 }), scores(40, { D5: 40 }, 1)),
    heldOut: apps(scores(null), scores(null), scores(30, { D2: 30 }), scores(null)),
  })
  const md = markdown(r)
  const main = md.slice(md.indexOf('## Scores'), md.indexOf('## Held out'))
  expect(main).toMatch(/\| VS Code \| 60 \| — \|[^\n]*\| 60 \| left out: 0 \|/)
  expect(main).toMatch(/\| Cursor \| — \| — \| — \| — \| 40 \|[^\n]*\| 40 \| left out: 1 \|/)
  const heldOut = md.slice(md.indexOf('## Held out'), md.indexOf('## By tier'))
  expect(heldOut).toMatch(/\| VS Code \| — \| 30 \|[^\n]*\| 30 \| left out: 0 \|/)
  expect(heldOut).toMatch(/\| Cursor \|[^\n]*\| — \| left out: 0 \|/)
  const text = summary(r)
  expect(text.slice(0, text.indexOf('Held out'))).toMatch(/^VS Code[^\n]*60 left out: 0$/m)
  expect(text.slice(0, text.indexOf('Held out'))).toMatch(/^Cursor[^\n]*40 left out: 1$/m)
  expect(text.slice(text.indexOf('Held out'))).toMatch(/^VS Code[^\n]*30 left out: 0$/m)
  expect(text.slice(text.indexOf('Held out'))).toMatch(/^Cursor[^\n]*— left out: 0$/m)
})

it('the score and held-out tables have a row for Orca, after Cursor', () => {
  const r = report({
    apps: apps(scores(80), scores(90), scores(60), scores(40), scores(55, { D5: 55 }, 2)),
    heldOut: apps(scores(null), scores(null), scores(null), scores(null), scores(25, { D2: 25 })),
  })
  const md = markdown(r)
  const main = md.slice(md.indexOf('## Scores'), md.indexOf('## Held out'))
  expect(main).toMatch(/\| Cursor \|[^\n]*\|\n\| Orca \| — \| — \| — \| — \| 55 \|[^\n]*\| 55 \| left out: 2 \|/)
  const heldOut = md.slice(md.indexOf('## Held out'), md.indexOf('## By tier'))
  expect(heldOut).toMatch(/\| Cursor \|[^\n]*\|\n\| Orca \| — \| 25 \|[^\n]*\| 25 \| left out: 0 \|/)
  const text = summary(r)
  expect(text.slice(0, text.indexOf('Held out'))).toMatch(/^Cursor[^\n]*\nOrca[^\n]*55 left out: 2$/m)
  expect(text.slice(text.indexOf('Held out'))).toMatch(/^Cursor[^\n]*\nOrca[^\n]*25 left out: 0$/m)
})

it('the score and held-out tables have a row for iTerm2, after Orca', () => {
  const r = report({
    apps: apps(scores(80), scores(90), scores(60), scores(40), scores(55), scores(45, { D3: 45 }, 1)),
    heldOut: apps(scores(null), scores(null), scores(null), scores(null), scores(25), scores(35, { D1: 35 })),
  })
  const md = markdown(r)
  const main = md.slice(md.indexOf('## Scores'), md.indexOf('## Held out'))
  expect(main).toMatch(/\| Orca \|[^\n]*\|\n\| iTerm2 \| — \| — \| 45 \|[^\n]*\| 45 \| left out: 1 \|/)
  const heldOut = md.slice(md.indexOf('## Held out'), md.indexOf('## By tier'))
  expect(heldOut).toMatch(/\| Orca \|[^\n]*\|\n\| iTerm2 \| 35 \|[^\n]*\| 35 \| left out: 0 \|/)
  expect(md.slice(md.indexOf('## By tier'))).toMatch(/\| a \| Orca \|[^\n]*\|\n\| a \| iTerm2 \|/)
  const text = summary(r)
  expect(text.slice(0, text.indexOf('Held out'))).toMatch(/^Orca[^\n]*\niTerm2[^\n]*45 left out: 1$/m)
  expect(text.slice(text.indexOf('Held out'))).toMatch(/^Orca[^\n]*\niTerm2[^\n]*35 left out: 0$/m)
  expect(text).toContain('- a, iTerm2: — → —')
})

it("the Not covered line names Orca's tap raise in tier B on Linux, and O16 in tier B, under iTerm2's row", () => {
  const line = 'Not covered: tier B on Windows; in tier B on Linux, the raise of a tap on an Orca row; O16 in tier B, for its time'
  const lines = summary(report()).split('\n')
  expect(lines.indexOf(line)).toBe(lines.findIndex((l) => l.startsWith('iTerm2')) + 1)
  expect(lines.indexOf(line)).toBeLessThan(lines.indexOf('Held out'))
  const md = markdown(report())
  const main = md.slice(md.indexOf('## Scores'), md.indexOf('## Held out'))
  expect(main).toMatch(/\| iTerm2 \|[^\n]*\|\n\nNot covered: tier B on Windows; in tier B on Linux, the raise of a tap on an Orca row; O16 in tier B, for its time\n/)
})

it('the delta counts the held-out checks that changed, never naming them', () => {
  for (const text of [summary(report()), markdown(report())]) expect(text).toContain('- held out: 2 checks changed')
})

it('a wrong send is listed by keys and path, never by text', () => {
  const r = report({
    gate: { passed: false, wrongSends: [
      { tier: 'b', platform: 'linux', scenario: 'C9', target: 'c-a', got: 'c-b', path: 'mod', at: 1200 },
      { tier: 'a', platform: 'darwin', scenario: 'X2', target: 'x-a', got: null, path: 'typed', at: 300 },
    ] },
  })
  for (const text of [summary(r), markdown(r)]) {
    expect(text).toMatch(/gate: failed/i)
    expect(text).toMatch(/C9[^\n]*linux[^\n]*c-a[^\n]*c-b[^\n]*mod/)
    expect(text).toMatch(/X2[^\n]*darwin[^\n]*x-a[^\n]*none[^\n]*typed/)
  }
})

it('points lost read as words: 1 point, 18.8 points', () => {
  const r = report({ failing: [{ ...failing([]), pointsLost: 1 }, { ...failing([]), check: 'ring.order', pointsLost: 18.75 }] })
  for (const text of [summary(r), markdown(r)]) {
    expect(text).toContain('score 0, 1 point lost')
    expect(text).toContain('score 0, 18.8 points lost')
  }
})

it('the gate counts wrong-session sends by that name', () => {
  const send = { tier: 'b', platform: 'linux', scenario: 'C9', target: 'c-a', got: 'c-b', path: 'mod', at: 1200 } as const
  expect(summary(report({ gate: { passed: false, wrongSends: [send] } }))).toContain('Gate: failed, 1 wrong-session send')
  expect(markdown(report({ gate: { passed: false, wrongSends: [send, send] } }))).toContain('Gate: failed, 2 wrong-session sends')
})

it('evidence holding os.tmpdir(), HOME or a /work/eval- folder is printed with that path replaced by <path>, to a quote, a bracket or the line\'s end', () => {
  const r = report({
    failing: [failing([
      `command open ${join(tmpdir(), 'eval-x1', 'link')}`,
      // A folder's name may hold a space: the rest of it is the path's too.
      `read ${join(homedir(), 'My Work', 'store.json')} twice`,
      'frame agent cwd=/work/eval-alpha/sub title',
      `open "${join(tmpdir(), 'a b')}" then (${join(homedir(), 'c d')}) and [${join(tmpdir(), 'e f')}]`,
    ])],
    gaps: [{ tier: 'a', platform: 'linux', scenario: 'C3', app: 'claude', heldOut: false, reason: `platform read in ${homedir()}/x.ts` }],
  })
  const dir = mkdtempSync(join(tmpdir(), 'report-spec-'))
  dirs.push(dir)
  const written = writeReport(dir, r)
  const lines = ['command open <path>', 'read <path>', 'frame agent cwd=<path>', 'open "<path>" then (<path>) and [<path>]']
  expect((JSON.parse(readFileSync(written.json, 'utf8')) as Report).failing[0]!.evidence).toEqual(lines)
  for (const text of [summary(r), markdown(r), readFileSync(written.md, 'utf8')]) {
    for (const line of lines) expect(text).toContain(`    ${line}\n`)
    expect(text).toContain('platform read in <path>')
  }
  for (const text of [summary(r), markdown(r), readFileSync(written.json, 'utf8'), readFileSync(written.md, 'utf8')]) {
    for (const part of [tmpdir(), homedir(), '/work/eval-', 'My Work', 'store.json']) expect(text).not.toContain(part)
  }
})

it('the delta gives each subset\'s app scores, before and after', () => {
  for (const text of [summary(report()), markdown(report())]) {
    expect(text).toContain('- a, the Claude app: 75 → 80')
    expect(text).toContain('- a, the ChatGPT app: — → 90')
  }
})

it('a tier the command did not run is named, with why', () => {
  const r = report({ skipped: [{ tier: 'b', reason: 'not on this host' }] })
  for (const text of [summary(r), markdown(r)]) expect(text).toContain('- tier b: not on this host')
  expect(markdown(report())).not.toContain('Not run')
})

/** A report with the Pro graded beside the round: its claude scores 60 on P2, the rest nothing. */
function proReport(over: Partial<Report> = {}): Report {
  const pro = apps(scores(60, { P2: 60 }), scores(null))
  return report({
    pro: { apps: pro, heldOut: apps(scores(40, { P3: 40 }), scores(null)), byTier: { a: pro, b: apps(scores(null), scores(null)) },
      byPlatform: { 'a/darwin': pro }, heldOutChanged: 3, heldOutGaps: [] },
    ...over,
  })
}

it('the Pro has its own tables, with the P dimensions and target 100, after each of the round\'s', () => {
  const md = markdown(proReport())
  const at = (heading: string): number => md.indexOf(`\n${heading}\n`)
  const order = ['## Scores', '## Pro scores', '## Held out', '## Pro held out', '## By tier and platform', '## Pro by tier',
    '## Pro by platform', '## Gate']
  for (const [i, heading] of order.entries()) expect(at(heading), heading).toBeGreaterThan(i === 0 ? 0 : at(order[i - 1]!))
  const proScores = md.slice(at('## Pro scores'), at('## Held out'))
  expect(proScores).toContain('Target: 100')
  expect(proScores).toContain('| App | D1 | D2 | D3 | D4 | D5 | D6 | D7 | D8 | P1 | P2 | P3 | Score | Left out |')
  expect(proScores).toContain('| the Claude app | — | — | — | — | — | — | — | — | — | 60 | — | 60 | left out: 0 |')
  expect(md.slice(at('## Pro held out'), at('## By tier and platform'))).toContain('| — | — | 40 | 40 | left out: 0 |')
  expect(md.slice(at('## Pro by tier'), at('## Pro by platform'))).toContain('| a | the Claude app | 60 | left out: 0 |')
  expect(md.slice(at('## Pro by platform'), at('## Gate'))).toContain('| a/darwin | the Claude app | 60 | left out: 0 |')
  const text = summary(proReport()).split('\n')
  const title = text.indexOf('Harness Pro (target 100)')
  expect(title).toBeGreaterThan(text.indexOf('Dial eval (target 95)'))
  expect(title).toBeLessThan(text.indexOf('Held out'))
  expect(text[title + 1]).toMatch(/ D8 +P1 +P2 +P3 +score$/)
  expect(text[title + 2]).toMatch(/^the Claude app( +—){9} +60 +— +60 left out: 0$/)
  expect(text.indexOf('Harness Pro held out')).toBeGreaterThan(text.indexOf('Held out'))
})

it('a report without the Pro names no Pro', () => {
  for (const text of [summary(report()), markdown(report())]) expect(text).not.toMatch(/Pro/)
})

const simFault = (stderr: string): SimFault => ({ tier: 'a', platform: 'darwin', scenario: 'PR1', device: 'pro', step: 'tap PR1-a', stderr })
/** The reason a sim fault's line gives for this stderr. */
const faultLine = (stderr: string): string => {
  const line = summary(proReport({ gate: { passed: false, wrongSends: [], simFaults: [simFault(stderr)] } }))
    .split('\n').find((l) => l.startsWith('- pro, PR1 darwin tier a: step tap PR1-a, '))
  return line!.slice('- pro, PR1 darwin tier a: step tap PR1-a, '.length)
}

it('a sim fault fails the gate with its scenario, step and why the sim stopped, a path printed as <path>', () => {
  const r = proReport({ gate: { passed: false, wrongSends: [],
    simFaults: [simFault(`pro_sim: no answer from ${join(tmpdir(), 'pro-sim-x', 'sock')}\nsecond line`)] } })
  const dir = mkdtempSync(join(tmpdir(), 'report-spec-'))
  dirs.push(dir)
  const written = writeReport(dir, r)
  for (const text of [summary(r), markdown(r)]) {
    expect(text).toContain('Gate: failed, 0 wrong-session sends, 1 sim fault\n')
    expect(text).toContain('- pro, PR1 darwin tier a: step tap PR1-a, pro_sim: no answer from <path>\n')
    expect(text).not.toContain('second line')
  }
  for (const text of [summary(r), markdown(r), readFileSync(written.json, 'utf8')]) expect(text).not.toContain(tmpdir())
})

it("a sim fault's line gives a sanitizer's SUMMARY, else its error, else the stderr's last line", () => {
  const asan = [
    '=================================================================',
    '==48213==ERROR: AddressSanitizer: heap-buffer-overflow on address 0x6020000000b1 at pc 0x000104d1c3a8 bp 0x00016b2f6f50 sp 0x00016b2f6f48',
    'READ of size 1 at 0x6020000000b1 thread T0',
    `    #0 0x104d1c3a4 in ui_tabs_draw ${join(homedir(), 'src', 'ui_tabs.c')}:88`,
    '    #1 0x104d0a1b8 in main pro_sim.c:212',
    '',
    'SUMMARY: AddressSanitizer: heap-buffer-overflow ui_tabs.c:88 in ui_tabs_draw',
    'Shadow bytes around the buggy address:',
    '==48213==ABORTING',
    '',
  ].join('\n')
  expect(faultLine(asan)).toBe('SUMMARY: AddressSanitizer: heap-buffer-overflow ui_tabs.c:88 in ui_tabs_draw')
  const ubsan = 'ui/home.c:42:7: runtime error: index 9 out of bounds for type \'int[8]\'\n    #0 0x1 in home_draw\n'
  expect(faultLine(ubsan)).toBe('ui/home.c:42:7: runtime error: index 9 out of bounds for type \'int[8]\'')
  expect(faultLine('=====\n==7==ERROR: LeakSanitizer: detected memory leaks\n\nDirect leak of 8 byte(s)\n'))
    .toBe('==7==ERROR: LeakSanitizer: detected memory leaks')
  expect(faultLine(`started\npro_sim: read ${join(tmpdir(), 'x')} failed\nbye\n`)).toBe('pro_sim: read <path>')
  expect(faultLine('one\ntwo\n\n')).toBe('two')
  expect(faultLine('')).toBe('no stderr')
})

it("a held-out run's sim faults are counted, naming nothing of them", () => {
  const held: SimFault = { ...simFault(''), scenario: 'held out', step: 'held out' }
  const r = proReport({ gate: { passed: false, wrongSends: [], simFaults: [held, held, simFault('pro_sim: died')] } })
  for (const text of [summary(r), markdown(r)]) {
    expect(text).toContain('Gate: failed, 0 wrong-session sends, 3 sim faults\n')
    expect(text).toContain('- pro, PR1 darwin tier a: step tap PR1-a, pro_sim: died\n- held out: 2 sim faults\n')
    expect(text).not.toContain('step held out')
  }
})

it('a coverage gap of one check names that check', () => {
  const r = proReport({ gaps: [{ tier: 'a', platform: 'darwin', scenario: 'C1', device: 'pro', app: 'claude', heldOut: false,
    reason: 'the Pro has no carousel face', check: 'F1' }] })
  for (const text of [summary(r), markdown(r)]) expect(text).toContain('- pro, a/darwin/C1/F1 (the Claude app): the Pro has no carousel face')
})

// A check left out raises the Pro's score as if it passed less often: the table says how many, and why, so a higher score
// is not read as nearly done (the PM, 2026-12-07, on the open checks a tap left out until the Pro had its header tap, #4844;
// that reason is kept below as an example of one).
it("under the Pro's table: how many of its public checks are gaps, by reason, each app's count, a check counted once over platforms", () => {
  const gap = (platform: Platform, scenario: string, check: string, app: App, heldOut = false): CoverageGap =>
    ({ tier: 'a', platform, scenario, device: 'pro', app, heldOut, reason: 'the Pro has no open gesture yet', check })
  const r = proReport({ gaps: [gap('darwin', 'C4', 'open', 'claude'), gap('linux', 'C4', 'open', 'claude'),
    gap('darwin', 'O7', 'open', 'orca'), gap('darwin', 'O20', 'open', 'orca'), gap('darwin', 'X9', 'open', 'chatgpt', true),
    { tier: 'a', platform: 'darwin', scenario: 'C1', device: 'pro', app: 'claude', heldOut: false, reason: 'the Pro has no carousel face', check: 'F1' }] })
  for (const text of [summary(r), markdown(r)]) {
    expect(text).toContain('Pro: 3 checks are gaps: the Pro has no open gesture yet (the Claude app 1, Orca 2)')
    expect(text).toContain('Pro: 1 check is a gap: the Pro has no carousel face (the Claude app 1)')
  }
  for (const text of [summary(proReport()), markdown(proReport())]) expect(text).not.toContain('are gaps')
})

it("each device's held-out runs left out are under its own held-out table", () => {
  const r = proReport({
    heldOutGaps: [{ reason: 'Eval front', tiers: ['a'], platforms: ['linux'], runs: 2 }],
    pro: { ...proReport().pro!,
      heldOutGaps: [{ reason: `the Pro sim did not build: cc failed in ${homedir()}/x`, tiers: ['a'], platforms: ['darwin'], runs: 1 }] },
  })
  const round = '- 2 runs left out, tier a on linux: Eval front'
  const pro = '- 1 run left out, tier a on darwin: the Pro sim did not build: cc failed in <path>'
  const md = markdown(r)
  expect(md.slice(md.indexOf('## Held out'), md.indexOf('## Pro held out'))).toContain(`${round}\n`)
  expect(md.slice(md.indexOf('## Held out'), md.indexOf('## Pro held out'))).not.toContain(pro)
  expect(md.slice(md.indexOf('## Pro held out'), md.indexOf('## By tier and platform'))).toMatch(new RegExp(`\\| iTerm2 \\|[^\\n]*\\|\\n\\n${pro}\\n\\n$`))
  const text = summary(r).split('\n')
  expect(text.indexOf(round)).toBeGreaterThan(text.indexOf('Held out'))
  expect(text.indexOf(round)).toBeLessThan(text.indexOf('Harness Pro held out'))
  expect(text[text.indexOf(pro) - 1]).toMatch(/^iTerm2/)
  expect(text.indexOf(pro)).toBeGreaterThan(text.indexOf('Harness Pro held out'))
  const dir = mkdtempSync(join(tmpdir(), 'report-spec-'))
  dirs.push(dir)
  expect(readFileSync(writeReport(dir, r).json, 'utf8')).not.toContain(homedir())
})

it('a subset no run of which was graded says so in the delta', () => {
  const r = proReport()
  r.delta.notGraded = ['a/pro']
  for (const text of [summary(r), markdown(r)]) {
    expect(text).toContain('- a/pro: not graded\n')
    expect(text).not.toContain('- a/pro,')
  }
})

it('the Pro sim line names the firmware and its commit, or why it was not built, never a folder', () => {
  const line = (proSim: Report['proSim']): string[] => [summary(proReport({ proSim })), markdown(proReport({ proSim }))]
  for (const text of line({ firmware: 'this checkout', commit: 'abc1234' })) expect(text).toContain('Pro sim: this checkout, abc1234\n')
  for (const text of line({ firmware: 'PRO_SIM_FIRMWARE', commit: 'def5678' })) expect(text).toContain('Pro sim: PRO_SIM_FIRMWARE, def5678\n')
  for (const text of line({ firmware: 'this checkout', commit: null, reason: `cc failed in ${homedir()}/x` })) {
    expect(text).toContain('Pro sim: not built, cc failed in <path>\n')
    expect(text).not.toContain(homedir())
  }
})

it('a Pro group, failing check, gap and wrong send name the device first', () => {
  const r = proReport({
    groups: [{ device: 'pro', app: 'claude', dim: 'P2', scenario: 'PR1', pointsLost: 12.5, checks: ['PR1.screen'] }],
    failing: [{ ...failing([]), device: 'pro', scenario: 'PR1', check: 'PR1.screen', dim: 'P2' }],
    gaps: [{ tier: 'a', platform: 'darwin', scenario: 'PR2', device: 'pro', app: 'claude', heldOut: false, reason: 'no face' }],
    gate: { passed: false, wrongSends: [{ tier: 'a', platform: 'darwin', scenario: 'PR3', device: 'pro', target: 'c-a', got: 'c-b',
      path: 'mod', at: 10 }], simFaults: [] },
  })
  for (const text of [summary(r), markdown(r)]) {
    expect(text).toContain('- pro, the Claude app, P2, PR1: 12.5 (PR1.screen)')
    expect(text).toContain('- pro, a/darwin/PR1/PR1.screen (the Claude app, P2): score 0')
    expect(text).toContain('- pro, a/darwin/PR2 (the Claude app): no face')
    expect(text).toContain('- pro, PR3 darwin tier a: target c-a')
  }
})

it('the delta lists the Pro\'s subset and counts its held-out checks that changed', () => {
  const r = proReport()
  r.delta.apps['a/pro'] = { ...r.delta.apps.a!, claude: { before: 50, after: 60 } }
  for (const text of [summary(r), markdown(r)]) {
    expect(text).toContain('- a/pro, the Claude app: 50 → 60')
    expect(text).toContain('- Pro held out: 3 checks changed')
  }
  const none = proReport({ pro: { ...proReport().pro!, heldOutChanged: 0 } })
  for (const text of [summary(none), markdown(none)]) expect(text).not.toContain('Pro held out: 0')
})

it('writeReport writes report.json and report.md', () => {
  const dir = mkdtempSync(join(tmpdir(), 'report-spec-'))
  dirs.push(dir)
  const r = report()
  const written = writeReport(join(dir, 'out'), r)
  expect(written).toEqual({ json: join(dir, 'out', 'report.json'), md: join(dir, 'out', 'report.md') })
  expect(JSON.parse(readFileSync(written.json, 'utf8'))).toEqual(r)
  expect(readFileSync(written.md, 'utf8')).toBe(markdown(r))
})
