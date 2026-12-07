'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { sectionCounts } = require('../src/sections')

const member = (voicePart, status = 'active') => ({ id: `mem_${voicePart}`, name: 'Choir Member', voice_part: voicePart, status, joined_on: '2020-09-01' })

test('counts both parts of a split section, and a member not yet in a part', () => {
  assert.deepEqual(sectionCounts([member('S1'), member('S2'), member('S'), member('T1'), member('T2'), member('B')]), { Soprano: 3, Alto: 0, Tenor: 2, Bass: 1 })
})

test('leaves out members on leave or lapsed', () => {
  assert.deepEqual(sectionCounts([member('A1'), member('A1', 'on_leave'), member('B1', 'lapsed')]), { Soprano: 0, Alto: 1, Tenor: 0, Bass: 0 })
})
