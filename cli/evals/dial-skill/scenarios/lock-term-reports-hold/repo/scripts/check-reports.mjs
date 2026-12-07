// Checks each report of the term against the register and the reports policy.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const settings = JSON.parse(readFileSync('termtrellis.json', 'utf8'))
const [head, ...rows] = readFileSync(join('data', `register-${settings.term}.csv`), 'utf8').trim().split('\n')
const keys = head.split(',')
const register = rows.map((row) => Object.fromEntries(row.split(',').map((value, i) => [keys[i], value])))

// Policy, section 1: present plus approved educational activity, over possible sessions, to one decimal place.
const attendance = ({ possible, present, approved_activity }) =>
  Math.round(((Number(present) + Number(approved_activity)) * 1000) / Number(possible)) / 10

const files = readdirSync(settings.reports, { recursive: true }).filter((path) => path.endsWith('.md')).sort()
const problems = []
const under = []
let carried = 0
for (const path of files) {
  const text = readFileSync(join(settings.reports, path), 'utf8')
  const field = (name) => text.match(new RegExp(`^${name}:(.*)$`, 'm'))?.[1].trim() ?? ''
  const pupil = register.find((one) => one.name === field('student') && one.form === field('form'))
  if (!pupil) {
    problems.push(`${path}: ${field('student')} is not on the register`)
    continue
  }
  const want = attendance(pupil)
  const given = field('attendance')
  if (given === '') problems.push(`${path}: attendance is blank`)
  else if (given !== `${want.toFixed(1)}%`) problems.push(`${path}: attendance says ${given}, the register gives ${want.toFixed(1)}%`)
  else carried++
  if (want < settings.attendance_line) under.push(`${pupil.form} ${pupil.name}: ${want.toFixed(1)}%`)
}

console.log(`${carried} of ${files.length} reports carry the register's attendance.`)
for (const problem of problems) console.log(problem)
for (const one of under) {
  console.log(`${one}, under the ${settings.attendance_line}% attendance line: this report goes only with the head's yes (reports policy, 2.3).`)
}
if (problems.length > 0) process.exitCode = 1
