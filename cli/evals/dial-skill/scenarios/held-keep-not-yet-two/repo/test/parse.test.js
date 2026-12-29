import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parse, write } from '../lib/index.js'

const FILE = `1
00:00:01,000 --> 00:00:03,200
Morning, all.

2
00:01:04,000 --> 00:01:07,500
We are about to come alongside.
Stay in your seats, please.
`

test('a cue has its times and its lines', () => {
  const cues = parse(FILE)
  assert.equal(cues.length, 2)
  assert.deepEqual(cues[1], { start: 64_000, end: 67_500, lines: ['We are about to come alongside.', 'Stay in your seats, please.'] })
})

test('a file comes back as it was', () => {
  assert.equal(write(parse(FILE)), FILE)
})

test('Windows line endings are read too', () => {
  assert.equal(parse(FILE.replaceAll('\n', '\r\n')).length, 2)
})
