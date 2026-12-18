import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stringsOf } from '../src/export.js'

const demo = { scenes: [{ id: 'jetty', text: 'The rope is gone.' }], items: [{ id: 'rope', name: 'Wet rope', description: 'A good knot.' }] }

test('exports the scenes and the items by key', () => {
  const strings = stringsOf(demo)
  assert.equal(strings['scene.jetty'], 'The rope is gone.')
  assert.equal(strings['item.rope.name'], 'Wet rope')
})
