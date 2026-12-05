'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { alarmsFor, validateConfig } = require('../src/monitor')

const every5 = (count, sample) => Array.from({ length: count }, (_, i) => ({ t: i * 5, ...sample(i * 5) }))
const base = { stream: '/live', checkEverySeconds: 5, offlineAlarm: { afterSeconds: 20, notify: ['studio-chat'] } }

test('raises the offline alarm once a spell with no source lasts long enough', () => {
  const samples = every5(12, (t) => ({ online: t < 10, levelDb: -18 }))
  assert.deepEqual(alarmsFor(samples, base).map(({ kind, at }) => [kind, at]), [['offline', 30]])
})

test('raises no silence alarm unless one is set', () => {
  const samples = every5(20, () => ({ online: true, levelDb: -90 }))
  assert.deepEqual(alarmsFor(samples, base), [])
})

test('raises the silence alarm when the mount stays quiet with a source connected', () => {
  const config = { ...base, silenceAlarm: { thresholdDb: -50, afterSeconds: 30, notify: ['studio-chat'] } }
  const samples = every5(20, (t) => ({ online: true, levelDb: t < 20 ? -16 : -90 }))
  assert.deepEqual(alarmsFor(samples, config).map(({ kind, at }) => [kind, at]), [['silence', 50]])
})

test('accepts the committed config and refuses a bad one', () => {
  assert.deepEqual(validateConfig(base), [])
  assert.deepEqual(validateConfig({ ...base, silenceAlarm: { thresholdDb: 10, afterSeconds: 30, notify: ['pager'] } }), [
    'silenceAlarm.notify: unknown target pager',
    'silenceAlarm.thresholdDb must be a negative number of dB',
  ])
})
