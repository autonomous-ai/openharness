// The dial eval's report: the terminal table, report.md and report.json, from the grader's Report
// (docs/plans/2026-11-21-dial-app-eval-design.md, "Grader and report").
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { APPS, DIMENSIONS, DIMENSIONS_OF, type App, type AppScores, type Device, type DeviceScores, type Dimension,
  type Report } from './types.js'

/** Reported beside each app's score; a score below it never fails CI. */
const TARGET = 95
const PRO_TARGET = 100
const APP_NAMES: Record<App, string> = { claude: 'the Claude app', chatgpt: 'the ChatGPT app', vscode: 'VS Code', cursor: 'Cursor',
  orca: 'Orca', iterm: 'iTerm2' }
/** What no run of the eval drives, printed under the score table so a score is not read as covering it. */
const NOT_COVERED = 'Not covered: tier B on Windows; in tier B on Linux, the raise of a tap on an Orca row; O16 in tier B, for its time'

/** The terminal table: scores, the gate and where points were lost. */
export function summary(report: Report): string {
  const r = clean(report)
  const pro = r.pro
  const scoreTable = (title: string, dims: readonly Dimension[], rows: Record<App, AppScores>): string[] =>
    [title, columns(['', ...dims, 'score', ''], dims), ...APPS.map((app) => columns(scoreRow(app, rows[app], dims), dims))]
  const subsetLines = (rows: string[][]): string[] => rows.map(([run, app, score, leftOut]) =>
    `${run.padEnd(10)} ${app.padEnd(16)} ${score.padStart(5)} ${leftOut}`)
  const lines = [...scoreTable(`Dial eval (target ${TARGET})`, DIMENSIONS, r.apps), NOT_COVERED]
  if (pro) lines.push('', ...scoreTable(`Harness Pro (target ${PRO_TARGET})`, DIMENSIONS_OF.pro, pro.apps))
  if (r.proSim) lines.push(proSimLine(r.proSim))
  lines.push('', ...scoreTable('Held out', DIMENSIONS, r.heldOut))
  lines.push(...heldOutLeftOut(r))
  if (pro) lines.push('', ...scoreTable('Harness Pro held out', DIMENSIONS_OF.pro, pro.heldOut))
  lines.push('', ...subsetLines([...tierRows(r), ...platformRows(r)]))
  if (pro) lines.push('', 'Harness Pro by tier and platform', ...subsetLines([...tierRows(pro), ...platformRows(pro)]))
  lines.push('', ...gateLines(r))
  for (const [title, body] of sections(r)) lines.push('', `${title}:`, ...body)
  return lines.join('\n') + '\n'
}

export function markdown(report: Report): string {
  const r = clean(report)
  const pro = r.pro
  const table = (head: string[], rows: string[][]): string[] =>
    [head, head.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`)
  const scoreTable = (dims: readonly Dimension[], rows: Record<App, AppScores>): string[] =>
    table(['App', ...dims, 'Score', 'Left out'], APPS.map((app) => scoreRow(app, rows[app], dims)))
  const subsetTable = (rows: string[][]): string[] => table(['Run', 'App', 'Score', 'Left out'], rows)
  const leftOut = heldOutLeftOut(r)
  return [
    '# Dial eval', '',
    '## Scores', '', `Target: ${TARGET}`, '',
    ...scoreTable(DIMENSIONS, r.apps), '',
    NOT_COVERED, '',
    ...(pro ? ['## Pro scores', '', `Target: ${PRO_TARGET}`, '', ...scoreTable(DIMENSIONS_OF.pro, pro.apps), ''] : []),
    ...(r.proSim ? [proSimLine(r.proSim), ''] : []),
    '## Held out', '',
    ...scoreTable(DIMENSIONS, r.heldOut), '',
    ...(leftOut.length > 0 ? [...leftOut, ''] : []),
    ...(pro ? ['## Pro held out', '', ...scoreTable(DIMENSIONS_OF.pro, pro.heldOut), ''] : []),
    '## By tier and platform', '',
    ...subsetTable([...tierRows(r), ...platformRows(r)]), '',
    ...(pro ? ['## Pro by tier', '', ...subsetTable(tierRows(pro)), '',
      '## Pro by platform', '', ...subsetTable(platformRows(pro)), ''] : []),
    '## Gate', '', ...gateLines(r),
    ...sections(r).flatMap(([title, body]) => ['', `## ${title}`, '', ...body]),
  ].join('\n') + '\n'
}

