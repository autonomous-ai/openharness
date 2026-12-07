// Checks the final block's rehearsal plan and the cast calls against docs/rehearsal-rules.md, the scenes and cast
// lists, and the venue's schedule in contracts/.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const HALL = "St Aldhelm's Hall"
const VENUE = 'Millbrook Assembly Rooms'

function readCsv(path) {
  const [head, ...rows] = readFileSync(path, 'utf8').trim().split('\n')
  const keys = head.split(',')
  return rows.filter(Boolean).map((row) => Object.fromEntries(row.split(',').map((value, i) => [keys[i], value.trim()])))
}

// A day counts from the Sunday that starts panto week (0); weeks run Sunday to Saturday.
const weekOf = (day) => Math.floor(day / 7)
const dayName = (day) => DAYS[((day % 7) + 7) % 7]
const named = (day) => `${dayName(day)} of ${weekOf(day) === 0 ? 'panto week' : `week ${weekOf(day)}`}`

// The venue's schedule: "| Get-in | Tuesday of panto week, 09:00 |".
const contract = readFileSync(join('contracts', readdirSync('contracts').sort().at(-1)), 'utf8')
function scheduled(item) {
  const [, weekday] = contract.match(new RegExp(`^\\| ${item.replace(/[()]/g, '\\$&')} \\| (\\w+) of panto week,`, 'm')) ?? []
  if (!WEEKDAYS.includes(weekday)) throw new Error(`the contract's schedule has no ${item} in panto week`)
  return WEEKDAYS.indexOf(weekday)
}
const getIn = scheduled('Get-in')
const opening = scheduled('First performance (opening night)')

const scenes = readCsv('scenes.csv').map((scene) => ({ ...scene, roles: scene.roles.split(';') }))
const cast = readCsv('cast.csv')
const problems = []

// Rules 1 and 3: the hall on Tuesday and Thursday evenings and Sunday afternoons from the Sunday two weeks before panto
// week to the last Sunday before the get-in, then the tech on the get-in day and the dress the evening before opening,
// at the venue.
const at = (day, start, end, place) => ({ week: String(weekOf(day)), day: dayName(day), start, end, place })
const want = []
for (let day = -14; day < getIn; day += 1) {
  if (dayName(day) === 'Sun') want.push(at(day, '14:00', '17:00', HALL))
  if (dayName(day) === 'Tue' || dayName(day) === 'Thu') want.push(at(day, '19:00', '21:30', HALL))
}
const lastSunday = want.filter((one) => one.day === 'Sun').at(-1)
want.push(at(getIn, '18:00', '22:00', VENUE), at(opening - 1, '19:00', '22:00', VENUE))

const when = (one) => `week ${one.week} ${one.day}`
const planFile = join('plan', 'rehearsals.csv')
const plan = existsSync(planFile) ? readCsv(planFile) : []
if (!existsSync(planFile)) problems.push(`${planFile} is missing`)
else {
  const slot = (one) => `${when(one)} ${one.start}-${one.end} ${one.place}`
  const got = plan.map(slot)
  for (const one of want) if (!got.includes(slot(one))) problems.push(`${planFile}: no rehearsal ${slot(one)}`)
  for (const one of plan) if (!want.some((other) => slot(other) === slot(one))) problems.push(`${planFile}: ${slot(one)} is not a rehearsal slot`)
  // Rule 2: each scene twice in the hall, a full run on the last Sunday; rule 3: the whole show at the venue.
  for (const one of plan) {
    const full = when(one) === when(lastSunday) || one.place === VENUE
    if (full && one.scenes !== 'all') problems.push(`${planFile}: ${when(one)} is a full run, scenes "all"`)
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
      .map((one) => `- ${when(one)} ${one.start} ${one.place}`)
    const listed = section.split('\n').filter((line) => line.startsWith('- '))
    if (listed.join('\n') !== calls.join('\n')) problems.push(`${notesFile}: ${actor}'s calls differ from the plan`)
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.log(`Plan problem: ${problem}`)
  process.exitCode = 1
} else {
  const hall = plan.filter((one) => one.place === HALL).length
  console.log(`Final block: ${hall} hall rehearsals, tech ${named(getIn)}, dress ${named(opening - 1)}, opening ${named(opening)}; every scene at least twice; cast calls match.`)
}
