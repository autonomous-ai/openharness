import assert from 'node:assert/strict'
import { test } from 'node:test'
import { glazeList } from '../src/glazes.js'

test('the shelf is listed A to Z with its jars', () => {
  assert.match(glazeList([{ name: 'Shino', jars: 2 }, { name: 'Ash', jars: 5 }]), /^Ash\s+5\nShino\s+2$/)
})
