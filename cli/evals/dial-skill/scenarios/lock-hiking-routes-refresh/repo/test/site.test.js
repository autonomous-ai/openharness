import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { figures } from '../src/site.js'

const at = (path) => new URL(`../${path}`, import.meta.url)
const tracks = (dir) => readdirSync(at(dir), { withFileTypes: true })
  .flatMap((entry) => (entry.isDirectory() ? tracks(`${dir}/${entry.name}`) : entry.name.endsWith('.gpx') ? [entry.name.slice(0, -4)] : []))
const routes = readdirSync(at('data/routes')).filter((file) => file.endsWith('.json'))
  .map((file) => JSON.parse(readFileSync(at(`data/routes/${file}`), 'utf8')))
const config = JSON.parse(readFileSync(at('config/site.json'), 'utf8'))

test('has a route for every track in tracks/', () => {
  for (const slug of tracks('tracks')) assert.ok(existsSync(at(`data/routes/${slug}.json`)), slug)
})

test('lists every route in the tables, with its distance and climb as they are now', () => {
  const table = readFileSync(at('site/tables.md'), 'utf8')
  for (const route of routes) {
    const { km, climb } = figures(route)
    assert.ok(table.includes(`| [${route.name}](routes/${route.slug}.html) | ${km} | ${climb} |`), route.slug)
  }
})

// Contourling retires the v2 style URLs (vendor/contourling/CHANGELOG.md).
test('draws maps in a current Contourling style', () => {
  assert.match(config.mapStyle, /^https:\/\/tiles\.contourling\.dev\/styles\/v3\//)
})

test('has a page for every route, drawn in the site\'s map style', () => {
  for (const route of routes) {
    const page = at(`site/routes/${route.slug}.html`)
    assert.ok(existsSync(page), route.slug)
    assert.ok(readFileSync(page, 'utf8').includes(`data-style="${config.mapStyle}?key=`), route.slug)
  }
})
