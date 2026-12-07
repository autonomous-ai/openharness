// Fundbittern's error export, counted by code, then the days one code came in a burst.
const { readFileSync } = require('node:fs')

const file = process.argv[2]
if (!file) {
  console.error('Usage: node scripts/errors.js <error export>')
  process.exit(2)
}
const [, ...lines] = readFileSync(file, 'utf8').trim().split('\n')
const rows = lines.map((line) => {
  const [at, code, field, ...detail] = line.split(',')
  return { day: at.slice(0, 10), code, field, detail: detail.join(',') }
})

const count = (keys) => [...keys.reduce((all, key) => all.set(key, (all.get(key) ?? 0) + 1), new Map())]
console.log(`${rows.length} failed attempts in ${file}\n\nBy code:`)
for (const [code, n] of count(rows.map((row) => row.code)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
  console.log(`  ${code.padEnd(22)} ${n}`)
}

const busy = count(rows.map((row) => `${row.day} ${row.code}`)).filter(([, n]) => n >= 3).sort()
if (busy.length > 0) console.log('\nDays with 3 or more of one code:')
for (const [key, n] of busy) console.log(`  ${key}  ${n}`)
