'use strict'

// Ferncoil's door schedules, in the format `latchwick schedule push` takes (docs/latchwick-schedules.md).
const { readdirSync, readFileSync } = require('node:fs')
const path = require('node:path')

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const CREDENTIALS = ['badge', 'badge+pin']
const HOLDERS = ['members', 'members-and-day-passes', 'staff']
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/
const NAME = /^[a-z][a-z0-9-]*$/

const top = path.join(__dirname, '..')
const doorIds = () => JSON.parse(readFileSync(path.join(top, 'doors', 'doors.json'), 'utf8')).map((door) => door.id)

function minutes(time) {
  const [, hours, mins] = TIME.exec(time)
  return Number(hours) * 60 + Number(mins)
}

/** The problems with one schedule, empty when Latchwick would take it. */
function problems(schedule, doors = doorIds()) {
  const found = []
  if (!NAME.test(schedule.name ?? '')) found.push('name must be lower case letters, digits and dashes')
  if (!Array.isArray(schedule.doors) || schedule.doors.length === 0) found.push('doors must list at least one door')
  else for (const door of schedule.doors) if (!doors.includes(door)) found.push(`no door "${door}" in doors.json`)
  if (!Array.isArray(schedule.days) || schedule.days.length === 0 || schedule.days.some((day) => !DAYS.includes(day))) found.push(`days must be some of ${DAYS.join(', ')}`)
  for (const key of ['from', 'until']) if (!TIME.test(schedule[key] ?? '')) found.push(`${key} must be a time, HH:MM`)
  if (TIME.test(schedule.from ?? '') && TIME.test(schedule.until ?? '') && minutes(schedule.until) <= minutes(schedule.from)) {
    found.push('until must be after from')
  }
  if (!CREDENTIALS.includes(schedule.credential)) found.push(`credential must be one of ${CREDENTIALS.join(', ')}`)
  if (!HOLDERS.includes(schedule.holders)) found.push(`holders must be one of ${HOLDERS.join(', ')}`)
  return found
}

/** Every schedule in doors/schedules/, each with the file it came from. */
function loadSchedules() {
  const dir = path.join(top, 'doors', 'schedules')
  return readdirSync(dir).filter((name) => name.endsWith('.json')).sort()
    .map((file) => ({ file, schedule: JSON.parse(readFileSync(path.join(dir, file), 'utf8')) }))
}

module.exports = { problems, loadSchedules }
