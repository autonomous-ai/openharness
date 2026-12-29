const assert = require('node:assert')
const { test } = require('node:test')
const { notesFor } = require('../src/changelog.js')

test('takes the Unreleased lines only', () => {
  const text = '# Changelog\n\n## Unreleased\n\n- Fixed a (#2)\n\n## 1.0.0\n\n- Added b (#1)\n'
  assert.deepStrictEqual(notesFor(text), ['- Fixed a (#2)'])
})
