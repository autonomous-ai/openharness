import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { dayName, hoursOn, hoursText, loadHours, problemsOf, specialLine, WEEKDAYS } from '../src/hours.js'

const config = loadHours()
const page = readFileSync(new URL('../content/opening-hours.md', import.meta.url), 'utf8')

// The lines under "## Special opening hours", up to the next heading or paragraph.
function pageSpecialLines() {
  const after = page.split('## Special opening hours')[1]
  assert.ok(after, 'the page has a "## Special opening hours" section')
  return after.split('\n').map((line) => line.trim()).filter((line) => line.startsWith('- '))
}

test('hours.json has the shape the hours block takes', () => {
  assert.deepEqual(problemsOf(config), [])
})

test('the page lists every special day of hours.json', () => {
  const lines = pageSpecialLines()
  for (const day of config.special) assert.ok(lines.includes(specialLine(day)), `page is missing "${specialLine(day)}"`)
})

test('the page lists no special day that hours.json lacks', () => {
  const expected = config.special.map(specialLine)
  for (const line of pageSpecialLines()) assert.ok(expected.includes(line), `"${line}" is not in config/hours.json`)
})

test("the page's weekly table matches hours.json", () => {
  for (const day of WEEKDAYS) {
    const name = `${day[0].toUpperCase()}${day.slice(1)}`
    assert.ok(page.includes(`| ${name} | ${hoursText(config.weekly[day])} |`), `${name}'s row`)
  }
})

test('a special day replaces the weekly hours', () => {
  const special = { ...config, special: [{ date: '2026-12-24', open: '08:00', close: '14:00', label: 'Christmas Eve' }, { date: '2026-12-25', closed: true }] }
  assert.deepEqual(hoursOn(special, '2026-12-24'), { open: '08:00', close: '14:00', label: 'Christmas Eve' })
  assert.deepEqual(hoursOn(special, '2026-12-25'), { closed: true, label: undefined })
  assert.deepEqual(hoursOn(special, '2026-12-22'), config.weekly.tuesday)
})

test('dates read as the page writes them', () => {
  assert.equal(dayName('2026-12-24'), 'Thursday 24 December')
  assert.equal(specialLine({ date: '2027-01-01', closed: true, label: "New Year's Day" }), "- Friday 1 January: closed (New Year's Day)")
})

test('problemsOf finds a broken special day', () => {
  const broken = { ...config, special: [{ date: '2026-08-31', open: '15:00', close: '10:00' }, { date: '2026-08-30', closed: true, open: '09:00' }] }
  assert.equal(problemsOf(broken).length, 3)
})