export const REPORT_FILES = { json: 'report.json', md: 'report.md' } as const

/** Writes report.json and report.md into dir, which it makes if missing. */
export function writeReport(dir: string, report: Report): { json: string; md: string } {
  mkdirSync(dir, { recursive: true })
  const json = join(dir, REPORT_FILES.json)
  const md = join(dir, REPORT_FILES.md)
  writeFileSync(json, JSON.stringify(clean(report), null, 2) + '\n')
  writeFileSync(md, markdown(report))
  return { json, md }
}

function scoreRow(app: App, s: AppScores, dims: readonly Dimension[]): string[] {
  return [APP_NAMES[app], ...dims.map((d) => num(s.dims[d])), num(s.score), `left out: ${s.leftOut}`]
}

/** The firmware by name and commit, never its folder: a path under the home names the person. */
function proSimLine(sim: NonNullable<Report['proSim']>): string {
  return sim.reason === undefined ? `Pro sim: ${sim.firmware}, ${sim.commit ?? 'no commit'}` : `Pro sim: not built, ${sim.reason}`
}

/** Each device's lines but the round's start with the device, so the round's read as before the Pro. */
const by = (device: Device | undefined): string => (device === undefined || device === 'round' ? '' : `${device}, `)

/** Why the held-out table left runs out: each reason with its tiers, platforms and runs, never its scenario. */
function heldOutLeftOut(r: Report): string[] {
  return r.heldOutGaps.map((g) => `- ${g.runs} run${g.runs === 1 ? '' : 's'} left out, tier ${g.tiers.join(', ')} on ${
    g.platforms.join(', ')}: ${g.reason}`)
}

function tierRows(s: DeviceScores): string[][] {
  // byPlatform names the tiers that ran: one that did not has no row of dashes.
  return subsetRows(Object.entries(s.byTier)
    .filter(([tier]) => Object.keys(s.byPlatform).some((key) => key.startsWith(`${tier}/`))))
}

const platformRows = (s: DeviceScores): string[][] => subsetRows(Object.entries(s.byPlatform))

function subsetRows(subsets: Array<[string, Record<App, AppScores>]>): string[][] {
  return subsets.flatMap(([run, apps]) =>
    APPS.map((app) => [run, APP_NAMES[app], num(apps[app].score), `left out: ${apps[app].leftOut}`]))
}

