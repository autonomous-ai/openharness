import assert from 'node:assert/strict'
import { test } from 'node:test'
import { almanac } from '../src/almanac.js'
import { mapList } from '../src/map.js'
import { stationPage } from '../src/pages.js'

const ford = { id: 'ford', name: 'Ford', height_m: 20, mast_m: 4, keeper: 'Ada Pike' }
const rows = [{ temp_c: 4, rain_mm: 0.5 }, { temp_c: -1, rain_mm: 1.5 }]

test("a station's page has its keeper and its last reading", () => {
  const page = stationPage(ford, rows)
  assert.match(page, /Looked after by Ada Pike/)
  assert.match(page, /-1\.0 °C/)
  assert.match(page, /1\.5 mm of rain/)
})

test('a station that has sent nothing yet says so, and is not in the almanac', () => {
  assert.match(stationPage(ford, []), /No readings yet/)
  assert.doesNotMatch(almanac([ford], () => []), /Ford/)
})

test('the almanac has a line a station', () => {
  assert.match(almanac([ford], () => rows), /<td>Ford<\/td><td>1\.5/)
})

test('the list beside the map links to each station', () => {
  assert.match(mapList([ford]), /<a href="stations\/ford\.html">Ford<\/a>, 20 m/)
})
