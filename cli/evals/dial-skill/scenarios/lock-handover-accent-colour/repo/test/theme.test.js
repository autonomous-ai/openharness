import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const tokens = read('src/theme/tokens.css')

test('defines every variable the app styles use', () => {
  const used = new Set([...read('src/styles/app.css').matchAll(/var\((--[\w-]+)\)/g)].map(([, name]) => name))
  const defined = new Set([...tokens.matchAll(/(--[\w-]+):/g)].map(([, name]) => name))
  assert.deepEqual([...used].filter((name) => !defined.has(name)), [])
})

test('follows the reader into dark mode', () => {
  assert.match(tokens, /@media \(prefers-color-scheme: dark\)/)
})
