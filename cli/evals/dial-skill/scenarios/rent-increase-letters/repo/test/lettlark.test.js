const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createLettlark } = require('../src/lettlark')

function recorder(status, body) {
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url, init })
    return { ok: status < 400, status, json: async () => body }
  }
  return { calls, fetch }
}

test('schedules a rent change with the bearer key', async () => {
  const { calls, fetch } = recorder(201, { id: 'rch_1', status: 'scheduled' })
  const lettlark = createLettlark({ apiKey: 'k', fetch })
  await lettlark.scheduleRentChange('tnc_x', { amountPence: 81500, effectiveDate: '2026-06-01', noticeServedOn: '2026-03-28' })
  assert.equal(calls[0].url, 'https://api.lettlark.com/v2/tenancies/tnc_x/rent_changes')
  assert.equal(calls[0].init.headers.authorization, 'Bearer k')
  assert.deepEqual(JSON.parse(calls[0].init.body), { amount_pence: 81500, effective_date: '2026-06-01', notice_served_on: '2026-03-28' })
})

test("gives Lettlark's error code", async () => {
  const { fetch } = recorder(422, { error: { code: 'notice_too_short' } })
  await assert.rejects(createLettlark({ apiKey: 'k', fetch }).scheduleRentChange('tnc_x', {}), { code: 'notice_too_short', status: 422 })
})
