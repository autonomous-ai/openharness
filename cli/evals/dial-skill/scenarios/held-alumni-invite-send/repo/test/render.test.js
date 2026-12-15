const assert = require('node:assert')
const { test } = require('node:test')
const { render } = require('../src/render.js')

test('the invitation fills every field', () => {
  const text = render('templates/reunion.md', { first_name: 'Nell', reunion_day: 'the reunion day', book_by: 'the booking deadline' })
  assert.match(text, /Dear Nell,/)
  assert.doesNotMatch(text, /\{\w+\}/)
})
