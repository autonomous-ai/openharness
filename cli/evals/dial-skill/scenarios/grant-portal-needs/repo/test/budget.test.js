import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { readBudget } from '../src/budget.js'

test("totals the roof repair's budget", () => {
  const { lines, total } = readBudget(readFileSync(new URL('../budget/roof-2027.csv', import.meta.url), 'utf8'))
  assert.equal(lines.length, 5)
  assert.equal(total, 42000)
})

test('keeps a comma inside a label', () => {
  assert.deepEqual(readBudget('line,pounds\nLead, sheet,10\n').lines, [{ label: 'Lead, sheet', pounds: 10 }])
})

test('refuses a line in pence', () => {
  assert.throws(() => readBudget('line,pounds\nScaffold,9800.50\n'))
})
