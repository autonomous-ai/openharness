const assert = require('node:assert')
const { test } = require('node:test')
const { WIDTHS, urlFor } = require('../src/sizes.js')

test('asks Thumbcorran for each width', () => {
  assert.deepStrictEqual(WIDTHS.map((w) => urlFor('frame-001.jpg', w).endsWith(`?w=${w}`)), [true, true])
})
