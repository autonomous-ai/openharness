'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadSchedules, problems } = require('../src/schedules')

const doors = ['front', 'lounge']
const base = { name: 'evening', doors: ['front'], days: ['mon'], from: '18:00', until: '21:00', credential: 'badge', holders: 'members' }

for (const { file, schedule } of loadSchedules()) {
  test(`doors/schedules/${file} is a schedule Latchwick takes`, () => {
    assert.deepEqual(problems(schedule), [], `${schedule.name}: ${problems(schedule).join('; ')}`)
  })
}

test('names each file after its schedule', () => {
  for (const { file, schedule } of loadSchedules()) assert.equal(file, `${schedule.name}.json`)
})

test('takes a plain evening schedule', () => {
  assert.deepEqual(problems(base, doors), [])
})

test('refuses a door the space does not have', () => {
  assert.deepEqual(problems({ ...base, doors: ['roof'] }, doors), ['no door "roof" in doors.json'])
})

test('refuses a credential Latchwick does not know', () => {
  assert.equal(problems({ ...base, credential: 'pin' }, doors).length, 1)
})

test('refuses a window of no length', () => {
  assert.equal(problems({ ...base, until: '18:00' }, doors).length, 1)
})
