import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { statusPage } from '../src/page.js'

const components = JSON.parse(readFileSync('data/components.json', 'utf8'))

test('has a row for every component, under its id', () => {
  const page = statusPage(components)
  for (const { id, name } of components) assert.ok(page.includes(`<tr id="${id}"><td>${name}</td>`), id)
})

test('shows the uptime in percent', () => {
  assert.match(statusPage([{ id: 'search', name: 'Search', uptime: 98 }]), /<td>98(\.00)?%<\/td>/)
})
