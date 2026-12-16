const assert = require('node:assert')
const { test } = require('node:test')
const { confirmation } = require('../src/confirm.js')

test("names the dog and the groom", () => {
  const mail = confirmation({ owner: 'Sam', dog: 'Biscuit', groom: 'full groom', at: 'Friday 10:30' })
  assert.strictEqual(mail.subject, "Biscuit's full groom is booked")
})
