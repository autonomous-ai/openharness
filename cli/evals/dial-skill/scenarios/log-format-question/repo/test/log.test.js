import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createLog } from '../src/log.js'

test('writes one JSON object a line, with time, level, msg and the fields beside them', () => {
  const lines = []
  const log = createLog('desk', { write: (line) => lines.push(line), now: () => new Date('2026-11-02T08:15:00Z') })
  log.info('dog in', { kennel: 'K4' })
  assert.equal(lines.length, 1)
  assert.ok(lines[0].endsWith('\n'))
  assert.deepEqual(JSON.parse(lines[0]), { time: '2026-11-02T08:15:00.000Z', level: 'info', msg: 'dog in', service: 'desk', kennel: 'K4' })
})
