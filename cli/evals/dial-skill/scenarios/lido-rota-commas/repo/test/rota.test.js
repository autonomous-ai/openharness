'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')
const { buildRota } = require('../src/rota')

// The export of 30 November, when Tunde and Ana were missing from the board.
const EXPORT = readFileSync(join(__dirname, 'fixtures', 'availability-2026-11-30.csv'), 'utf8')
const GUARDS = ['Mairi Dunlop', 'Okafor, Tunde', 'Ellis Varga', 'Baptiste, Ana', 'Sol Penrose', 'Kit Ambler', 'Ruth Okonedo', 'Jago Treloar']

const shift = (rota, day, slot) => rota.shifts.find((s) => s.day === day && s.slot === slot)

test('puts every guard on the export on the rota', () => {
  const rota = buildRota(EXPORT)
  const named = new Set(rota.shifts.flatMap((s) => s.guards))
  for (const guard of GUARDS) assert.ok(named.has(guard), `${guard} is missing from the rota`)
  assert.equal(rota.skipped, 0)
})

test('puts a guard who said both on the am and the pm', () => {
  const rota = buildRota(EXPORT)
  assert.ok(shift(rota, 'fri', 'am').guards.includes('Mairi Dunlop'))
  assert.ok(shift(rota, 'fri', 'pm').guards.includes('Mairi Dunlop'))
})

test('never counts a trainee towards the two qualified guards', () => {
  const rota = buildRota('guard,qualification,mon,tue,wed,thu,fri,sat,sun\nA,NPLQ,am,,,,,,\nB,trainee,am,,,,,,\n')
  assert.equal(shift(rota, 'mon', 'am').short, true)
})
