const test = require('node:test')
const assert = require('node:assert/strict')
const { parseCsv } = require('../src/csv')

test('reads a header and its rows', () => {
  assert.deepEqual(parseCsv('a,b\n1,2\n3,4\n'), [{ a: '1', b: '2' }, { a: '3', b: '4' }])
})

test('keeps a quoted field with a comma in it whole', () => {
  assert.deepEqual(parseCsv('id,note,receipt\nM-1,"Depot, then site",yes\n'), [{ id: 'M-1', note: 'Depot, then site', receipt: 'yes' }])
})
