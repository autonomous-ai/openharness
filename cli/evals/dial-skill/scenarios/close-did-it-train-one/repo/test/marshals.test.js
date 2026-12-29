import assert from 'node:assert/strict'
import { test } from 'node:test'
import { marshalList } from '../src/marshals.js'

test('a marshal has a line with the point and the hours', () => {
  assert.match(marshalList([{ name: 'Ada Pike', point: 'Ford', from: '09:00', to: '10:00' }]), /^Ada Pike\s+Ford\s+09:00 to 10:00$/)
})
