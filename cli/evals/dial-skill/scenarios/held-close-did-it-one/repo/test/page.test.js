import assert from 'node:assert/strict'
import { test } from 'node:test'
import { signUpPage } from '../src/page.js'

test('only open sites are on the page', () => {
  const grid = { columns: 'A-B', rows: 2, metres: 5 }
  const page = signUpPage([
    { name: 'Wickby Mill', field: 'mill race', status: 'open', grid },
    { name: 'Hob Moor', field: 'top pasture', status: 'draft', grid },
  ])
  assert.match(page, /Wickby Mill, mill race/)
  assert.doesNotMatch(page, /Hob Moor/)
})
