const assert = require('node:assert/strict')
const { test } = require('node:test')
const { read, toMail } = require('../src/intake')

const form = { name: ' Isla Reid ', email: 'isla@knottywhin.dev', phone: '01314960172', about: 'I would like to talk to someone.', times: 'evening' }

test('reads the answers, trimmed', () => {
  assert.deepEqual(read(form), { name: 'Isla Reid', email: 'isla@knottywhin.dev', phone: '01314960172', about: 'I would like to talk to someone.', times: ['evening'] })
})

test('a phone number is not needed, but a wrong one is named with the rest', () => {
  assert.equal(read({ ...form, phone: '' }).phone, '')
  assert.throws(() => read({ ...form, phone: '12', about: '' }), { wrong: ['phone', 'about'] })
})

test('the mail says when no time was picked', () => {
  const { subject, body } = toMail(read({ ...form, times: undefined }))
  assert.equal(subject, 'Enquiry from Isla Reid')
  assert.match(body, /^Times: any$/m)
})