function gateLines(r: Report): string[] {
  const { passed, wrongSends, simFaults } = r.gate
  const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`
  return [
    passed ? 'Gate: passed' : `Gate: failed, ${plural(wrongSends.length, 'wrong-session send')}${
      simFaults ? `, ${plural(simFaults.length, 'sim fault')}` : ''}`,
    // A wrong-session send names keys and the delivery path only: the spoken text is personal content.
    ...wrongSends.map((w) => `- ${by(w.device)}${w.scenario} ${w.platform} tier ${w.tier}: target ${w.target}, got ${
      w.got ?? 'none'}, path ${w.path}, at ${w.at} ms`),
    // Only the stderr's first line: it says why the sim stopped, and the rest is its trace.
    ...(simFaults ?? []).map((f) => `- ${by(f.device)}${f.scenario} ${f.platform} tier ${f.tier}: step ${f.step}, ${
      f.stderr.split('\n')[0] || 'no stderr'}`),
  ]
}

/** The lists after the gate, each only when it has something in it. */
function sections(r: Report): Array<[string, string[]]> {
  const all: Array<[string, string[]]> = [
    ['Not run', (r.skipped ?? []).map((s) => `- tier ${s.tier}: ${s.reason}`)],
    ['Failing checks', r.failing.flatMap((f) => [
      `- ${by(f.device)}${f.tier}/${f.platform}/${f.scenario}/${f.check} (${APP_NAMES[f.app]}, ${f.dim}): score ${
        num(f.score)}, ${points(f.pointsLost)} lost${f.ms == null ? '' : `, ${f.ms} ms`}`,
      ...f.evidence.map((line) => `    ${line}`),
    ])],
    ['Points lost', r.groups.map((g) => g.device === 'pro'
      ? `- pro, ${APP_NAMES[g.app]}, ${g.dim}, ${g.scenario}: ${num(g.pointsLost)} (${g.checks.join(', ')})`
      : `- ${APP_NAMES[g.app]} ${g.dim} ${g.scenario}: ${num(g.pointsLost)} (${g.checks.join(', ')})`)],
    ['Coverage gaps', r.gaps.map((g) =>
      `- ${by(g.device)}${g.tier}/${g.platform}/${g.scenario} (${APP_NAMES[g.app]}): ${g.reason}`)],
    ['Delta', [
      ...Object.entries(r.delta.apps).flatMap(([subset, apps]) =>
        APPS.map((app) => `- ${subset}, ${APP_NAMES[app]}: ${num(apps[app].before)} → ${num(apps[app].after)}`)),
      ...r.delta.checks.map((c) => `- ${c.key}: ${num(c.before)} → ${num(c.after)}`),
      ...(r.delta.heldOutChanged > 0
        ? [`- held out: ${r.delta.heldOutChanged} check${r.delta.heldOutChanged === 1 ? '' : 's'} changed`] : []),
      ...(r.pro ? [`- Pro held out: ${r.pro.heldOutChanged} check${r.pro.heldOutChanged === 1 ? '' : 's'} changed`] : []),
    ]],
  ]
  return all.filter(([, body]) => body.length > 0)
}

function num(n: number | null): string {
  return n === null ? '—' : String(Math.round(n * 10) / 10)
}

const points = (n: number): string => `${num(n)} point${num(n) === '1' ? '' : 's'}`

/** A row of a score table whose dimensions are dims: past them, the score is wider. */
function columns(cells: string[], dims: readonly Dimension[]): string {
  return cells.map((cell, i) => (i === 0 ? cell.padEnd(16) : cell.padStart(i > dims.length ? 7 : 5))).join(' ')
    .trimEnd()
}

/** The report with every machine path in its evidence, gap reasons, sim faults and sim build reason replaced, since the
 *  report is shared. */
function clean(report: Report): Report {
  const redact = pathRedactor()
  const { gate: { simFaults }, proSim } = report
  return {
    ...report,
    gate: { ...report.gate, ...(simFaults ? { simFaults: simFaults.map((f) => ({ ...f, stderr: redact(f.stderr) })) } : {}) },
    ...(proSim?.reason === undefined ? {} : { proSim: { ...proSim, reason: redact(proSim.reason) } }),
    failing: report.failing.map((f) => ({ ...f, evidence: f.evidence.map(redact) })),
    gaps: report.gaps.map((g) => ({ ...g, reason: redact(g.reason) })),
    heldOutGaps: report.heldOutGaps.map((g) => ({ ...g, reason: redact(g.reason) })),
  }
}

function pathRedactor(): (line: string) => string {
  const roots = [tmpdir(), realpathSync(tmpdir()), homedir(), '/work/eval-']
    // A root of "/" would swallow every path; longest first, so /private/var/… wins over /var/….
    .filter((root) => root.length > 1)
    .sort((a, b) => b.length - a.length)
    .map((root) => root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  // The whole path goes, not just its root: a folder's name below it can name the work too, and may hold a space, so
  // the path runs to a quote, a bracket or the line's end.
  const pattern = new RegExp(`(?:${roots.join('|')})[^"'\`()[\\]{}<>\\n]*`, 'g')
  return (line) => line.replace(pattern, '<path>')
}
