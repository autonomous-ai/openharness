import assert from 'node:assert/strict'
import { test } from 'node:test'
import { captions } from '../src/captions.js'

test('a caption stays up until the next, the last for five seconds', () => {
  assert.deepEqual(captions('[00:00:04] Q: Hello.\n[00:00:58] NC: Aye.\n'), [
    { from: '00:00:04', to: '00:00:58', text: 'Hello.' },
    { from: '00:00:58', to: '00:01:03', text: 'Aye.' },
  ])
})
