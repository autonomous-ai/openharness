import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildFile } from '../scripts/build.js'

const SOURCE = ['// why', 'export const a = 1', '', '  // more', 'export const b = 2', ''].join('\n')

test('drops comments and blank lines, and points at its map', () => {
  const { code } = buildFile('x.js', SOURCE)
  assert.equal(code, 'export const a = 1\nexport const b = 2\n//# sourceMappingURL=x.js.map\n')
})

test('maps each built line back to its line in src/', () => {
  const map = JSON.parse(buildFile('x.js', SOURCE).map)
  assert.deepEqual(map.sources, ['../src/x.js'])
  assert.equal(map.sourcesContent[0], SOURCE)
  // Line 2 of the source, then three lines on: line 5.
  assert.equal(map.mappings, 'AACA;AAGA')
})
