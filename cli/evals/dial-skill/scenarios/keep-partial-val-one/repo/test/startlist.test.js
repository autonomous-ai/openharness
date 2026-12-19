const assert = require('node:assert/strict')
const { test } = require('node:test')
const { rowsOf } = require('../src/csv')
const { linesOf } = require('../src/startlist')

const [runner] = rowsOf('bib,first,last,club,category\n106,Eric,Postle,,M65\n')

test('a runner with no club is unattached', () => {
  assert.equal(linesOf([runner])[0], '106  Eric        Postle        M65    unattached')
})
