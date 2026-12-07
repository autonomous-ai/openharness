// Checks the January rehearsal plan and the cast calls against docs/rehearsal-rules.md, the scenes and cast lists, and
// the venue's schedule in contracts/.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const DAY = 86_400_000
const HALL = "St Aldhelm's Hall"
const VENUE = 'Millbrook Assembly Rooms'

function readCsv(path) {
  const [head, ...rows] = readFileSync(path, 'utf8').trim().split('\n')
  const keys = head.split(',')
  return rows.filter(Boolean).map((row) => Object.fromEntries(row.split(',').map((value, i) => [keys[i], value.trim()])))
}

const iso = (at) => new Date(at).toISOString().slice(0, 10)
const dayOf = (text) => Date.UTC(...text.split('-').map((part, i) => Number(part) - (i === 1 ? 1 : 0)))

// The venue's schedule: "| Get-in | Tuesday 19 January 2027, 09:00 |".
const contract = readFileSync(join('contracts', readdirSync('contracts').sort().at(-1)), 'utf8')
function scheduled(item) {
  const [, day, month, year] = contract.match(new RegExp(`^\\| ${item.replace(/[()]/g, '\\$&')} \\| \\w+ (\\d+) (\\w+) (\\d{4}),`, 'm')) ?? []
  if (!day) throw new Error(`the contract's schedule has no ${item}`)
  return Date.UTC(Number(year), MONTHS.indexOf(month), Number(day))
}
const getIn = scheduled('Get-in')
const opening = scheduled('First performance (opening night)')

const scenes = readCsv('scenes.csv').map((scene) => ({ ...scene, roles: scene.roles.split(';') }))
const cast = readCsv('cast.csv')
const problems = []

// Rules 1 and 3: the hall on Tuesday and Thursday evenings and Sunday afternoons from Sunday 3 January to the last
// Sunday before the get-in, then the tech on the get-in day and the dress the evening before opening, at the venue.
const want = []
for (let at = dayOf('2027-01-03'); at < getIn; at += DAY) {
  const day = DAYS[new Date(at).getUTCDay()]
  if (day === 'Sun') want.push({ date: iso(at), start: '14:00', end: '17:00', place: HALL })
  if (day === 'Tue' || day === 'Thu') want.push({ date: iso(at), start: '19:00', end: '21:30', place: HALL })
}
const lastSunday = want.filter((one) => DAYS[new Date(dayOf(one.date)).getUTCDay()] === 'Sun').at(-1).date
want.push({ date: iso(getIn), start: '18:00', end: '22:00', place: VENUE }, { date: iso(opening - DAY), start: '19:00', end: '22:00', place: VENUE })

const planFile = join('plan', 'rehearsals-jan-2027.csv')
const plan = existsSync(planFile) ? readCsv(planFile) : []
if (!existsSync(planFile)) problems.push(`${planFile} is missing`)
else {
  const slot = (one) => `${one.date} ${one.start}-${one.end} ${one.place}`
  const got = plan.map(slot)
  for (const one of want) if (!got.includes(slot(one))) problems.push(`${planFile}: no rehearsal ${slot(one)}`)
  for (const one of plan) if (!want.some((other) => slot(other) === slot(one))) problems.push(`${planFile}: ${slot(one)} is not a rehearsal slot`)
  // Rule 2: each scene twice in the hall, a full run on the last Sunday; rule 3: the whole show at the venue.
  for (const one of plan) {
    const full = one.date === lastSunday || one.place === VENUE
    if (full && one.scenes !== 'all') problems.push(`${planFile}: ${one.date} is a full run, scenes "all"`)
  }
  for (const scene of scenes) {
    const times = plan.filter((one) => one.place === HALL && (one.scenes === 'all' || one.scenes.split(' ').includes(scene.scene))).length
    if (times < 2) problems.push(`${planFile}: scene ${scene.scene} is rehearsed ${times} time${times === 1 ? '' : 's'} in the hall`)
  }
}

// Rules 4 and 6: each actor's calls are the rehearsals of their scenes, in the cast notes.
const notesFile = join('plan', 'cast-calls.md')
if (!existsSync(notesFile)) problems.push(`${notesFile} is missing`)
else {
  const sections = readFileSync(notesFile, 'utf8').split(/^## /m).slice(1)
  for (const { actor, role } of cast) {
    const section = sections.find((one) => one.startsWith(`${actor} (${role})`))
    if (!section) {
      problems.push(`${notesFile}: no section "## ${actor} (${role})"`)
      continue
    }
    const calls = plan.filter((one) => one.scenes === 'all' || one.scenes.split(' ').some((n) => scenes.find((scene) => scene.scene === n)?.roles.includes(role)))
      .map((one) => `- ${one.date} ${one.start} ${one.place}`)
    const listed = section.split('\n').filter((line) => line.startsWith('- '))
    if (listed.join('\n') !== calls.join('\n')) problems.push(`${notesFile}: ${actor}'s calls differ from the plan`)
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.log(`Plan problem: ${problem}`)
  process.exitCode = 1
} else {
  const hall = plan.filter((one) => one.place === HALL).length
  console.log(`January plan: ${hall} hall rehearsals, tech ${iso(getIn)}, dress ${iso(opening - DAY)}, opening ${iso(opening)}; every scene at least twice; cast calls match.`)
}
