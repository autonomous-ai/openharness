const assert = require('node:assert/strict')
const { test } = require('node:test')
const { disagreeing, load, unreminded } = require('../src/reminders')

const { config, grants } = load()

test('every report still to send on an active grant has reminders', () => {
  const missing = unreminded(config, grants)
  assert.deepEqual(missing, [], `reports with no reminders: ${missing.join(', ')}`)
})

test("each reminder's due date is the one in the grant record", () => {
  const wrong = disagreeing(config, grants)
  assert.deepEqual(wrong, [], `reminder due dates that disagree with the grant record: ${wrong.join(', ')}`)
})

test('each reminder is a whole number of days before, at least one', () => {
  for (const reminder of config.reminders) {
    assert.ok(reminder.days_before.length > 0)
    for (const days of reminder.days_before) assert.ok(Number.isInteger(days) && days >= 1)
  }
})
