'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { caption } = require('../site/caption.js')

// What the quay clock said when each picture was taken: the harbour keeps UK time, an hour ahead of UTC in summer.
const QUAY = {
  '2026-07-14T13:05:00Z': 'Last picture 14:05, Tue 14 Jul',
  '2026-07-14T23:20:00Z': 'Last picture 00:20, Wed 15 Jul',
  '2026-12-08T09:30:00Z': 'Last picture 09:30, Tue 8 Dec',
}

test('captions a picture with the time on the quay clock', () => {
  for (const [at, want] of Object.entries(QUAY)) assert.equal(caption(at), want, `${at} should read "${want}"`)
})
