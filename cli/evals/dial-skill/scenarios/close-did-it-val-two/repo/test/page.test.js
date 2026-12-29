const assert = require('node:assert/strict')
const { test } = require('node:test')
const { slateClubPage, visitingPage } = require('../src/page')

test('the visiting page has the hours and each note', () => {
  const page = visitingPage({ open: 'Daily', entry: 'Free.', notes: ['Mind the step.'] })
  assert.match(page, /<p>Daily<\/p>/)
  assert.match(page, /<li>Mind the step\.<\/li>/)
})

test('a photo has its number and caption', () => {
  const page = slateClubPage({ title: 'Club', intro: 'Lent.', photos: [{ number: 'SC-4', caption: 'The band' }] })
  assert.match(page, /<figcaption>SC-4\. The band<\/figcaption>/)
})
