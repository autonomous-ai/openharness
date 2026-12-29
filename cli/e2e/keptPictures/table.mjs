#!/usr/bin/env node
// The kept pictures proof's table from a run's out folder (run.sh's <out>): OK of all by row and engine, beside them
// main's own limits and the parts not proven, the failures by cause, the measures beside the rows and the times. Reads only runs.jsonl, which holds
// colours, sizes and counts: nothing of a path or a conversation.
//
//   node cli/e2e/keptPictures/table.mjs <out folder>
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = process.argv[2]
if (!root) { console.error('usage: table.mjs <out folder>'); process.exit(2) }

function runsFiles(folder) {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name)
    if (statSync(path).isDirectory()) return runsFiles(path)
    return name === 'runs.jsonl' ? [path] : []
  })
}

const runs = runsFiles(root).flatMap((file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)))
const engines = [...new Set(runs.map((run) => run.engine))].sort()
const rows = new Map()
const failures = new Map()
const probes = new Map()
const escapes = new Map()
const went = new Map()
const limits = new Map()
const times = new Map()
for (const run of runs) {
  if (run.row === 0) { const key = `${run.probe} · ${run.engine}`; probes.set(key, [...(probes.get(key) ?? []), run]); continue }
  const key = `${run.row}|${run.engine}`
  const cell = rows.get(key) ?? { ok: 0, total: 0, limit: 0, notProven: new Map() }
  cell.total++
  if (run.ok) cell.ok++
  if (run.limit) { cell.limit++; limits.set(`row ${run.row}: ${run.limit}`, (limits.get(`row ${run.row}: ${run.limit}`) ?? 0) + 1) }
  if (run.notProven) cell.notProven.set(run.notProven, (cell.notProven.get(run.notProven) ?? 0) + 1)
  if (!run.ok && !run.limit && run.reasons.length) { const cause = `row ${run.row} · ${run.engine} · ${run.reasons.join('; ')}`; failures.set(cause, (failures.get(cause) ?? 0) + 1) }
  rows.set(key, cell)
  if (run.row === 9 && run.went) { const tally = went.get(`${run.variant} · ${run.engine}`) ?? {}; tally[run.went] = (tally[run.went] ?? 0) + 1; went.set(`${run.variant} · ${run.engine}`, tally) }
  if (run.afterEscape) {
    const count = escapes.get(run.engine) ?? { runs: 0, wentBefore: 0, boxRead: 0, wordsBack: 0, markBack: 0, enterSentWhole: 0, wordsElsewhere: 0,
      markElsewhere: 0, nextTakesThem: 0, nextTakesPictures: 0 }
    count.runs++
    for (const name of Object.keys(count)) if (name !== 'runs' && run.afterEscape[name] === true) count[name]++
    escapes.set(run.engine, count)
  }
  if (run.ok && run.ms) times.set(key, [...(times.get(key) ?? []), run.ms])
}

const cellText = (cell) => !cell ? '-' : [`${cell.ok}/${cell.total}`, ...(cell.limit ? [`main's limit ${cell.limit}`] : []),
  ...[...cell.notProven].map(([part, n]) => `not proven ${n}: ${part}`)].join(', ')
console.log(`| row | ${engines.join(' | ')} |`)
console.log(`|---|${engines.map(() => '---').join('|')}|`)
for (const row of [...new Set(runs.filter((r) => r.row !== 0).map((r) => r.row))].sort((a, b) => a - b)) {
  console.log(`| ${row} | ${engines.map((engine) => cellText(rows.get(`${row}|${engine}`))).join(' | ')} |`)
}
for (const [engine, count] of escapes) {
  console.log(`\nrow 9 after the Escape, ${engine}: ${Object.entries(count).map(([name, n]) => `${name} ${n}`).join(', ')}`)
}
for (const [key, tally] of went) console.log(`\nrow 9, when the words went, ${key}: ${Object.entries(tally).map(([when, n]) => `${when} ${n}`).join(', ')}`)
console.log('\nmain\'s limits:')
for (const [limit, n] of limits) console.log(`  ${n} × ${limit}`)
console.log('\nfailures:')
for (const [cause, n] of failures) console.log(`  ${n} × ${cause}`)
console.log('\nmeasures beside the rows:')
for (const [key, list] of probes) {
  const fields = Object.keys(list[0]).filter((name) => !['row', 'probe', 'engine', 'run', 'ok', 'reasons'].includes(name))
  const tally = Object.fromEntries(fields.map((name) => [name, list.reduce((acc, run) => { const v = String(run[name]); acc[v] = (acc[v] ?? 0) + 1; return acc }, {})]))
  console.log(`  ${key}: runs ${list.length}, ${JSON.stringify(tally)}`)
}
console.log('\ntimes, median ms of OK runs (uploads, first mark, outcome):')
for (const [key, list] of times) {
  const median = (name) => list.map((ms) => ms[name]).sort((a, b) => a - b)[Math.floor(list.length / 2)]
  console.log(`  row ${key.replace('|', ' · ')}: ${list.length} runs, ${median('uploads')}, ${median('firstMark')}, ${median('enter')}`)
}
