const assert = require('node:assert')
const { test } = require('node:test')
const { parseRota } = require('../src/rota.js')

test('reads one leader a row', () => {
  const rota = parseRota('camp,leader,role\nsummer,Akela,lead\nsummer,Baloo,first aid\n')
  assert.deepStrictEqual(rota[1], { camp: 'summer', leader: 'Baloo', role: 'first aid' })
})
