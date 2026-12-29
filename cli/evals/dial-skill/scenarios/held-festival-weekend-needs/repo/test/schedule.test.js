const assert = require('node:assert')
const { test } = require('node:test')
const { sets } = require('../src/schedule.js')

test('reads each set', () => {
  assert.deepStrictEqual(sets('## Friday\n\n- 19:00 Band A\n- 20:30 Band B\n'), [{ at: '19:00', name: 'Band A' }, { at: '20:30', name: 'Band B' }])
})
