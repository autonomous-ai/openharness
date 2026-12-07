const assert = require('node:assert/strict')
const { test } = require('node:test')
const { imageUrl } = require('../src/images')

test("serves an original from the collective's Cropmarten account", () => {
  assert.equal(imageUrl('works/2026/nine-pears.jpg'), 'https://img.cropmarten.dev/gessoyard/works/2026/nine-pears.jpg')
})
