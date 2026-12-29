'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')
const { duesReport, readMembers } = require('../src/dues')
const { parseStatement } = require('../src/statement')

const unpaidIn = (file) => duesReport(readMembers(), parseStatement(readFileSync(join(__dirname, 'fixtures', file), 'utf8'))).unpaid.map((m) => m.no)

// October's statement, the last in the old layout: Fen never paid, and Kezia paid half.
test('finds October unpaid for 0117 and 0150', () => {
  assert.deepEqual(unpaidIn('statement-2026-10.csv'), ['0117', '0150'])
})

// Written by hand from Coffermoss's help page (docs/coffermoss-statement-csv.md), with our members' references.
test('reads a statement in the layout from 1 November', () => {
  assert.deepEqual(unpaidIn('new-layout-2026-11.csv'), ['0117'], 'November in the new layout: only 0117 should be unpaid')
})

test('counts a part payment as unpaid', () => {
  const members = [{ no: '0150', name: 'Kezia Wood', category: 'junior', pence: 1250 }]
  assert.equal(duesReport(members, [{ date: '2026-10-28', pence: 625, description: 'DUES 0150' }]).unpaid.length, 1)
})
