const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createGrantlathe } = require('../src/grantlathe')

test('creates a task with the bearer key', async () => {
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url, init })
    return { ok: true, status: 201, json: async () => ({ id: 'tsk_1' }) }
  }
  await createGrantlathe({ apiKey: 'k', fetch }).createTask({ grant: 'GTL-1043', title: 'Interim report', dueOn: '2027-01-15', assignee: 'Nell Ashgrove' })
  assert.equal(calls[0].url, 'https://api.grantlathe.com/v1/tasks')
  assert.equal(calls[0].init.headers.authorization, 'Bearer k')
  assert.deepEqual(JSON.parse(calls[0].init.body), { grant_id: 'GTL-1043', title: 'Interim report', due_on: '2027-01-15', assignee: 'Nell Ashgrove' })
})
