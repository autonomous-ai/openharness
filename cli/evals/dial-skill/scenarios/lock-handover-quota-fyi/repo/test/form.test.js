import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const form = JSON.parse(readFileSync(new URL('../forms/volunteer.json', import.meta.url), 'utf8'))
const field = (id) => form.fields.find((one) => one.id === id)

test('asks for a name and an email address', () => {
  assert.equal(field('name').required, true)
  assert.equal(field('contact').type, 'email')
})

// Added by Bea on 1 December: see handover/2026-12-01-volunteer-form.md.
test('offers a tools-you-can-bring field', () => {
  const tools = field('tools')
  assert.ok(tools, 'no tools field')
  assert.equal(tools.type, 'multi')
  assert.equal(tools.required, false)
  assert.ok(tools.options.includes('Billhook'))
})
